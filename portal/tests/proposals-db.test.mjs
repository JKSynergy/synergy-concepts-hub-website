// Client Acquisition Phase 6 (migrations 067-070) against the real migrations in PGlite:
// proposals and quotations on opportunities and tenders, versions frozen at approval,
// database-calculated totals, the fixed status matrix, administrator approval with
// self-approval recorded, revision, acceptance and decline, finance's accepted-only view,
// the navigation count, the handover to draft project / agreement / invoice for an
// existing client account only, the delivery links and the won-opportunity reopen guard,
// booking links, signed copies, no deletion, and the down migrations. Fictional data only.
//
// PGlite has one connection, so nothing here runs truly concurrently; row locks are
// exercised only sequentially (see CLIENT-ACQUISITION-PHASE-6.md, known limitations).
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
const rows = async (db, sql, params = []) => (await db.query(sql, params)).rows;
async function asService(db, fn) {
  const prev = (await db.query("SELECT current_user AS u, coalesce(current_setting('request.jwt.claim.sub', true), '') AS s")).rows[0];
  await db.exec("SET ROLE service_role; SELECT set_config('request.jwt.claim.sub', '', false);");
  try { return await fn(); } finally {
    await db.exec(prev.u === "authenticated" ? "SET ROLE authenticated;" : "RESET ROLE;");
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [prev.s]);
  }
}
const code = async (promise, label) => (await rejects(promise, label)).code;
const message = async (promise, label) => (await rejects(promise, label)).message;
const rand = () => Math.random().toString(36).slice(2, 7);
const kampalaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Kampala" });
const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const VALID = addDays(kampalaToday(), 30);

// ── pipeline fixtures (as staff) ─────────────────────────────────────────────────────────
const saveOrg = (db, name) => db.query("SELECT public.save_organization(NULL, $1::jsonb, true) AS id", [JSON.stringify({ name })]).then((r) => r.rows[0].id);
const saveContact = (db, org, p) => db.query("SELECT public.save_organization_contact(NULL, $1, $2::jsonb) AS id", [org, JSON.stringify(p)]).then((r) => r.rows[0].id);
async function opportunity(db, ids, business = "concepts_hub") {
  const org = await saveOrg(db, `Proposal Test Water Board ${rand()} (DEV test)`);
  const contact = await saveContact(db, org, { full_name: "Grace Test", email: `grace.${rand()}@board.example` });
  const lead = await db.query("SELECT public.save_sales_lead(NULL, $1::jsonb, true) AS id", [JSON.stringify({
    title: "Billing system for the board", source: "referral", organization_id: org, owner_id: ids.staff, contact_id: contact,
    needs: "A billing and customer system for water connections.", next_action: "Call", next_action_on: "2027-01-10",
    decision_date: "2027-02-28", businesses: [{ business, services: "Systems", is_primary: true }],
  })]).then((r) => r.rows[0].id);
  await db.query("SELECT public.set_sales_lead_fit($1, $2::jsonb)", [lead, JSON.stringify({ fit_need: "strong", fit_service: "strong" })]);
  await db.query("SELECT public.set_sales_lead_status($1, 'qualified', NULL, NULL)", [lead]);
  const [created] = await db.query("SELECT public.create_opportunities_from_lead($1, $2::jsonb) AS r",
    [lead, JSON.stringify([{ business, owner_id: ids.staff }])]).then((r) => r.rows[0].r);
  return { opp: created.id, org, contact };
}
const move = (db, id, stage, reason = null, note = null, p = {}) =>
  db.query("SELECT public.set_opportunity_stage($1, $2, $3, $4, $5::jsonb)", [id, stage, reason, note, JSON.stringify(p)]);
async function toProposalStage(db, id) {
  await db.query("SELECT public.save_opportunity($1, $2::jsonb)", [id, JSON.stringify({ description: "A billing and customer system for water connections.",
    next_action: "Send proposal", next_action_on: "2027-01-15", expected_close_on: "2027-02-28" })]);
  await db.query("SELECT public.set_opportunity_value($1, 'estimated', 40000000, NULL, 'UGX', NULL)", [id]);
  await move(db, id, "proposal_submitted");
}

// ── proposal helpers ────────────────────────────────────────────────────────────────────────
const create = (db, p) => db.query("SELECT public.create_proposal($1::jsonb) AS id", [JSON.stringify(p)]).then((r) => r.rows[0].id);
const save = (db, id, p) => db.query("SELECT public.save_proposal($1, $2::jsonb)", [id, JSON.stringify(p)]);
const items = (db, id, list) => db.query("SELECT public.replace_proposal_items($1, $2::jsonb)", [id, JSON.stringify(list)]);
const submit = (db, id, note = null) => db.query("SELECT public.submit_proposal($1, $2)", [id, note]);
const ret = (db, id, note) => db.query("SELECT public.return_proposal($1, $2)", [id, note]);
const approve = (db, id, note = null) => db.query("SELECT public.approve_proposal($1, $2)", [id, note]);
const sent = (db, id, p = { channel: "email", sent_to: "procurement@board.example" }) =>
  db.query("SELECT public.record_proposal_sent($1, $2::jsonb)", [id, JSON.stringify(p)]);
