// Client Acquisition Phase 0 + 1 (migrations 051-053) against the real migrations in PGlite:
// business units, organisations, contacts, duplicate detection, merge, client-account
// linking and the backfill review data. RLS, role checks and audit are exercised as the
// signed-in roles would hit them.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createDb, asService, asUser, rejects, seed } from "./helpers/db.mjs";

const FIN = "00000000-0000-0000-0000-0000000000f1";

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
    UPDATE public.profiles SET company_name = 'Serena Hotels (U) Ltd', full_name = 'Amina K', phone = '+256 772 000111'
      WHERE id = '${ids.c1}';
    UPDATE public.profiles SET company_name = 'SERENA HOTELS LIMITED', full_name = 'Brian O' WHERE id = '${ids.c2}';
  `);
  return { db, ids: { ...ids, finance: FIN } };
}

const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const save = (db, p, { id = null, confirm = false } = {}) =>
  db.query("SELECT public.save_organization($1, $2::jsonb, $3) AS id", [id, JSON.stringify(p), confirm]).then((r) => r.rows[0].id);
const saveContact = (db, org, p, id = null) =>
  db.query("SELECT public.save_organization_contact($1, $2, $3::jsonb) AS id", [id, org, JSON.stringify(p)]).then((r) => r.rows[0].id);
const audit = (db, action) =>
  asService(db, () => db.query("SELECT * FROM public.audit_logs WHERE action = $1 ORDER BY created_at", [action])).then((r) => r.rows);

test("051: four business units, readable by admin and staff only, never writable by signed-in users", async () => {
  const { db, ids } = await setup();
  const codes = (await asUser(db, ids.staff, () => db.query("SELECT code FROM public.business_units ORDER BY position"))).rows.map((r) => r.code);
  assert.deepEqual(codes, ["concepts_hub", "capture_films", "creative_hub", "academy"]);
  for (const who of [ids.finance, ids.c1]) {
    const n = (await asUser(db, who, () => db.query("SELECT count(*)::int AS n FROM public.business_units"))).rows[0].n;
    assert.equal(n, 0, "finance and clients see no business units");
  }
  await asUser(db, ids.admin, () => rejects(db.query("INSERT INTO public.business_units (code, name, short_name, position) VALUES ('x','X ltd','X',9)"), "admin insert"));
  await rejects(db.query("INSERT INTO public.business_units (code, name, short_name, position) VALUES ('shop','Shop','Shop',5)"), "code outside the closed list");
});

test("052: existing client accounts are untouched and unlinked after the migration", async () => {
  const { db, ids } = await setup();
  const r = await one(db, "SELECT count(*)::int AS n, count(organization_id)::int AS linked FROM public.profiles WHERE role = 'client'");
  assert.equal(r.n, 2);
  assert.equal(r.linked, 0, "no client is linked automatically");
  assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.organizations")).n, 0, "no organisation is created automatically");
  const c1 = await one(db, `SELECT company_name, full_name FROM public.profiles WHERE id = '${ids.c1}'`);
  assert.equal(c1.company_name, "Serena Hotels (U) Ltd");
});

test("normalisation helpers match names, websites and phone numbers the way people write them", async () => {
  const { db } = await setup();
  const r = await one(db, `SELECT public.org_normalize_name('The Serena Hotels Company (U) Ltd.') a,
    public.org_normalize_name('SERENA HOTELS LIMITED') b, public.org_normalize_name('The Company') c,
    public.org_website_domain('https://www.Serena.co.ug/about?x=1') d, public.org_website_domain('http://serena.co.ug:8080') e,
    public.org_phone_key('+256 772 123 456') f, public.org_phone_key('0772-123456') g, public.org_phone_key('12345') h`);
  assert.equal(r.a, "serena hotels");
  assert.equal(r.b, "serena hotels");
  assert.equal(r.c, "the company", "a name made only of filler words is kept");
  assert.equal(r.d, "serena.co.ug");
  assert.equal(r.e, "serena.co.ug");
  assert.equal(r.f, "772123456");
  assert.equal(r.g, "772123456");
  assert.equal(r.h, null);
});

test("staff create and edit organisations through the audited function; direct writes are refused", async () => {
  const { db, ids } = await setup();
  const id = await asUser(db, ids.staff, () =>
    save(db, { name: "Kampala Hospital", kind: "organisation", sector: "healthcare", district: "Kampala", website: "https://kampalahospital.com", public_phone: "0414 123456" }));
  const org = await one(db, `SELECT * FROM public.organizations WHERE id = '${id}'`);
  assert.equal(org.lifecycle, "prospect");
  assert.equal(org.research_status, "unresearched");
  assert.equal(org.created_by, ids.staff);
  assert.equal(org.website_domain, "kampalahospital.com");

  await asUser(db, ids.staff, () => save(db, { name: "Kampala Hospital", sector: "healthcare", research_status: "verified", website: "https://kampalahospital.com" }, { id }));
  assert.equal((await one(db, `SELECT research_status FROM public.organizations WHERE id = '${id}'`)).research_status, "verified");

  const created = await audit(db, "organization.created");
  assert.equal(created.length, 1);
  assert.equal(created[0].actor_id, ids.staff);
  assert.equal((await audit(db, "organization.updated")).length, 1);

  await asUser(db, ids.staff, async () => {
    await rejects(db.query("INSERT INTO public.organizations (name) VALUES ('Direct Insert')"), "direct insert");
    await rejects(db.query(`UPDATE public.organizations SET name = 'X' WHERE id = '${id}'`).then((r) => { if (r.affectedRows === 0) throw new Error("blocked"); }), "direct update");
  });
});

test("finance and clients can neither read nor write organisations or contacts", async () => {
  const { db, ids } = await setup();
  const id = await asUser(db, ids.admin, () => save(db, { name: "Mulago Foundation" }));
  await asUser(db, ids.admin, () => saveContact(db, id, { full_name: "Jane Doe", email: "jane@mulago.org" }));
  for (const who of [ids.finance, ids.c1]) {
    await asUser(db, who, async () => {
      assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.organizations")).n, 0);
      assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.organization_contacts")).n, 0);
      await rejects(save(db, { name: "Sneaky Org" }), "save by finance/client");
      await rejects(saveContact(db, id, { full_name: "X Y" }), "contact by finance/client");
      await rejects(db.query("SELECT * FROM public.find_organization_duplicates('Mulago')"), "duplicate search by finance/client");
    });
  }
});

test("duplicate detection warns on name, website, phone and email, and needs explicit confirmation", async () => {
  const { db, ids } = await setup();
  const serena = await asUser(db, ids.staff, () =>
    save(db, { name: "Serena Hotels (U) Ltd", website: "https://www.serena.co.ug", public_phone: "+256 414 309000", public_email: "info@serena.co.ug" }));

  const reasons = async (args) => (await asUser(db, ids.staff, () =>
    db.query("SELECT id, reasons FROM public.find_organization_duplicates($1, $2, $3, $4)", args))).rows;
  assert.deepEqual((await reasons(["SERENA HOTELS LIMITED", null, null, null]))[0].reasons, ["same_name"]);
  assert.deepEqual((await reasons(["Other", "http://serena.co.ug/rooms", null, null]))[0].reasons, ["same_website"]);
  assert.deepEqual((await reasons(["Other", null, "0414309000", null]))[0].reasons, ["same_phone"]);
  assert.deepEqual((await reasons(["Other", null, null, "INFO@serena.co.ug"]))[0].reasons, ["same_email", "email_domain"]);
  assert.deepEqual((await reasons(["Serena", null, null, null]))[0].reasons, ["similar_name"]);
  assert.equal((await reasons(["Speke Resort", null, null, "someone@gmail.com"])).length, 0, "generic webmail never matches");

  const err = await asUser(db, ids.staff, () => rejects(save(db, { name: "Serena Hotels Limited" }), "unconfirmed duplicate"));
  assert.match(err.message, /possible_duplicate/);
  const second = await asUser(db, ids.staff, () => save(db, { name: "Serena Hotels Limited" }, { confirm: true }));
  assert.notEqual(second, serena, "a person can confirm a genuinely separate organisation");
  const log = (await audit(db, "organization.created")).find((a) => a.record_id === second);
  assert.deepEqual(log.details.confirmed_possible_duplicates, [serena], "the confirmation is audited");

  const web = await asUser(db, ids.staff, () => rejects(save(db, { name: "Another", website: "https://serena.co.ug" }, { confirm: true }), "same website"));
  assert.match(web.message, /already uses this website/, "an active website is never shared, even when confirmed");
});

test("organisation-business relationships: one row per business, closed codes, staff set, admin removes", async () => {
  const { db, ids } = await setup();
  const id = await asUser(db, ids.staff, () => save(db, { name: "Watoto Church", sector: "religious" }));
  await asUser(db, ids.staff, () => db.query("SELECT public.set_organization_business($1, 'capture_films', 'active_client', $2, 'Easter coverage')", [id, ids.staff]));
  await asUser(db, ids.staff, () => db.query("SELECT public.set_organization_business($1, 'concepts_hub', 'prospect')", [id]));
  await asUser(db, ids.staff, () => db.query("SELECT public.set_organization_business($1, 'capture_films', 'former_client', NULL, NULL)", [id]));
  const rows = (await db.query(`SELECT business_code, relationship_status FROM public.organization_businesses WHERE organization_id = '${id}' ORDER BY business_code`)).rows;
  assert.deepEqual(rows.map((r) => `${r.business_code}:${r.relationship_status}`), ["capture_films:former_client", "concepts_hub:prospect"]);
  assert.equal((await audit(db, "organization.business_set")).length, 3);

  await asUser(db, ids.staff, () => rejects(db.query("SELECT public.set_organization_business($1, 'bakery', 'prospect')", [id]), "unknown business"));
  await asUser(db, ids.staff, () => rejects(db.query("SELECT public.set_organization_business($1, 'academy', 'prospect', $2)", [id, ids.c1]), "client as owner"));
  await asUser(db, ids.staff, () => rejects(db.query("SELECT public.remove_organization_business($1, 'concepts_hub')", [id]), "staff remove"));
  await asUser(db, ids.admin, () => db.query("SELECT public.remove_organization_business($1, 'concepts_hub')", [id]));
  assert.equal((await audit(db, "organization.business_removed")).length, 1);
});

test("contacts: unique email per organisation, archive and restore, audit without personal values", async () => {
  const { db, ids } = await setup();
  const id = await asUser(db, ids.staff, () => save(db, { name: "Kampala International School", sector: "education" }));
  const c = await asUser(db, ids.staff, () => saveContact(db, id, {
    full_name: "Sarah N", job_title: "Head of Marketing", email: "Sarah@kis.ac.ug", phone: "0772 111222",
    contact_role: "marketing", preferred_channel: "whatsapp", consent_basis: "provided_by_contact",
  }));
  const row = await one(db, `SELECT email, contact_role FROM public.organization_contacts WHERE id = '${c}'`);
  assert.equal(row.email, "sarah@kis.ac.ug", "emails are stored lower-case");

  const dup = await asUser(db, ids.staff, () => rejects(saveContact(db, id, { full_name: "S Nakato", email: "SARAH@kis.ac.ug" }), "same email"));
  assert.match(dup.message, /already has a contact with that email/);
  await asUser(db, ids.staff, () => rejects(saveContact(db, id, { full_name: "Bad", contact_role: "boss" }), "unknown role"));

  await asUser(db, ids.staff, () => saveContact(db, id, { full_name: "Sarah Nakato", email: "sarah@kis.ac.ug", contact_role: "decision_maker" }, c));
  const upd = (await audit(db, "organization.contact_updated"))[0];
  assert.deepEqual(upd.details.changed_fields.sort(), ["consent_basis", "contact_role", "full_name", "job_title", "phone", "preferred_channel"]);
  assert.equal(upd.old_data, null);
  assert.equal(upd.new_data, null);
  assert.ok(!JSON.stringify(upd).includes("Nakato"), "personal values are not copied into the audit log");

  await asUser(db, ids.staff, () => db.query("SELECT public.archive_organization_contact($1, true)", [c]));
  const replacement = await asUser(db, ids.staff, () => saveContact(db, id, { full_name: "New Sarah", email: "sarah@kis.ac.ug" }));
  assert.ok(replacement, "an archived contact frees its email");
  const restore = await asUser(db, ids.staff, () => rejects(db.query("SELECT public.archive_organization_contact($1, false)", [c]), "restore clash"));
  assert.match(restore.message, /already has an active contact/);
});

test("archive is admin-only, never deletes, and blocks edits until restored", async () => {
  const { db, ids } = await setup();
  const id = await asUser(db, ids.staff, () => save(db, { name: "Prime Properties", website: "https://primeproperties.co.ug" }));
  await asUser(db, ids.staff, () => rejects(db.query("SELECT public.archive_organization($1, true)", [id]), "staff archive"));
  await asUser(db, ids.admin, () => db.query("SELECT public.archive_organization($1, true)", [id]));
  const e = await asUser(db, ids.staff, () => rejects(save(db, { name: "Prime Properties Ltd" }, { id }), "edit archived"));
  assert.match(e.message, /archived/);
  // A new organisation may now use the website; restoring the old one is then refused.
  await asUser(db, ids.staff, () => save(db, { name: "Prime Properties Uganda", website: "https://primeproperties.co.ug" }, { confirm: true }));
  const r = await asUser(db, ids.admin, () => rejects(db.query("SELECT public.archive_organization($1, false)", [id]), "restore clash"));
  assert.match(r.message, /already uses this website/);
  assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.organizations")).n, 2, "nothing was deleted");
  await asUser(db, ids.admin, () => rejects(db.query(`DELETE FROM public.organizations WHERE id = '${id}'`).then((x) => { if (x.affectedRows === 0) throw new Error("blocked"); }), "delete"));
});

test("client accounts: only an admin links them, a contact is recorded, never a new sign-in account", async () => {
  const { db, ids } = await setup();
  const org = await asUser(db, ids.admin, () => save(db, { name: "Serena Hotels (U) Ltd" }));
  const usersBefore = (await one(db, "SELECT count(*)::int AS n FROM auth.users")).n;

  await asUser(db, ids.staff, () => rejects(db.query("SELECT public.link_client_to_organization($1, $2)", [ids.c1, org]), "staff link"));
  await asUser(db, ids.c1, () => rejects(db.query(`UPDATE public.profiles SET organization_id = '${org}' WHERE id = '${ids.c1}'`), "client self-link"));
  await asUser(db, ids.admin, () => rejects(db.query("SELECT public.link_client_to_organization($1, $2)", [ids.staff, org]), "staff account is not a client"));

  await asUser(db, ids.admin, () => db.query("SELECT public.link_client_to_organization($1, $2, true)", [ids.c1, org]));
  assert.equal((await one(db, `SELECT organization_id FROM public.profiles WHERE id = '${ids.c1}'`)).organization_id, org);
  const contact = await one(db, `SELECT full_name, email, phone, profile_id, consent_basis FROM public.organization_contacts WHERE organization_id = '${org}'`);
  assert.deepEqual(contact, { full_name: "Amina K", email: "client1@example.test", phone: "+256 772 000111", profile_id: ids.c1, consent_basis: "existing_relationship" });
  assert.equal((await one(db, "SELECT count(*)::int AS n FROM auth.users")).n, usersBefore, "no sign-in account is created");

  const other = await asUser(db, ids.admin, () => save(db, { name: "Other Hotel" }));
  const relink = await asUser(db, ids.admin, () => rejects(db.query("SELECT public.link_client_to_organization($1, $2)", [ids.c1, other]), "relink"));
  assert.match(relink.message, /Unlink it first/);

  await asUser(db, ids.admin, () => db.query("SELECT public.unlink_client_from_organization($1)", [ids.c1]));
  assert.equal((await one(db, `SELECT organization_id FROM public.profiles WHERE id = '${ids.c1}'`)).organization_id, null);
  const kept = await one(db, `SELECT profile_id, archived_at FROM public.organization_contacts WHERE organization_id = '${org}'`);
  assert.equal(kept.profile_id, null, "the person stays a contact; only the account link is removed");
  assert.equal(kept.archived_at, null);
  assert.equal((await audit(db, "organization.client_linked")).length, 1);
  assert.equal((await audit(db, "organization.client_unlinked")).length, 1);
});

test("backfill review: grouped suggestions only, nothing linked until an admin acts", async () => {
  const { db, ids } = await setup();
  const err = await asUser(db, ids.staff, () => rejects(db.query("SELECT * FROM public.client_organization_candidates()"), "staff read"));
  assert.match(err.message, /administrator/);

  let rows = (await asUser(db, ids.admin, () => db.query("SELECT * FROM public.client_organization_candidates()"))).rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].group_key, "org:serena hotels");
  assert.equal(rows[1].group_key, "org:serena hotels", "both spellings of the company fall into one group");
  assert.ok(rows.every((r) => r.suggested_org_id === null), "no organisation exists yet, so nothing is suggested");

  const org = await asUser(db, ids.admin, () => save(db, { name: "Serena Hotels" }));
  rows = (await asUser(db, ids.admin, () => db.query("SELECT * FROM public.client_organization_candidates()"))).rows;
  assert.ok(rows.every((r) => r.suggested_org_id === org && r.suggestion_reason === "same_name"));
  assert.equal((await one(db, "SELECT count(organization_id)::int AS n FROM public.profiles")).n, 0, "a suggestion never links anything");

  await asUser(db, ids.staff, () => rejects(db.query("SELECT public.create_organization_from_clients($1::uuid[], $2::jsonb)", [[ids.c2], JSON.stringify({ name: "X" })]), "staff create from clients"));
  const created = await asUser(db, ids.admin, () =>
    db.query("SELECT public.create_organization_from_clients($1::uuid[], $2::jsonb, true) AS id", [[ids.c1, ids.c2], JSON.stringify({ name: "Serena Hotels Kampala" })]));
  const newOrg = created.rows[0].id;
  const o = await one(db, `SELECT lifecycle, lead_source FROM public.organizations WHERE id = '${newOrg}'`);
  assert.deepEqual(o, { lifecycle: "client", lead_source: "existing_client" });
  assert.equal((await one(db, `SELECT count(*)::int AS n FROM public.profiles WHERE organization_id = '${newOrg}'`)).n, 2);
  assert.equal((await one(db, `SELECT count(*)::int AS n FROM public.organization_contacts WHERE organization_id = '${newOrg}'`)).n, 2);
  assert.equal((await asUser(db, ids.admin, () => db.query("SELECT * FROM public.client_organization_candidates()"))).rows.length, 0);

  const again = await asUser(db, ids.admin, () => rejects(db.query("SELECT public.create_organization_from_clients($1::uuid[], $2::jsonb, true)", [[ids.c1], JSON.stringify({ name: "Again" })]), "already linked"));
  assert.match(again.message, /unlinked client account/);
});

test("merge: admin-only, moves contacts, businesses and client links, archives the source, keeps target values", async () => {
  const { db, ids } = await setup();
  const target = await asUser(db, ids.admin, () => save(db, { name: "Serena Hotels", district: "Kampala", lifecycle: "prospect" }));
  const source = await asUser(db, ids.admin, () => save(db, {
    name: "Serena Hotels Limited", district: "Wakiso", website: "https://serena.co.ug", lifecycle: "client", sector: "hospitality",
  }, { confirm: true }));
  await asUser(db, ids.admin, async () => {
    await saveContact(db, target, { full_name: "Amina", email: "amina@serena.co.ug" });
    await saveContact(db, source, { full_name: "Amina K", email: "AMINA@serena.co.ug" });
    await saveContact(db, source, { full_name: "Peter M", email: "peter@serena.co.ug" });
    await db.query("SELECT public.set_organization_business($1, 'capture_films', 'prospect')", [target]);
    await db.query("SELECT public.set_organization_business($1, 'capture_films', 'active_client')", [source]);
    await db.query("SELECT public.set_organization_business($1, 'creative_hub', 'prospect')", [source]);
    await db.query("SELECT public.link_client_to_organization($1, $2, false)", [ids.c1, source]);
  });

  await asUser(db, ids.staff, () => rejects(db.query("SELECT public.merge_organizations($1, $2, 'dup')", [source, target]), "staff merge"));
  await asUser(db, ids.admin, () => rejects(db.query("SELECT public.merge_organizations($1, $1, 'same')", [source]), "self merge"));
  await asUser(db, ids.admin, () => rejects(db.query("SELECT public.merge_organizations($1, $2, '')", [source, target]), "no reason"));

  await asUser(db, ids.admin, () => db.query("SELECT public.merge_organizations($1, $2, 'Same hotel group, entered twice')", [source, target]));

  const src = await one(db, `SELECT archived_at, merged_into_id FROM public.organizations WHERE id = '${source}'`);
  assert.ok(src.archived_at);
  assert.equal(src.merged_into_id, target);
  const tgt = await one(db, `SELECT district, website, sector, lifecycle FROM public.organizations WHERE id = '${target}'`);
  assert.equal(tgt.district, "Kampala", "the target keeps its own values");
  assert.equal(tgt.website, "https://serena.co.ug", "empty target fields are filled from the source");
  assert.equal(tgt.sector, "hospitality");
  assert.equal(tgt.lifecycle, "client", "the stronger lifecycle is kept");

  const contacts = (await db.query(`SELECT email, archived_at IS NOT NULL AS archived FROM public.organization_contacts WHERE organization_id = '${target}' ORDER BY email, archived`)).rows;
  assert.deepEqual(contacts, [
    { email: "amina@serena.co.ug", archived: false },
    { email: "amina@serena.co.ug", archived: true },
    { email: "peter@serena.co.ug", archived: false },
  ], "every contact is kept; the duplicate email is archived, not deleted");
  const biz = (await db.query(`SELECT business_code, relationship_status FROM public.organization_businesses WHERE organization_id = '${target}' ORDER BY 1`)).rows;
  assert.deepEqual(biz.map((b) => `${b.business_code}:${b.relationship_status}`), ["capture_films:prospect", "creative_hub:prospect"]);
  assert.equal((await one(db, `SELECT organization_id FROM public.profiles WHERE id = '${ids.c1}'`)).organization_id, target);

  const [log] = await audit(db, "organization.merged");
  assert.equal(log.details.reason, "Same hotel group, entered twice");
  assert.equal(log.details.source.name, "Serena Hotels Limited");
  assert.equal(log.details.kept_target_businesses_over_source[0].relationship_status, "active_client");
  assert.deepEqual(log.details.relinked_client_accounts, [ids.c1]);
  assert.equal((await audit(db, "organization.merged_away")).length, 1);

  await asUser(db, ids.admin, () => rejects(db.query("SELECT public.merge_organizations($1, $2, 'again')", [source, target]), "merge archived source"));
});

test("down migrations remove 053, 052 and 051 cleanly and leave client accounts intact", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.admin, async () => {
    const org = await save(db, { name: "Serena Hotels" });
    await db.query("SELECT public.link_client_to_organization($1, $2)", [ids.c1, org]);
  });
  // Later migrations that build on these tables are reversed first.
  for (const f of ["073_prospect_import", "071_reports", "070_proposal_documents", "069_delivery_links", "068_proposal_functions", "067_proposals", "066_tender_activity_links", "065_tender_functions", "064_tender_documents", "063_tenders", "062_activity_functions", "061_activity_notices", "060_activities", "059_lead_conversion_safeguards", "058_opportunity_functions", "057_opportunities",
    "056_enquiry_safeguards", "055_sales_lead_functions", "054_sales_leads",
    "053_organisation_functions", "052_organisations_and_contacts", "051_business_units"]) {
    await db.exec(readFileSync(new URL(`../supabase/migrations/down/${f}.down.sql`, import.meta.url), "utf8"));
  }
  const left = await one(db, `SELECT
    to_regclass('public.organizations') AS o, to_regclass('public.organization_contacts') AS c,
    to_regclass('public.business_units') AS b, to_regprocedure('public.merge_organizations(uuid,uuid,text)') AS m,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'profiles' AND column_name = 'organization_id') AS col`);
  assert.deepEqual(left, { o: null, c: null, b: null, m: null, col: 0 });
  const c1 = await one(db, `SELECT role, company_name FROM public.profiles WHERE id = '${ids.c1}'`);
  assert.deepEqual(c1, { role: "client", company_name: "Serena Hotels (U) Ltd" });
});
