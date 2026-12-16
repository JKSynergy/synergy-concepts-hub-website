// Client Acquisition Phase 3 (migrations 057-059) against the real migrations in PGlite:
// conversion from qualified leads (one opportunity per business, all or nothing, no
// duplicates), the fixed stages, the transition matrix and its admin switches, every
// stage's entry criteria, won/lost/closed, admin-only reopening, ownership and claims,
// collaborators, UGX/USD values, append-only history, the lead safeguards, role access
// (finance and clients refused with 42501) and the down migrations. Fictional data only.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createDb, asService, asUser, rejects, seed } from "./helpers/db.mjs";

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
const rows = async (db, sql, params = []) => (await db.query(sql, params)).rows;
const code = async (promise, label) => (await rejects(promise, label)).code;
const message = async (promise, label) => (await rejects(promise, label)).message;
const detail = async (promise, label) => (await rejects(promise, label)).detail;

const saveOrg = (db, p) => db.query("SELECT public.save_organization(NULL, $1::jsonb, true) AS id", [JSON.stringify(p)]).then((r) => r.rows[0].id);
const saveContact = (db, org, p) =>
  db.query("SELECT public.save_organization_contact(NULL, $1, $2::jsonb) AS id", [org, JSON.stringify(p)]).then((r) => r.rows[0].id);
const saveLead = (db, p, id = null) =>
  db.query("SELECT public.save_sales_lead($1, $2::jsonb, true) AS id", [id, JSON.stringify(p)]).then((r) => r.rows[0].id);
const setLeadStatus = (db, id, status, reason = null, note = null) =>
  db.query("SELECT public.set_sales_lead_status($1, $2, $3, $4)", [id, status, reason, note]);
const setBusinesses = (db, id, list) => db.query("SELECT public.set_sales_lead_businesses($1, $2::jsonb)", [id, JSON.stringify(list)]);
const preview = (db, lead) => db.query("SELECT public.preview_opportunities_from_lead($1) AS p", [lead]).then((r) => r.rows[0].p);
const convert = (db, lead, list) =>
  db.query("SELECT public.create_opportunities_from_lead($1, $2::jsonb) AS r", [lead, JSON.stringify(list)]).then((r) => r.rows[0].r);
const move = (db, id, stage, reason = null, note = null, p = {}) =>
  db.query("SELECT public.set_opportunity_stage($1, $2, $3, $4, $5::jsonb)", [id, stage, reason, note, JSON.stringify(p)]);
const save = (db, id, p) => db.query("SELECT public.save_opportunity($1, $2::jsonb)", [id, JSON.stringify(p)]);
const setValue = (db, id, status, est, conf, cur, note = null) =>
  db.query("SELECT public.set_opportunity_value($1, $2, $3, $4, $5, $6)", [id, status, est, conf, cur, note]);
const assign = (db, id, owner, note = null) => db.query("SELECT public.assign_opportunity_owner($1, $2, $3)", [id, owner, note]);
const collaborators = (db, id, people) => db.query("SELECT public.set_opportunity_collaborators($1, $2::uuid[])", [id, people]);
const reopen = (db, id, stage, reason) => db.query("SELECT public.reopen_opportunity($1, $2, $3)", [id, stage, reason]);
const setTransition = (db, from, to, allowed, note) =>
  db.query("SELECT public.set_opportunity_transition($1, $2, $3, $4)", [from, to, allowed, note]);
const opp = (db, id) => asService(db, () => one(db, "SELECT * FROM public.opportunities WHERE id = $1", [id]));
const history = (db, id) =>
  asService(db, () => rows(db, "SELECT * FROM public.opportunity_history WHERE opportunity_id = $1 ORDER BY created_at, id", [id]));
const audit = (db, action) => asService(db, () => rows(db, "SELECT * FROM public.audit_logs WHERE action = $1 ORDER BY created_at", [action]));

/** A qualified lead with the given businesses (primary first). */
async function qualifiedLead(db, ids, businesses = ["capture_films", "creative_hub"], extra = {}) {
  const org = await saveOrg(db, { name: `Kigezi Lodge ${Math.random().toString(36).slice(2, 7)}` });
  const contact = await saveContact(db, org, { full_name: "Amina Test", email: `amina.${Math.random().toString(36).slice(2, 6)}@lodge.example` });
  const id = await saveLead(db, {
    title: "Lodge reopening", source: "referral", organization_id: org, owner_id: ids.staff, contact_id: contact,
    needs: "A reopening film, photographs and a printed brochure for the lodge.",
    next_action: "Call the manager", next_action_on: "2027-01-10", decision_date: "2027-02-28",
    businesses: businesses.map((b, i) => ({ business: b, services: `Services from ${b}`, is_primary: i === 0 })),
    ...extra,
  });
  await db.query("SELECT public.set_sales_lead_fit($1, $2::jsonb)", [id, JSON.stringify({ fit_need: "strong", fit_service: "strong" })]);
  await setLeadStatus(db, id, "qualified");
  return { id, org, contact };
}

/** Converts a one-business lead and returns the opportunity id. */
async function oneOpportunity(db, ids, rowExtra = {}) {
  const { id: lead, org, contact } = await qualifiedLead(db, ids, ["capture_films"]);
  const [created] = await convert(db, lead, [{ business: "capture_films", owner_id: ids.staff, ...rowExtra }]);
  return { id: created.id, lead, org, contact };
}