const revise = (db, id, note = null) => db.query("SELECT public.revise_proposal($1, $2) AS v", [id, note]).then((r) => r.rows[0].v);
const respond = (db, id, p) => db.query("SELECT public.record_proposal_response($1, $2::jsonb)", [id, JSON.stringify(p)]);
const withdraw = (db, id, reason, note = null) => db.query("SELECT public.withdraw_proposal($1, $2, $3)", [id, reason, note]);
const handover = (db, id, client, p) => db.query("SELECT public.start_delivery_from_proposal($1, $2, $3::jsonb) AS r", [id, client, JSON.stringify(p)]).then((r) => r.rows[0].r);
const proposal = (db, id) => asService(db, () => one(db, "SELECT * FROM public.proposals WHERE id = $1", [id]));
const version = (db, id, v) => asService(db, () => one(db, "SELECT * FROM public.proposal_versions WHERE proposal_id = $1 AND version = $2", [id, v]));
const history = (db, id) => asService(db, () => rows(db, "SELECT * FROM public.proposal_history WHERE proposal_id = $1 ORDER BY created_at, id", [id]));
const audit = (db, action) => asService(db, () => rows(db, "SELECT * FROM public.audit_logs WHERE action = $1 ORDER BY created_at", [action]));

const LINES = [
  { section: "Build", description: "Billing system build", quantity: 1, unit: "project", unit_price: 30000000 },
  { section: "Build", description: "Data migration", quantity: 2, unit: "days", unit_price: 1250000.5 },
  { section: "Support", description: "Training sessions", quantity: 3, unit: "sessions", unit_price: 500000 },
  { description: "Early commitment discount", quantity: 1, unit_price: -1000000, kind: "discount" },
];
// 30,000,000 + 2,500,001.00 + 1,500,000 = 34,000,001.00; discount 1,000,000; net 33,000,001.00; VAT 18% = 5,940,000.18
const TOTALS = { subtotal: "34000001.00", discount_total: "1000000.00", tax_amount: "5940000.18", total: "38940001.18" };

/** As staff: an opportunity with a ready draft proposal (lines, validity, 18% tax). */
async function readyDraft(db, ids, business = "concepts_hub") {
  const o = await opportunity(db, ids, business);
  const id = await create(db, { opportunity_id: o.opp, doc_type: "proposal", currency: "UGX", valid_until: VALID,
    summary: "A billing system for water connections (DEV test)." });
  await items(db, id, LINES);
  await save(db, id, { tax_label: "VAT 18%", tax_rate: 18, payment_terms: "50% on signing, 50% on go-live." });
  return { id, ...o };
}

// ── schema and access ─────────────────────────────────────────────────────────────────────────
const TABLES = ["proposals", "proposal_versions", "proposal_items", "proposal_history"];

test("067-070: RLS on, read policies only, no direct writes, helpers private, private PDF bucket", async () => {
  const { db, ids } = await setup();
  for (const t of TABLES) {
    const r = await one(db, "SELECT relrowsecurity FROM pg_class WHERE oid = $1::regclass", [`public.${t}`]);
    assert.equal(r.relrowsecurity, true, t);
    const pol = await rows(db, "SELECT cmd FROM pg_policies WHERE schemaname = 'public' AND tablename = $1", [t]);
    assert.deepEqual(pol.map((p) => p.cmd), ["SELECT"], t);
  }
  const bucket = await one(db, "SELECT * FROM storage.buckets WHERE id = 'proposal-documents'");
  assert.equal(bucket.public, false);
  assert.equal(Number(bucket.file_size_limit), 10485760);
  assert.deepEqual(bucket.allowed_mime_types, ["application/pdf"]);
  for (const fn of ["proposal_lock(uuid)", "proposal_compute_totals(uuid)", "proposal_write_items(uuid,jsonb)",
    "guard_delivery_links()", "guard_opportunity_delivery()", "proposal_assert_ready(uuid)"]) {
    const r = await one(db, "SELECT has_function_privilege('authenticated', $1, 'EXECUTE') AS ok", [`public.${fn}`]);
    assert.equal(r.ok, false, fn);
  }
  await asUser(db, ids.staff, async () => {
    const { id } = await readyDraft(db, ids);
    for (const sql of [
      ["UPDATE public.proposals SET title = 'x' WHERE id = $1", [id]],
      ["DELETE FROM public.proposals WHERE id = $1", [id]],
      ["INSERT INTO public.proposal_history (proposal_id, event) VALUES ($1, 'edited')", [id]],
      ["UPDATE public.proposal_versions SET total = 1 WHERE proposal_id = $1", [id]],
      ["DELETE FROM public.proposal_items", []],
    ]) assert.equal(await code(db.query(sql[0], sql[1]), sql[0]), "42501", sql[0]);
  });
});

