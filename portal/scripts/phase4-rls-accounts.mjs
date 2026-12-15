// Phase 4 (activities and follow-ups): direct database access with the real DEV test accounts.
// Signs in to the DEV project as each account with the public key and its password, exactly as
// the browser does, then reads the activity tables, tries direct writes, and calls the activity
// RPCs. Finance and client must read nothing and be refused every RPC (42501). Admin and staff
// only read, plus calls that are refused before writing (staff archive) or write nothing
// (timeline and summary reads). A signed-out (anon) client is checked too. DEV only.
//
//   node --env-file=.env.phase2c scripts/phase4-rls-accounts.mjs
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { assertDevTarget } from "./phase2c-guard.mjs";
const target = assertDevTarget({ ...process.env, PHASE2C_DEV_PROJECT_REF: "outuocpsotiozkpyksex" });
const url = target.url, anon = target.anonKey;
const accts = JSON.parse(readFileSync(".phase2c-accounts.local.json", "utf8"));
const list = Array.isArray(accts) ? accts : (accts.accounts ?? Object.values(accts));
const OPP = "1c2b363f-e8eb-49e0-8470-4953bdd60a9e";
const Z = "00000000-0000-0000-0000-000000000000";
const tables = ["activities", "activity_links", "activity_history", "activity_notices", "staff_notification_preferences"];
const rows = [];

async function checks(sb, role) {
  for (const t of tables) {
    const { data, error } = await sb.from(t).select("*").limit(500);
    rows.push({ role, check: `read ${t}`, result: error ? `error ${error.code}` : `${data.length} rows` });
  }
  const upd = await sb.from("activities").update({ subject: "tamper" }).neq("id", Z).select();
  rows.push({ role, check: "direct UPDATE activities", result: upd.error ? `refused ${upd.error.code}` : `${upd.data.length} rows changed` });
  const ins = await sb.from("activity_notices").insert({ recipient_id: Z, activity_id: Z, event: "assigned", dedupe_key: "tamper" }).select();
  rows.push({ role, check: "direct INSERT activity_notices", result: ins.error ? `refused ${ins.error.code}` : `${ins.data.length} rows inserted` });
  const del = await sb.from("activity_history").delete().neq("id", Z).select();
  rows.push({ role, check: "direct DELETE activity_history", result: del.error ? `refused ${del.error.code}` : `${del.data.length} rows deleted` });
  if (role === "finance" || role === "client" || role === "anon") {
    for (const [fn, args] of [
      ["save_activity", { p_id: null, p: { status: "completed", kind: "note", subject: "Should be refused" } }],
      ["complete_activity", { p_id: Z, p: {} }],
      ["assign_activity", { p_id: Z, p_owner: Z, p_note: null }],
      ["archive_activity", { p_id: Z, p_reason: "Should be refused" }],
      ["activity_ids_for", { p_kind: "opportunity", p_id: OPP }],
      ["activity_summaries", { p_kind: "opportunity", p_ids: [OPP] }],
      ["mark_activity_notices_read", { p_ids: null }],
      ["save_notification_preferences", { p_user: null, p: { notify_assigned: false } }],
    ]) {
      const r = await sb.rpc(fn, args);
      rows.push({ role, check: `rpc ${fn}`, result: r.error ? `refused ${r.error.code}` : `ACCEPTED ${JSON.stringify(r.data).slice(0, 60)}` });
    }
  } else {
    const t = await sb.rpc("activity_ids_for", { p_kind: "opportunity", p_id: OPP });
    rows.push({ role, check: "rpc activity_ids_for (read)", result: t.error ? `error ${t.error.code}` : `ok ${Array.isArray(t.data) ? t.data.length : "?"} ids` });
    const s = await sb.rpc("activity_summaries", { p_kind: "opportunity", p_ids: [OPP] });
    rows.push({ role, check: "rpc activity_summaries (read)", result: s.error ? `error ${s.error.code}` : `ok ${s.data.length} rows` });
    if (role === "staff") {
      const a = await sb.rpc("archive_activity", { p_id: Z, p_reason: "Staff should be refused" });
      rows.push({ role, check: "rpc archive_activity (admin only)", result: a.error ? `refused ${a.error.code}` : "ACCEPTED" });
    }
  }
}

// Signed out.
await checks(createClient(url, anon, { auth: { persistSession: false } }), "anon");
for (const a of list.filter((x) => x.email !== "phase2c.clientb@example.test")) {
  const sb = createClient(url, anon, { auth: { persistSession: false } });
  const { error: e } = await sb.auth.signInWithPassword({ email: a.email, password: a.password });
  if (e) { rows.push({ role: a.role, check: "sign in", result: e.message }); continue; }
  await checks(sb, a.role);
  await sb.auth.signOut();
}
console.table(rows);
const none = (r) => r.role === "finance" || r.role === "client" || r.role === "anon";
const bad = rows.filter((r) =>
  (r.check.startsWith("read ") && none(r) && !(r.result === "0 rows" || /^error 42501/.test(r.result))) ||
  (r.check.startsWith("read ") && !none(r) && !/rows$/.test(r.result)) ||
  (r.check.startsWith("direct ") && !/^refused|^0 rows/.test(r.result)) ||
  (r.check.startsWith("rpc ") && none(r) && !/^refused 42501/.test(r.result)) ||
  (r.check.endsWith("(read)") && !/^ok/.test(r.result)) ||
  (r.check === "rpc archive_activity (admin only)" && !/^refused 42501/.test(r.result)) ||
  r.check === "sign in");
mkdirSync("phase2c-reports", { recursive: true });
writeFileSync("phase2c-reports/phase4-rls-accounts.json", JSON.stringify({ projectRef: target.ref, timestamp: new Date().toISOString(), status: bad.length ? "FAIL" : "PASS", rows }, null, 2));
console.log(bad.length ? `FAIL: ${bad.length} unexpected results` : `PASS: ${rows.length} checks`);
if (bad.length) { console.log(bad); process.exit(1); }