/** Moves an opportunity to Proposal submitted with everything it needs. */
async function toProposal(db, id) {
  await save(db, id, { description: "Reopening film and twenty edited photographs.", next_action: "Send proposal", next_action_on: "2027-01-15", expected_close_on: "2027-02-28" });
  await setValue(db, id, "estimated", 12000000, null, "UGX");
  await move(db, id, "proposal_submitted");
}

// ── schema ─────────────────────────────────────────────────────────────────────────
test("057-059 apply cleanly: 12 fixed stages in order, nine open and three terminal; no opportunities", async () => {
  const { db } = await setup();
  const stages = await rows(db, "SELECT code, position, outcome, is_terminal FROM public.opportunity_stages ORDER BY position");
  assert.deepEqual(stages.map((s) => s.code), ["opened", "discovery", "needs_confirmed", "solution", "proposal_preparation",
    "proposal_submitted", "follow_up", "negotiation", "decision_pending", "won", "lost", "closed"]);
  assert.equal(stages.filter((s) => !s.is_terminal).length, 9);
  assert.deepEqual(stages.slice(9).map((s) => s.outcome), ["won", "lost", "closed"]);
  assert.equal((await one(db, "SELECT count(*)::int n FROM public.opportunities")).n, 0);
  const t = await one(db, `SELECT count(*)::int n, count(*) FILTER (WHERE allowed)::int a, count(*) FILTER (WHERE adjustable)::int j,
    count(*) FILTER (WHERE to_stage = 'opened')::int into_opened FROM public.opportunity_stage_transitions`);
  assert.deepEqual(t, { n: 91, a: 86, j: 72, into_opened: 0 });
});

test("the stages cannot be added, removed, renamed or reordered, even by the service role", async () => {
  const { db } = await setup();
  await asService(db, async () => {
    for (const sql of [
      "INSERT INTO public.opportunity_stages (code, position, label, description, outcome) VALUES ('extra', 12, 'Extra', 'x', 'open')",
      "UPDATE public.opportunity_stages SET label = 'Renamed' WHERE code = 'discovery'",
      "UPDATE public.opportunity_stages SET position = 99 WHERE code = 'won'",
      "DELETE FROM public.opportunity_stages WHERE code = 'closed'",
      "TRUNCATE public.opportunity_stages CASCADE",
    ]) await rejects(db.query(sql), sql);
  });
  assert.equal((await one(db, "SELECT label FROM public.opportunity_stages WHERE code = 'discovery'")).label, "Discovery");
});

test("finance and clients can neither read the pipeline nor call any opportunity function (42501)", async () => {
  const { db, ids } = await setup();
  const { id, lead } = await asUser(db, ids.admin, () => oneOpportunity(db, ids));
  for (const who of [ids.finance, ids.c1]) {
    await asUser(db, who, async () => {
      for (const t of ["opportunities", "opportunity_history", "opportunity_collaborators", "opportunity_stages", "opportunity_stage_transitions"]) {
        assert.equal((await one(db, `SELECT count(*)::int AS n FROM public.${t}`)).n, 0, `${t} hidden`);
      }
      const calls = [
        () => preview(db, lead),
        () => convert(db, lead, [{ business: "creative_hub" }]),
        () => save(db, id, { notes: "x" }),
        () => setValue(db, id, "estimated", 1, null, "UGX", "note"),
        () => move(db, id, "discovery"),
        () => db.query("SELECT public.opportunity_stage_gaps($1, 'won')", [id]),
        () => assign(db, id, who),
        () => collaborators(db, id, []),
        () => reopen(db, id, "discovery", "A long enough reason"),
        () => setTransition(db, "discovery", "won", true, false),
      ];
      for (const [i, c] of calls.entries()) assert.equal(await code(c(), `call ${i}`), "42501", `call ${i} refused`);
    });
  }
});

test("signed-in users cannot write the tables directly, even as admin", async () => {
  const { db, ids } = await setup();
  const { id, lead, org } = await asUser(db, ids.admin, () => oneOpportunity(db, ids));
  await asUser(db, ids.admin, async () => {
    await rejects(db.query(`INSERT INTO public.opportunities (reference, sales_lead_id, business, organization_id, title)
      VALUES ('OPP-2026-9999', $1, 'academy', $2, 'Direct')`, [lead, org]), "insert");
    const u = await db.query("UPDATE public.opportunities SET stage = 'won' WHERE id = $1", [id]).catch((e) => e);
    assert.ok(u instanceof Error || u.affectedRows === 0, "direct update refused");
    await rejects(db.query("INSERT INTO public.opportunity_history (opportunity_id, event) VALUES ($1, 'created')", [id]), "history insert");
    await rejects(db.query("UPDATE public.opportunity_stage_transitions SET allowed = true WHERE to_stage = 'won'").then((r) => {
      if (r.affectedRows === 0) throw new Error("blocked");
    }), "transition update");
  });
  assert.equal((await opp(db, id)).stage, "opened");
});