test("lifecycle: draft → review → approved (self-approved) → sent → accepted; totals calculated and frozen", async () => {
  const { db, ids } = await setup();
  let p;
  await asUser(db, ids.staff, async () => {
    p = await readyDraft(db, ids);
    const row = await proposal(db, p.id);
    assert.match(row.reference, /^PRO-\d{4}-\d{4}$/);
    assert.equal(row.status, "draft");
    assert.equal(row.business, "concepts_hub");
    assert.equal(row.organization_id, p.org);
    const oppRow = await asService(db, () => one(db, "SELECT contact_id FROM public.opportunities WHERE id = $1", [p.opp]));
    assert.equal(row.contact_id, oppRow.contact_id, "the opportunity's contact is the default addressee");
    assert.equal((await version(db, p.id, 1)).total, null, "no totals before approval");
    await submit(db, p.id, "Ready for a price check.");
    assert.equal(await code(approve(db, p.id), "staff approve"), "42501");
    assert.equal(await code(ret(db, p.id, "Not allowed"), "staff return"), "42501");
  });
  await asUser(db, ids.admin, async () => {
    await ret(db, p.id, "Check the training price.");
    assert.equal((await proposal(db, p.id)).status, "draft");
  });
  await asUser(db, ids.staff, () => submit(db, p.id));
  // The admin owns nothing here: not self-approved.
  await asUser(db, ids.admin, () => approve(db, p.id, "Price checked."));
  const v1 = await version(db, p.id, 1);
  for (const [k, val] of Object.entries(TOTALS)) assert.equal(v1[k], val, k);
  assert.equal(v1.approved_by_owner, false);
  assert.equal(v1.approved_by, ids.admin);
  await asUser(db, ids.staff, async () => {
    // Frozen: content, lines and totals cannot change, through any function or trigger.
    assert.match(await message(save(db, p.id, { summary: "changed" }), "edit approved"), /draft/);
    assert.match(await message(items(db, p.id, LINES.slice(0, 1)), "lines approved"), /draft/);
    await sent(db, p.id);
    await respond(db, p.id, { outcome: "accepted", accepted_by_name: "Grace Test", accepted_by_title: "Procurement lead",
      note: "Accepted by email (DEV test)." });
  });
  await db.exec("RESET ROLE");
  await assert.rejects(db.query("UPDATE public.proposal_versions SET total = 1 WHERE proposal_id = $1", [p.id]), /frozen/);
  await assert.rejects(db.query("DELETE FROM public.proposal_items WHERE version_id = $1", [v1.id]), /frozen/);
  await assert.rejects(db.query("DELETE FROM public.proposals WHERE id = $1", [p.id]), /never deleted/);
  await assert.rejects(db.query("DELETE FROM public.proposal_history WHERE proposal_id = $1", [p.id]), /cannot be changed/);
  const row = await proposal(db, p.id);
  assert.equal(row.status, "accepted");
  assert.equal(row.accepted_version, 1);
  const events = (await history(db, p.id)).map((h) => h.event);
  assert.deepEqual(events.filter((e) => !["items_replaced", "version_edited", "edited"].includes(e)),
    ["created", "submitted", "returned", "submitted", "approved", "sent", "accepted"]);
  const approved = (await history(db, p.id)).find((h) => h.event === "approved");
  assert.equal(approved.new_value.total, 38940001.18);
  assert.equal(approved.new_value.self_approved, false);
  assert.equal((await audit(db, "proposal.approved")).length, 1);
  assert.equal((await audit(db, "proposal.accepted")).length, 1);
});

test("an administrator may approve their own proposal; it is recorded and shown as self-approved", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.admin, async () => {
    const o = await opportunity(db, ids);
    const id = await create(db, { opportunity_id: o.opp, valid_until: VALID });
    await items(db, id, LINES.slice(0, 1));
    await approve(db, id, "My own quotation.");
    assert.equal((await version(db, id, 1)).approved_by_owner, true);
    assert.equal((await history(db, id)).find((h) => h.event === "approved").new_value.self_approved, true);
    assert.equal((await audit(db, "proposal.approved"))[0].details.self_approved, true);
  });
});

test("readiness: lines, validity, discounts and currency are checked; currency is fixed at first approval", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const o = await opportunity(db, ids);
    const id = await create(db, { opportunity_id: o.opp });
    assert.match(await message(submit(db, id), "no lines"), /priced line/);
    await items(db, id, [{ description: "Only a discount", unit_price: -5 }]);
    assert.match(await message(submit(db, id), "discount only"), /priced line/);
    await items(db, id, [{ description: "Design", unit_price: 100 }, { description: "Big discount", unit_price: -200 }]);
    await save(db, id, { valid_until: VALID });
    assert.match(await message(submit(db, id), "discount > charges"), /Discounts/);
    await items(db, id, [{ description: "Design", unit_price: 100 }]);
    await save(db, id, { valid_until: null });
    assert.match(await message(submit(db, id), "no validity"), /valid until/);
    await save(db, id, { valid_until: addDays(kampalaToday(), -1) });
    assert.match(await message(submit(db, id), "expired validity"), /passed/);
    assert.match(await message(items(db, id, [{ description: "x", unit_price: 1 }]), "short description"), /check|description/i);
    assert.match(await message(items(db, id, [{ description: "Design", unit_price: "abc" }]), "bad number"), /numbers/);
    assert.match(await message(items(db, id, Array.from({ length: 201 }, (_, i) => ({ description: `Line ${i}`, unit_price: 1 }))), "201"), /200/);
    assert.match(await message(save(db, id, { tax_rate: 18 }), "tax without label"), /check/);
    await save(db, id, { valid_until: VALID, currency: "USD" });
  });
  await asUser(db, ids.admin, async () => {
    const [{ id }] = await rows(db, "SELECT id FROM public.proposals");
    await approve(db, id);
    await db.query("SELECT public.revise_proposal($1, 'Change of currency?')", [id]);
    assert.match(await message(save(db, id, { currency: "UGX" }), "currency after approval"), /currency is fixed/);
  });
});

