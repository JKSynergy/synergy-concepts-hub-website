// Phase 6 pages: every column the proposal pages, sections and actions name in a Supabase query
// exists in the migrated schema (the client is untyped, so tsc cannot catch this); server
// components never call a function exported from a "use client" module; the PDF document is
// built from frozen figures for an approved version and marked as a draft otherwise; and the
// PDF route is traced with its fonts and images for the build.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "./helpers/db.mjs";
import { buildProposalPdf, pdfMoney, proposalFileName } from "../lib/pdf/proposal-doc.ts";

const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");
const FILES = [
  "app/admin/proposals/page.tsx", "app/admin/proposals/[id]/page.tsx", "app/admin/proposals/data.ts",
  "app/admin/proposals/related-proposals.tsx", "app/admin/proposals/delivery-origin.tsx", "app/api/proposals/[id]/pdf/route.ts",
  "lib/actions/proposals.ts", "app/admin/pipeline/[id]/page.tsx", "app/admin/tenders/[id]/page.tsx", "app/admin/layout.tsx",
];

test("proposal pages, sections and actions only query columns that exist", async () => {
  const db = await createDb();
  const cols = {};
  for (const r of (await db.query("SELECT table_name t, column_name c FROM information_schema.columns WHERE table_schema = 'public'")).rows) {
    (cols[r.t] ??= new Set()).add(r.c);
  }
  const bad = [];
  let checked = 0;
  for (const f of FILES) {
    const s = read(f);
    // A chain ends at a statement, a new query, or a line starting a conditional (`p.x ? supabase…`).
    const re = /\.from\((?:"([a-z_]+)"|table)\)([\s\S]*?)(?=;|\n\s*(?:const|let|return|\]|\}\)|supabase\.|[A-Za-z_.]+ \? ))/g;
    for (const m of s.matchAll(re)) {
      const [, t0, chain] = m;
      const tables = t0 ? [t0] : ["projects", "service_agreements"]; // delivery-origin's `table` parameter
      for (const t of tables) {
        if (!cols[t]) { bad.push(`${f}: unknown table ${t}`); continue; }
        const names = [];
        const sel = /\.select\("([^"]*)"/.exec(chain);
        if (sel && sel[1] !== "*") for (const part of sel[1].split(",")) {
          const p = part.trim();
          if (p && !p.includes("(")) names.push(p.split(":").pop().trim());
        }
        for (const mm of chain.matchAll(/\.(?:eq|neq|order|is|in|lte|gte|lt|gt|not)\("([a-z_]+)"/g)) names.push(mm[1]);
        for (const n of names) { checked++; if (!cols[t].has(n)) bad.push(`${f}: ${t}.${n}`); }
      }
    }
  }
  assert.deepEqual(bad, []);
  assert.ok(checked > 80, `${checked} column references checked`);
});