// ── conversion ─────────────────────────────────────────────────────────────────────
test("preview: one proposed row per business, primary first; prefilled from the lead; value unknown for several businesses", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { id, contact } = await qualifiedLead(db, ids, ["capture_films", "creative_hub", "academy"],
      { budget_status: "estimated", budget_min: 5000000, budget_max: 5000000, currency: "UGX" });
    const p = await preview(db, id);
    assert.equal(p.eligible, true);
    assert.deepEqual(p.problems, []);
    assert.deepEqual(p.rows.map((r) => r.business), ["capture_films", "creative_hub", "academy"]);
    const r = p.rows[0];
    assert.equal(r.title, "Lodge reopening: Capture Films");
    assert.match(r.description, /^Services: Services from capture_films\n\nA reopening film/);
    assert.equal(r.contact_id, contact);
    assert.equal(r.owner_id, ids.staff);
    assert.equal(r.expected_close_on, "2027-02-28");
    assert.equal(r.next_action, "Call the manager");
    assert.ok(p.rows.every((x) => x.value_status === "unknown" && x.estimated_value === null && x.currency === null),
      "a lead budget is never divided between businesses");
    assert.ok(p.rows.every((x) => x.existing_id === null));
  });
});

test("preview: a single business with one clear budget figure is prefilled as an estimate; a range is not", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const a = await qualifiedLead(db, ids, ["capture_films"], { budget_status: "confirmed", budget_max: 8000000, currency: "UGX" });
    const pa = (await preview(db, a.id)).rows[0];
    assert.deepEqual([pa.value_status, Number(pa.estimated_value), pa.currency], ["estimated", 8000000, "UGX"]);
    const b = await qualifiedLead(db, ids, ["capture_films"], { budget_status: "estimated", budget_min: 2000, budget_max: 3000, currency: "USD" });
    const pb = (await preview(db, b.id)).rows[0];
    assert.deepEqual([pb.value_status, pb.estimated_value, pb.currency], ["unknown", null, null]);
  });
});

test("conversion: one opportunity per selected business, OPP references, the lead's organisation, audited; the lead is unchanged", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { id: lead, org } = await qualifiedLead(db, ids, ["capture_films", "creative_hub", "academy"]);
    const before = await one(db, "SELECT status, updated_at, title FROM public.sales_leads WHERE id = $1", [lead]);
    const created = await convert(db, lead, [
      { business: "capture_films", title: "Lodge film", owner_id: ids.staff, value_status: "estimated", estimated_value: "9,500,000", currency: "UGX" },
      { business: "creative_hub", title: "Lodge brochure" },
    ]);
    assert.equal(created.length, 2);
    assert.match(created[0].reference, /^OPP-\d{4}-0001$/);
    assert.match(created[1].reference, /^OPP-\d{4}-0002$/);
    const a = await one(db, "SELECT * FROM public.opportunities WHERE id = $1", [created[0].id]);
    assert.equal(a.organization_id, org);
    assert.equal(a.sales_lead_id, lead);
    assert.equal(a.stage, "opened");
    assert.equal(a.outcome, "open");
    assert.equal(Number(a.estimated_value), 9500000);
    const b = await one(db, "SELECT * FROM public.opportunities WHERE id = $1", [created[1].id]);
    assert.deepEqual([b.value_status, b.owner_id], ["unknown", null]);
    const after = await one(db, "SELECT status, updated_at, title FROM public.sales_leads WHERE id = $1", [lead]);
    assert.deepEqual(after, before, "the lead itself is not changed");
    const p = await preview(db, lead);
    assert.deepEqual(p.rows.map((r) => r.existing_reference), [created[0].reference, created[1].reference, null]);
  });
  assert.equal((await audit(db, "opportunity.created")).length, 2);
  assert.equal((await audit(db, "sales_lead.converted")).length, 1);
});

test("conversion is refused for leads that are not qualified, or archived, and for businesses not on the lead", async () => {
  const { db, ids } = await setup();
  const { id: lead } = await asUser(db, ids.staff, () => qualifiedLead(db, ids, ["capture_films"]));
  await asUser(db, ids.staff, async () => {
    await rejects(convert(db, lead, [{ business: "academy" }]), "business not on the lead");
    await rejects(convert(db, lead, []), "nothing chosen");
    await rejects(convert(db, lead, [{ business: "capture_films" }, { business: "capture_films" }]), "same business twice");
    for (const [status, reason] of [["assessing", null], ["on_hold", "timing"], ["disqualified", "no_need"]]) {
      const other = await qualifiedLead(db, ids, ["capture_films"]);
      await setLeadStatus(db, other.id, status, reason);
      const p = await preview(db, other.id);
      assert.equal(p.eligible, false);
      assert.deepEqual(p.problems, ["not_qualified"]);
      assert.match(await message(convert(db, other.id, [{ business: "capture_films" }]), status), /Only a qualified lead/);
    }
    const fresh = await saveLead(db, { title: "Brand new lead", source: "referral" });
    assert.match(await message(convert(db, fresh, [{ business: "capture_films" }]), "new"), /Only a qualified lead/);
  });
  await asUser(db, ids.admin, () => db.query("SELECT public.archive_sales_lead($1, true)", [lead]));
  await asUser(db, ids.staff, async () => {
    assert.deepEqual((await preview(db, lead)).problems, ["archived"]);
    assert.match(await message(convert(db, lead, [{ business: "capture_films" }]), "archived"), /archived/);
  });
  assert.equal((await one(db, "SELECT count(*)::int n FROM public.opportunities")).n, 0);
});