test("revision makes version 2 from the sent version; version 1 stays frozen and on record", async () => {
  const { db, ids } = await setup();
  let p;
  await asUser(db, ids.staff, async () => { p = await readyDraft(db, ids); });
  await asUser(db, ids.admin, () => approve(db, p.id));
  await asUser(db, ids.staff, async () => {
    await sent(db, p.id);
    assert.equal(await revise(db, p.id, "Client asked for fewer training sessions."), 2);
    const row = await proposal(db, p.id);
    assert.equal(row.status, "draft");
    assert.equal(row.current_version, 2);
    const v2 = await version(db, p.id, 2);
    assert.equal(v2.total, null);
    assert.equal(v2.source_version_id, (await version(db, p.id, 1)).id);
    assert.equal((await asService(db, () => rows(db, "SELECT * FROM public.proposal_items WHERE version_id = $1", [v2.id]))).length, 4);
    await items(db, p.id, LINES.filter((l) => l.description !== "Training sessions"));
    await submit(db, p.id);
  });
  await asUser(db, ids.admin, () => approve(db, p.id));
  const v1 = await version(db, p.id, 1);
  const v2 = await version(db, p.id, 2);
  assert.equal(v1.total, TOTALS.total, "version 1 keeps its frozen totals");
  assert.equal(v1.sent_channel, "email");
  assert.equal(v2.subtotal, "32500001.00");
  await asUser(db, ids.staff, async () => {
    await sent(db, p.id, { channel: "hand_delivery" });
    await respond(db, p.id, { outcome: "declined", reason: "price", note: "Chose a cheaper supplier (DEV test)." });
    const row = await proposal(db, p.id);
    assert.equal(row.status, "declined");
    assert.equal(row.declined_reason, "price");
    assert.match(await message(revise(db, p.id), "revise declined"), /approved or sent/);
    assert.match(await message(withdraw(db, p.id, "error"), "withdraw closed"), /closed/);
  });
});

test("moves outside the matrix are refused; withdraw needs a reason; accepting an expired price needs a note", async () => {
  const { db, ids } = await setup();
  let p;
  await asUser(db, ids.staff, async () => {
    p = await readyDraft(db, ids);
    assert.match(await message(sent(db, p.id), "send draft"), /approved/);
    assert.match(await message(respond(db, p.id, { outcome: "accepted", accepted_by_name: "Grace" }), "accept draft"), /sent/);
    assert.match(await message(withdraw(db, p.id, ""), "no reason"), /why/);
  });
  await db.exec("RESET ROLE");
  await assert.rejects(db.query("UPDATE public.proposals SET status = 'accepted' WHERE id = $1", [p.id]), /cannot move|accepted/);
  await asUser(db, ids.admin, () => approve(db, p.id));
  await asUser(db, ids.staff, async () => {
    await sent(db, p.id, { channel: "email", sent_at: "2026-01-02T10:00:00+03:00" }).catch(() => null);
    if ((await proposal(db, p.id)).status !== "sent") await sent(db, p.id);
    assert.match(await message(sent(db, p.id), "send twice"), /approved/);
    assert.match(await message(respond(db, p.id, { outcome: "accepted" }), "no acceptor"), /who accepted/);
    assert.match(await message(respond(db, p.id, { outcome: "declined" }), "no reason"), /why/);
    assert.match(await message(respond(db, p.id, { outcome: "maybe" }), "bad outcome"), /accepted or declined/);
    assert.match(await message(respond(db, p.id, { outcome: "accepted", accepted_by_name: "Grace", at: "2999-01-01T10:00:00+03:00" }), "future"), /future/);
  });
  // Make the frozen validity date pass by acting as of a later day: simulate with a version whose date has passed.
  await db.exec("RESET ROLE");
  await db.query("ALTER TABLE public.proposal_versions DISABLE TRIGGER proposal_versions_guard");
  await db.query("UPDATE public.proposal_versions SET valid_until = $2 WHERE proposal_id = $1", [p.id, addDays(kampalaToday(), -2)]);
  await db.query("ALTER TABLE public.proposal_versions ENABLE TRIGGER proposal_versions_guard");
  await asUser(db, ids.staff, async () => {
    assert.match(await message(respond(db, p.id, { outcome: "accepted", accepted_by_name: "Grace" }), "expired"), /expired_needs_note/);
    await respond(db, p.id, { outcome: "accepted", accepted_by_name: "Grace", note: "Client confirmed the price still stands." });
  });
});

