// Phase 3 (sales pipeline): direct database access with the real DEV test accounts.
// Signs in to the DEV project as each account with the public key and its password, exactly
// as the browser does, then reads the pipeline tables, tries a direct UPDATE, and (finance and
// client only) calls the pipeline RPCs. Nothing is written for admin or staff; every write
// attempt is expected to be refused. DEV only (same guard as every Phase 2C script).
//
//   node --env-file=.env.phase2c scripts/phase3-rls-accounts.mjs
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { assertDevTarget } from "./phase2c-guard.mjs";
const target = assertDevTarget({ ...process.env, PHASE2C_DEV_PROJECT_REF: "outuocpsotiozkpyksex" });
const url = target.url, anon = target.anonKey;
const accts = JSON.parse(readFileSync(".phase2c-accounts.local.json", "utf8"));
const list = Array.isArray(accts) ? accts : (accts.accounts ?? Object.values(accts));
const OPP = "1c2b363f-e8eb-49e0-8470-4953bdd60a9e", LEAD = "df59bbe4-714f-4161-bf1d-a58dd6722289";
const tables = ["opportunities", "opportunity_history", "opportunity_collaborators", "opportunity_stages", "opportunity_stage_transitions"];
const rows = [];
for (const a of list.filter((x) => x.email !== "phase2c.clientb@example.test")) {
  const sb = createClient(url, anon, { auth: { persistSession: false } });
  const { error: e } = await sb.auth.signInWithPassword({ email: a.email, password: a.password });
  if (e) { rows.push({ role: a.role, check: "sign in", result: e.message }); continue; }
  for (const t of tables) {
    const { data, error } = await sb.from(t).select("*", { count: "exact" }).limit(200);
    rows.push({ role: a.role, check: `read ${t}`, result: error ? `error ${error.code}` : `${data.length} rows` });
  }
  // Direct writes are never granted, for any role.
  const ins = await sb.from("opportunities").update({ title: "tamper" }).eq("id", OPP).select();
  rows.push({ role: a.role, check: "direct UPDATE opportunities", result: ins.error ? `refused ${ins.error.code}` : `${ins.data.length} rows changed` });
  if (a.role === "finance" || a.role === "client") {
    for (const [fn, args] of [
      ["preview_opportunities_from_lead", { p_lead: LEAD }],
      ["opportunity_stage_gaps", { p_id: OPP, p_stage: "discovery" }],
      ["reopen_opportunity", { p_id: OPP, p_stage: "discovery", p_reason: "Should be refused" }],
      ["set_opportunity_transition", { p_from: "solution", p_to: "won", p_allowed: true, p_note_required: false }],
      ["assign_opportunity_owner", { p_id: OPP, p_owner: null }],
    ]) {
      const r = await sb.rpc(fn, args);
      rows.push({ role: a.role, check: `rpc ${fn}`, result: r.error ? `refused ${r.error.code}` : `ACCEPTED ${JSON.stringify(r.data).slice(0, 60)}` });
    }
  }
  await sb.auth.signOut();
}
console.table(rows);
const expectNone = (r) => r.role === "finance" || r.role === "client";
const bad = rows.filter((r) =>
  (r.check.startsWith("read ") && expectNone(r) && r.result !== "0 rows") ||
  (r.check.startsWith("read ") && !expectNone(r) && !/rows$/.test(r.result)) ||
  (r.check === "direct UPDATE opportunities" && !/^refused|^0 rows/.test(r.result)) ||
  (r.check.startsWith("rpc ") && !/^refused 42501/.test(r.result)) ||
  r.check === "sign in");
mkdirSync("phase2c-reports", { recursive: true });
writeFileSync("phase2c-reports/phase3-rls-accounts.json", JSON.stringify({ projectRef: target.ref, timestamp: new Date().toISOString(), status: bad.length ? "FAIL" : "PASS", rows }, null, 2));
console.log(bad.length ? `FAIL: ${bad.length} unexpected results` : `PASS: ${rows.length} checks`);
if (bad.length) process.exit(1);