test("a repeated conversion creates nothing (all or nothing) and names the existing business", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { id: lead } = await qualifiedLead(db, ids, ["capture_films", "creative_hub"]);
    await convert(db, lead, [{ business: "capture_films" }]);
    const err = await rejects(convert(db, lead, [{ business: "creative_hub" }, { business: "capture_films" }]), "repeat");
    assert.equal(err.message, "opportunity_exists");
    assert.equal(err.code, "23505");
    assert.equal(err.detail, "capture_films");
    assert.equal((await one(db, "SELECT count(*)::int n FROM public.opportunities WHERE sales_lead_id = $1", [lead])).n, 1, "creative_hub not created either");
    const later = await convert(db, lead, [{ business: "creative_hub" }]);
    assert.equal(later.length, 1, "the remaining business can be opened later");
  });
});

test("concurrent conversions of the same lead create one opportunity: the lead row is locked, then the unique key holds", async () => {
  const { db, ids } = await setup();
  const { id: lead } = await asUser(db, ids.staff, () => qualifiedLead(db, ids, ["capture_films"]));
  // PGlite is single-connection, so simulate the second session arriving after the first committed.
  await asUser(db, ids.staff, () => convert(db, lead, [{ business: "capture_films" }]));
  await asUser(db, ids.staff2, async () => {
    assert.equal(await code(convert(db, lead, [{ business: "capture_films" }]), "second session"), "23505");
  });
  // And even a direct insert by the service role cannot duplicate a lead/business pair.
  await asService(db, async () => {
    const o = await one(db, "SELECT organization_id FROM public.sales_leads WHERE id = $1", [lead]);
    await rejects(db.query(`INSERT INTO public.opportunities (reference, sales_lead_id, business, organization_id, title)
      VALUES ('OPP-2026-0999', $1, 'capture_films', $2, 'Duplicate')`, [lead, o.organization_id]), "unique key");
  });
  assert.equal((await one(db, "SELECT count(*)::int n FROM public.opportunities")).n, 1);
  // The conversion locks the lead row before checking (FOR UPDATE via sales_lead_lock).
  assert.match(readFileSync(new URL("../supabase/migrations/058_opportunity_functions.sql", import.meta.url), "utf8"),
    /v_lead := public\.sales_lead_lock\(p_lead\);/);
});

test("conversion creates no account, client, project, agreement, booking, quotation, invoice or payment", async () => {
  const { db, ids } = await setup();
  const tables = ["profiles", "projects", "service_agreements", "bookings", "invoices", "payments", "quote_requests", "tasks", "action_items"];
  const count = () => asService(db, async () => {
    const out = {};
    for (const t of tables) out[t] = (await one(db, `SELECT count(*)::int n FROM public.${t}`)).n;
    return out;
  }).then(async (out) => ({ ...out, users: (await one(db, "SELECT count(*)::int n FROM auth.users")).n }));
  const before = await count();
  await asUser(db, ids.staff, async () => {
    const { id } = await oneOpportunity(db, ids);
    await toProposal(db, id);
    await move(db, id, "won", "relationship", null, { confirmed_value: "11,000,000", currency: "UGX" });
  });
  assert.deepEqual(await count(), before);
});

// ── stages and transitions ─────────────────────────────────────────────────────────
test("entry criteria: owner and next action after Opened; description from Needs confirmed; value and close date from Proposal submitted", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { lead } = await oneOpportunity(db, ids);
    const [c] = await convert(db, lead, []).catch(() => [null]); // nothing
    assert.equal(c, null);
    const { id: lead2 } = await qualifiedLead(db, ids, ["academy"]);
    const [{ id }] = await convert(db, lead2, [{ business: "academy" }]); // no owner, no next action
    let e = await rejects(move(db, id, "discovery"), "no owner");
    assert.equal(e.message, "not_ready_for_stage");
    assert.equal(e.detail, "owner,next_action");
    assert.deepEqual((await one(db, "SELECT public.opportunity_stage_gaps($1, 'discovery') g", [id])).g, ["owner", "next_action"]);
    await assign(db, id, ids.staff);
    await save(db, id, { next_action: "Book a call", next_action_on: "2027-01-12", description: "Short" });
    await move(db, id, "discovery");
    assert.equal(await detail(move(db, id, "needs_confirmed"), "short description"), "description");
    await save(db, id, { description: "Twelve-week photography course for lodge staff." });
    await move(db, id, "needs_confirmed");
    assert.equal(await detail(move(db, id, "proposal_submitted"), "no value"), "value,expected_close");
    await setValue(db, id, "estimated", 2500, null, "USD");
    assert.equal(await detail(move(db, id, "proposal_submitted"), "no close"), "expected_close");
    await save(db, id, { expected_close_on: "2027-03-31" });
    await move(db, id, "proposal_submitted");
    // Once there, the criteria cannot be removed again.
    await rejects(save(db, id, { expected_close_on: null }), "remove close date");
    await rejects(setValue(db, id, "unknown", null, null, null, "Prospect withdrew the figure"), "remove value");
    await rejects(save(db, id, { next_action: null }), "remove next action");
    await rejects(assign(db, id, null), "remove owner");
  });
});