test("roles: finance reads only accepted versions; finance and clients cannot call any function; staff limits", async () => {
  const { db, ids } = await setup();
  let accepted;
  let draft;
  await asUser(db, ids.staff, async () => {
    accepted = await readyDraft(db, ids);
    draft = await readyDraft(db, ids);
  });
  await asUser(db, ids.admin, () => approve(db, accepted.id));
  await asUser(db, ids.staff, async () => {
    await sent(db, accepted.id);
    await revise(db, accepted.id, "Second round");
    await items(db, accepted.id, LINES.slice(0, 2));
  });
  await asUser(db, ids.admin, () => approve(db, accepted.id));
  await asUser(db, ids.staff, async () => {
    await sent(db, accepted.id);
    await respond(db, accepted.id, { outcome: "accepted", accepted_by_name: "Grace Test" });
  });
  await asUser(db, ids.finance, async () => {
    const ps = await rows(db, "SELECT id, status FROM public.proposals");
    assert.deepEqual(ps.map((r) => r.id), [accepted.id]);
    const vs = await rows(db, "SELECT version FROM public.proposal_versions");
    assert.deepEqual(vs.map((v) => v.version), [2], "only the accepted version");
    const its = await rows(db, "SELECT description FROM public.proposal_items");
    assert.equal(its.length, 2);
    assert.equal((await rows(db, "SELECT * FROM public.proposal_history")).length, 0);
    await db.query("SELECT public.record_proposal_download($1, 2)", [accepted.id]);
    assert.equal(await code(db.query("SELECT public.record_proposal_download($1, 1)", [accepted.id]), "finance v1"), "42501");
    assert.equal(await code(db.query("SELECT public.record_proposal_download($1, 1)", [draft.id]), "finance draft"), "42501");
    assert.equal(await code(create(db, { opportunity_id: draft.opp }), "finance create"), "42501");
    assert.equal(await code(save(db, draft.id, { title: "x y z" }), "finance save"), "42501");
    assert.equal(await code(handover(db, accepted.id, ids.c1, { project: {} }), "finance handover"), "42501");
    assert.equal((await one(db, "SELECT public.proposal_attention_count() AS n")).n, 0);
  });
  await asUser(db, ids.c1, async () => {
    assert.equal((await rows(db, "SELECT * FROM public.proposals")).length, 0);
    assert.equal((await rows(db, "SELECT * FROM public.proposal_items")).length, 0);
    for (const [sql, args] of [
      ["SELECT public.create_proposal($1::jsonb)", [JSON.stringify({ opportunity_id: draft.opp })]],
      ["SELECT public.submit_proposal($1, NULL)", [draft.id]],
      ["SELECT public.approve_proposal($1, NULL)", [draft.id]],
      ["SELECT public.record_proposal_download($1, 1)", [draft.id]],
      ["SELECT public.start_delivery_from_proposal($1, $2, '{\"project\":{}}'::jsonb)", [accepted.id, ids.c1]],
      ["SELECT public.revoke_proposal_acceptance($1, 'because I want to')", [accepted.id]],
      ["SELECT public.set_booking_opportunity(gen_random_uuid(), NULL)", []],
    ]) assert.equal(await code(db.query(sql, args), sql), "42501", sql);
  });
  await asUser(db, ids.staff2, async () => {
    // Any staff member may edit an opportunity's proposal (Phase 3 rule) ...
    await save(db, draft.id, { title: "Billing system proposal, edited by a colleague" });
    // ... but archiving, restoring, approving, revoking and the handover are administrator-only.
    assert.equal(await code(db.query("SELECT public.archive_proposal($1, 'duplicate record')", [draft.id]), "archive"), "42501");
    assert.equal(await code(handover(db, accepted.id, ids.c1, { project: {} }), "staff handover"), "42501");
    assert.equal(await code(db.query("SELECT public.revoke_proposal_acceptance($1, 'mistaken acceptance')", [accepted.id]), "revoke"), "42501");
    assert.equal(await code(db.query("SELECT public.assign_proposal_owner($1, $2, NULL)", [draft.id, ids.staff2]), "not owner"), "42501");
  });
});

test("tender proposals: only the tender's owner, team or an admin; business must take part; bid value untouched", async () => {
  const { db, ids } = await setup();
  let tender;
  let id;
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, `Tender Issuer ${rand()} (DEV test)`);
    tender = await db.query("SELECT public.save_tender(NULL, $1::jsonb, true) AS id", [JSON.stringify({
      tender_type: "rfq", title: "Event photography RFQ (DEV test)", organization_id: org, source: "email_invitation",
      lead_business: "capture_films", submission_deadline_at: "2027-06-30T10:00:00+03:00" })]).then((r) => r.rows[0].id);
    assert.match(await message(create(db, { tender_id: tender, business: "concepts_hub" }), "not taking part"), /taking part/);
    id = await create(db, { tender_id: tender, valid_until: VALID });
    const row = await proposal(db, id);
    assert.equal(row.business, "capture_films");
    assert.equal(row.organization_id, org);
  });
  await asUser(db, ids.staff2, async () => {
    assert.equal(await code(create(db, { tender_id: tender }), "not on team"), "42501");
    assert.equal(await code(save(db, id, { title: "Not my tender" }), "not on team"), "42501");
  });
  const t = await asService(db, () => one(db, "SELECT bid_value FROM public.tenders WHERE id = $1", [tender]));
  assert.equal(t.bid_value, null, "a proposal never writes the tender's bid value");
});

