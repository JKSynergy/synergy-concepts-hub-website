// Phase 7 pages and export route, checked from source and against the migrated schema:
// every report function the page, cards and route call exists with the argument names they
// pass; the page and cards are server components with no service key; the export route
// refuses other roles, audits before it builds the file, and sends a private attachment;
// and the finance Reports page is untouched by Phase 7.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createDb } from "./helpers/db.mjs";
import { parseFilters } from "../lib/insights/filters.ts";
import { SECTION_KEYS, sectionCall } from "../lib/insights/sections.ts";

const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");
const FILES = ["app/admin/insights/page.tsx", "app/admin/insights/sections.tsx", "app/admin/bd-cards.tsx",
  "app/api/reports/insights/[section]/route.ts", "lib/insights/sections.ts"];

test("report functions called by the page, cards and route exist with the argument names passed", async () => {
  const db = await createDb();
  const fns = {};
  for (const r of (await db.query(`SELECT p.proname, coalesce(p.proargnames, '{}') AS args FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`)).rows) fns[r.proname] = new Set(r.args);
  const calls = [];
  for (const f of FILES) {
    const s = read(f);
    for (const m of s.matchAll(/rpc\("([a-z_]+)",\s*\{([^}]*)\}/g)) calls.push([f, m[1], m[2]]);
  }
  assert.ok(calls.length >= 4, `found ${calls.length} direct calls`);
  // Every section, with every filter set, as the page and the route call it.
  const f = parseFilters({ period: "custom", from: "2026-01-01", to: "2026-06-30", business: "academy",
    owner: "8c1e1f7a-0000-4000-8000-000000000001", dimension: "source" }, "2026-12-16", true);
  for (const k of SECTION_KEYS) {
    const { fn, args } = sectionCall(k, f);
    calls.push(["lib/insights/sections.ts", fn, Object.keys(args).map((a) => `${a}:`).join(" ")]);
  }
  for (const [f, fn, body] of calls) {
    assert.ok(fns[fn], `${f}: ${fn} exists`);
    for (const a of body.matchAll(/(p_[a-z_]+)\s*:/g)) assert.ok(fns[fn].has(a[1]), `${f}: ${fn}(${a[1]})`);
  }
  // Columns used by the cards' direct queries exist.
  const cols = new Set((await db.query(`SELECT table_name || '.' || column_name AS c FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name IN ('activities', 'tenders')`)).rows.map((r) => r.c));
  for (const c of ["activities.owner_id", "activities.status", "activities.archived_at", "activities.due_on",
    "tenders.archived_at", "tenders.status", "tenders.submission_deadline_at"]) assert.ok(cols.has(c), c);
});

test("server components only; no service key anywhere in Phase 7 code", () => {
  for (const f of FILES) {
    const s = read(f);
    assert.doesNotMatch(s, /^\s*["']use client["']/m, `${f} is not a client module`);
    assert.doesNotMatch(s, /service_role|SERVICE_ROLE|createAdminClient|createServiceClient/, `${f} uses no service key`);
  }
  for (const f of ["lib/insights/filters.ts", "lib/insights/format.ts", "lib/insights/csv.ts"]) {
    assert.doesNotMatch(read(f), /supabase|process\.env/, `${f} is pure`);
  }
});

test("export route: 401 signed out, 404 for other roles and staff on admin-only sections, audit first, private attachment", () => {
  const s = read("app/api/reports/insights/[section]/route.ts");
  assert.match(s, /if \(!isSectionKey\(section\)\) return NOT_FOUND\(\)/);
  assert.match(s, /if \(!user\) return NextResponse\.json\(\{ error: "Unauthorized" \}, \{ status: 401 \}\)/);
  assert.match(s, /if \(!canUseBusinessDevelopment\(role\)\) return NOT_FOUND\(\)/);
  assert.match(s, /ADMIN_ONLY_SECTIONS\.includes\(section\) && !isAdmin\) return NOT_FOUND\(\)/);
  const audit = s.indexOf('rpc("record_report_export"');
  const data = s.indexOf("rpc(fn, args)");
  assert.ok(audit > 0 && data > audit, "the audit runs before the report is read");
  assert.match(s.slice(audit, data), /if \(auditError\) return NOT_FOUND\(\)/, "no file when the audit fails");
  assert.match(s, /"Content-Type": "text\/csv; charset=utf-8"/);
  assert.match(s, /"Content-Disposition": `attachment; filename=/);
  assert.match(s, /"Cache-Control": "private, no-store"/);
});

test("the page hides administrator-only parts from staff", () => {
  const page = read("app/admin/insights/page.tsx");
  assert.match(page, /isAdmin \? load<ReportRow>\("won_vs_invoiced"\) : Promise\.resolve\(null\)/);
  assert.match(page, /\{isAdmin && wvi \? <WonVsInvoiced/);
  assert.match(page, /\{isAdmin \? \(\s*<select[^>]*name="owner"/);
  assert.match(page, /parseFilters\(sp, todayInKampala\(\), isAdmin\)/);
  const sections = read("app/admin/insights/sections.tsx");
  assert.match(sections, /\{isAdmin && byOwner\.length \?/);
  assert.match(sections, /not revenue/);
});

test("the finance Reports page is not changed by Phase 7", () => {
  const s = read("app/admin/reports/page.tsx");
  assert.doesNotMatch(s, /insights|report_[a-z]+\(/i);
});