test("transitions: forward skips allowed; backward needs a note; never back to Opened; won only from Proposal submitted onwards", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { id } = await oneOpportunity(db, ids);
    await save(db, id, { next_action: "Call", next_action_on: "2027-01-12", description: "Reopening film and twenty photographs." });
    await move(db, id, "solution"); // skips discovery and needs_confirmed
    assert.match(await message(move(db, id, "discovery"), "backward without note"), /note/);
    await move(db, id, "discovery", null, "Scope reopened after the site visit");
    assert.match(await message(move(db, id, "opened", null, "Back to start"), "into opened"), /Opened/);
    assert.match(await message(move(db, id, "discovery"), "same stage"), /already/);
    let e = await rejects(move(db, id, "won", "price", null, { confirmed_value: 1, currency: "UGX" }), "won from discovery");
    assert.equal(e.message, "transition_not_allowed");
    assert.equal(e.detail, "discovery>won");
    await rejects(move(db, id, "nowhere"), "unknown stage");
    const h = (await history(db, id)).filter((r) => r.event === "stage_changed");
    assert.deepEqual(h.map((r) => [r.from_stage, r.to_stage]), [["opened", "solution"], ["solution", "discovery"]]);
    assert.equal(h[1].note, "Scope reopened after the site visit");
  });
});

test("every permitted transition in the seeded matrix succeeds and every refused one is rejected", async () => {
  const { db, ids } = await setup();
  const matrix = await rows(db, "SELECT from_stage, to_stage, kind, allowed FROM public.opportunity_stage_transitions ORDER BY from_stage, to_stage");
  const stages = (await rows(db, "SELECT code FROM public.opportunity_stages WHERE outcome = 'open' ORDER BY position")).map((r) => r.code);
  let checked = 0;
  await asUser(db, ids.staff, async () => {
    for (const from of stages) {
      for (const t of matrix.filter((m) => m.from_stage === from)) {
        await db.exec("BEGIN");
        const { id } = await oneOpportunity(db, ids, { next_action: "Call", next_action_on: "2027-01-12", expected_close_on: "2027-03-01",
          description: "Reopening film and twenty photographs.", value_status: "confirmed", estimated_value: 10, confirmed_value: 10, currency: "USD" });
        if (from !== "opened") await move(db, id, from);
        const reason = { won: "price", lost: "timing", closed: "withdrawn" }[t.to_stage] ?? null;
        const attempt = move(db, id, t.to_stage, reason, "Moving for the matrix test");
        if (t.allowed) await attempt;
        else assert.equal((await rejects(attempt, `${from}>${t.to_stage}`)).message, "transition_not_allowed");
        await db.exec("ROLLBACK");
        checked++;
      }
    }
  });
  assert.equal(checked, 91);
});

test("won needs a confirmed value, currency, close date and reason; lost and closed need reasons; 'other' needs a note", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { id } = await oneOpportunity(db, ids);
    await toProposal(db, id);
    assert.match(await message(move(db, id, "won"), "no reason"), /reason/);
    assert.match(await message(move(db, id, "won", "competitor"), "lost reason for won"), /reason/);
    assert.equal(await detail(move(db, id, "won", "price"), "estimate only"), "confirmed_value");
    assert.match(await message(move(db, id, "won", "price", null, { confirmed_value: 5, currency: "EUR" }), "currency"), /UGX or USD/);
    assert.match(await message(move(db, id, "won", "other", "No", { confirmed_value: 5, currency: "UGX" }), "other"), /Explain/);
    assert.match(await message(move(db, id, "won", "price", null, { confirmed_value: 5, currency: "UGX", actual_close_on: "2999-01-01" }), "future"), /future/);
    await move(db, id, "won", "relationship", "Signed after the second visit", { confirmed_value: "11,500,000", currency: "UGX" });
    const o = await one(db, "SELECT * FROM public.opportunities WHERE id = $1", [id]); // read as staff (RLS)
    assert.deepEqual([o.stage, o.outcome, o.value_status, Number(o.confirmed_value), o.currency, o.outcome_reason],
      ["won", "won", "confirmed", 11500000, "UGX", "relationship"]);
    assert.equal(Number(o.estimated_value), 12000000, "the estimate is kept beside the agreed value");
    assert.ok(o.actual_close_on && o.closed_at);
    // Terminal: no further moves or value changes by staff.
    assert.match(await message(move(db, id, "negotiation", null, "Changing terms"), "after won"), /reopen/);
    await rejects(setValue(db, id, "confirmed", 1, 1, "UGX", "Correction note"), "value after won");

    const { id: lostId } = await oneOpportunity(db, ids);
    await save(db, lostId, { next_action: "Call", next_action_on: "2027-01-12" });
    await move(db, lostId, "discovery");
    assert.match(await message(move(db, lostId, "lost", "withdrawn"), "closed reason for lost"), /reason/);
    await move(db, lostId, "lost", "competitor", "Chose a Kampala studio");
    const { id: closedId } = await oneOpportunity(db, ids);
    assert.match(await message(move(db, closedId, "closed", "other", "no"), "other short"), /Explain/);
    await move(db, closedId, "closed", "created_in_error", null); // lost/closed are allowed from any open stage, even Opened
    assert.equal((await opp(db, closedId)).outcome, "closed");
  });
  assert.equal((await audit(db, "opportunity.won")).length, 1);
  assert.equal((await audit(db, "opportunity.lost")).length, 1);
  assert.equal((await audit(db, "opportunity.closed")).length, 1);
});

