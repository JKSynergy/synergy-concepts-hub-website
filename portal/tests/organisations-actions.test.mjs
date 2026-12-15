// Server actions for organisations and contacts (lib/actions/organisations.ts), run for real
// against the migrations in PGlite. Checks the application-level role gate, input validation,
// the duplicate-review flow, and that the database functions still enforce the same rules.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./helpers/bizdev-loader.mjs", import.meta.url);

import { createDb, seed } from "./helpers/db.mjs";
import { __setDb, __setUser } from "./helpers/bizdev-supabase-stub.mjs";

const A = await import("../lib/actions/organisations.ts");
const FIN = "00000000-0000-0000-0000-0000000000f1";

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
    UPDATE public.profiles SET company_name = 'Speke Resort Ltd', full_name = 'Joan A' WHERE id = '${ids.c1}';
  `);
  __setDb(db);
  return { db, ids: { ...ids, finance: FIN } };
}
const count = async (db, t) => (await db.query(`SELECT count(*)::int AS n FROM public.${t}`)).rows[0].n;

test("finance, clients and signed-out callers are refused before anything is written", async () => {
  const { db, ids } = await setup();
  for (const who of [ids.finance, ids.c1, null]) {
    __setUser(who);
    const r = await A.saveOrganisation(null, { name: "Speke Resort" });
    assert.match(r.error ?? "", /permission/, String(who));
    assert.match((await A.saveContact(null, ids.c1, { full_name: "Joan" })).error ?? "", /permission/);
  }
  assert.equal(await count(db, "organizations"), 0);
});

test("staff create an organisation; invalid input is rejected with readable messages", async () => {
  const { db, ids } = await setup();
  __setUser(ids.staff);
  const bad = await A.saveOrganisation(null, { name: "X", public_email: "not-an-email", website: "nope", latitude: "200" });
  assert.match(bad.error, /name/);
  assert.match(bad.error, /email/);
  assert.match(bad.error, /website/);
  assert.match(bad.error, /Latitude/);

  const ok = await A.saveOrganisation(null, {
    name: "Speke Resort Munyonyo", kind: "organisation", sector: "hospitality", website: "spekeresort.com",
    social_links: { facebook: "facebook.com/spekeresort" }, district: "Kampala",
  });
  assert.equal(ok.success, true);
  const row = (await db.query(`SELECT website, social_links, created_by FROM public.organizations WHERE id = $1`, [ok.id])).rows[0];
  assert.equal(row.website, "https://spekeresort.com");
  assert.deepEqual(row.social_links, { facebook: "https://facebook.com/spekeresort" });
  assert.equal(row.created_by, ids.staff);
});

test("a likely duplicate comes back for review, and is created only when the person confirms", async () => {
  const { db, ids } = await setup();
  __setUser(ids.staff);
  const first = await A.saveOrganisation(null, { name: "Speke Resort (U) Ltd" });
  const again = await A.saveOrganisation(null, { name: "SPEKE RESORT LIMITED" });
  assert.equal(again.success, undefined);
  assert.equal(again.duplicates?.length, 1);
  assert.equal(again.duplicates[0].id, first.id);
  assert.deepEqual(again.duplicates[0].reasons, ["same_name"]);
  assert.equal(await count(db, "organizations"), 1, "nothing is saved until confirmed");
  const confirmed = await A.saveOrganisation(null, { name: "SPEKE RESORT LIMITED" }, true);
  assert.equal(confirmed.success, true);
  assert.equal(await count(db, "organizations"), 2);
});

test("contacts and business relationships through the actions", async () => {
  const { db, ids } = await setup();
  __setUser(ids.staff);
  const org = await A.saveOrganisation(null, { name: "Makerere University" });
  assert.match((await A.saveContact(null, org.id, { full_name: "Dr K", email: "bad" })).error, /email/);
  const c = await A.saveContact(null, org.id, { full_name: "Dr Kato", email: "kato@mak.ac.ug", contact_role: "decision_maker" });
  assert.equal(c.success, true);
  assert.match((await A.saveContact(null, org.id, { full_name: "Kato Again", email: "KATO@mak.ac.ug" })).error, /already has a contact/);
  assert.equal((await A.setOrganisationBusiness(org.id, { business: "academy", status: "prospect", owner: ids.staff, notes: "Partnership" })).success, true);
  assert.match((await A.setOrganisationBusiness(org.id, { business: "bakery", status: "prospect", owner: "", notes: "" })).error, /Synergy business/);
  assert.match((await A.removeOrganisationBusiness(org.id, "academy")).error, /administrator/);
  assert.equal((await A.setContactArchived(c.id, org.id, true)).success, true);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM public.organization_contacts WHERE archived_at IS NOT NULL")).rows[0].n, 1);
});

test("merge, archive and client-account linking are admin-only, in the action and in the database", async () => {
  const { db, ids } = await setup();
  __setUser(ids.staff);
  const a = await A.saveOrganisation(null, { name: "Speke Resort" });
  const b = await A.saveOrganisation(null, { name: "Speke Resort Munyonyo" }, true);
  assert.match((await A.mergeOrganisation(b.id, a.id, "Same resort")).error, /administrator/);
  assert.match((await A.setOrganisationArchived(a.id, true)).error, /administrator/);
  assert.match((await A.linkClientAccount(ids.c1, a.id)).error, /administrator/);
  assert.match((await A.createOrganisationFromClients([ids.c1], { name: "Speke", kind: "organisation" })).error, /administrator/);

  __setUser(ids.admin);
  assert.match((await A.mergeOrganisation(b.id, a.id, "")).error, /reason/);
  assert.equal((await A.mergeOrganisation(b.id, a.id, "Same resort, entered twice")).success, true);
  assert.equal((await db.query("SELECT merged_into_id FROM public.organizations WHERE id = $1", [b.id])).rows[0].merged_into_id, a.id);

  const usersBefore = await count(db, "profiles");
  assert.equal((await A.linkClientAccount(ids.c1, a.id, true)).success, true);
  assert.equal(await count(db, "profiles"), usersBefore, "linking never creates an account");
  assert.equal((await db.query("SELECT organization_id FROM public.profiles WHERE id = $1", [ids.c1])).rows[0].organization_id, a.id);
  assert.equal((await A.unlinkClientAccount(ids.c1, a.id)).success, true);
});

test("backfill: creating an organisation from client accounts goes through duplicate review too", async () => {
  const { db, ids } = await setup();
  __setUser(ids.admin);
  const existing = await A.saveOrganisation(null, { name: "Speke Resort" });
  const dup = await A.createOrganisationFromClients([ids.c1], { name: "Speke Resort Ltd", kind: "organisation" });
  assert.equal(dup.duplicates?.[0]?.id, existing.id);
  assert.equal((await db.query("SELECT organization_id FROM public.profiles WHERE id = $1", [ids.c1])).rows[0].organization_id, null);
  const made = await A.createOrganisationFromClients([ids.c1], { name: "Speke Resort Ltd", kind: "organisation" }, true);
  assert.equal(made.success, true);
  assert.equal((await db.query("SELECT organization_id FROM public.profiles WHERE id = $1", [ids.c1])).rows[0].organization_id, made.id);
  assert.match((await A.createOrganisationFromClients(["not-a-uuid"], { name: "X Y", kind: "organisation" })).error, /client account/);
});

test("editing an organisation that does not exist gives a plain message", async () => {
  const { ids } = await setup();
  __setUser(ids.staff);
  const r = await A.saveOrganisation("00000000-0000-4000-8000-000000000999", { name: "Ghost Org" });
  assert.equal(r.error, "Organisation not found");
});
