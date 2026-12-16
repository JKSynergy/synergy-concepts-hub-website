// Migration 073 (prospect import and outreach events) on real Postgres (PGlite, one connection).
// Every call is made as a signed-in user through the audited functions. Fictional, labelled data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDb, seed, asUser, rejects } from "./helpers/db.mjs";

const DOWN = readFileSync(new URL("../supabase/migrations/down/073_prospect_import.down.sql", import.meta.url), "utf8");
const UP = readFileSync(new URL("../supabase/migrations/073_prospect_import.sql", import.meta.url), "utf8");

const kToday = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86400e3).toISOString();

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  return { db, ids };
}
const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const all = async (db, sql, params = []) => (await db.query(sql, params)).rows;
const rpc = (db, who, fn, args) => asUser(db, who, async () => (await db.query(`SELECT public.${fn} AS r`, args)).rows[0].r);
const saveOrg = (db, who, p) => rpc(db, who, "save_organization(NULL, $1::jsonb, true)", [JSON.stringify(p)]);
const event = (db, who, p) => rpc(db, who, "record_outreach_event($1::jsonb)", [JSON.stringify(p)]);

/** A prospect as the import creates it: organisation, sheet reference, brand, owner = admin. */
async function prospect(db, ids, n, extra = {}) {
  const id = await saveOrg(db, ids.staff, {
    name: `Test Prospect Hotel ${n} (test)`, kind: "organisation", sector: "hospitality",
    website: `https://prospect-${n}.example.test`, public_email: `info@prospect-${n}.example.test`,
    lead_source: "research", research_status: "researching", owner_id: ids.admin, ...extra });
  await rpc(db, ids.staff, "set_external_ref('organization', $1, $2)", [id, `sheet:SCH-TST-${String(n).padStart(3, "0")}`]);
  await rpc(db, ids.staff, "set_organization_business($1, 'capture_films', 'prospect', $2, NULL)", [id, ids.admin]);
  return id;
}

test("073: the finance sector is accepted and other unknown sectors are still refused", async () => {
  const { db, ids } = await setup();
  const id = await saveOrg(db, ids.staff, { name: "Test SACCO (test)", sector: "finance" });
  assert.equal((await one(db, `SELECT sector FROM public.organizations WHERE id = $1`, [id])).sector, "finance");
  const e = await rejects(saveOrg(db, ids.staff, { name: "Test Bad Sector (test)", sector: "banking" }));
  assert.equal(e.code, "23514");
});

test("073: outside references are set once, unique, validated, and staff-only", async () => {
  const { db, ids } = await setup();
  const a = await saveOrg(db, ids.staff, { name: "Test Ref A (test)" });
  const b = await saveOrg(db, ids.staff, { name: "Test Ref B (test)" });
  await rpc(db, ids.staff, "set_external_ref('organization', $1, 'sheet:SCH-HOT-901')", [a]);
  await rpc(db, ids.staff, "set_external_ref('organization', $1, 'sheet:SCH-HOT-901')", [a]); // same again: no-op
  assert.equal((await one(db, `SELECT count(*)::int n FROM public.audit_logs WHERE action = 'external_ref.set'`)).n, 1);
  assert.equal((await rejects(rpc(db, ids.staff, "set_external_ref('organization', $1, 'sheet:SCH-HOT-902')", [a]))).code, "23514");
  assert.equal((await rejects(rpc(db, ids.staff, "set_external_ref('organization', $1, 'sheet:SCH-HOT-901')", [b]))).code, "23505");
  assert.equal((await rejects(rpc(db, ids.staff, "set_external_ref('organization', $1, 'no colon here')", [b]))).code, "22023");
  assert.equal((await rejects(rpc(db, ids.staff, "set_external_ref('invoice', $1, 'sheet:X1')", [b]))).code, "22023");
  assert.equal((await rejects(rpc(db, ids.c1, "set_external_ref('organization', $1, 'sheet:SCH-HOT-903')", [b]))).code, "42501");
  // Direct writes stay refused, and even the table owner cannot change a set reference.
  assert.ok(await rejects(asUser(db, ids.staff, () => db.query(`UPDATE public.organizations SET external_ref = 'sheet:X2' WHERE id = $1`, [b]))));
  const e = await rejects(db.query(`UPDATE public.organizations SET external_ref = 'sheet:SCH-HOT-999' WHERE id = $1`, [a]));
  assert.match(e.message, /cannot change once set/);
});