test("reopening is admin only, needs a reason of 10+ characters, never targets Opened, and keeps the closing record", async () => {
  const { db, ids } = await setup();
  const { id } = await asUser(db, ids.staff, async () => {
    const o = await oneOpportunity(db, ids);
    await toProposal(db, o.id);
    await move(db, o.id, "follow_up");
    await move(db, o.id, "lost", "price", "Budget cut");
    return o;
  });
  await asUser(db, ids.staff, async () => {
    assert.equal(await code(reopen(db, id, "follow_up", "They came back with a new budget"), "staff"), "42501");
  });
  await asUser(db, ids.admin, async () => {
    assert.match(await message(reopen(db, id, null, "Too short"), "short reason"), /10 characters/);
    assert.match(await message(reopen(db, id, "opened", "They came back with a new budget"), "opened"), /open stage/);
    assert.match(await message(reopen(db, id, "won", "They came back with a new budget"), "terminal"), /open stage/);
    await reopen(db, id, null, "They came back with a new budget");
  });
  const o = await opp(db, id);
  assert.deepEqual([o.stage, o.outcome, o.outcome_reason, o.actual_close_on, o.closed_at], ["follow_up", "open", null, null, null]);
  const h = await history(db, id);
  const lost = h.find((r) => r.to_stage === "lost");
  assert.deepEqual([lost.reason, lost.note], ["price", "Budget cut"]);
  const re = h.find((r) => r.event === "reopened");
  assert.deepEqual([re.from_stage, re.to_stage, re.note, re.actor_id], ["lost", "follow_up", "They came back with a new budget", ids.admin]);
  await asUser(db, ids.admin, async () => {
    assert.match(await message(reopen(db, id, null, "Already open opportunity"), "open"), /already open/);
  });
  assert.equal((await audit(db, "opportunity.reopened")).length, 1);
});

test("admin transition switches: adjustable moves only, backward always needs a note, audited; staff refused", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    assert.equal(await code(setTransition(db, "solution", "won", true, false), "staff"), "42501");
  });
  await asUser(db, ids.admin, async () => {
    await setTransition(db, "solution", "won", true, false);
    await setTransition(db, "discovery", "negotiation", false, false);
    assert.match(await message(setTransition(db, "opened", "won", true, false), "fixed opened>won"), /fixed rule/);
    assert.match(await message(setTransition(db, "discovery", "lost", false, false), "fixed lost"), /fixed rule/);
    assert.match(await message(setTransition(db, "negotiation", "discovery", true, false), "backward note"), /always needs a note/);
    assert.match(await message(setTransition(db, "won", "discovery", true, true), "no row"), /no such move/);
    assert.match(await message(setTransition(db, "discovery", "opened", true, true), "into opened"), /no such move/);
  });
  await asUser(db, ids.staff, async () => {
    const { id } = await oneOpportunity(db, ids, { next_action: "Call", next_action_on: "2027-01-12", description: "Reopening film and twenty photographs." });
    await move(db, id, "discovery");
    assert.equal((await rejects(move(db, id, "negotiation"), "switched off")).message, "transition_not_allowed");
    await move(db, id, "solution");
    await move(db, id, "won", "scope_fit", null, { confirmed_value: 3000, currency: "USD" }); // switched on
    assert.equal((await opp(db, id)).stage, "won");
  });
  const a = await audit(db, "opportunity.transition_changed");
  assert.equal(a.length, 2);
  assert.deepEqual([a[0].actor_id, a[0].details.from, a[0].details.to, a[0].old_data.allowed, a[0].new_data.allowed],
    [ids.admin, "solution", "won", false, true]);
});

// ── ownership and collaborators ────────────────────────────────────────────────────
test("ownership: staff claim an unassigned opportunity; only admin reassigns; finance cannot own; history records it", async () => {
  const { db, ids } = await setup();
  const { id } = await asUser(db, ids.staff, async () => {
    const { id: lead } = await qualifiedLead(db, ids, ["creative_hub"]);
    const [c] = await convert(db, lead, [{ business: "creative_hub" }]);
    return c;
  });
  await asUser(db, ids.staff2, async () => {
    await assign(db, id, ids.staff2, "I know the lodge manager"); // claim
    assert.equal(await code(assign(db, id, ids.staff), "staff reassign"), "42501");
  });
  await asUser(db, ids.staff, async () => {
    assert.equal(await code(assign(db, id, ids.staff), "staff takes over"), "42501");
    assert.equal(await code(assign(db, id, null), "staff unassigns"), "42501");
  });
  await asUser(db, ids.admin, async () => {
    assert.match(await message(assign(db, id, ids.finance), "finance owner"), /active Synergy team member/);
    assert.match(await message(assign(db, id, ids.c1), "client owner"), /active Synergy team member/);
    await assign(db, id, ids.staff, "Staff 2 on leave");
  });
  assert.equal((await opp(db, id)).owner_id, ids.staff);
  const h = (await history(db, id)).filter((r) => r.event === "owner_changed");
  assert.deepEqual(h.map((r) => [r.from_owner, r.to_owner, r.note]), [[null, ids.staff2, "I know the lodge manager"], [ids.staff2, ids.staff, "Staff 2 on leave"]]);
  assert.equal((await audit(db, "opportunity.owner_assigned")).length, 1);
  assert.equal((await audit(db, "opportunity.owner_reassigned")).length, 1);
});

