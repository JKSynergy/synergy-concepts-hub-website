// Server actions for sales leads (lib/actions/sales-leads.ts), run for real against the
// migrations in PGlite. Checks the application-level role gate, input validation, readable
// error messages, the duplicate and qualification flows, and that the database still
// enforces the same rules.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./helpers/bizdev-loader.mjs", import.meta.url);

import { createDb, seed } from "./helpers/db.mjs";
import { __setDb, __setUser } from "./helpers/bizdev-supabase-stub.mjs";

const A = await import("../lib/actions/sales-leads.ts");
const O = await import("../lib/actions/organisations.ts");
const FIN = "00000000-0000-0000-0000-0000000000f1";

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
  `);
  const enquiry = (await db.query(`INSERT INTO public.leads (name, email, phone, service_interest, source, status)
    VALUES ('Paul Ssali', 'paul@kabira.example', '+256 701 000333', 'event_coverage', 'marketing_site', 'new') RETURNING id`)).rows[0].id;
  __setDb(db);
  return { db, ids: { ...ids, finance: FIN, enquiry } };
}
const count = async (db, t) => (await db.query(`SELECT count(*)::int AS n FROM public.${t}`)).rows[0].n;
const row = async (db, id) => (await db.query("SELECT * FROM public.sales_leads WHERE id = $1", [id])).rows[0];

test("finance, clients and signed-out callers are refused before anything is written", async () => {
  const { db, ids } = await setup();
  __setUser(ids.staff);
  const { id } = await A.saveSalesLead(null, { title: "Existing lead", source: "referral" });
  for (const who of [ids.finance, ids.c1, null]) {
    __setUser(who);
    const results = [
      await A.saveSalesLead(null, { title: "Sneaky", source: "other" }),
      await A.saveSalesLead(id, { title: "Changed" }),
      await A.startQualificationFromEnquiry(ids.enquiry),
      await A.linkSalesLeadOrganisation(id, null),
      await A.setSalesLeadBusinesses(id, []),
      await A.setSalesLeadStatus(id, { status: "assessing" }),
      await A.setSalesLeadFit(id, { fit_need: "weak" }),
      await A.verifySalesLeadInfo(id),
      await A.setSalesLeadArchived(id, true),
    ];
    for (const r of results) assert.match(r.error ?? "", /permission|administrator/, String(who));
  }
  assert.equal(await count(db, "sales_leads"), 1);
  assert.equal((await row(db, id)).title, "Existing lead");
});

test("staff cannot archive; an administrator can", async () => {
  const { db, ids } = await setup();
  __setUser(ids.staff);
  const { id } = await A.saveSalesLead(null, { title: "Spam lead", source: "social_media" });
  assert.equal((await A.setSalesLeadArchived(id, true)).error, "Only an administrator can do this.");
  assert.equal((await row(db, id)).archived_at, null);
  __setUser(ids.admin);
  assert.equal((await A.setSalesLeadArchived(id, true)).success, true);
  assert.ok((await row(db, id)).archived_at);
  __setUser(ids.staff);
  assert.match((await A.setSalesLeadStatus(id, { status: "assessing" })).error, /archived/);
});

test("full workflow through the actions; section edits keep the other fields", async () => {
  const { db, ids } = await setup();
  __setUser(ids.staff);
  const org = await O.saveOrganisation(null, { name: "Kabira Country Club" });
  const bad = await A.saveSalesLead(null, { title: "x", source: "nowhere" });
  assert.match(bad.error, /few words/);

  const { id } = await A.saveSalesLead(null, {
    title: "Members' event coverage", source: "direct_outreach", organization_id: org.id,
    businesses: [{ business: "capture_films", services: "Event video", is_primary: true }],
  });
  assert.ok(id);
  // A section edit: only needs and owner sent.
  assert.equal((await A.saveSalesLead(id, { needs: "Quarterly event coverage", owner_id: ids.staff })).success, true);
  let l = await row(db, id);
  assert.deepEqual([l.title, l.source, l.organization_id, l.needs, l.owner_id],
    ["Members' event coverage", "direct_outreach", org.id, "Quarterly event coverage", ids.staff]);

  const notReady = await A.setSalesLeadStatus(id, { status: "qualified" });
  assert.match(notReady.error, /^Still needed to qualify: Record the next action; Set the next action date; Assess Need; Assess Service fit\.$/);
  assert.deepEqual(notReady.gaps, ["next_action", "next_action_date", "fit_need", "fit_service"]);

  await A.saveSalesLead(id, { next_action: "Send a proposal outline", next_action_on: "2027-01-15" });
  assert.equal((await A.setSalesLeadFit(id, { fit_need: "strong", fit_service: "strong", fit_budget: "partial" })).success, true);
  assert.equal((await A.setSalesLeadStatus(id, { status: "qualified" })).success, true);
  l = await row(db, id);
  assert.equal(l.status, "qualified");
  assert.equal(l.fit_band, "possible");

  const keep = await A.saveSalesLead(id, { owner_id: "" });
  assert.match(keep.error, /qualified lead must keep/);
  const hold = await A.setSalesLeadStatus(id, { status: "on_hold" });
  assert.match(hold.error, /why the lead is on hold/);
  assert.equal((await A.setSalesLeadStatus(id, { status: "on_hold", reason: "timing", note: "After the AGM" })).success, true);
});

test("fit override needs a reason; the computed band is kept", async () => {
  const { db, ids } = await setup();
  __setUser(ids.staff);
  const { id } = await A.saveSalesLead(null, { title: "Academy short course", source: "event" });
  assert.match((await A.setSalesLeadFit(id, { fit_override: "strong" })).error, /Explain why/);
  assert.equal((await A.setSalesLeadFit(id, { fit_need: "strong", fit_override: "strong", fit_override_reason: "Long-standing partner" })).success, true);
  const l = await row(db, id);
  assert.deepEqual([l.fit_band, l.fit_band_effective], ["insufficient", "strong"]);
});

test("Qualify on an enquiry is repeatable and returns the same lead; nothing personal is copied", async () => {
  const { db, ids } = await setup();
  __setUser(ids.staff);
  const a = await A.startQualificationFromEnquiry(ids.enquiry);
  const b = await A.startQualificationFromEnquiry(ids.enquiry);
  assert.equal(a.id, b.id);
  assert.equal(await count(db, "sales_leads"), 1);
  assert.equal(await count(db, "organization_contacts"), 0);
  const l = await row(db, a.id);
  assert.equal(l.title, "Website enquiry: event coverage");

  const org = await O.saveOrganisation(null, { name: "Kabira Country Club" });
  const linked = await A.linkSalesLeadOrganisation(a.id, org.id, { addEnquirer: true });
  assert.equal(linked.success, true);
  assert.ok(linked.id, "the new contact's id is returned");
  assert.equal(await count(db, "organization_contacts"), 1);
  assert.equal(await count(db, "profiles"), 5, "no profile created");
});

test("duplicates come back for review and are created only when confirmed", async () => {
  const { db, ids } = await setup();
  __setUser(ids.staff);
  const org = await O.saveOrganisation(null, { name: "Speke Resort" });
  const first = await A.saveSalesLead(null, { title: "Conference video", source: "referral", organization_id: org.id,
    businesses: [{ business: "capture_films", is_primary: true }] });
  const dup = await A.saveSalesLead(null, { title: "Wedding package", source: "referral", organization_id: org.id,
    businesses: [{ business: "capture_films", is_primary: true }] });
  assert.equal(dup.error, undefined);
  assert.deepEqual(dup.duplicates.map((d) => d.id), [first.id]);
  assert.equal(await count(db, "sales_leads"), 1);
  const ok = await A.saveSalesLead(null, { title: "Wedding package", source: "referral", organization_id: org.id,
    businesses: [{ business: "capture_films", is_primary: true }] }, true);
  assert.equal(ok.success, true);
  assert.equal(await count(db, "sales_leads"), 2);

  const other = await A.saveSalesLead(null, { title: "Loose lead", source: "research" });
  const link = await A.linkSalesLeadOrganisation(other.id, org.id);
  assert.equal(link.duplicates.length, 2, "linking also warns");
  assert.equal((await A.linkSalesLeadOrganisation(other.id, org.id, { confirmDuplicate: true })).success, true);
});

test("businesses: exactly one primary, readable errors", async () => {
  const { ids } = await setup();
  __setUser(ids.staff);
  const { id } = await A.saveSalesLead(null, { title: "Brand refresh", source: "walk_in" });
  assert.match((await A.setSalesLeadBusinesses(id, [{ business: "creative_hub" }])).error, /one primary/);
  assert.equal((await A.setSalesLeadBusinesses(id, [{ business: "creative_hub", is_primary: true }, { business: "concepts_hub", services: "Website" }])).success, true);
  assert.equal((await A.setSalesLeadBusinesses(id, [])).success, true, "a lead that is not qualified may have none");
});