test("073: do not contact — staff set it with a reason, only an administrator clears it", async () => {
  const { db, ids } = await setup();
  const o = await saveOrg(db, ids.staff, { name: "Test No Contact (test)" });
  assert.equal((await rejects(rpc(db, ids.staff, "set_do_not_contact('organization', $1, true, 'no')", [o]))).code, "23514");
  await rpc(db, ids.staff, "set_do_not_contact('organization', $1, true, 'Asked by phone (test)')", [o]);
  const row = await one(db, `SELECT do_not_contact_at, do_not_contact_reason, do_not_contact_by FROM public.organizations WHERE id = $1`, [o]);
  assert.ok(row.do_not_contact_at);
  assert.equal(row.do_not_contact_by, ids.staff);
  assert.equal((await rejects(rpc(db, ids.staff, "set_do_not_contact('organization', $1, false, 'Changed mind (test)')", [o]))).code, "42501");
  assert.equal((await rejects(rpc(db, ids.c1, "set_do_not_contact('organization', $1, true, 'Client tries (test)')", [o]))).code, "42501");
  await rpc(db, ids.admin, "set_do_not_contact('organization', $1, false, 'They asked us to call again (test)')", [o]);
  assert.equal((await one(db, `SELECT do_not_contact_at FROM public.organizations WHERE id = $1`, [o])).do_not_contact_at, null);
  const actions = (await all(db, `SELECT action FROM public.audit_logs WHERE record_id = $1 AND action LIKE 'do_not_contact%' ORDER BY created_at`, [o])).map((r) => r.action);
  assert.deepEqual(actions, ["do_not_contact.set", "do_not_contact.cleared"]);
});

test("073: lead priority runs 1 to 5, staff only, and is audited", async () => {
  const { db, ids } = await setup();
  const o = await saveOrg(db, ids.staff, { name: "Test Priority Org (test)" });
  const l = await rpc(db, ids.staff, "save_sales_lead(NULL, $1::jsonb, true)", [JSON.stringify({
    title: "Test priority lead", source: "direct_outreach", organization_id: o,
    businesses: [{ business: "concepts_hub", is_primary: true }] })]);
  await rpc(db, ids.staff, "set_sales_lead_priority($1, 5)", [l]);
  assert.equal((await one(db, `SELECT priority FROM public.sales_leads WHERE id = $1`, [l])).priority, 5);
  assert.equal((await rejects(rpc(db, ids.staff, "set_sales_lead_priority($1, 6)", [l]))).code, "23514");
  assert.equal((await rejects(rpc(db, ids.c1, "set_sales_lead_priority($1, 2)", [l]))).code, "42501");
  await rpc(db, ids.staff, "set_sales_lead_priority($1, NULL)", [l]);
  assert.equal((await one(db, `SELECT priority FROM public.sales_leads WHERE id = $1`, [l])).priority, null);
});