test("collaborators: active team members only, not the owner, recorded in history, and grant no permission", async () => {
  const { db, ids } = await setup();
  const { id } = await asUser(db, ids.staff, () => oneOpportunity(db, ids));
  await asUser(db, ids.staff, async () => {
    await collaborators(db, id, [ids.staff2, ids.admin]);
    assert.match(await message(collaborators(db, id, [ids.staff]), "owner"), /owner/);
    assert.match(await message(collaborators(db, id, [ids.finance]), "finance"), /active Synergy team members/);
    await collaborators(db, id, [ids.admin]);
  });
  const h = (await history(db, id)).filter((r) => r.event.startsWith("collaborator"));
  assert.deepEqual(h.map((r) => [r.event, r.collaborator_id]).sort(), [
    ["collaborator_added", ids.admin], ["collaborator_added", ids.staff2], ["collaborator_removed", ids.staff2]].sort());
  // A collaborating staff member still cannot reassign or reopen.
  await asUser(db, ids.admin, () => collaborators(db, id, [ids.staff2]));
  await asUser(db, ids.staff2, async () => {
    assert.equal(await code(assign(db, id, ids.staff2), "collaborator reassign"), "42501");
  });
  // Assigning a collaborator as owner removes them from the collaborators.
  await asUser(db, ids.admin, () => assign(db, id, ids.staff2, "Handover"));
  assert.equal((await one(db, "SELECT count(*)::int n FROM public.opportunity_collaborators WHERE opportunity_id = $1", [id])).n, 0);
});

// ── value ──────────────────────────────────────────────────────────────────────────
test("values: UGX or USD only, amounts per status, revisions need a note and are recorded; currencies are never converted", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { id } = await oneOpportunity(db, ids);
    assert.match(await message(setValue(db, id, "estimated", 100, null, "EUR"), "EUR"), /UGX or USD/);
    await rejects(setValue(db, id, "estimated", null, null, "UGX"), "estimate without amount");
    await rejects(setValue(db, id, "confirmed", 100, null, "UGX"), "confirmed without amount");
    await rejects(setValue(db, id, "estimated", -5, null, "UGX"), "negative");
    await setValue(db, id, "estimated", 3000, null, "USD");
    assert.match(await message(setValue(db, id, "estimated", 3500, null, "USD"), "revision without note"), /why/);
    await setValue(db, id, "estimated", 12000000, null, "UGX", "Quoted in shillings instead");
    await setValue(db, id, "confirmed", 12000000, 11000000, "UGX", "Agreed after discount");
    const o = await opp(db, id);
    assert.deepEqual([o.value_status, Number(o.estimated_value), Number(o.confirmed_value), o.currency], ["confirmed", 12000000, 11000000, "UGX"]);
    const h = (await history(db, id)).filter((r) => r.event === "value_changed");
    assert.equal(h.length, 3);
    assert.deepEqual([h[1].from_currency, h[1].to_currency, Number(h[1].from_estimated), Number(h[1].to_estimated), h[1].note],
      ["USD", "UGX", 3000, 12000000, "Quoted in shillings instead"]);
  });
  await asService(db, () => rejects(db.query("UPDATE public.opportunities SET currency = 'EUR'"), "EUR by service role"));
});

// ── history ────────────────────────────────────────────────────────────────────────
test("history is append-only (even the service role cannot change or delete it) and records actor and time", async () => {
  const { db, ids } = await setup();
  const { id } = await asUser(db, ids.staff, async () => {
    const o = await oneOpportunity(db, ids);
    await save(db, o.id, { expected_close_on: "2027-04-30" });
    return o;
  });
  const h = await history(db, id);
  assert.deepEqual(h.map((r) => r.event), ["created", "close_date_changed"]);
  assert.ok(h.every((r) => r.actor_id === ids.staff && r.created_at));
  assert.equal(new Date(h[1].to_date).toISOString().slice(0, 10), "2027-04-30");
  await asService(db, async () => {
    await rejects(db.query("UPDATE public.opportunity_history SET note = 'x' WHERE opportunity_id = $1", [id]), "update");
    await rejects(db.query("DELETE FROM public.opportunity_history WHERE opportunity_id = $1", [id]), "delete");
    await rejects(db.query("TRUNCATE public.opportunity_history"), "truncate");
  });
  assert.equal((await history(db, id)).length, 2);
});

test("the opportunity keeps its lead, business and organisation; the contact must belong to the organisation", async () => {
  const { db, ids } = await setup();
  const { id } = await asUser(db, ids.staff, () => oneOpportunity(db, ids));
  const otherOrg = await asUser(db, ids.staff, () => saveOrg(db, { name: "Another Org Example" }));
  const stranger = await asUser(db, ids.staff, () => saveContact(db, otherOrg, { full_name: "Other Person" }));
  await asUser(db, ids.staff, async () => {
    assert.match(await message(save(db, id, { contact_id: stranger }), "contact"), /belong/);
  });
  await asService(db, async () => {
    await rejects(db.query("UPDATE public.opportunities SET organization_id = $2 WHERE id = $1", [id, otherOrg]), "org");
    await rejects(db.query("UPDATE public.opportunities SET business = 'academy' WHERE id = $1", [id]), "business");
  });
});

