// Server actions for the sales pipeline (lib/actions/pipeline.ts), run for real against
// the migrations in PGlite. Checks the application-level role gate (finance, clients and
// signed-out callers refused; admin-only reopen, reassignment and transition switches),
// input validation, readable messages for refused moves, and graceful duplicate handling.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./helpers/bizdev-loader.mjs", import.meta.url);

import { createDb, seed } from "./helpers/db.mjs";
import { __setDb, __setUser } from "./helpers/bizdev-supabase-stub.mjs";

const P = await import("../lib/actions/pipeline.ts");
const L = await import("../lib/actions/sales-leads.ts");
const O = await import("../lib/actions/organisations.ts");
const FIN = "00000000-0000-0000-0000-0000000000f1";

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
  `);
  __setDb(db);
  return { db, ids: { ...ids, finance: FIN } };
}
const count = async (db, t) => (await db.query(`SELECT count(*)::int AS n FROM public.${t}`)).rows[0].n;
const opp = async (db, id) => (await db.query("SELECT * FROM public.opportunities WHERE id = $1", [id])).rows[0];

async function qualifiedLead(ids, businesses = ["capture_films", "creative_hub"]) {
  __setUser(ids.staff);
  const org = await O.saveOrganisation(null, { name: `Rwenzori Lodge ${Math.random().toString(36).slice(2, 6)}` }, true);
  assert.ok(org.id, org.error);
  const lead = await L.saveSalesLead(null, {
    title: "Lodge reopening", source: "referral", organization_id: org.id, owner_id: ids.staff,
    needs: "A reopening film and a printed brochure.", next_action: "Call the manager", next_action_on: "2027-01-10",
    businesses: businesses.map((b, i) => ({ business: b, services: null, is_primary: i === 0 })),
  }, true);
  assert.ok(lead.id, lead.error);
  assert.ok((await L.setSalesLeadFit(lead.id, { fit_need: "strong", fit_service: "strong" })).success);
  const q = await L.setSalesLeadStatus(lead.id, { status: "qualified" });
  assert.ok(q.success, q.error);
  return { lead: lead.id, org: org.id };
}

test("finance, clients and signed-out callers are refused by every pipeline action; nothing is written", async () => {
  const { db, ids } = await setup();
  const { lead } = await qualifiedLead(ids);
  __setUser(ids.staff);
  const { created } = await P.convertLeadToOpportunities(lead, [{ business: "capture_films", title: "Lodge film" }]);
  const id = created[0].id;
  for (const who of [ids.finance, ids.c1, null]) {
    __setUser(who);
    const results = [
      await P.previewConversion(lead),
      await P.convertLeadToOpportunities(lead, [{ business: "creative_hub", title: "Brochure" }]),
      await P.saveOpportunity(id, { notes: "x" }),
      await P.setOpportunityValue(id, { status: "estimated", estimated: "5", currency: "UGX" }),
      await P.moveOpportunity(id, { stage: "discovery" }),
      await P.stageGaps(id, "won"),
      await P.reopenOpportunity(id, { reason: "A long enough reason" }),
      await P.assignOpportunityOwner(id, ids.staff),
      await P.claimOpportunity(id),
      await P.setOpportunityCollaborators(id, []),
      await P.setStageTransition("solution", "won", true, false),
    ];
    for (const r of results) assert.match(r.error ?? "", /permission|administrator/, String(who));
  }
  assert.equal(await count(db, "opportunities"), 1);
  assert.equal((await opp(db, id)).notes, null);
});

test("conversion through the actions: preview, create, a repeat is refused gracefully with the existing business", async () => {
  const { db, ids } = await setup();
  const { lead } = await qualifiedLead(ids);
  __setUser(ids.staff);
  const { preview } = await P.previewConversion(lead);
  assert.equal(preview.eligible, true);
  const rows = preview.rows.map((r) => ({ ...r }));
  const first = await P.convertLeadToOpportunities(lead, rows.slice(0, 1));
  assert.equal(first.success, true);
  assert.match(first.created[0].reference, /^OPP-\d{4}-0001$/);
  const again = await P.convertLeadToOpportunities(lead, rows);
  assert.deepEqual(again.existing, ["capture_films"]);
  assert.match(again.error, /nothing was created/);
  assert.equal(await count(db, "opportunities"), 1);
  assert.match((await P.convertLeadToOpportunities(lead, [])).error, /at least one business/);
});

test("stage moves through the actions: missing details are listed in words; refused moves explain who manages them", async () => {
  const { db, ids } = await setup();
  const { lead } = await qualifiedLead(ids, ["academy"]);
  __setUser(ids.staff);
  const { created } = await P.convertLeadToOpportunities(lead, [{ business: "academy", title: "Staff course" }]);
  const id = created[0].id;
  const r = await P.moveOpportunity(id, { stage: "discovery" });
  assert.deepEqual(r.gaps, ["owner", "next_action"]);
  assert.equal(r.error, "Still needed for this stage: an owner; a next action and its date.");
  assert.deepEqual((await P.stageGaps(id, "discovery")).gaps, ["owner", "next_action"]);
  assert.ok((await P.claimOpportunity(id)).success);
  assert.ok((await P.saveOpportunity(id, { next_action: "Book a call", next_action_on: "2027-01-12" })).success);
  assert.ok((await P.moveOpportunity(id, { stage: "discovery" })).success);
  assert.match((await P.moveOpportunity(id, { stage: "won", reason: "price", confirmed_value: "100", currency: "USD" })).error,
    /not permitted\. An administrator manages/);
  assert.match((await P.moveOpportunity(id, { stage: "lost", reason: "other", note: "no" })).error, /Explain the reason/);
  assert.ok((await P.moveOpportunity(id, { stage: "closed", reason: "duplicate" })).success);
  assert.equal((await opp(db, id)).outcome, "closed");
  assert.match((await P.setOpportunityValue(id, { status: "estimated", estimated: "5", currency: "UGX" })).error, /reopen/);
});

test("ownership and admin-only actions: staff claim; staff cannot reassign, reopen or change transitions", async () => {
  const { db, ids } = await setup();
  const { lead } = await qualifiedLead(ids, ["creative_hub"]);
  __setUser(ids.staff);
  const { created } = await P.convertLeadToOpportunities(lead, [{ business: "creative_hub", title: "Brochure" }]);
  const id = created[0].id;
  assert.ok((await P.claimOpportunity(id)).success);
  assert.equal((await opp(db, id)).owner_id, ids.staff);
  assert.match((await P.assignOpportunityOwner(id, ids.admin)).error, /Only an administrator can reassign/);
  assert.ok((await P.moveOpportunity(id, { stage: "lost", reason: "timing" })).success);
  assert.equal((await P.reopenOpportunity(id, { reason: "They came back with budget" })).error, "Only an administrator can do this.");
  assert.equal((await P.setStageTransition("solution", "won", true, false)).error, "Only an administrator can do this.");

  __setUser(ids.admin);
  assert.match((await P.reopenOpportunity(id, { reason: "short" })).error, /10 characters/);
  // It was lost from Opened, so it reopens to Discovery, which needs a next action first.
  assert.equal((await P.reopenOpportunity(id, { reason: "They came back with budget" })).error,
    "Still needed to reopen at that stage: a next action and its date.");
  assert.ok((await P.saveOpportunity(id, { next_action: "Call the manager", next_action_on: "2027-01-20" })).success);
  assert.ok((await P.reopenOpportunity(id, { reason: "They came back with budget" })).success);
  assert.ok((await P.assignOpportunityOwner(id, ids.admin, "Taking over")).success);
  assert.ok((await P.setStageTransition("solution", "won", true, false)).success);
  assert.match((await P.setStageTransition("discovery", "lost", false, false)).error, /fixed rule/);
  assert.match((await P.setStageTransition("negotiation", "discovery", true, false)).error, /always needs a note/);
  const o = await opp(db, id);
  assert.deepEqual([o.outcome, o.owner_id], ["open", ids.admin]);
});

test("values and collaborators through the actions; a converted business cannot be removed from the lead", async () => {
  const { db, ids } = await setup();
  const { lead } = await qualifiedLead(ids);
  __setUser(ids.staff);
  const { created } = await P.convertLeadToOpportunities(lead, [{ business: "capture_films", title: "Lodge film", owner_id: ids.staff }]);
  const id = created[0].id;
  assert.match((await P.setOpportunityValue(id, { status: "estimated", estimated: "abc", currency: "UGX" })).error, /amount/);
  assert.ok((await P.setOpportunityValue(id, { status: "estimated", estimated: "12,000,000", currency: "UGX" })).success);
  assert.match((await P.setOpportunityValue(id, { status: "estimated", estimated: "3000", currency: "USD" })).error, /why/);
  assert.ok((await P.setOpportunityValue(id, { status: "estimated", estimated: "3000", currency: "USD", note: "Priced in dollars" })).success);
  assert.ok((await P.setOpportunityCollaborators(id, [ids.admin])).success);
  assert.match((await P.setOpportunityCollaborators(id, [ids.staff])).error, /owner/);
  assert.equal(await count(db, "opportunity_collaborators"), 1);
  const r = await L.setSalesLeadBusinesses(lead, [{ business: "creative_hub", is_primary: true }]);
  assert.equal(r.error, "A business that already has an opportunity cannot be removed from this lead.");
  assert.match((await L.setSalesLeadStatus(lead, { status: "on_hold", reason: "timing" })).error, /must stay qualified/);
});