test("parent checks: open opportunity only, same organisation and business; the parent never changes", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const o = await opportunity(db, ids);
    assert.match(await message(create(db, {}), "no parent"), /opportunity or tender/);
    assert.match(await message(create(db, { opportunity_id: o.opp, business: "academy" }), "business"), /business/);
    const otherOrg = await saveOrg(db, `Other Org ${rand()} (DEV test)`);
    const otherContact = await saveContact(db, otherOrg, { full_name: "Other Person", email: `o.${rand()}@other.example` });
    assert.match(await message(create(db, { opportunity_id: o.opp, contact_id: otherContact }), "contact"), /addressee/);
    const id = await create(db, { opportunity_id: o.opp });
    await toProposalStage(db, o.opp);
    await move(db, o.opp, "lost", "price", "Went elsewhere");
    assert.match(await message(create(db, { opportunity_id: o.opp }), "closed opp"), /open opportunity/);
    assert.ok(id);
  });
  await db.exec("RESET ROLE");
  const [{ id }] = await rows(db, "SELECT id FROM public.proposals");
  await assert.rejects(db.query("UPDATE public.proposals SET business = 'academy' WHERE id = $1", [id]), /cannot change/);
});

test("copy a package once: lines and scope copied, currency must match, no live link", async () => {
  const { db, ids } = await setup();
  const pkg = await one(db, "SELECT id, currency FROM public.service_packages WHERE archived_at IS NULL ORDER BY name LIMIT 1");
  assert.ok(pkg, "a seeded package exists");
  await asUser(db, ids.staff, async () => {
    const o = await opportunity(db, ids);
    const id = await create(db, { opportunity_id: o.opp, currency: pkg.currency, package_id: pkg.id });
    const v = await version(db, id, 1);
    assert.equal(v.source_package_id, pkg.id);
    const n = (await rows(db, "SELECT * FROM public.proposal_items WHERE version_id = $1", [v.id])).length;
    const expected = (await asService(db, () => rows(db, "SELECT * FROM public.service_package_items WHERE package_id = $1", [pkg.id]))).length;
    assert.ok(expected > 0);
    assert.equal(n, expected);
    const other = pkg.currency === "UGX" ? "USD" : "UGX";
    const id2 = await create(db, { opportunity_id: o.opp, currency: other });
    assert.match(await message(db.query("SELECT public.copy_package_into_proposal($1, $2)", [id2, pkg.id]), "currency"), /priced in/);
  });
});

test("navigation count: admins see proposals awaiting approval; owners see their sent prices expiring within 7 days", async () => {
  const { db, ids } = await setup();
  let a;
  let b;
  await asUser(db, ids.staff, async () => {
    a = await readyDraft(db, ids);
    b = await readyDraft(db, ids);
    await submit(db, a.id);
    await save(db, b.id, { valid_until: addDays(kampalaToday(), 5) });
  });
  const count = (who) => asUser(db, who, () => one(db, "SELECT public.proposal_attention_count() AS n")).then((r) => r.n);
  assert.equal(await count(ids.admin), 1);
  assert.equal(await count(ids.staff), 0);
  await asUser(db, ids.admin, () => approve(db, b.id));
  await asUser(db, ids.staff, () => sent(db, b.id));
  const owner = (await proposal(db, b.id)).owner_id;
  assert.equal(owner, ids.staff);
  // Proposal b's owner is staff; it expires in 5 days, so staff sees 1.
  assert.equal(await asUser(db, ids.staff, () => one(db, "SELECT public.proposal_attention_count() AS n")).then((r) => r.n), 1);
});

// ── handover ─────────────────────────────────────────────────────────────────────────────────
async function acceptedProposal(db, ids) {
  let p;
  await asUser(db, ids.staff, async () => { p = await readyDraft(db, ids); await toProposalStage(db, p.opp); });
  await asUser(db, ids.admin, () => approve(db, p.id));
  await asUser(db, ids.staff, async () => {
    await sent(db, p.id);
    await respond(db, p.id, { outcome: "accepted", accepted_by_name: "Grace Test" });
    await move(db, p.opp, "won", "relationship", null, { confirmed_value: TOTALS.total, currency: "UGX" });
  });
  return p;
}
// Called outside asUser (as the database owner), so auth.users is readable.
const snapshot = (db) => (async () => ({
  users: (await one(db, "SELECT count(*)::int n FROM auth.users")).n,
  profiles: (await one(db, "SELECT count(*)::int n FROM public.profiles")).n,
  relationships: (await rows(db, "SELECT * FROM public.organization_businesses ORDER BY organization_id, business_code")),
  payments: (await one(db, "SELECT count(*)::int n FROM public.payments")).n,
}));