test("server components do not call functions exported from client modules", () => {
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(e)) files.push(p);
    }
  };
  for (const d of ["app/admin/proposals", "app/admin/pipeline", "app/admin/tenders", "app/admin/projects", "app/admin/agreements", "app/admin/organisations"]) {
    walk(fileURLToPath(new URL(d, root)));
  }
  const isClient = (src) => /^\s*["']use client["']/.test(src);
  const bad = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    if (isClient(src)) continue;
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"(\.{1,2}\/[^"]+)"/g)) {
      const target = join(f, "..", m[2]);
      const file = [`${target}.tsx`, `${target}.ts`].find((c) => { try { return statSync(c).isFile(); } catch { return false; } });
      if (!file || !isClient(readFileSync(file, "utf8"))) continue;
      for (const name of m[1].split(",").map((x) => x.trim()).filter((x) => x && !x.startsWith("type "))) {
        if (new RegExp(`\\b${name}\\(`).test(src)) bad.push(`${f}: calls ${name}() from client module ${m[2]}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

const base = {
  proposal: { reference: "PRO-2027-0004", doc_type: "proposal", title: "Billing system (DEV test)", business: "concepts_hub", currency: "UGX", status: "approved" },
  version: {
    version: 2, summary: "A billing system.\n\nWith training.", scope_included: "Build", scope_excluded: null, deliverables: null, timeline: null,
    assumptions: null, payment_terms: "50% on signing.", valid_until: "2027-02-15", tax_label: "VAT 18%", tax_rate: "18.00",
    subtotal: "34000001.00", discount_total: "1000000.00", tax_amount: "5940000.18", total: "38940001.18",
    approved_at: "2027-01-10T09:00:00Z", sent_at: null, created_at: "2027-01-05T09:00:00Z",
  },
  lines: [
    { section: "Build", description: "Billing system build", detail: null, quantity: "1", unit: "project", unit_price: "30000000", kind: "charge", position: 0 },
    { section: "Support", description: "Training", detail: "Three sessions", quantity: "3", unit: "sessions", unit_price: "500000", kind: "charge", position: 2 },
    { section: "Build", description: "Data migration", detail: null, quantity: "2", unit: "days", unit_price: "1250000.50", kind: "charge", position: 1 },
    { section: null, description: "Early commitment discount", detail: null, quantity: "1", unit: null, unit_price: "-1000000", kind: "discount", position: 3 },
  ],
  organisation: { name: "Nile Water Board (DEV test)" },
  contact: { full_name: "Grace Test", job_title: "Procurement", email: "grace@board.example" },
};

test("PDF document: frozen totals once approved, grouped by section, discounts apart, business name, not a draft", () => {
  const d = buildProposalPdf(base);
  assert.equal(d.title, "Proposal");
  assert.equal(d.revision, "Rev 2");
  assert.equal(d.businessName, "Synergy Concepts Hub");
  assert.equal(d.draft, false);
  assert.equal(d.issueDate, "2027-01-10", "the approval date until it is sent");
  assert.deepEqual(d.groups.map((g) => [g.section, g.lines.length, g.subtotal]), [["Build", 2, 32500001], ["Support", 1, 1500000]]);
  assert.equal(d.discounts.length, 1);
  assert.deepEqual(d.totals, { subtotal: 34000001, discount: 1000000, taxLabel: "VAT 18%", tax: 5940000.18, total: 38940001.18 });
  assert.deepEqual(d.sections.map((s) => s.heading), ["Summary", "What is included"]);
  assert.equal(d.addressee.contactSub, "Procurement · grace@board.example");
  assert.equal(pdfMoney(38940001.18, "UGX"), "UGX 38,940,001.18");
  assert.equal(proposalFileName("PRO-2027-0004", 2, false), "PRO-2027-0004-Rev2.pdf");
});

test("PDF document: a draft shows a preview of the totals and is marked as a draft", () => {
  const d = buildProposalPdf({
    ...base, proposal: { ...base.proposal, status: "draft", doc_type: "quotation", business: "capture_films" },
    version: { ...base.version, approved_at: null, subtotal: null, discount_total: null, tax_amount: null, total: null },
  });
  assert.equal(d.draft, true);
  assert.equal(d.title, "Quotation");
  assert.equal(d.businessName, "Synergy Capture Films");
  assert.equal(d.totals.total, 38940001.18, "the preview equals the frozen figure for the same lines");
  assert.equal(proposalFileName("PRO-2027-0004", 2, true), "PRO-2027-0004-Rev2-DRAFT.pdf");
  const noTax = buildProposalPdf({ ...base, version: { ...base.version, tax_rate: "0", tax_label: null } });
  assert.equal(noTax.totals.taxLabel, null);
});

test("PDF route: traced with fonts and images; audited before building; finance limited; attachment, not cached", () => {
  const cfg = read("next.config.ts");
  const block = /"\/api\/proposals\/\[id\]\/pdf": \[([\s\S]*?)\]/.exec(cfg);
  assert.ok(block, "the route is in outputFileTracingIncludes");
  for (const p of ["./public/fonts/pdf/**/*", "./public/images/sch-logo-mark-pdf.png", "./public/images/SCH E-Signature small.png"]) {
    assert.ok(block[1].includes(`"${p}"`), p);
  }
  const route = read("app/api/proposals/[id]/pdf/route.ts");
  assert.ok(route.indexOf("record_proposal_download") < route.indexOf("pdf(ProposalPDF"), "audited before the PDF is built");
  assert.match(route, /canUseBusinessDevelopment\(role\) && !isFinance\(role\)\) return NOT_FOUND/);
  assert.match(route, /attachment; filename=/);
  assert.match(route, /private, no-store/);
  assert.doesNotMatch(route, /createAdminClient|service_role/, "the route reads as the signed-in user only");
});
