// Phase 7 (business development reports): the report functions with the real DEV test
// accounts. Signs in to the DEV project as each account with the public key and its password,
// exactly as the browser does, then calls every report function and the export audit.
// Admin may run everything; staff everything except the administrator-only comparison and
// per-person activity; finance, clients and signed-out callers are refused everything.
// Only refused export calls are made here (they write nothing); a successful export is
// exercised in the browser walkthrough through the real route. DEV only.
//
//   node --env-file=.env.phase2c scripts/phase7-rls-accounts.mjs
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { assertDevTarget } from "./phase2c-guard.mjs";
const target = assertDevTarget({ ...process.env, PHASE2C_DEV_PROJECT_REF: "outuocpsotiozkpyksex" });
if (target.ref !== "outuocpsotiozkpyksex") throw new Error("DEV only");
const url = target.url, anon = target.anonKey;
const accts = JSON.parse(readFileSync(".phase2c-accounts.local.json", "utf8"));
const list = Array.isArray(accts) ? accts : (accts.accounts ?? Object.values(accts));
const rows = [];
const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const P = { p_from: "2025-07-01", p_to: today, p_business: null };
const CALLS = [
  ["report_pipeline_now", { p_business: null }], ["report_stage_win_rates", { p_business: null }],
  ["report_forecast", { p_business: null, p_months: 6 }], ["report_funnel", { ...P, p_dimension: "business" }],
  ["report_outcomes", P], ["report_stage_times", P], ["report_tenders", P], ["report_proposals", P],
  ["report_activity", { ...P, p_owner: null }], ["report_won_vs_invoiced", P],
];

async function checks(sb, role) {
  for (const [fn, args] of CALLS) {
    const r = await sb.rpc(fn, args);
    rows.push({ role, check: `rpc ${fn}`, result: r.error ? `refused ${r.error.code}` : `ok ${r.data.length} rows`,
      ...(fn === "report_activity" && r.data ? { byOwner: r.data.filter((x) => x.metric === "by_owner").length } : {}) });
  }
  // Direct reads of the underlying tables (unchanged by 071): staff-only, or nothing for others.
  for (const t of ["opportunities", "opportunity_history", "activities"]) {
    const r = await sb.from(t).select("id").limit(1000);
    rows.push({ role, check: `read ${t}`, result: r.error ? `error ${r.error.code}` : `${r.data.length} rows` });
  }
  // Export audit refusals only (nothing is written by these).
  for (const [label, report, filters] of [["unknown report", "users", {}], ["unknown filter key", "pipeline", { email: "x@example.test" }],
    ["admin-only report", "won_vs_invoiced", { from: P.p_from, to: P.p_to }]]) {
    if (role === "admin" && label === "admin-only report") continue;
    const r = await sb.rpc("record_report_export", { p_report: report, p_filters: filters });
    rows.push({ role, check: `export audit: ${label}`, result: r.error ? `refused ${r.error.code}` : "ACCEPTED" });
  }
  if (role === "finance" || role === "client" || role === "anon") {
    const r = await sb.rpc("record_report_export", { p_report: "pipeline", p_filters: {} });
    rows.push({ role, check: "export audit: valid report", result: r.error ? `refused ${r.error.code}` : "ACCEPTED" });
  }
}

for (const a of list.filter((x) => x.email !== "phase2c.clientb@example.test")) {
  const sb = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: e } = await sb.auth.signInWithPassword({ email: a.email, password: a.password });
  if (e) { rows.push({ role: a.role, check: "sign in", result: e.message }); continue; }
  await checks(sb, a.role);
  await sb.auth.signOut();
}
await checks(createClient(url, anon, { auth: { persistSession: false } }), "anon");

const expect = (r) => {
  const outsider = ["finance", "client", "anon"].includes(r.role);
  if (r.check === "sign in") return false;
  if (r.check.startsWith("rpc ")) {
    if (outsider) return r.result.startsWith("refused");
    if (r.check === "rpc report_won_vs_invoiced" && r.role === "staff") return r.result === "refused 42501";
    if (r.check === "rpc report_activity") return r.result.startsWith("ok") && (r.role === "admin" ? r.byOwner >= 0 : r.byOwner === 0);
    return r.result.startsWith("ok");
  }
  if (r.check.startsWith("read ")) return outsider ? r.result === "0 rows" || r.result.startsWith("error") : /^\d+ rows$/.test(r.result);
  if (r.check.startsWith("export audit")) return r.result.startsWith("refused");
  return false;
};
for (const r of rows) r.pass = expect(r);
const failed = rows.filter((r) => !r.pass);
mkdirSync("phase2c-reports", { recursive: true });
writeFileSync("phase2c-reports/phase7-rls-accounts.json", JSON.stringify({ projectRef: target.ref, at: new Date().toISOString(), rows }, null, 2));
for (const r of rows) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.role.padEnd(8)} ${r.check} — ${r.result}`);
console.log(`${failed.length ? "FAIL" : "PASS"}: ${rows.length - failed.length}/${rows.length}`);
if (failed.length) process.exit(1);