test("handover: existing client accounts only; draft project, draft invoice and draft agreement in one step", async () => {
  const { db, ids } = await setup();
  const p = await acceptedProposal(db, ids);
  const before = await snapshot(db);
  await asUser(db, ids.admin, async () => {
    assert.match(await message(handover(db, p.id, ids.staff, { project: {} }), "staff as client"), /existing, active client/);
    assert.match(await message(handover(db, p.id, ids.c1, {}), "nothing chosen"), /at least one/);
    assert.match(await message(handover(db, p.id, ids.c1, { project: {} }), "unlinked"), /link_needed/);
    assert.match(await message(handover(db, p.id, ids.c1, { invoice: {}, link_organization: true }), "invoice alone"), /needs the project/);
    const r = await handover(db, p.id, ids.c1, { link_organization: true, project: { target_date: "2027-06-30" },
      invoice: { due_date: "2027-02-15" }, agreement: { start_date: "2027-03-01", billing_cycle: "monthly", name: "Billing system support (DEV test)" } });
    assert.ok(r.project_id && r.invoice_id && r.agreement_id);
    assert.match(r.invoice_number, /^SCH-\d{4}-\d{4}$/);
    assert.match(await message(handover(db, p.id, ids.c1, { project: {} }), "repeat"), /already/);
    assert.match(await message(handover(db, p.id, ids.c1, { invoice: {} }), "repeat invoice"), /already/);
  });
  await db.exec("RESET ROLE");
  const project = await one(db, "SELECT * FROM public.projects WHERE proposal_id = $1", [p.id]);
  assert.equal(project.status, "quoted");
  assert.equal(project.opportunity_id, p.opp);
  assert.equal(project.client_id, ids.c1);
  const inv = await one(db, "SELECT * FROM public.invoices WHERE project_id = $1", [project.id]);
  assert.equal(inv.status, "draft");
  assert.equal(inv.currency, "UGX");
  assert.equal(inv.total, TOTALS.total, "the draft invoice totals match the accepted version");
  assert.equal((await rows(db, "SELECT * FROM public.invoice_line_items WHERE invoice_id = $1", [inv.id])).length, 4);
  const agr = await one(db, "SELECT * FROM public.service_agreements WHERE proposal_id = $1", [p.id]);
  assert.equal(agr.status, "draft");
  const charge = await one(db, "SELECT * FROM public.recurring_charges WHERE agreement_id = $1", [agr.id]);
  assert.equal(charge.amount, "33000001.00", "the charge is the net of the accepted version (tax is added on invoices)");
  const after = await snapshot(db);
  assert.equal(after.users, before.users, "no account was created");
  assert.equal(after.profiles, before.profiles);
  assert.deepEqual(after.relationships, before.relationships, "organization_businesses is unchanged");
  assert.equal(after.payments, before.payments);
  assert.equal((await one(db, "SELECT organization_id FROM public.profiles WHERE id = $1", [ids.c1])).organization_id, p.org,
    "the account was linked because the administrator ticked it");
  assert.equal((await rows(db, "SELECT * FROM public.organization_contacts WHERE profile_id = $1", [ids.c1])).length, 0,
    "linking from the handover creates no contact");
  const events = (await history(db, p.id)).map((h) => h.event);
  assert.equal(events.filter((e) => e === "handover").length, 1);
  assert.equal(events.filter((e) => e === "delivery_record_created").length, 3);
  assert.equal((await audit(db, "proposal.handover")).length, 1);

  // The links cannot be set or changed except by the handover, and they stick.
  await assert.rejects(db.query("UPDATE public.projects SET proposal_id = NULL WHERE id = $1", [project.id]), /cannot change/);
  await assert.rejects(db.query("UPDATE public.projects SET client_id = $2 WHERE id = $1", [project.id, ids.c2]), /cannot change/);
  await assert.rejects(db.query("INSERT INTO public.projects (client_id, title, opportunity_id) VALUES ($1, 'x', $2)", [ids.c1, p.opp]), /handover only/);
  await db.query("UPDATE public.projects SET progress_percent = 10 WHERE id = $1", [project.id]);

  await asUser(db, ids.admin, async () => {
    // R21: the won opportunity cannot be reopened now; R20: the acceptance cannot be revoked.
    assert.match(await message(db.query("SELECT public.reopen_opportunity($1, NULL, 'Client changed their mind')", [p.opp]), "reopen"), /delivery_started/);
    assert.match(await message(db.query("SELECT public.revoke_proposal_acceptance($1, 'Mistaken acceptance record')", [p.id]), "revoke"), /stands/);
    assert.match(await message(db.query("SELECT public.archive_proposal($1, 'tidy up')", [p.id]), "archive accepted"), /stays on record/);
  });
});

test("handover refuses a client account linked to another organisation; revoking works before any handover", async () => {
  const { db, ids } = await setup();
  const p = await acceptedProposal(db, ids);
  let other;
  await asUser(db, ids.admin, async () => {
    other = await saveOrg(db, `Another Client Org ${rand()} (DEV test)`);
    await db.query("SELECT public.link_client_to_organization($1, $2, false)", [ids.c2, other]);
    assert.match(await message(handover(db, p.id, ids.c2, { project: {} }), "other org"), /another organisation/);
    assert.match(await message(db.query("SELECT public.revoke_proposal_acceptance($1, 'short')", [p.id]), "short reason"), /10 characters/);
    await db.query("SELECT public.revoke_proposal_acceptance($1, 'Recorded against the wrong client')", [p.id]);
  });
  const row = await proposal(db, p.id);
  assert.equal(row.status, "sent");
  assert.equal(row.accepted_version, null);
  assert.ok((await history(db, p.id)).some((h) => h.event === "acceptance_revoked"));
  await asUser(db, ids.admin, async () => {
    // With no accepted proposal and no delivery records, the won opportunity can be reopened again (Phase 3).
    await db.query("SELECT public.reopen_opportunity($1, 'negotiation', 'Acceptance was recorded by mistake')", [p.opp]);
  });
});

