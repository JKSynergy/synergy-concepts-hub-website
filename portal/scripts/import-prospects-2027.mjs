#!/usr/bin/env node
// One-off import of "SCH Prospects 2027" and the December 2026 outreach emails into Client Acquisition
// (docs/CLIENT-ACQUISITION-PROSPECT-IMPORT-PLAN.md). Requires migration 073.
//
//   node --experimental-strip-types --env-file=<env> scripts/import-prospects-2027.mjs \
//     --target=dev|production --prospects=<All prospects.csv> [--outreach=<outreach.csv>] \
//     [--owner-email=<administrator>] [--apply] [--confirm-duplicates]
//
// * Dry run unless --apply. The dry run signs in and reads (to find what already exists) but writes nothing.
// * Signs in with the public anon key as a real portal account and calls the audited functions only
//   (save_organization, set_external_ref, set_organization_business, record_outreach_event).
//   No service-role key, no direct table writes. Every change is in the audit log under that account.
// * Idempotent: organisations are matched by their sheet reference (sheet:SCH-…), emails by mail message id.
// * Never creates portal accounts, opportunities or contacts for unnamed addresses; never merges anything.
//
// DEV:        --target=dev uses .env.phase2c and the DEV administrator test account; DEV project only.
// Production: --target=production --confirm-production=<project ref>, with IMPORT_EMAIL and IMPORT_PASSWORD
//             set by the person running it (never stored in the repository). Only with the owner's go-ahead.
//
// Writes a report and a write-back CSV (prospect_id → portal ids) under phase2c-reports/ (git-ignored).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { buildPlan, csvEscape, parseCsv } from "../lib/outreach/prospects.ts";
import { runImport } from "../lib/outreach/import-run.ts";

const DEV_REF = "outuocpsotiozkpyksex";
const PROD_REF = "unnwuiruhgmorwhkiugu";

function args(argv) {
  const out = {};
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (!m) throw new Error(`Unknown argument ${a}`);
    out[m[1]] = m[2] ?? true;
  }
  return out;
}
const refOf = (url) => /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(url ?? "")?.[1] ?? null;

async function main() {
  const a = args(process.argv.slice(2));
  const target = a.target;
  if (target !== "dev" && target !== "production") throw new Error("--target=dev or --target=production is required");
  if (!a.prospects) throw new Error("--prospects=<csv> is required");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const ref = refOf(url);
  if (!ref || !anon) throw new Error("NEXT_PUBLIC_SUPABASE_URL (https://<ref>.supabase.co) and NEXT_PUBLIC_SUPABASE_ANON_KEY are required");

  let email, password;
  if (target === "dev") {
    if (ref !== DEV_REF) throw new Error(`Refusing: --target=dev but the URL is project ${ref}, not DEV (${DEV_REF}).`);
    const accts = JSON.parse(readFileSync(".phase2c-accounts.local.json", "utf8"));
    ({ email, password } = accts.admin ?? {});
    if (!email || !password) throw new Error("The DEV administrator test account is not in .phase2c-accounts.local.json");
  } else {
    if (ref !== PROD_REF) throw new Error(`Refusing: --target=production but the URL is project ${ref}.`);
    if (a["confirm-production"] !== PROD_REF) throw new Error(`Refusing: add --confirm-production=${PROD_REF} to run against production.`);
    email = process.env.IMPORT_EMAIL;
    password = process.env.IMPORT_PASSWORD;
    if (!email || !password) throw new Error("Set IMPORT_EMAIL and IMPORT_PASSWORD (a staff or administrator account) in the environment.");
  }
  console.log(`[import] Target ${target} (${ref}); mode ${a.apply ? "APPLY" : "dry run"}.`);

  const prospects = parseCsv(readFileSync(a.prospects, "utf8"));
  const outreach = a.outreach ? parseCsv(readFileSync(a.outreach, "utf8")) : [];
  console.log(`[import] Read ${prospects.length} prospect rows and ${outreach.length} outreach rows.`);

  const sb = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error: signInError } = await sb.auth.signInWithPassword({ email, password });
  if (signInError || !auth.user) throw new Error(`Sign-in failed: ${signInError?.message ?? "no user"}`);
  try {
    const me = await sb.from("profiles").select("id, role, archived_at").eq("id", auth.user.id).single();
    if (me.error || !["admin", "staff"].includes(me.data.role) || me.data.archived_at) throw new Error("The signed-in account is not active staff.");
    // Decision 2: the administrator owns and follows up every lead.
    let ownerId = me.data.id;
    if (a["owner-email"]) {
      const o = await sb.from("profiles").select("id, role, archived_at").eq("email", String(a["owner-email"]).toLowerCase()).maybeSingle();
      if (o.error || !o.data || o.data.role !== "admin" || o.data.archived_at) throw new Error("--owner-email is not an active administrator.");
      ownerId = o.data.id;
    } else if (me.data.role !== "admin") {
      throw new Error("Signed in as staff: give --owner-email=<administrator> (decision 2: the administrator owns the leads).");
    }
    const plan = buildPlan(prospects, outreach, ownerId);
    const adapter = {
      rpc: async (fn, params) => {
        const { data, error } = await sb.rpc(fn, params);
        return { data, error: error ? { code: error.code, message: error.message, hint: error.hint } : null };
      },
      orgByRef: async (r) => {
        const { data, error } = await sb.from("organizations").select("id").eq("external_ref", r).maybeSingle();
        if (error) throw new Error(`Reading organisations failed: ${error.message}`);
        return data?.id ?? null;
      },
      leadByRef: async (r) => {
        const { data, error } = await sb.from("sales_leads").select("id, reference").eq("external_ref", r).maybeSingle();
        if (error) throw new Error(`Reading leads failed: ${error.message}`);
        return data ?? null;
      },
    };
    const report = await runImport(plan, adapter, { apply: Boolean(a.apply), ownerId, confirmDuplicates: Boolean(a["confirm-duplicates"]) });

    mkdirSync("phase2c-reports", { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const base = resolve("phase2c-reports", `prospect-import-${target}-${a.apply ? "apply" : "dryrun"}-${stamp}`);
    writeFileSync(`${base}.json`, JSON.stringify({ target, projectRef: ref, at: new Date().toISOString(), ...report }, null, 2));
    const cols = ["prospect_id", "portal_org_id", "portal_lead_reference", "outreach_state"];
    writeFileSync(`${base}-writeback.csv`, [cols.join(","), ...report.writeback.map((w) => cols.map((c) => csvEscape(w[c])).join(","))].join("\n") + "\n");

    const verb = a.apply ? "" : " (would be)";
    console.log(`[import] Organisations: ${report.orgs.created} created${verb}, ${report.orgs.existing} already there, ${report.orgs.skipped} skipped.`);
    console.log(`[import] Outreach events: ${report.events.created} recorded${verb}, ${report.events.duplicate} already recorded, ${report.events.unmatched} unmatched, ${report.events.failed} failed; ${report.leads_created} leads opened.`);
    console.log(`[import] ${report.problems.length} notes for review; report ${base}.json`);
    for (const p of report.problems.slice(0, 40)) console.log(`  - ${p}`);
    if (report.problems.length > 40) console.log(`  … and ${report.problems.length - 40} more in the report.`);
    if (report.events.failed > 0 || report.orgs.skipped > 0) process.exitCode = 2;
  } finally {
    await sb.auth.signOut({ scope: "local" }).catch(() => {});
  }
}

main().catch((e) => {
  console.error(`[import] STOPPED: ${e.message}`);
  process.exit(1);
});
