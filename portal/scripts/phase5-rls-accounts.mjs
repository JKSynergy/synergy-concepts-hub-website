// Phase 5 (tenders and RFQs): direct database and storage access with the real DEV test accounts.
// Signs in to the DEV project as each account with the public key and its password, exactly as
// the browser does, then reads the tender tables, tries direct table and storage writes, and
// calls the tender RPCs. Finance, client and signed-out (anon) must read nothing and be refused
// every RPC. Admin and staff only read, plus calls that are refused before writing (staff
// decide, archive, company documents). It writes nothing that succeeds. DEV only.
//
//   node --env-file=.env.phase2c scripts/phase5-rls-accounts.mjs
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { assertDevTarget } from "./phase2c-guard.mjs";
const target = assertDevTarget({ ...process.env, PHASE2C_DEV_PROJECT_REF: "outuocpsotiozkpyksex" });
if (target.ref !== "outuocpsotiozkpyksex") throw new Error("DEV only");
const url = target.url, anon = target.anonKey;
const accts = JSON.parse(readFileSync(".phase2c-accounts.local.json", "utf8"));
const list = Array.isArray(accts) ? accts : (accts.accounts ?? Object.values(accts));
const Z = "00000000-0000-0000-0000-000000000000";
const BUCKET = "tender-documents";
const tables = ["tenders", "tender_businesses", "tender_team", "tender_history", "tender_assessment_items", "tender_requirements",
  "tender_documents", "company_documents"];
const rows = [];
let realPath = null;
const pdf = new Blob(["%PDF-1.4\n% probe\n"], { type: "application/pdf" });

async function checks(sb, role) {
  for (const t of tables) {
    const { data, error } = await sb.from(t).select("*").limit(500);
    rows.push({ role, check: `read ${t}`, result: error ? `error ${error.code}` : `${data.length} rows` });
  }
  const upd = await sb.from("tenders").update({ title: "tamper" }).neq("id", Z).select();
  rows.push({ role, check: "direct UPDATE tenders", result: upd.error ? `refused ${upd.error.code}` : `${upd.data.length} rows changed` });
  const ins = await sb.from("company_documents").insert({ doc_type: "tin", title: "tamper", storage_path: "library/x/y.pdf" }).select();
  rows.push({ role, check: "direct INSERT company_documents", result: ins.error ? `refused ${ins.error.code}` : `${ins.data.length} rows inserted` });
  const del = await sb.from("tender_history").delete().neq("id", Z).select();
  rows.push({ role, check: "direct DELETE tender_history", result: del.error ? `refused ${del.error.code}` : `${del.data.length} rows deleted` });
  const ls = await sb.storage.from(BUCKET).list("", { limit: 100 });
  rows.push({ role, check: "direct storage list", result: ls.error ? `refused ${ls.error.message.slice(0, 40)}` : `${ls.data.length} rows` });
  const up = await sb.storage.from(BUCKET).upload(`probe/${role}-${Date.now()}.pdf`, pdf, { contentType: "application/pdf" });
  rows.push({ role, check: "direct storage upload", result: up.error ? `refused ${up.error.message.slice(0, 40)}` : "UPLOADED" });
  const su = await sb.storage.from(BUCKET).createSignedUrl("library/none.pdf", 60);
  rows.push({ role, check: "direct storage signed URL", result: su.error ? `refused ${su.error.message.slice(0, 40)}` : "SIGNED" });
  if (realPath) {
    const rs = await sb.storage.from(BUCKET).createSignedUrl(realPath, 60);
    rows.push({ role, check: "direct storage signed URL (real object)", result: rs.error ? `refused ${rs.error.message.slice(0, 40)}` : "SIGNED" });
    const dl = await sb.storage.from(BUCKET).download(realPath);
    rows.push({ role, check: "direct storage download (real object)", result: dl.error ? `refused ${String(dl.error.message || dl.error.name).slice(0, 40)}` : "DOWNLOADED" });
  }
  if (role === "finance" || role === "client" || role === "anon") {
    for (const [fn, args] of [
      ["save_tender", { p_id: null, p: { title: "Should be refused" }, p_confirm_duplicate: true }],
      ["set_tender_status", { p_id: Z, p_status: "screening", p: {} }],
      ["decide_tender", { p_id: Z, p_decision: "bid", p_reason: null, p_note: "x" }],
      ["record_document_download", { p_kind: "tender", p_id: Z }],
      ["save_company_document", { p_id: null, p: {} }],
      ["tender_summaries", { p_ids: [Z] }],
      ["tender_attention_count", {}],
      ["find_tender_duplicates", { p_org: Z, p_title: "x", p_issuer_reference: null, p_deadline: null, p_exclude: null }],
    ]) {
      const r = await sb.rpc(fn, args);
      rows.push({ role, check: `rpc ${fn}`, result: r.error ? `refused ${r.error.code}` : `ACCEPTED ${JSON.stringify(r.data).slice(0, 60)}` });
    }
  } else {
    const c = await sb.rpc("tender_attention_count", {});
    rows.push({ role, check: "rpc tender_attention_count (read)", result: c.error ? `error ${c.error.code}` : `ok ${c.data}` });
    const s = await sb.rpc("tender_summaries", { p_ids: [Z] });
    rows.push({ role, check: "rpc tender_summaries (read)", result: s.error ? `error ${s.error.code}` : `ok ${s.data.length} rows` });
    if (role === "staff") {
      for (const [fn, args] of [
        ["decide_tender", { p_id: Z, p_decision: "bid", p_reason: null, p_note: "Staff should be refused" }],
        ["archive_tender", { p_id: Z, p_reason: "Staff should be refused" }],
        ["save_company_document", { p_id: null, p: { doc_type: "tin", title: "Staff should be refused" } }],
      ]) {
        const r = await sb.rpc(fn, args);
        rows.push({ role, check: `rpc ${fn} (admin only)`, result: r.error ? `refused ${r.error.code}` : "ACCEPTED" });
      }
    }
  }
}