test("073: a first sent email opens one lead, logs the email and plans one follow-up; repeats are ignored", async () => {
  const { db, ids } = await setup();
  const o = await prospect(db, ids, 1);
  const sentAt = daysAgo(1);
  const r = await event(db, ids.staff, {
    event: "sent", message_id: "msgA1", thread_id: "thrA", occurred_at: sentAt, prospect_ref: "SCH-TST-001",
    subject: "A short film for your hotel (test)", counterpart_email: "info@prospect-1.example.test",
    lead_title: "Capture Films outreach: Test Prospect Hotel 1", priority: 4,
    source_detail: "Cold email, SCH Prospects 2027 (SCH-TST-001) (test)" });
  assert.equal(r.status, "created");
  assert.equal(r.lead_created, true);
  const lead = await one(db, `SELECT * FROM public.sales_leads WHERE id = $1`, [r.lead_id]);
  assert.equal(lead.source, "direct_outreach");
  assert.equal(lead.info_origin, "ai_suggested");
  assert.equal(lead.owner_id, ids.admin, "the organisation's owner follows up (decision 2)");
  assert.equal(lead.status, "assessing");
  assert.equal(lead.priority, 4);
  assert.equal(lead.external_ref, "sheet:SCH-TST-001");
  assert.equal((await one(db, `SELECT business FROM public.sales_lead_businesses WHERE sales_lead_id = $1`, [r.lead_id])).business, "capture_films");
  const acts = await all(db, `SELECT a.* FROM public.activities a JOIN public.activity_links k ON k.activity_id = a.id
    WHERE k.sales_lead_id = $1 ORDER BY a.created_at, a.reference`, [r.lead_id]);
  assert.equal(acts.length, 2);
  const [email, task] = [acts.find((a) => a.kind === "email"), acts.find((a) => a.kind === "task")];
  assert.equal(email.status, "completed");
  assert.equal(email.direction, "outbound");
  assert.equal(email.external_ref, "gmail:msgA1");
  assert.equal(email.external_thread, "gmail:thrA");
  assert.equal(new Date(email.occurred_at).toISOString(), new Date(sentAt).toISOString(), "a past send time is kept");
  assert.equal(email.owner_id, ids.admin);
  assert.equal(task.status, "planned");
  assert.equal(task.owner_id, ids.admin);
  const due = new Date(task.due_on).toISOString().slice(0, 10);
  assert.equal(due, addDays(kToday(), 6), "follow up seven days after the email (sent yesterday)");
  assert.match(lead.next_action, /^Follow up if no reply/);
  assert.equal(new Date(lead.next_action_on).toISOString().slice(0, 10), due, "the lead's next action is the follow-up");

  const again = await event(db, ids.staff, { event: "sent", message_id: "msgA1", thread_id: "thrA", prospect_ref: "SCH-TST-001" });
  assert.equal(again.status, "duplicate");
  assert.equal((await one(db, `SELECT count(*)::int n FROM public.sales_leads`)).n, 1);
  assert.equal((await one(db, `SELECT count(*)::int n FROM public.activities`)).n, 2);
  assert.equal((await one(db, `SELECT count(*)::int n FROM public.opportunities`)).n, 0, "never creates an opportunity");
  assert.equal((await one(db, `SELECT count(*)::int n FROM public.audit_logs WHERE action = 'outreach.recorded'`)).n, 1);
});

test("073: an email sent long ago is followed up from today, not in the past", async () => {
  const { db, ids } = await setup();
  await prospect(db, ids, 2);
  const r = await event(db, ids.staff, { event: "sent", message_id: "msgB1", thread_id: "thrB", occurred_at: daysAgo(30), prospect_ref: "SCH-TST-002" });
  const task = await one(db, `SELECT due_on FROM public.activities WHERE external_ref = 'followup:msgB1'`);
  assert.equal(new Date(task.due_on).toISOString().slice(0, 10), kToday());
  assert.equal(r.status, "created");
});

test("073: a bounce cancels the follow-up, plans a fix and marks the lead awaiting information", async () => {
  const { db, ids } = await setup();
  await prospect(db, ids, 3);
  const s = await event(db, ids.staff, { event: "sent", message_id: "msgC1", thread_id: "thrC", occurred_at: daysAgo(1), prospect_ref: "SCH-TST-003" });
  const b = await event(db, ids.staff, { event: "bounced", message_id: "msgC2", thread_id: "thrC", occurred_at: daysAgo(0.9), subject: "Delivery failure (test)" });
  assert.equal(b.status, "created");
  assert.equal(b.lead_id, s.lead_id, "found through the thread");
  assert.equal(b.follow_ups_cancelled, 1);
  assert.equal((await one(db, `SELECT status FROM public.activities WHERE external_ref = 'followup:msgC1'`)).status, "cancelled");
  assert.equal((await one(db, `SELECT kind FROM public.activities WHERE external_ref = 'gmail:msgC2'`)).kind, "note");
  assert.equal((await one(db, `SELECT status, subject FROM public.activities WHERE external_ref = 'task:msgC2'`)).subject, "Find a working email address");
  const lead = await one(db, `SELECT status, next_action FROM public.sales_leads WHERE id = $1`, [s.lead_id]);
  assert.equal(lead.status, "awaiting_info");
  assert.equal(lead.next_action, "Find a working email address");
});

