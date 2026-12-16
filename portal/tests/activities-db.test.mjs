// Client Acquisition Phase 4 (migrations 060-062) against the real migrations in PGlite:
// logged activities and planned follow-ups, typed links and organisation consistency,
// the lifecycle (reschedule, complete with next, cancel, reopen, archive), every
// ownership and hand-over rule, append-only history and audit, in-app notices with
// preferences and de-duplication, timelines without duplicates (merged organisations
// included), summaries for the lists, Kampala dates, independence from the pipeline,
// the explicit next-action option, finance/client refusal and the down migrations.
// Fictional data only.
//
// PGlite has one connection, so nothing here runs truly concurrently; row locks are
// exercised only sequentially (see CLIENT-ACQUISITION-PHASE-4.md, known limitations).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createDb, asUser, rejects, seed } from "./helpers/db.mjs";

const FIN = "00000000-0000-0000-0000-0000000000f1";
const STAFF2 = "00000000-0000-0000-0000-0000000000b2";

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test'), ('${STAFF2}', 'staff2@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
    UPDATE public.profiles SET role = 'staff' WHERE id = '${STAFF2}';
  `);
  return { db, ids: { ...ids, finance: FIN, staff2: STAFF2 } };
}

const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
/** Like the shared asService, but restores the caller's role and identity afterwards so it can
 *  be used inside an asUser block to inspect rows the user cannot see. */
async function asService(db, fn) {
  const prev = (await db.query("SELECT current_user AS u, coalesce(current_setting('request.jwt.claim.sub', true), '') AS s")).rows[0];
  await db.exec("SET ROLE service_role; SELECT set_config('request.jwt.claim.sub', '', false);");
  try { return await fn(); } finally {
    await db.exec(prev.u === "authenticated" ? "SET ROLE authenticated;" : "RESET ROLE;");
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [prev.s]);
  }
}
const rows = async (db, sql, params = []) => (await db.query(sql, params)).rows;
const code = async (promise, label) => (await rejects(promise, label)).code;
const message = async (promise, label) => (await rejects(promise, label)).message;

const kampalaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Kampala" });
const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const FUTURE = "2027-06-01";

const saveOrg = (db, name) => db.query("SELECT public.save_organization(NULL, $1::jsonb, true) AS id", [JSON.stringify({ name })]).then((r) => r.rows[0].id);
const saveContact = (db, org, p) => db.query("SELECT public.save_organization_contact(NULL, $1, $2::jsonb) AS id", [org, JSON.stringify(p)]).then((r) => r.rows[0].id);
const saveLead = (db, p) => db.query("SELECT public.save_sales_lead(NULL, $1::jsonb, true) AS id", [JSON.stringify(p)]).then((r) => r.rows[0].id);
const save = (db, id, p) => db.query("SELECT public.save_activity($1, $2::jsonb) AS id", [id, JSON.stringify(p)]).then((r) => r.rows[0].id);
const create = (db, p) => save(db, null, p);
const plan = (db, org, extra = {}) => create(db, { status: "planned", kind: "call", subject: "Call the general manager", organization_id: org, due_on: FUTURE, ...extra });
const logged = (db, org, extra = {}) => create(db, { status: "completed", kind: "note", subject: "Met at the tourism expo", organization_id: org, ...extra });
const links = (db, id, p) => db.query("SELECT public.set_activity_links($1, $2::jsonb)", [id, JSON.stringify(p)]);
const assign = (db, id, owner, note = null) => db.query("SELECT public.assign_activity($1, $2, $3)", [id, owner, note]);
const reschedule = (db, id, on, time = null, note = null) => db.query("SELECT public.reschedule_activity($1, $2::date, $3, $4)", [id, on, time, note]);
const complete = (db, id, p = {}) => db.query("SELECT public.complete_activity($1, $2::jsonb) AS next", [id, JSON.stringify(p)]).then((r) => r.rows[0].next);
const cancel = (db, id, reason) => db.query("SELECT public.cancel_activity($1, $2)", [id, reason]);
const reopen = (db, id, on, reason, time = null) => db.query("SELECT public.reopen_activity($1, $2::date, $3, $4)", [id, on, time, reason]);
const archive = (db, id, reason) => db.query("SELECT public.archive_activity($1, $2)", [id, reason]);
const idsFor = (db, kind, id) => db.query("SELECT public.activity_ids_for($1, $2) AS ids", [kind, id]).then((r) => r.rows[0].ids);
const act = (db, id) => asService(db, () => one(db, "SELECT * FROM public.activities WHERE id = $1", [id]));
const history = (db, id) => asService(db, () => rows(db, "SELECT * FROM public.activity_history WHERE activity_id = $1 ORDER BY created_at, id", [id]));
const audit = (db, action) => asService(db, () => rows(db, "SELECT * FROM public.audit_logs WHERE action = $1 ORDER BY created_at", [action]));
const notices = (db, user) => asService(db, () => rows(db, "SELECT * FROM public.activity_notices WHERE recipient_id = $1 ORDER BY created_at", [user]));

/** A qualified lead (organisation, contact) converted into one Capture Films opportunity. */
async function pipeline(db, ids, name = "Kigezi Lodge") {
  const org = await saveOrg(db, `${name} ${Math.random().toString(36).slice(2, 6)}`);
  const contact = await saveContact(db, org, { full_name: "Amina Test", email: `amina.${Math.random().toString(36).slice(2, 6)}@lodge.example` });
  const lead = await saveLead(db, {
    title: "Lodge reopening", source: "referral", organization_id: org, owner_id: ids.staff, contact_id: contact,
    needs: "A reopening film, photographs and a printed brochure for the lodge.",
    next_action: "Call the manager", next_action_on: "2027-01-10",
    businesses: [{ business: "capture_films", services: "Film", is_primary: true }, { business: "creative_hub", services: "Print", is_primary: false }],
  });
  await db.query("SELECT public.set_sales_lead_fit($1, $2::jsonb)", [lead, JSON.stringify({ fit_need: "strong", fit_service: "strong" })]);
  await db.query("SELECT public.set_sales_lead_status($1, 'qualified', NULL, NULL)", [lead]);
  const r = await one(db, "SELECT public.create_opportunities_from_lead($1, $2::jsonb) AS r", [lead,
    JSON.stringify([{ business: "capture_films", title: "Reopening film", owner_id: ids.staff, next_action: "Call", next_action_on: "2027-01-10" },
      { business: "creative_hub", title: "Reopening print" }])]);
  return { org, contact, lead, opp: r.r[0].id, opp2: r.r[1].id };
}

// ── schema and access ───────────────────────────────────────────────────────────────────────
test("060-062: RLS on with one staff-only read policy, no direct writes, no anon, helpers private", async () => {
  const { db } = await setup();
  for (const t of ["activities", "activity_links", "activity_history", "activity_notices", "staff_notification_preferences"]) {
    const r = await one(db, `SELECT c.relrowsecurity rls,
      (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = $1) policies,
      has_table_privilege('authenticated', 'public.' || $1, 'SELECT') sel,
      has_table_privilege('authenticated', 'public.' || $1, 'INSERT') ins,
      has_table_privilege('authenticated', 'public.' || $1, 'UPDATE') upd,
      has_table_privilege('authenticated', 'public.' || $1, 'DELETE') del,
      has_table_privilege('anon', 'public.' || $1, 'SELECT') anon
      FROM pg_class c WHERE c.relname = $1`, [t]);
    assert.deepEqual(r, { rls: true, policies: 1, sel: true, ins: false, upd: false, del: false, anon: false }, t);
  }
  const callable = ["save_activity", "set_activity_links", "assign_activity", "reschedule_activity", "complete_activity",
    "cancel_activity", "reopen_activity", "archive_activity", "mark_activity_notices_read", "save_notification_preferences",
    "activity_ids_for", "activity_summaries"];
  const fns = await rows(db, `SELECT p.proname, p.prosecdef, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth,
    has_function_privilege('anon', p.oid, 'EXECUTE') anon, array_to_string(p.proconfig, ',') cfg
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND (p.proname LIKE '%activit%' OR p.proname IN ('kampala_date', 'save_notification_preferences'))
      -- Phase 7's read-only report_activity (071, SECURITY INVOKER) is checked in reports-db.test.mjs.
      AND p.proname NOT LIKE 'report\\_%'`);
  for (const f of fns) {
    assert.equal(f.anon, false, `${f.proname} anon`);
    assert.equal(f.auth, callable.includes(f.proname), `${f.proname} authenticated EXECUTE`);
    if (callable.includes(f.proname)) {
      assert.equal(f.prosecdef, true, `${f.proname} SECURITY DEFINER`);
      assert.match(f.cfg, /search_path=public/, `${f.proname} search_path`);
    }
  }
  assert.equal(fns.filter((f) => callable.includes(f.proname)).length, callable.length);
});

test("finance and clients read nothing and are refused every activity function (42501)", async () => {
  const { db, ids } = await setup();
  let a;
  await asUser(db, ids.staff, async () => { const org = await saveOrg(db, "Access Lodge"); a = await plan(db, org); });
  for (const who of [ids.finance, ids.c1]) {
    await asUser(db, who, async () => {
      for (const t of ["activities", "activity_links", "activity_history", "activity_notices", "staff_notification_preferences"]) {
        assert.equal((await one(db, `SELECT count(*)::int n FROM public.${t}`)).n, 0, t);
      }
      const calls = [
        ["SELECT public.save_activity(NULL, '{}'::jsonb)"], ["SELECT public.save_activity($1, '{\"subject\":\"x y z\"}'::jsonb)", [a]],
        ["SELECT public.set_activity_links($1, '{}'::jsonb)", [a]], ["SELECT public.assign_activity($1, $2, NULL)", [a, who]],
        ["SELECT public.reschedule_activity($1, '2027-07-01', NULL, NULL)", [a]], ["SELECT public.complete_activity($1, '{}'::jsonb)", [a]],
        ["SELECT public.cancel_activity($1, 'Not needed')", [a]], ["SELECT public.reopen_activity($1, '2027-07-01', NULL, 'A long enough reason')", [a]],
        ["SELECT public.archive_activity($1, 'Mistake')", [a]], ["SELECT public.mark_activity_notices_read(NULL)"],
        ["SELECT public.save_notification_preferences(NULL, '{}'::jsonb)"], ["SELECT public.activity_ids_for('organization', $1)", [a]],
        ["SELECT * FROM public.activity_summaries('opportunity', ARRAY[$1]::uuid[])", [a]],
      ];
      for (const [sql, params] of calls) assert.equal(await code(db.query(sql, params ?? []), sql), "42501", sql);
      // Direct writes are not granted at all.
      assert.equal(await code(db.query("UPDATE public.activities SET subject = 'tamper' WHERE id = $1", [a])), "42501");
      assert.equal(await code(db.query("INSERT INTO public.activity_notices (recipient_id, activity_id, event, dedupe_key) VALUES ($1, $2, 'assigned', 'x')", [who, a])), "42501");
    });
  }
  assert.equal((await act(db, a)).subject, "Call the general manager");
});

// ── creating ────────────────────────────────────────────────────────────────────────────────────
test("logged activities of every kind and planned follow-ups; references, owners and Kampala due moments", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, "Kinds Lodge");
    for (const kind of ["call", "meeting", "email", "note", "task", "other"]) {
      const id = await logged(db, org, { kind, outcome: kind === "call" || kind === "meeting" ? "Agreed next steps" : null,
        direction: kind === "call" || kind === "email" ? "outbound" : null });
      const a = await act(db, id);
      assert.equal(a.status, "completed");
      assert.ok(a.occurred_at && a.completed_at);
      assert.equal(a.completed_by, ids.staff);
      assert.match(a.reference, /^ACT-\d{4}-\d{4}$/);
    }
    const p = await plan(db, org, { due_time: "09:30", priority: "high" });
    const a = await act(db, p);
    assert.equal(a.status, "planned");
    assert.equal(a.owner_id, ids.staff, "the creator owns it by default");
    assert.equal(a.created_by, ids.staff);
    assert.equal(a.due_at.toISOString(), "2027-06-01T06:30:00.000Z", "09:30 in Kampala is 06:30 UTC");
    const d = await act(db, await plan(db, org));
    assert.equal(d.due_at.toISOString(), "2027-06-01T20:59:59.000Z", "no time: overdue after 23:59:59 Kampala");
  });
});

test("creation rules: notes are records, due dates, no future occurrence, outcomes, direction, subject", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, "Rules Lodge");
    assert.match(await message(plan(db, org, { kind: "note" })), /A note records something/);
    assert.match(await message(plan(db, org, { due_on: null })), /Choose when the follow-up is due/);
    assert.match(await message(plan(db, org, { due_on: addDays(kampalaToday(), -1) })), /cannot be due in the past/);
    await plan(db, org, { due_on: kampalaToday() }); // today (Kampala) is fine
    assert.match(await message(logged(db, org, { occurred_at: "2030-01-01T10:00:00Z" })), /cannot be in the future/);
    assert.equal(await code(logged(db, org, { kind: "call" })), "23514", "a completed call needs its outcome");
    assert.equal(await code(logged(db, org, { kind: "meeting", outcome: "" })), "23514");
    assert.equal(await code(logged(db, org, { kind: "task", direction: "inbound" })), "23514", "direction only for calls and emails");
    assert.match(await message(plan(db, org, { subject: "Hi" })), /in a few words/);
    assert.match(await message(plan(db, org, { kind: "visit" })), /kind of activity/);
    assert.match(await message(create(db, { status: "cancelled", kind: "call", subject: "Odd one", organization_id: org })), /Record what happened/);
    assert.match(await message(plan(db, org, { owner_id: ids.c1 })), /active Synergy team member/);
  });
});

test("A3: an organisation is required unless the activity is about a lead that has none yet", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    assert.match(await message(create(db, { status: "completed", kind: "note", subject: "Floating note" })),
      /Choose the organisation, or the lead/);
    const lead = await saveLead(db, { title: "Walk-in enquiry", source: "walk_in" });
    const id = await create(db, { status: "completed", kind: "note", subject: "Spoke at reception", leads: [lead] });
    assert.equal((await act(db, id)).organization_id, null);
    // Contacts and opportunities always belong to an organisation, so they cannot be linked without one.
    const org = await saveOrg(db, "Other Lodge");
    const contact = await saveContact(db, org, { full_name: "Other Person" });
    assert.match(await message(links(db, id, { leads: [lead], contacts: [contact] })), /must belong to the activity's organisation/);
    // Setting the organisation later is allowed while the links fit it.
    await db.query("SELECT public.save_sales_lead($1, $2::jsonb, false)", [lead, JSON.stringify({ title: "Walk-in enquiry", source: "walk_in", organization_id: org })]);
    // (save_sales_lead does not change the organisation on update; the lead keeps none, so the activity keeps none)
    assert.equal((await act(db, id)).organization_id, null);
  });
});

test("the organisation follows from a linked opportunity, lead or contact, and the business from a single opportunity", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const p = await pipeline(db, ids);
    const a = await act(db, await create(db, { status: "completed", kind: "call", subject: "Discovery call", outcome: "Needs agreed", opportunities: [p.opp] }));
    assert.equal(a.organization_id, p.org);
    assert.equal(a.business, "capture_films");
    const b = await act(db, await create(db, { status: "completed", kind: "email", subject: "Sent brochure", contacts: [p.contact] }));
    assert.equal(b.organization_id, p.org);
    assert.equal(b.business, null);
  });
});

// ── links ───────────────────────────────────────────────────────────────────────────────────────
test("links: same organisation only, archived targets refused, replaced by marking removed (never deleted), recorded", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const p = await pipeline(db, ids);
    const other = await saveOrg(db, "Elsewhere Ltd");
    const stranger = await saveContact(db, other, { full_name: "Stranger" });
    assert.match(await message(plan(db, p.org, { contacts: [stranger] })), /must belong to the activity's organisation/);
    const second = await saveContact(db, p.org, { full_name: "Second Contact" });
    await db.query("SELECT public.archive_organization_contact($1, true)", [second]);
    assert.match(await message(plan(db, p.org, { contacts: [second] })), /archived contact or lead/);

    const id = await plan(db, p.org, { contacts: [p.contact], leads: [p.lead], opportunities: [p.opp, p.opp2] });
    await links(db, id, { contacts: [p.contact], opportunities: [p.opp] });
    const all = await asService(db, () => rows(db, "SELECT * FROM public.activity_links WHERE activity_id = $1 ORDER BY created_at", [id]));
    assert.equal(all.length, 4, "removed links are kept");
    assert.equal(all.filter((l) => l.removed_at).length, 2);
    const ev = (await history(db, id)).map((h) => h.event);
    assert.equal(ev.filter((e) => e === "link_added").length, 4);
    assert.equal(ev.filter((e) => e === "link_removed").length, 2);
    // Re-adding creates a fresh active link.
    await links(db, id, { contacts: [p.contact], opportunities: [p.opp, p.opp2] });
    assert.equal((await asService(db, () => one(db, "SELECT count(*)::int n FROM public.activity_links WHERE activity_id = $1 AND removed_at IS NULL", [id]))).n, 3);
    assert.equal((await audit(db, "activity.links_changed")).length, 2);
    assert.match(await message(links(db, id, { contacts: Array.from({ length: 21 }, () => crypto.randomUUID()) })), /at most 20/);
  });
});

// ── lifecycle ─────────────────────────────────────────────────────────────────────────────────────
test("reschedule: new due date and time, count, history from/to, never into the past, only while planned", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, "Reschedule Lodge");
    const id = await plan(db, org, { due_time: "10:00" });
    await reschedule(db, id, "2027-06-03", "14:15", "They asked for Thursday");
    const a = await act(db, id);
    assert.equal(a.reschedule_count, 1);
    assert.equal(a.due_at.toISOString(), "2027-06-03T11:15:00.000Z");
    const h = (await history(db, id)).find((x) => x.event === "rescheduled");
    assert.equal(h.from_due_at.toISOString(), "2027-06-01T07:00:00.000Z");
    assert.equal(h.to_due_at.toISOString(), "2027-06-03T11:15:00.000Z");
    assert.equal(h.reason, "They asked for Thursday");
    await reschedule(db, id, "2027-06-03", "14:15"); // no change: nothing recorded
    assert.equal((await act(db, id)).reschedule_count, 1);
    assert.match(await message(reschedule(db, id, addDays(kampalaToday(), -2))), /cannot be due in the past/);
    assert.match(await message(reschedule(db, id, "2027-06-03", "25:00")), /HH:MM/);
    await complete(db, id, { outcome: "Done" });
    assert.match(await message(reschedule(db, id, "2027-07-01")), /reopen it first/);
    assert.equal((await audit(db, "activity.rescheduled")).length, 1);
  });
});

test("complete: outcome required for calls and meetings, never in the future, next follow-up created atomically with the same links", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const p = await pipeline(db, ids);
    const id = await plan(db, p.org, { kind: "meeting", contacts: [p.contact], opportunities: [p.opp] });
    assert.match(await message(complete(db, id, {})), /Record the outcome/);
    assert.match(await message(complete(db, id, { outcome: "Fine", occurred_at: "2031-01-01T08:00:00Z" })), /future/);
    // A bad next follow-up rolls the completion back too.
    assert.match(await message(complete(db, id, { outcome: "Agreed scope", next: { subject: "Send", due_on: "2020-01-01" } })), /past/);
    assert.equal((await act(db, id)).status, "planned");
    const next = await complete(db, id, { outcome: "Agreed scope", next: { subject: "Send the proposal outline", kind: "task", due_on: "2027-06-08" } });
    const done = await act(db, id);
    assert.equal(done.status, "completed");
    assert.equal(done.outcome, "Agreed scope");
    const n = await act(db, next);
    assert.equal(n.follows_activity_id, id);
    assert.equal(n.status, "planned");
    assert.equal(n.organization_id, p.org);
    assert.equal(n.business, "capture_films");
    const nl = await asService(db, () => rows(db, "SELECT contact_id, opportunity_id FROM public.activity_links WHERE activity_id = $1 AND removed_at IS NULL", [next]));
    assert.equal(nl.length, 2);
    assert.match(await message(complete(db, id, { outcome: "again" })), /reopen it first/);
    const h = (await history(db, id)).find((x) => x.event === "completed");
    assert.equal(h.changes.outcome, "Agreed scope");
  });
});

test("cancel needs a reason and stays visible; completed and cancelled never turn into each other", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, "Cancel Lodge");
    const id = await plan(db, org);
    assert.match(await message(cancel(db, id, "no")), /at least 5/);
    await cancel(db, id, "The prospect cancelled the visit");
    const a = await act(db, id);
    assert.equal(a.status, "cancelled");
    assert.equal(a.cancel_reason, "The prospect cancelled the visit");
    assert.match(await message(complete(db, id, { outcome: "x" })), /reopen it first/);
    assert.equal((await history(db, id)).at(-1).reason, "The prospect cancelled the visit");
  });
  // Even with direct table access (service role), the status rules hold.
  const { id } = await asService(db, () => one(db, "SELECT id FROM public.activities LIMIT 1"));
  assert.match(await message(asService(db, () => db.query("UPDATE public.activities SET status = 'planned', cancelled_at = NULL, cancel_reason = NULL, cancelled_by = NULL WHERE id = $1", [id]))), /can only be reopened/);
  assert.match(await message(asService(db, () => db.query("UPDATE public.activities SET status = 'completed', occurred_at = now(), completed_at = now(), cancelled_at = NULL, cancel_reason = NULL WHERE id = $1", [id]))), /cannot be completed/);
});

test("A7 reopen: owner or admin, reason of 10+ characters, new due date; earlier outcome kept in history; notes never", async () => {
  const { db, ids } = await setup();
  let id, note, other;
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, "Reopen Lodge");
    id = await plan(db, org);
    await complete(db, id, { outcome: "Left a message" });
    note = await logged(db, org);
    assert.match(await message(reopen(db, id, "2027-06-10", "too short")), /at least 10/);
    assert.match(await message(reopen(db, note, "2027-06-10", "A long enough reason")), /note cannot be reopened/);
    await reopen(db, id, "2027-06-10", "They did not call back after all");
    const a = await act(db, id);
    assert.equal(a.status, "planned");
    assert.equal(a.completed_at, null);
    const h = (await history(db, id)).find((x) => x.event === "reopened");
    assert.equal(h.reason, "They did not call back after all");
    assert.equal(h.changes.outcome, "Left a message");
    assert.match(await message(reopen(db, id, "2027-06-10", "Already planned again")), /already planned/);
    other = await plan(db, org, { owner_id: ids.staff2 });
  });
  await asUser(db, ids.staff2, async () => { await complete(db, other, { outcome: "Done by owner" }); });
  await asUser(db, ids.staff, async () => {
    assert.equal(await code(reopen(db, other, "2027-06-10", "Not mine to reopen")), "42501");
  });
  await asUser(db, ids.admin, () => reopen(db, other, "2027-06-11", "Admin reopened for review"));
  assert.equal((await act(db, other)).status, "planned");
  assert.equal((await audit(db, "activity.reopened")).length, 2);
});

// ── permissions (A6) ──────────────────────────────────────────────────────────────────────────────
test("A6: staff edit what they created or own; complete and reschedule only what they own; cancel what they own or created", async () => {
  const { db, ids } = await setup();
  let mine, delegated, theirs;
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, "Permissions Lodge");
    mine = await plan(db, org);
    delegated = await plan(db, org, { owner_id: ids.staff2, subject: "Delegated visit" }); // created by staff, owned by staff2
  });
  await asUser(db, ids.staff2, async () => {
    const { id: org } = await one(db, "SELECT organization_id id FROM public.activities WHERE id = $1", [mine]);
    theirs = await plan(db, org, { subject: "Staff two's own call" });
    assert.equal(await code(save(db, mine, { subject: "Edited by someone else" })), "42501");
    assert.equal(await code(complete(db, mine, { outcome: "x" })), "42501");
    assert.equal(await code(reschedule(db, mine, "2027-07-01")), "42501");
    assert.equal(await code(cancel(db, mine, "Not their call")), "42501");
    assert.equal(await code(links(db, mine, {})), "42501");
  });
  await asUser(db, ids.staff, async () => {
    // Creator, not owner: may edit details and cancel, but not complete or reschedule.
    await save(db, delegated, { details: "Bring the showreel" });
    assert.equal(await code(complete(db, delegated, { outcome: "x" })), "42501");
    assert.equal(await code(reschedule(db, delegated, "2027-07-01")), "42501");
    assert.equal(await code(save(db, theirs, { subject: "Not mine" })), "42501");
    await cancel(db, delegated, "No longer needed, said the GM");
    // Owner: everything on their own.
    await save(db, mine, { subject: "Call the GM about dates", priority: "urgent" });
    await reschedule(db, mine, "2027-06-02");
    assert.match(await message(save(db, mine, { due_on: "2027-07-01" })), /Use complete, reschedule/);
    assert.match(await message(save(db, mine, { outcome: "x" })), /belong to a completed activity/);
  });
  // Admin may act on anyone's.
  await asUser(db, ids.admin, async () => {
    await save(db, theirs, { details: "Admin note" });
    await reschedule(db, theirs, "2027-06-04");
    await complete(db, theirs, { outcome: "Admin recorded it" });
  });
  assert.equal((await act(db, theirs)).completed_by, ids.admin);
});

test("A6 ownership: staff hand over their own, cannot take another's; admin reassigns; only planned activities move", async () => {
  const { db, ids } = await setup();
  let mine, theirs;
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, "Handover Lodge");
    mine = await plan(db, org);
    theirs = await plan(db, org, { owner_id: ids.staff2 });
    assert.equal(await code(assign(db, theirs, ids.staff)), "42501", "cannot take");
    assert.match(await message(assign(db, mine, ids.c1)), /active Synergy team member/);
    assert.match(await message(assign(db, mine, null)), /Choose who will own it/);
    await assign(db, mine, ids.staff2, "Covering while I am away");
    assert.equal(await code(assign(db, mine, ids.staff)), "42501", "after handing over it is no longer theirs");
  });
  await asUser(db, ids.admin, async () => { await assign(db, mine, ids.staff); });
  assert.equal((await act(db, mine)).owner_id, ids.staff);
  const ev = (await history(db, mine)).filter((h) => h.event === "assigned");
  assert.equal(ev.length, 2);
  assert.equal(ev[0].reason, "Covering while I am away");
  const au = await audit(db, "activity.assigned");
  assert.deepEqual(au.map((a) => a.details.handover), [true, false]);
  await asUser(db, ids.staff, async () => {
    await complete(db, mine, { outcome: "Done" });
    assert.match(await message(assign(db, mine, ids.staff2)), /reopen it first/);
  });
});

test("A4 archive: admin only, reason required, never deleted; archived records cannot change", async () => {
  const { db, ids } = await setup();
  let id;
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, "Archive Lodge");
    id = await logged(db, org, { subject: "Logged against the wrong lodge", contacts: [await saveContact(db, org, { full_name: "Archive Person" })] });
    assert.equal(await code(archive(db, id, "Wrong lodge")), "42501");
  });
  await asUser(db, ids.admin, async () => {
    assert.match(await message(archive(db, id, "no")), /at least 5/);
    await archive(db, id, "Logged against the wrong lodge");
    assert.match(await message(archive(db, id, "Again please")), /archived and cannot be changed/);
    assert.match(await message(save(db, id, { subject: "Changed" })), /archived/);
  });
  const a = await act(db, id);
  assert.ok(a.archived_at);
  assert.equal(a.archive_reason, "Logged against the wrong lodge");
  assert.equal((await history(db, id)).at(-1).event, "archived");
  // Nobody can delete: not even with direct table access.
  for (const sql of ["DELETE FROM public.activities", "DELETE FROM public.activity_links", "DELETE FROM public.activity_history",
    "TRUNCATE public.activities CASCADE", "TRUNCATE public.activity_history", "UPDATE public.activity_history SET reason = 'x'"]) {
    await rejects(asService(db, () => db.query(sql)), sql);
  }
  assert.equal((await asService(db, () => one(db, "SELECT count(*)::int n FROM public.activities"))).n, 1);
});

test("immutable: reference, kind, creator and follow-up chain; the organisation once set; links only marked removed once", async () => {
  const { db, ids } = await setup();
  let id, org;
  await asUser(db, ids.staff, async () => { org = await saveOrg(db, "Immutable Lodge"); id = await plan(db, org); });
  for (const set of ["reference = 'ACT-2020-9999'", "kind = 'task'", `created_by = '${ids.admin}'`]) {
    assert.match(await message(asService(db, () => db.query(`UPDATE public.activities SET ${set} WHERE id = $1`, [id]))), /cannot change/, set);
  }
  const other = await asUser(db, ids.staff, () => saveOrg(db, "Different Lodge"));
  assert.match(await message(asService(db, () => db.query("UPDATE public.activities SET organization_id = $2 WHERE id = $1", [id, other]))), /cannot change once set/);
  await asUser(db, ids.staff, async () => {
    const c = await saveContact(db, org, { full_name: "Linked Person" });
    await links(db, id, { contacts: [c] });
    await links(db, id, {});
  });
  assert.match(await message(asService(db, () => db.query("UPDATE public.activity_links SET removed_at = now() WHERE activity_id = $1", [id]))), /only be marked removed, once/);
});

// ── history and audit ──────────────────────────────────────────────────────────────────────────────
test("history records edits with old and new values; every action is audited with the actor's role", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const id = await plan(db, await saveOrg(db, "Audit Lodge"));
    await save(db, id, { subject: "Call the GM about the reopening", priority: "high" });
    const h = (await history(db, id)).find((x) => x.event === "updated");
    assert.deepEqual(h.changes.subject, { from: "Call the general manager", to: "Call the GM about the reopening" });
    assert.deepEqual(h.changes.priority, { from: "normal", to: "high" });
    await cancel(db, id, "Changed our approach");
  });
  for (const action of ["activity.created", "activity.updated", "activity.cancelled"]) {
    const a = await audit(db, action);
    assert.equal(a.length, 1, action);
    assert.equal(a[0].actor_id, ids.staff);
    assert.equal(a[0].actor_role, "staff");
  }
});

// ── notices (A11) ──────────────────────────────────────────────────────────────────────────────────
test("A11 notices: only when someone else acts, one per change, respecting preferences; recipients read only their own", async () => {
  const { db, ids } = await setup();
  let a, b;
  await asUser(db, ids.admin, async () => {
    const org = await saveOrg(db, "Notice Lodge");
    a = await plan(db, org, { owner_id: ids.staff });              // assigned on creation by admin
    b = await plan(db, org);                                      // admin's own
    await assign(db, b, ids.staff);                               // assigned to staff
    await reschedule(db, a, "2027-06-05");                        // admin reschedules staff's
  });
  await asUser(db, ids.staff, async () => {
    await complete(db, b, { outcome: "Done" });                   // staff completes own: no notice to staff
    await reschedule(db, a, "2027-06-06");                        // own: no notice
    const mine = await rows(db, "SELECT event FROM public.activity_notices ORDER BY created_at");
    assert.deepEqual(mine.map((n) => n.event), ["assigned", "assigned", "rescheduled"]);
  });
  // b was created by admin and completed by its owner (staff): the creator is told.
  assert.deepEqual((await notices(db, ids.admin)).map((n) => n.event), ["completed"]);
  await asUser(db, ids.admin, async () => {
    assert.equal((await one(db, "SELECT count(*)::int n FROM public.activity_notices")).n, 1, "admins see only their own");
  });
  // Preferences: staff switches off rescheduled notices.
  await asUser(db, ids.staff, () => db.query("SELECT public.save_notification_preferences(NULL, $1::jsonb)", [JSON.stringify({ notify_rescheduled: false })]));
  await asUser(db, ids.admin, () => reschedule(db, a, "2027-06-09"));
  assert.equal((await notices(db, ids.staff)).filter((n) => n.event === "rescheduled").length, 1);
  // Staff cannot change someone else's preferences; admin can.
  await asUser(db, ids.staff, async () => {
    assert.equal(await code(db.query("SELECT public.save_notification_preferences($1, '{}'::jsonb)", [ids.staff2])), "42501");
  });
  await asUser(db, ids.admin, () => db.query("SELECT public.save_notification_preferences($1, $2::jsonb)", [ids.staff2, JSON.stringify({ notify_assigned: false })]));
  assert.equal((await audit(db, "activity.notice_preferences_changed")).length, 2);
  // Mark read: own only.
  await asUser(db, ids.staff, async () => {
    const n = await one(db, "SELECT public.mark_activity_notices_read(NULL) n");
    assert.equal(n.n, 3);
    assert.equal((await one(db, "SELECT public.mark_activity_notices_read(NULL) n")).n, 0);
  });
  assert.equal((await notices(db, ids.admin))[0].read_at, null, "someone else's notice untouched");
  // A notice can only be marked read; never changed or deleted.
  await rejects(asService(db, () => db.query("UPDATE public.activity_notices SET event = 'cancelled'")));
  await rejects(asService(db, () => db.query("DELETE FROM public.activity_notices")));
});

test("A11 de-duplication: the same change cannot produce a second notice; a notice is never to the actor", async () => {
  const { db, ids } = await setup();
  let a;
  await asUser(db, ids.admin, async () => { a = await plan(db, await saveOrg(db, "Dedupe Lodge"), { owner_id: ids.staff }); });
  // Simulate a retried notice write for the same change (the internal helper is not callable
  // by users, so this runs as the database owner with the admin's identity).
  const before = (await notices(db, ids.staff)).length;
  assert.equal(before, 1);
  await db.exec(`SELECT set_config('request.jwt.claim.sub', '${ids.admin}', false);`);
  await db.query("SELECT public.activity_notify($1, $2, 'assigned')", [ids.staff, a]);
  await db.query("SELECT public.activity_notify($1, $2, 'assigned')", [ids.staff, a]);
  await db.query("SELECT public.activity_notify($1, $2, 'assigned')", [ids.admin, a]); // to the actor: never
  await db.exec(`SELECT set_config('request.jwt.claim.sub', '', false);`);
  assert.equal((await notices(db, ids.staff)).length, before);
  assert.equal((await notices(db, ids.admin)).length, 0);
  assert.equal(await code(asService(db, () => db.query("INSERT INTO public.activity_notices (recipient_id, activity_id, event, actor_id, dedupe_key) VALUES ($1, $2, 'assigned', $1, 'self')", [ids.staff, a]))), "23514");
});

// ── timelines and summaries ────────────────────────────────────────────────────────────────────────
test("timelines: one entry per activity however many links; organisation includes contacts, leads, opportunities and merged sources", async () => {
  const { db, ids } = await setup();
  let p, multi, viaContact, onLead, onOpp2, merged, mergedSource;
  await asUser(db, ids.staff, async () => {
    p = await pipeline(db, ids);
    multi = await plan(db, p.org, { contacts: [p.contact], leads: [p.lead], opportunities: [p.opp, p.opp2] });
    viaContact = await create(db, { status: "completed", kind: "email", subject: "Sent the brochure", contacts: [p.contact] });
    onLead = await create(db, { status: "completed", kind: "note", subject: "Lead note", leads: [p.lead] });
    onOpp2 = await create(db, { status: "completed", kind: "note", subject: "Print note", opportunities: [p.opp2] });
  });
  await asUser(db, ids.admin, async () => {
    mergedSource = await saveOrg(db, "Kigezi Lodge Duplicate");
    merged = await logged(db, mergedSource, { subject: "Logged on the duplicate" });
    await db.query("SELECT public.merge_organizations($1, $2, 'Same lodge entered twice')", [mergedSource, p.org]);
  });
  await asUser(db, ids.staff, async () => {
    const org = await idsFor(db, "organization", p.org);
    assert.equal(org.length, new Set(org).size, "no duplicates");
    assert.deepEqual(new Set(org), new Set([multi, viaContact, onLead, onOpp2, merged]));
    assert.deepEqual(new Set(await idsFor(db, "contact", p.contact)), new Set([multi, viaContact]));
    assert.deepEqual(new Set(await idsFor(db, "sales_lead", p.lead)), new Set([multi, onLead, onOpp2]), "the lead includes its opportunities");
    assert.deepEqual(new Set(await idsFor(db, "opportunity", p.opp2)), new Set([multi, onOpp2]));
    assert.deepEqual(await idsFor(db, "opportunity", p.opp), [multi]);
    // A removed link drops the activity from that record's timeline (the link stays on record).
    await links(db, multi, { contacts: [p.contact], leads: [p.lead], opportunities: [p.opp] });
    assert.deepEqual(await idsFor(db, "opportunity", p.opp2), [onOpp2]);
    assert.match(await message(idsFor(db, "project", p.org)), /Unknown record kind/);
  });
  // The merge function itself is unchanged (decision A14): the duplicate's activity keeps its organisation.
  assert.equal((await act(db, merged)).organization_id, mergedSource);
});

test("summaries: next follow-up, open and overdue counts, last interaction; archived excluded", async () => {
  const { db, ids } = await setup();
  let p, later, sooner, past, call;
  await asUser(db, ids.staff, async () => {
    p = await pipeline(db, ids);
    later = await plan(db, p.org, { subject: "Later follow-up", due_on: "2027-08-01", opportunities: [p.opp] });
    sooner = await plan(db, p.org, { subject: "Sooner follow-up", due_on: "2027-07-01", opportunities: [p.opp] });
    past = await plan(db, p.org, { subject: "Will be overdue", due_on: "2027-07-15", opportunities: [p.opp] });
    call = await create(db, { status: "completed", kind: "call", subject: "Discovery call", outcome: "Good", opportunities: [p.opp],
      occurred_at: "2026-11-01T08:00:00Z" });
    await create(db, { status: "completed", kind: "email", subject: "Earlier email", opportunities: [p.opp], occurred_at: "2026-10-01T08:00:00Z" });
  });
  // Time passes: the "Will be overdue" follow-up's date is now behind us.
  await asService(db, () => db.query("UPDATE public.activities SET due_on = '2026-01-05' WHERE id = $1", [past]));
  await asUser(db, ids.admin, () => archive(db, sooner, "Entered twice by mistake"));
  await asUser(db, ids.staff, async () => {
    const s = await one(db, "SELECT * FROM public.activity_summaries('opportunity', ARRAY[$1, $2]::uuid[]) WHERE record_id = $1", [p.opp, p.opp2]);
    assert.equal(s.next_activity_id, past, "the earliest planned, overdue first");
    assert.equal(s.open_count, 2);
    assert.equal(s.overdue_count, 1);
    assert.equal(s.last_activity_id, call);
    assert.equal(s.last_kind, "call");
    const empty = await one(db, "SELECT * FROM public.activity_summaries('opportunity', ARRAY[$1]::uuid[])", [p.opp2]);
    assert.equal(empty.next_activity_id, null);
    assert.equal(empty.open_count, 0);
    const lead = await one(db, "SELECT * FROM public.activity_summaries('sales_lead', ARRAY[$1]::uuid[])", [p.lead]);
    assert.equal(lead.next_activity_id, past, "a lead includes its opportunities' follow-ups");
    assert.equal(lead.open_count, 2);
  });
  assert.ok(later);
});

// ── Kampala time ───────────────────────────────────────────────────────────────────────────────────
test("Kampala dates and due moments are independent of the session time zone", async () => {
  const { db } = await setup();
  for (const tz of ["UTC", "America/New_York", "Asia/Tokyo"]) {
    await db.exec(`SET TIME ZONE '${tz}'`);
    const r = await one(db, `SELECT
      public.kampala_date('2026-12-15 20:59:59+00') a, public.kampala_date('2026-12-15 21:00:00+00') b,
      public.activity_due_at('2026-12-20', NULL) = '2026-12-20 20:59:59+00'::timestamptz c,
      public.activity_due_at('2026-12-20', '00:30') = '2026-12-19 21:30:00+00'::timestamptz d,
      public.activity_due_at(NULL, NULL) e`);
    assert.equal(r.a.toISOString().slice(0, 10), "2026-12-15", tz);
    assert.equal(r.b.toISOString().slice(0, 10), "2026-12-16", `${tz}: 21:00 UTC is midnight in Kampala`);
    assert.deepEqual([r.c, r.d, r.e], [true, true, null], tz);
  }
  await db.exec("RESET TIME ZONE");
});

// ── pipeline independence and the next-action option ─────────────────────────────────────────────
test("completing activities never changes an opportunity or lead; closing an opportunity leaves its follow-ups open", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const p = await pipeline(db, ids);
    const before = await one(db, "SELECT o.stage, o.value_status, o.outcome, o.updated_at, l.status ls, l.updated_at lu FROM public.opportunities o JOIN public.sales_leads l ON l.id = o.sales_lead_id WHERE o.id = $1", [p.opp]);
    const id = await plan(db, p.org, { kind: "meeting", opportunities: [p.opp], leads: [p.lead] });
    await complete(db, id, { outcome: "They are ready to sign", next: { subject: "Collect the signed form", kind: "task", due_on: "2027-06-09" } });
    const after = await one(db, "SELECT o.stage, o.value_status, o.outcome, o.updated_at, l.status ls, l.updated_at lu FROM public.opportunities o JOIN public.sales_leads l ON l.id = o.sales_lead_id WHERE o.id = $1", [p.opp]);
    assert.deepEqual(after, before);
    // Close the opportunity: the open follow-up stays planned.
    await db.query("SELECT public.set_opportunity_stage($1, 'closed', 'withdrawn', NULL, '{}'::jsonb)", [p.opp]);
    const open = await one(db, "SELECT count(*)::int n FROM public.activities a JOIN public.activity_links k ON k.activity_id = a.id WHERE k.opportunity_id = $1 AND a.status = 'planned'", [p.opp]);
    assert.equal(open.n, 1);
    // Activities may still be logged against a closed opportunity.
    await create(db, { status: "completed", kind: "call", subject: "Courtesy call after closing", outcome: "Will revisit next year", opportunities: [p.opp] });
  });
  assert.equal((await audit(db, "opportunity.stage_changed")).length, 0, "no stage change came from an activity");
});

test("A8: the next action is set only when asked, through the record's own function, on a linked lead or opportunity", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const p = await pipeline(db, ids);
    const plainBefore = await one(db, "SELECT next_action, next_action_on::text d FROM public.opportunities WHERE id = $1", [p.opp]);
    await plan(db, p.org, { subject: "Not the next action", opportunities: [p.opp] });
    assert.deepEqual(await one(db, "SELECT next_action, next_action_on::text d FROM public.opportunities WHERE id = $1", [p.opp]), plainBefore, "nothing automatic");

    await plan(db, p.org, { subject: "Send the revised quote", due_on: "2027-06-12", opportunities: [p.opp],
      next_action_for: { opportunity_id: p.opp } });
    assert.deepEqual(await one(db, "SELECT next_action, next_action_on::text d FROM public.opportunities WHERE id = $1", [p.opp]),
      { next_action: "Send the revised quote", d: "2027-06-12" });
    assert.equal((await audit(db, "opportunity.updated")).at(-1).details.changed.includes("next_action"), true);

    const leadBefore = await one(db, "SELECT title, needs, owner_id, contact_id, budget_status, notes FROM public.sales_leads WHERE id = $1", [p.lead]);
    await plan(db, p.org, { subject: "Call about the brochure", due_on: "2027-06-13", leads: [p.lead], next_action_for: { sales_lead_id: p.lead } });
    const lead = await one(db, "SELECT title, needs, owner_id, contact_id, budget_status, notes, next_action, next_action_on::text d FROM public.sales_leads WHERE id = $1", [p.lead]);
    assert.equal(lead.next_action, "Call about the brochure");
    assert.equal(lead.d, "2027-06-13");
    assert.deepEqual({ title: lead.title, needs: lead.needs, owner_id: lead.owner_id, contact_id: lead.contact_id, budget_status: lead.budget_status, notes: lead.notes }, leadBefore,
      "nothing else on the lead changes");

    assert.match(await message(plan(db, p.org, { subject: "Unlinked target", next_action_for: { opportunity_id: p.opp2 } })), /linked to this follow-up/);
    assert.match(await message(logged(db, p.org, { opportunities: [p.opp], next_action_for: { opportunity_id: p.opp } })), /Only a planned follow-up/);
    assert.match(await message(plan(db, p.org, { opportunities: [p.opp], next_action_for: { opportunity_id: p.opp, sales_lead_id: p.lead } })), /Choose one lead or opportunity/);
  });
});

// ── archived records ────────────────────────────────────────────────────────────────────────────────
test("archived organisations, contacts and leads keep their activities; new activities cannot be attached to them", async () => {
  const { db, ids } = await setup();
  let org, a;
  await asUser(db, ids.staff, async () => {
    org = await saveOrg(db, "Closing Lodge");
    a = await plan(db, org);
  });
  await asUser(db, ids.admin, () => db.query("SELECT public.archive_organization($1, true)", [org]));
  await asUser(db, ids.staff, async () => {
    assert.match(await message(plan(db, org)), /archived/);
    await complete(db, a, { outcome: "Final call made" }); // existing work can still be finished
    assert.deepEqual(await idsFor(db, "organization", org), [a]);
  });
});

// ── rollback ──────────────────────────────────────────────────────────────────────────────────────
test("down migrations 062-060: refuse to drop activity data without confirmation; Phase 1-3 records stay", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => { const p = await pipeline(db, ids); await plan(db, p.org, { opportunities: [p.opp] }); });
  const down = (f) => db.exec(readFileSync(new URL(`../supabase/migrations/down/${f}.down.sql`, import.meta.url), "utf8"));
  // Phases 6 and 5 build on these tables and are reversed first (no proposals or tenders exist here).
  for (const f of ["073_prospect_import", "071_reports", "070_proposal_documents", "069_delivery_links", "068_proposal_functions", "067_proposals", "066_tender_activity_links", "065_tender_functions", "064_tender_documents", "063_tenders"]) await down(f);
  await down("062_activity_functions");
  await down("061_activity_notices");
  await assert.rejects(down("060_activities"), /Activities exist/);
  await db.exec("ROLLBACK"); // the failed down left its transaction open
  await db.exec("SET app.confirm_drop_activities = 'yes'");
  await down("060_activities");
  const left = await one(db, `SELECT to_regclass('public.activities') a, to_regclass('public.activity_history') h,
    to_regclass('public.activity_notices') n, to_regprocedure('public.save_activity(uuid,jsonb)') f,
    to_regprocedure('public.kampala_date(timestamptz)') k,
    (SELECT count(*)::int FROM public.opportunities) o, (SELECT count(*)::int FROM public.sales_leads) l,
    (SELECT count(*)::int FROM public.organization_contacts) c,
    (SELECT count(*)::int FROM public.document_counters WHERE kind = 'activity') dc`);
  assert.deepEqual(left, { a: null, h: null, n: null, f: null, k: null, o: 2, l: 1, c: 1, dc: 0 });
  // Phase 3 still works.
  await asUser(db, ids.staff, async () => {
    const { id } = await one(db, "SELECT id FROM public.opportunities WHERE business = 'creative_hub'");
    await db.query("SELECT public.assign_opportunity_owner($1, $2, NULL)", [id, ids.staff]);
  });
});