// A real stored object, if the walkthrough has uploaded one (read as the admin account, which may read the table).
{
  const a = list.find((x) => x.role === "admin");
  const sb = createClient(url, anon, { auth: { persistSession: false } });
  if (a && !(await sb.auth.signInWithPassword({ email: a.email, password: a.password })).error) {
    const { data } = await sb.from("tender_documents").select("storage_path, sha256").not("storage_path", "is", null).limit(1);
    realPath = data?.[0]?.storage_path ?? null;
    const sha = data?.[0]?.sha256 ?? null;
    await sb.auth.signOut();
    if (realPath && target.serviceKey) {
      // As the server action does (record_document_download is called first in the app): a 60 s signed URL from the server.
      const { createHash } = await import("node:crypto");
      const srv = createClient(url, target.serviceKey, { auth: { persistSession: false } });
      const signed = await srv.storage.from(BUCKET).createSignedUrl(realPath, 60);
      const res = signed.data ? await fetch(signed.data.signedUrl) : null;
      const bytes = res?.ok ? Buffer.from(await res.arrayBuffer()) : null;
      rows.push({ role: "server", check: "server-signed URL returns the stored bytes (sha256 matches, in memory only)",
        result: bytes && createHash("sha256").update(bytes).digest("hex") === sha ? "ok" : `FAILED ${res?.status ?? signed.error?.message}` });
      const pub = await fetch(`${url}/storage/v1/object/public/${BUCKET}/${realPath.split("/").map(encodeURIComponent).join("/")}`);
      rows.push({ role: "anon", check: "public object URL (private bucket)", result: pub.ok ? "SERVED" : `refused ${pub.status}` });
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
const none = (r) => r.role === "finance" || r.role === "client" || r.role === "anon";
const bad = rows.filter((r) =>
  (r.check.startsWith("read ") && none(r) && !(r.result === "0 rows" || /^error 42501/.test(r.result))) ||
  (r.check.startsWith("read ") && !none(r) && !/rows$/.test(r.result)) ||
  (r.check.startsWith("direct storage") && !/^refused|^0 rows/.test(r.result)) ||
  (r.check.startsWith("direct ") && !r.check.startsWith("direct storage") && !/^refused|^0 rows/.test(r.result)) ||
  (r.check.startsWith("rpc ") && none(r) && !/^refused 42501/.test(r.result)) ||
  (r.check.endsWith("(read)") && !/^ok/.test(r.result)) ||
  (r.check.endsWith("(admin only)") && !/^refused 42501/.test(r.result)) ||
  (r.role === "server" && r.result !== "ok") || (r.check.startsWith("public object URL") && !/^refused/.test(r.result)) ||
  r.check === "sign in");
mkdirSync("phase2c-reports", { recursive: true });
writeFileSync("phase2c-reports/phase5-rls-accounts.json", JSON.stringify({ projectRef: target.ref, timestamp: new Date().toISOString(), status: bad.length ? "FAIL" : "PASS", rows }, null, 2));
console.log(bad.length ? `FAIL: ${bad.length} unexpected results` : `PASS: ${rows.length} checks`);
if (bad.length) { console.log(bad); process.exit(1); }