test("073: a reply adds the person as a contact, logs it inbound and plans an answer", async () => {
  const { db, ids } = await setup();
  const o = await prospect(db, ids, 4);
  const s = await event(db, ids.staff, { event: "sent", message_id: "msgD1", thread_id: "thrD", occurred_at: daysAgo(1), prospect_ref: "SCH-TST-004" });
  const r = await event(db, ids.staff, { event: "replied", message_id: "msgD2", thread_id: "thrD", occurred_at: daysAgo(0.5),
    counterpart_email: "Manager@prospect-4.example.test", from_name: "Test Manager", subject: "Re: A short film (test)", summary: "Asks for prices (test)." });
  assert.equal(r.status, "created");
  assert.equal(r.lead_id, s.lead_id);
  const c = await one(db, `SELECT * FROM public.organization_contacts WHERE id = $1`, [r.contact_id]);
  assert.equal(c.organization_id, o);
  assert.equal(c.email, "manager@prospect-4.example.test");
  assert.equal(c.consent_basis, "provided_by_contact");
  const email = await one(db, `SELECT * FROM public.activities WHERE external_ref = 'gmail:msgD2'`);
  assert.equal(email.direction, "inbound");
  assert.equal(email.status, "completed");
  assert.equal((await one(db, `SELECT count(*)::int n FROM public.activity_links WHERE activity_id = $1 AND contact_id = $2`, [email.id, c.id])).n, 1);
  assert.equal((await one(db, `SELECT status FROM public.activities WHERE external_ref = 'followup:msgD1'`)).status, "cancelled");
  const task = await one(db, `SELECT * FROM public.activities WHERE external_ref = 'task:msgD2'`);
  assert.equal(task.subject, "Answer Test Manager");
  assert.equal(task.priority, "high");
  assert.equal(task.owner_id, ids.admin);
  // A second reply from the same person reuses the contact.
  const r2 = await event(db, ids.staff, { event: "replied", message_id: "msgD3", thread_id: "thrD", counterpart_email: "manager@prospect-4.example.test", from_name: "Test Manager" });
  assert.equal(r2.contact_id, r.contact_id);
});

test("073: an opt-out reply marks the organisation and contact do-not-contact", async () => {
  const { db, ids } = await setup();
  const o = await prospect(db, ids, 5);
  await event(db, ids.staff, { event: "sent", message_id: "msgE1", thread_id: "thrE", occurred_at: daysAgo(1), prospect_ref: "SCH-TST-005" });
  const r = await event(db, ids.staff, { event: "replied", message_id: "msgE2", thread_id: "thrE", opt_out: true,
    counterpart_email: "info@prospect-5.example.test", from_name: "Test Front Desk" });
  assert.ok((await one(db, `SELECT do_not_contact_at FROM public.organizations WHERE id = $1`, [o])).do_not_contact_at);
  assert.ok((await one(db, `SELECT do_not_contact_at FROM public.organization_contacts WHERE id = $1`, [r.contact_id])).do_not_contact_at);
  assert.match((await one(db, `SELECT subject FROM public.activities WHERE external_ref = 'task:msgE2'`)).subject, /^Confirm removal/);
  // A later send is still recorded (it happened) but carries a warning.
  const later = await event(db, ids.staff, { event: "sent", message_id: "msgE3", thread_id: "thrE2", prospect_ref: "SCH-TST-005" });
  assert.equal(later.warnings.length, 1);
});