// ── lead safeguards (059) ──────────────────────────────────────────────────────────
test("a lead with opportunities stays qualified, keeps its organisation and keeps its converted businesses", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { id: lead } = await qualifiedLead(db, ids, ["capture_films", "creative_hub"]);
    await convert(db, lead, [{ business: "capture_films" }]);
    for (const [status, reason] of [["assessing", null], ["on_hold", "timing"], ["disqualified", "no_need"]]) {
      assert.match(await message(setLeadStatus(db, lead, status, reason), status), /must stay qualified/);
    }
    const otherOrg = await saveOrg(db, { name: "Different Org Example" });
    assert.match(await message(db.query("SELECT public.link_sales_lead_organization($1, $2, false, true)", [lead, otherOrg]), "org"),
      /organisation cannot change/);
    await rejects(setBusinesses(db, lead, [{ business: "creative_hub", is_primary: true }]), "remove converted business");
    // Keeping the converted business while changing the others still works (replace in one transaction).
    await setBusinesses(db, lead, [
      { business: "creative_hub", is_primary: true },
      { business: "capture_films", services: "Film only" },
      { business: "academy" },
    ]);
    // A business without an opportunity can still be removed.
    await setBusinesses(db, lead, [{ business: "capture_films", is_primary: true }]);
    const l = await one(db, "SELECT status FROM public.sales_leads WHERE id = $1", [lead]);
    assert.equal(l.status, "qualified");
    // Leads without opportunities behave as in Phase 2.
    const { id: free } = await qualifiedLead(db, ids, ["academy"]);
    await setLeadStatus(db, free, "on_hold", "timing");
  });
});

// ── post-win relationship update (manual, existing action) ─────────────────────────
test("winning never changes the organisation's business relationship; the existing action does, when a person chooses", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { id, org } = await oneOpportunity(db, ids);
    await toProposal(db, id);
    await move(db, id, "won", "price", null, { confirmed_value: 100, currency: "USD" });
    const before = await rows(db, "SELECT * FROM public.organization_businesses WHERE organization_id = $1", [org]);
    assert.equal(before.length, 0, "nothing set automatically");
    await db.query("SELECT public.set_organization_business($1, 'capture_films', 'active_client', $2, NULL)", [org, ids.staff]);
    const after = await one(db, "SELECT relationship_status FROM public.organization_businesses WHERE organization_id = $1", [org]);
    assert.equal(after.relationship_status, "active_client");
  });
});

test("the gap list in SQL and the CHECK constraints agree: a row the function calls ready always saves", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { id } = await oneOpportunity(db, ids);
    const stages = ["discovery", "needs_confirmed", "solution", "proposal_preparation", "proposal_submitted", "follow_up", "negotiation", "decision_pending"];
    const gaps = await one(db, `SELECT ${stages.map((s, i) => `public.opportunity_stage_gaps($1, '${s}') g${i}`).join(", ")}`, [id]);
    assert.deepEqual(gaps.g0, ["next_action"]);
    assert.deepEqual(gaps.g1, ["next_action", "description"]);
    assert.deepEqual(gaps.g7, ["next_action", "description", "value", "expected_close"]);
  });
});

// ── rollback ───────────────────────────────────────────────────────────────────────
test("down migrations remove 059, 058 and 057 cleanly; leads, organisations and contacts stay; Phase 2 behaviour returns", async () => {
  const { db, ids } = await setup();
  const { lead } = await asUser(db, ids.staff, () => oneOpportunity(db, ids));
  for (const f of ["073_prospect_import", "071_reports", "070_proposal_documents", "069_delivery_links", "068_proposal_functions", "067_proposals", "066_tender_activity_links", "065_tender_functions", "064_tender_documents", "063_tenders", "062_activity_functions", "061_activity_notices", "060_activities", "059_lead_conversion_safeguards", "058_opportunity_functions", "057_opportunities"]) {
    await db.exec(readFileSync(new URL(`../supabase/migrations/down/${f}.down.sql`, import.meta.url), "utf8"));
  }
  const left = await one(db, `SELECT to_regclass('public.opportunities') o, to_regclass('public.opportunity_history') h,
    to_regclass('public.opportunity_stages') s, to_regprocedure('public.set_opportunity_stage(uuid,text,text,text,jsonb)') f,
    to_regprocedure('public.guard_converted_sales_lead()') g,
    (SELECT count(*)::int FROM public.sales_leads) l, (SELECT count(*)::int FROM public.organizations) org,
    (SELECT count(*)::int FROM public.organization_contacts) c,
    (SELECT count(*)::int FROM public.document_counters WHERE kind = 'opportunity') k`);
  assert.deepEqual(left, { o: null, h: null, s: null, f: null, g: null, l: 1, org: 1, c: 1, k: 0 });
  await asUser(db, ids.staff, () => setLeadStatus(db, lead, "on_hold", "timing"));
});
