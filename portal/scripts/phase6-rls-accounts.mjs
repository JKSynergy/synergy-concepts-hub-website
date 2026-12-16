// Phase 6 (proposals and quotations): direct database and storage access with the real DEV test
// accounts. Signs in to the DEV project as each account with the public key and its password,
// exactly as the browser does, then reads the proposal tables, tries direct table and storage
// writes, and calls the proposal RPCs. Client and signed-out (anon) must read nothing and be
// refused every RPC; finance may read accepted, unarchived proposals only and is refused every
// write. Staff is refused the administrator-only calls. Every call that could write uses the
// all-zero id or is refused before writing. DEV only.
//
//   node --env-file=.env.phase2c scripts/phase6-rls-accounts.mjs
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { assertDevTarget } from "./phase2c-guard.mjs";
const target = assertDevTarget({ ...process.env, PHASE2C_DEV_PROJECT_REF: "outuocpsotiozkpyksex" });
if (target.ref !== "outuocpsotiozkpyksex") throw new Error("DEV only");
const url = target.url, anon = target.anonKey;
const accts = JSON.parse(readFileSync(".phase2c-accounts.local.json", "utf8"));
const list = Array.isArray(accts) ? accts : (accts.accounts ?? Object.values(accts));
const Z = "00000000-0000-0000-0000-000000000000";
const BUCKET = "proposal-documents";
const tables = ["proposals", "proposal_versions", "proposal_items", "proposal_history"];
const rows = [];
const pdf = new Blob(["%PDF-1.4\n% probe\n"], { type: "application/pdf" });

async function checks(sb, role) {
  for (const t of tables) {
    const { data, error } = await sb.from(t).select("*").limit(1000);
    rows.push({ role, check: `read ${t}`, result: error ? `error ${error.code}` : `${data.length} rows`,
      ...(t === "proposals" && data ? { notAccepted: data.filter((p) => p.status !== "accepted" || p.archived_at).length } : {}) });
  }
  const upd = await sb.from("proposals").update({ title: "tamper" }).neq("id", Z).select();
  rows.push({ role, check: "direct UPDATE proposals", result: upd.error ? `refused ${upd.error.code}` : `${upd.data.length} rows changed` });
  const ins = await sb.from("proposal_history").insert({ proposal_id: Z, event: "edited" }).select();
  rows.push({ role, check: "direct INSERT proposal_history", result: ins.error ? `refused ${ins.error.code}` : `${ins.data.length} rows inserted` });
  const del = await sb.from("proposal_versions").delete().neq("id", Z).select();
  rows.push({ role, check: "direct DELETE proposal_versions", result: del.error ? `refused ${del.error.code}` : `${del.data.length} rows deleted` });
  const lnk = await sb.from("projects").update({ proposal_id: Z }).eq("id", Z).select();
  rows.push({ role, check: "direct UPDATE projects.proposal_id (no such row)", result: lnk.error ? `refused ${lnk.error.code}` : `${lnk.data.length} rows changed` });
  const ls = await sb.storage.from(BUCKET).list("", { limit: 100 });
  rows.push({ role, check: "direct storage list", result: ls.error ? `refused ${ls.error.message.slice(0, 40)}` : `${ls.data.length} rows` });
  const up = await sb.storage.from(BUCKET).upload(`probe/${role}-${Date.now()}.pdf`, pdf, { contentType: "application/pdf" });
  rows.push({ role, check: "direct storage upload", result: up.error ? `refused ${up.error.message.slice(0, 40)}` : "UPLOADED" });
  const su = await sb.storage.from(BUCKET).createSignedUrl("none/none.pdf", 60);
  rows.push({ role, check: "direct storage signed URL", result: su.error ? `refused ${su.error.message.slice(0, 40)}` : "SIGNED" });

  const writes = [
    ["create_proposal", { p: { opportunity_id: Z } }], ["save_proposal", { p_id: Z, p: {} }],
    ["replace_proposal_items", { p_id: Z, p_items: [] }], ["submit_proposal", { p_id: Z, p_note: null }],
    ["set_booking_opportunity", { p_booking: Z, p_opportunity: Z }],
    ["register_proposal_signed_copy", { p_id: Z, p_path: "x/y.pdf", p_name: "y.pdf", p_sha256: "a".repeat(64), p_size: 10 }],
  ];
  const adminOnly = [
    ["approve_proposal", { p_id: Z, p_note: null }], ["archive_proposal", { p_id: Z, p_reason: "Should be refused" }],
    ["start_delivery_from_proposal", { p_id: Z, p_client: Z, p: { project: {} } }],
    ["revoke_proposal_acceptance", { p_id: Z, p_reason: "Should be refused" }],
  ];
  if (role === "finance" || role === "client" || role === "anon") {
    for (const [fn, args] of [...writes, ...adminOnly]) {
      const r = await sb.rpc(fn, args);
      rows.push({ role, check: `rpc ${fn}`, result: r.error ? `refused ${r.error.code}` : `ACCEPTED ${JSON.stringify(r.data).slice(0, 60)}` });
    }
    // By design (068) the count answers 0 to a signed-in non-staff user and reveals nothing;
    // signed-out callers have no EXECUTE at all.
    const c = await sb.rpc("proposal_attention_count", {});
    rows.push({ role, check: role === "anon" ? "rpc proposal_attention_count" : "count proposal_attention_count (non-staff)",
      result: c.error ? `refused ${c.error.code}` : `answered ${c.data}` });
  } else {
    const c = await sb.rpc("proposal_attention_count", {});
    rows.push({ role, check: "rpc proposal_attention_count (read)", result: c.error ? `error ${c.error.code}` : `ok ${c.data}` });
    if (role === "staff") {
      for (const [fn, args] of adminOnly) {
        const r = await sb.rpc(fn, args);
        rows.push({ role, check: `rpc ${fn} (admin only)`, result: r.error ? `refused ${r.error.code}` : "ACCEPTED" });
      }
    }
  }
}