test("073: unmatched, invalid and unauthorised events write nothing", async () => {
  const { db, ids } = await setup();
  await prospect(db, ids, 6);
  const before = (await one(db, `SELECT (SELECT count(*) FROM public.activities) + (SELECT count(*) FROM public.sales_leads) n`)).n;
  const u = await event(db, ids.staff, { event: "replied", message_id: "msgF1", thread_id: "thrUnknown", counterpart_email: "someone@unknown.example.test" });
  assert.equal(u.status, "unmatched");
  // A first email to a prospect needs to know which business it is for when the prospect has several.
  const e1 = await rejects(event(db, ids.staff, { event: "sent", message_id: "msgF2" }));
  assert.equal(e1.code, "22023", "a sent email needs its thread");
  const e2 = await rejects(event(db, ids.staff, { event: "opened", message_id: "msgF3" }));
  assert.equal(e2.code, "22023");
  const e3 = await rejects(event(db, ids.staff, { event: "sent", message_id: "msgF4", thread_id: "t", occurred_at: new Date(Date.now() + 86400e3).toISOString(), prospect_ref: "SCH-TST-006" }));
  assert.equal(e3.code, "23514", "not in the future");
  const e4 = await rejects(event(db, ids.c1, { event: "sent", message_id: "msgF5", thread_id: "t", prospect_ref: "SCH-TST-006" }));
  assert.equal(e4.code, "42501");
  const e5 = await rejects(event(db, ids.staff, { event: "sent", message_id: "bad id with spaces", thread_id: "t" }));
  assert.equal(e5.code, "22023");
  const after = (await one(db, `SELECT (SELECT count(*) FROM public.activities) + (SELECT count(*) FROM public.sales_leads) n`)).n;
  assert.equal(after, before);
});

test("073: a reply with no thread is matched by the sender's address", async () => {
  const { db, ids } = await setup();
  await prospect(db, ids, 7);
  const s = await event(db, ids.staff, { event: "sent", message_id: "msgG1", thread_id: "thrG", occurred_at: daysAgo(1), prospect_ref: "SCH-TST-007" });
  const r = await event(db, ids.staff, { event: "replied", message_id: "msgG2", thread_id: "thrOther", counterpart_email: "bookings@prospect-7.example.test", from_name: "Test Bookings" });
  assert.equal(r.status, "created");
  assert.equal(r.lead_id, s.lead_id);
});

test("073: the new functions are not callable anonymously and the helpers are not callable at all", async () => {
  const { db } = await setup();
  const rows = await all(db, `SELECT p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') anon,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') auth
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('set_external_ref', 'set_do_not_contact', 'set_sales_lead_priority',
      'record_outreach_event', 'outreach_cancel_follow_ups', 'outreach_next_working_day', 'guard_external_ref')`);
  assert.equal(rows.length, 7);
  for (const r of rows) {
    assert.equal(r.anon, false, `${r.proname}: not anon`);
    const internal = ["outreach_cancel_follow_ups", "outreach_next_working_day", "guard_external_ref"].includes(r.proname);
    assert.equal(r.auth, !internal, `${r.proname}: authenticated ${!internal}`);
  }
});

test("073: rollback refuses while in use, otherwise removes everything, and the migration re-applies", async () => {
  const { db, ids } = await setup();
  const o = await saveOrg(db, ids.staff, { name: "Test Rollback Org (test)", sector: "finance" });
  const e = await rejects(db.exec(DOWN));
  assert.match(e.message, /073 is in use/);
  await db.exec("ROLLBACK").catch(() => {});
  await asUser(db, ids.staff, () => db.query(`SELECT public.save_organization($1, '{"name":"Test Rollback Org (test)","sector":"other"}'::jsonb, true)`, [o]));
  await db.exec(DOWN);
  const cols = await all(db, `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
    AND column_name IN ('external_ref', 'external_thread', 'do_not_contact_at', 'priority') AND table_name IN ('organizations', 'organization_contacts', 'sales_leads', 'activities')`);
  assert.deepEqual(cols.filter((c) => !(c.table_name === "activities" && c.column_name === "priority")), []);
  assert.equal((await rejects(saveOrg(db, ids.staff, { name: "Test Finance After Rollback (test)", sector: "finance" }))).code, "23514");
  await db.exec(UP);
  await saveOrg(db, ids.staff, { name: "Test Finance Again (test)", sector: "finance" });
});
