// Server actions for activities and follow-ups (lib/actions/activities.ts), run for real
// against the migrations in PGlite. Checks the application-level role gate (finance,
// clients and signed-out callers refused; admin-only archive), ownership messages,
// input validation, Kampala times, and that nothing in the pipeline changes.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./helpers/bizdev-loader.mjs", import.meta.url);

import { createDb, seed } from "./helpers/db.mjs";
import { __setDb, __setUser } from "./helpers/bizdev-supabase-stub.mjs";

const A = await import("../lib/actions/activities.ts");
const O = await import("../lib/actions/organisations.ts");
const FIN = "00000000-0000-0000-0000-0000000000f1";
const STAFF2 = "00000000-0000-0000-0000-0000000000b2";
const FUTURE = "2027-06-01";

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test'), ('${STAFF2}', 'staff2@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
    UPDATE public.profiles SET role = 'staff' WHERE id = '${STAFF2}';
  `);
  __setDb(db);
  __setUser(ids.staff);
  const org = await O.saveOrganisation(null, { name: `Bwindi Lodge ${Math.random().toString(36).slice(2, 6)}` }, true);
  assert.ok(org.id, org.error);
  return { db, ids: { ...ids, finance: FIN, staff2: STAFF2 }, org: org.id };
}
const row = async (db, id) => (await db.query("SELECT * FROM public.activities WHERE id = $1", [id])).rows[0];
const count = async (db, t) => (await db.query(`SELECT count(*)::int AS n FROM public.${t}`)).rows[0].n;

async function planned(org, extra = {}) {
  const r = await A.createActivity({ status: "planned", kind: "call", subject: "Call the general manager", organization_id: org, due_on: FUTURE, ...extra });
  assert.ok(r.id, r.error);
  return r.id;
}

test("finance, clients and signed-out callers are refused by every activity action; nothing is written", async () => {
  const { db, ids, org } = await setup();
  const id = await planned(org);
  const before = { a: await count(db, "activities"), h: await count(db, "activity_history"), n: await count(db, "activity_notices") };
  for (const who of [ids.finance, ids.c1, null]) {
    __setUser(who);
    const results = [
      await A.createActivity({ status: "completed", kind: "note", subject: "Sneaky note", organization_id: org }),
      await A.updateActivity(id, { subject: "Changed" }),
      await A.setActivityLinks(id, {}),
      await A.assignActivity(id, ids.staff),
      await A.rescheduleActivity(id, { due_on: FUTURE }),
      await A.completeActivity(id, { outcome: "Done" }),
      await A.cancelActivity(id, "Not wanted"),
      await A.reopenActivity(id, { due_on: FUTURE, reason: "A long enough reason" }),
      await A.archiveActivity(id, "Mistake here"),
      await A.markNoticesRead(),
      await A.saveNotificationPreferences(null, { notify_assigned: false }),
    ];
    for (const r of results) assert.equal(r.error, "You do not have permission to do this.");
  }
  assert.deepEqual(
    { a: await count(db, "activities"), h: await count(db, "activity_history"), n: await count(db, "activity_notices") }, before);
});

test("log and plan: validation messages, Kampala times stored as absolute moments, owner defaults to the caller", async () => {
  const { db, ids, org } = await setup();
  assert.match((await A.createActivity({ status: "completed", kind: "call", subject: "Quick call", organization_id: org })).error, /Record the outcome/);
  assert.match((await A.createActivity({ status: "planned", kind: "task", subject: "Old task", organization_id: org, due_on: "2020-01-01" })).error, /past/);
  assert.match((await A.createActivity({ status: "completed", kind: "note", subject: "Floating" })).error, /Choose the organisation/);
  const logged = await A.createActivity({ status: "completed", kind: "call", direction: "inbound", subject: "GM called back",
    outcome: "Wants a proposal", organization_id: org, occurred_at: "2026-12-01T09:15" });
  assert.ok(logged.success, logged.error);
  const l = await row(db, logged.id);
  assert.equal(l.occurred_at.toISOString(), "2026-12-01T06:15:00.000Z", "09:15 Kampala");
  assert.equal(l.direction, "inbound");
  const p = await planned(org, { due_time: "08:00", priority: "high" });
  const r = await row(db, p);
  assert.equal(r.owner_id, ids.staff);
  assert.equal(r.due_at.toISOString(), "2027-06-01T05:00:00.000Z");
});

test("ownership: staff hand over their own, cannot take or act on another's; admin can; archive is admin only", async () => {
  const { db, ids, org } = await setup();
  const mine = await planned(org);
  const theirs = await planned(org, { owner_id: ids.staff2, subject: "Staff two's visit" });
  assert.match((await A.assignActivity(theirs, ids.staff)).error, /Only the owner can hand over/);
  assert.match((await A.completeActivity(theirs, { outcome: "Done" })).error, /Only the owner or an administrator/);
  assert.match((await A.rescheduleActivity(theirs, { due_on: "2027-06-02" })).error, /Only the owner or an administrator/);
  assert.ok((await A.updateActivity(theirs, { details: "I created it, so I may edit it" })).success, "creator may edit");
  assert.ok((await A.assignActivity(mine, ids.staff2, "Covering while I am away")).success);
  assert.equal((await row(db, mine)).owner_id, ids.staff2);
  assert.match((await A.archiveActivity(mine, "Entered by mistake")).error, /Only an administrator/);
  __setUser(ids.admin);
  assert.ok((await A.assignActivity(mine, ids.staff)).success);
  assert.ok((await A.archiveActivity(theirs, "Entered by mistake")).success);
  assert.match((await A.updateActivity(theirs, { subject: "Changed" })).error, /archived/);
  // The staff member was notified of both changes made by others.
  const n = (await db.query("SELECT event FROM public.activity_notices WHERE recipient_id = $1 ORDER BY created_at", [ids.staff])).rows;
  assert.deepEqual(n.map((x) => x.event), ["assigned"]);
});

test("complete with a next follow-up, cancel with a reason, reopen with a reason and a new date", async () => {
  const { db, org } = await setup();
  const id = await planned(org, { kind: "meeting", subject: "Site visit" });
  assert.match((await A.completeActivity(id, {})).error, /Record the outcome/);
  const done = await A.completeActivity(id, { outcome: "Agreed scope", next: { subject: "Send the outline", due_on: "2027-06-05" } });
  assert.ok(done.success, done.error);
  assert.ok(done.id, "the next follow-up id is returned");
  assert.equal((await row(db, done.id)).follows_activity_id, id);
  assert.match((await A.completeActivity(id, { outcome: "Again" })).error, /reopen it first/);
  assert.match((await A.cancelActivity(done.id, "no")).error, /at least 5/);
  assert.ok((await A.cancelActivity(done.id, "They postponed the project")).success);
  assert.match((await A.reopenActivity(done.id, { due_on: "2027-07-01", reason: "short" })).error, /at least 10/);
  assert.ok((await A.reopenActivity(done.id, { due_on: "2027-07-01", reason: "The project is back on" })).success);
  assert.equal((await row(db, done.id)).status, "planned");
  const note = await A.createActivity({ status: "completed", kind: "note", subject: "A note", organization_id: org });
  assert.match((await A.reopenActivity(note.id, { due_on: "2027-07-01", reason: "Not for notes at all" })).error, /note cannot be reopened/);
});

test("notices: mark read and preferences; staff cannot change a colleague's preferences", async () => {
  const { db, ids, org } = await setup();
  __setUser(ids.admin);
  await A.createActivity({ status: "planned", kind: "task", subject: "Prepare the quote", organization_id: org, due_on: FUTURE, owner_id: ids.staff });
  __setUser(ids.staff);
  const r = await A.markNoticesRead();
  assert.equal(r.count, 1);
  assert.equal((await A.markNoticesRead()).count, 0);
  assert.equal((await A.markNoticesRead(["not-a-uuid"])).count, 0);
  assert.match((await A.saveNotificationPreferences(ids.staff2, { notify_assigned: false })).error, /Only an administrator/);
  assert.ok((await A.saveNotificationPreferences(null, { notify_assigned: false })).success);
  const pref = (await db.query("SELECT notify_assigned FROM public.staff_notification_preferences WHERE user_id = $1", [ids.staff])).rows[0];
  assert.equal(pref.notify_assigned, false);
});

test("activity actions never change an opportunity's stage, value, outcome or next action unless asked", async () => {
  const { db, ids, org } = await setup();
  // A Phase 3 opportunity on this organisation, created through the database functions.
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ids.staff}', false);`);
  const lead = (await db.query("SELECT public.save_sales_lead(NULL, $1::jsonb, true) id", [JSON.stringify({
    title: "Lodge film", source: "referral", organization_id: org, owner_id: ids.staff, needs: "A short film for the lodge reopening.",
    next_action: "Call", next_action_on: "2027-01-10", businesses: [{ business: "capture_films", is_primary: true }] })])).rows[0].id;
  await db.query("SELECT public.set_sales_lead_fit($1, $2::jsonb)", [lead, JSON.stringify({ fit_need: "strong", fit_service: "strong" })]);
  await db.query("SELECT public.set_sales_lead_status($1, 'qualified', NULL, NULL)", [lead]);
  const opp = (await db.query("SELECT public.create_opportunities_from_lead($1, $2::jsonb) r", [lead,
    JSON.stringify([{ business: "capture_films", title: "Lodge film", owner_id: ids.staff, next_action: "Call", next_action_on: "2027-01-10" }])])).rows[0].r[0].id;
  await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`);
  const snap = async () => (await db.query("SELECT stage, value_status, outcome, next_action, next_action_on::text d FROM public.opportunities WHERE id = $1", [opp])).rows[0];
  const before = await snap();
  const id = await planned(org, { opportunities: [opp] });
  await A.completeActivity(id, { outcome: "Positive", next: { subject: "Send the film outline", due_on: "2027-06-04" } });
  assert.deepEqual(await snap(), before);
  // Explicitly asked: the opportunity's next action becomes the follow-up.
  const asked = await A.createActivity({ status: "planned", kind: "task", subject: "Send the revised quote", organization_id: org,
    due_on: "2027-06-12", opportunities: [opp], next_action_for: `opportunity:${opp}` });
  assert.ok(asked.success, asked.error);
  const after = await snap();
  assert.deepEqual([after.stage, after.value_status, after.outcome], [before.stage, before.value_status, before.outcome]);
  assert.deepEqual([after.next_action, after.d], ["Send the revised quote", "2027-06-12"]);
});