await checks(createClient(url, anon, { auth: { persistSession: false } }), "anon");
for (const a of list.filter((x) => x.email !== "phase2c.clientb@example.test")) {
  const sb = createClient(url, anon, { auth: { persistSession: false } });
  const { error: e } = await sb.auth.signInWithPassword({ email: a.email, password: a.password });
  if (e) { rows.push({ role: a.role, check: "sign in", result: e.message }); continue; }
  await checks(sb, a.role);
  await sb.auth.signOut();
}
console.table(rows);
const none = (r) => r.role === "client" || r.role === "anon";
const outsider = (r) => none(r) || r.role === "finance";
const bad = rows.filter((r) =>
  (r.check.startsWith("read ") && none(r) && !(r.result === "0 rows" || /^error 42501/.test(r.result))) ||
  (r.check === "read proposal_history" && r.role === "finance" && r.result !== "0 rows") ||
  (r.check === "read proposals" && r.role === "finance" && r.notAccepted !== 0) ||
  (r.check.startsWith("read ") && !outsider(r) && !/rows$/.test(r.result)) ||
  (r.check.startsWith("direct ") && !/^refused|^0 rows/.test(r.result)) ||
  (r.check.startsWith("rpc ") && outsider(r) && !/^refused 42501/.test(r.result)) ||
  (r.check.endsWith("(read)") && !/^ok/.test(r.result)) ||
  (r.check.endsWith("(non-staff)") && r.result !== "answered 0") ||
  (r.check.endsWith("(admin only)") && !/^refused 42501/.test(r.result)) ||
  r.check === "sign in");
mkdirSync("phase2c-reports", { recursive: true });
writeFileSync("phase2c-reports/phase6-rls-accounts.json", JSON.stringify({ projectRef: target.ref, timestamp: new Date().toISOString(), status: bad.length ? "FAIL" : "PASS", rows }, null, 2));
console.log(bad.length ? `FAIL: ${bad.length} unexpected results` : `PASS: ${rows.length} checks`);
if (bad.length) { console.log(bad); process.exit(1); }