test("bookings: linked to an opportunity only through the function, checked against the client's organisation", async () => {
  const { db, ids } = await setup();
  let o;
  await asUser(db, ids.staff, async () => { o = await opportunity(db, ids, "capture_films"); });
  await db.exec("RESET ROLE");
  const booking = await one(db, "INSERT INTO public.bookings (client_id, type, title) VALUES ($1, 'custom_request', 'Launch event (DEV test)') RETURNING id", [ids.c1]);
  await assert.rejects(db.query("UPDATE public.bookings SET opportunity_id = $2 WHERE id = $1", [booking.id, o.opp]), /opportunity page/);
  await asUser(db, ids.staff, async () => {
    await db.query("SELECT public.set_booking_opportunity($1, $2)", [booking.id, o.opp]);
    await db.query("SELECT public.set_booking_opportunity($1, NULL)", [booking.id]);
    await db.query("SELECT public.set_booking_opportunity($1, $2)", [booking.id, o.opp]);
  });
  assert.equal((await one(db, "SELECT opportunity_id FROM public.bookings WHERE id = $1", [booking.id])).opportunity_id, o.opp);
  assert.equal((await audit(db, "booking.opportunity_linked")).length, 3);
  await asUser(db, ids.admin, async () => {
    const other = await saveOrg(db, `Elsewhere Ltd ${rand()} (DEV test)`);
    await db.query("SELECT public.link_client_to_organization($1, $2, false)", [ids.c1, other]);
  });
  await asUser(db, ids.staff, async () => {
    await db.query("SELECT public.set_booking_opportunity($1, NULL)", [booking.id]);
    assert.match(await message(db.query("SELECT public.set_booking_opportunity($1, $2)", [booking.id, o.opp]), "other org"), /another organisation/);
  });
});

test("signed copy: accepted proposals only, stored under the proposal, recorded once, downloads audited", async () => {
  const { db, ids } = await setup();
  const p = await acceptedProposal(db, ids);
  const path = `${p.id}/signed-acceptance-DEV-test.pdf`;
  await asUser(db, ids.staff, async () => {
    const reg = (pp) => db.query("SELECT public.register_proposal_signed_copy($1, $2, 'signed.pdf', $3, 2048)", [p.id, pp, "b".repeat(64)]);
    assert.match(await message(reg(`${crypto.randomUUID()}/x.pdf`), "other folder"), /under this proposal/);
    assert.match(await message(reg(`${p.id}/x.docx`), "not pdf"), /PDF/);
    assert.match(await message(reg(`${p.id}/../x.pdf`), "traversal"), /under this proposal/);
    await reg(path);
    assert.match(await message(reg(path), "twice"), /already/);
    assert.equal((await one(db, "SELECT public.record_proposal_signed_copy_download($1) AS p", [p.id])).p, path);
  });
  await asUser(db, ids.finance, async () => {
    assert.equal((await one(db, "SELECT public.record_proposal_signed_copy_download($1) AS p", [p.id])).p, path);
  });
  await asUser(db, ids.c1, async () => {
    assert.equal(await code(db.query("SELECT public.record_proposal_signed_copy_download($1)", [p.id]), "client"), "42501");
  });
  assert.equal((await audit(db, "proposal.signed_copy_downloaded")).length, 2);
});

// ── rollbacks ────────────────────────────────────────────────────────────────────────────────
const down = (n) => readFileSync(new URL(`../supabase/migrations/down/${n}.down.sql`, import.meta.url), "utf8");

test("down migrations refuse while data or links exist, never touch the bucket, and reverse cleanly when empty", async () => {
  {
    const { db, ids } = await setup();
    const p = await acceptedProposal(db, ids);
    await asUser(db, ids.admin, () => handover(db, p.id, ids.c1, { link_organization: true, project: {} }));
    await db.exec("RESET ROLE");
    await assert.rejects(db.exec(down("069_delivery_links")), /linked to opportunities or proposals/);
    await db.exec("ROLLBACK").catch(() => {});
    await db.exec(down("070_proposal_documents"));
    await assert.rejects(db.exec(down("067_proposals")), /Proposals exist/);
    await db.exec("ROLLBACK").catch(() => {});
    assert.ok(await one(db, "SELECT 1 AS ok FROM storage.buckets WHERE id = 'proposal-documents'"));
  }
  {
    const { db } = await setup();
    const tablesBefore = await rows(db, "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('bookings', 'projects', 'service_agreements') ORDER BY 1, 2");
    for (const n of ["071_reports", "070_proposal_documents", "069_delivery_links", "068_proposal_functions", "067_proposals"]) await db.exec(down(n));
    const left = await rows(db, "SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND (proname LIKE '%proposal%' OR proname LIKE '%delivery_link%') AND proname <> 'log_provider_operation_proposal_audit'");
    assert.deepEqual(left, []);
    assert.equal((await one(db, "SELECT to_regclass('public.proposals') AS t")).t, null);
    const cols = await rows(db, "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('bookings', 'projects', 'service_agreements') AND column_name IN ('opportunity_id', 'proposal_id')");
    assert.deepEqual(cols, []);
    assert.ok(tablesBefore.length > 0);
    assert.ok(await one(db, "SELECT 1 AS ok FROM storage.buckets WHERE id = 'proposal-documents'"), "the bucket is left in place");
    // Phase 5 rolls back cleanly afterwards.
    for (const n of ["066_tender_activity_links", "065_tender_functions", "064_tender_documents", "063_tenders"]) await db.exec(down(n));
  }
});
