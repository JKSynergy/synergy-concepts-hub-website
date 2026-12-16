// Client Acquisition Phase 2 (migrations 054-056) against the real migrations in PGlite:
// sales leads, the qualification gate, statuses and reasons, the fit assessment and
// override, append-only history, idempotent qualification of website enquiries,
// organisation/contact consistency, duplicate warnings, admin-only archive, enquiry
// retention and role access (finance and clients refused with 42501).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createDb, asService, asUser, rejects, seed } from "./helpers/db.mjs";
import { FIT_RATINGS, fitBand } from "../lib/sales-leads/fit.ts";

const FIN = "00000000-0000-0000-0000-0000000000f1";

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
  `);
  const enquiry = (await db.query(`INSERT INTO public.leads (name, email, phone, service_interest, message, source, status)
    VALUES ('Grace Namuli', 'grace@lakeview.example', '+256 700 111222', 'wedding_video', 'We need a video for our hotel launch.', 'marketing_site', 'new')
    RETURNING id`)).rows[0].id;
  return { db, ids: { ...ids, finance: FIN, enquiry } };
}

const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const saveOrg = (db, p, confirm = false) =>
  db.query("SELECT public.save_organization(NULL, $1::jsonb, $2) AS id", [JSON.stringify(p), confirm]).then((r) => r.rows[0].id);
const saveContact = (db, org, p) =>
  db.query("SELECT public.save_organization_contact(NULL, $1, $2::jsonb) AS id", [org, JSON.stringify(p)]).then((r) => r.rows[0].id);
const saveLead = (db, p, { id = null, confirm = false } = {}) =>
  db.query("SELECT public.save_sales_lead($1, $2::jsonb, $3) AS id", [id, JSON.stringify(p), confirm]).then((r) => r.rows[0].id);
const setStatus = (db, id, status, reason = null, note = null) =>
  db.query("SELECT public.set_sales_lead_status($1, $2, $3, $4)", [id, status, reason, note]);
const setFit = (db, id, p) => db.query("SELECT public.set_sales_lead_fit($1, $2::jsonb) AS band", [id, JSON.stringify(p)]).then((r) => r.rows[0].band);
const setBusinesses = (db, id, list) => db.query("SELECT public.set_sales_lead_businesses($1, $2::jsonb)", [id, JSON.stringify(list)]);
const leadNow = (db, id) => one(db, "SELECT * FROM public.sales_leads WHERE id = $1", [id]);
const lead = (db, id) => asService(db, () => one(db, "SELECT * FROM public.sales_leads WHERE id = $1", [id]));
const history = (db, id) =>
  asService(db, () => db.query("SELECT * FROM public.sales_lead_history WHERE sales_lead_id = $1 ORDER BY created_at, event", [id])).then((r) => r.rows);
const audit = (db, action) =>
  asService(db, () => db.query("SELECT * FROM public.audit_logs WHERE action = $1 ORDER BY created_at", [action])).then((r) => r.rows);
const code = async (promise, label) => (await rejects(promise, label)).code;

/** A lead that passes every qualification check except the ones a test removes. */
async function readyLead(db, ids, overrides = {}) {
  const org = await saveOrg(db, { name: `Lakeview Hotel ${Math.random().toString(36).slice(2, 7)}` });
  const id = await saveLead(db, {
    title: "Hotel launch video", source: "referral", organization_id: org, owner_id: ids.staff,
    needs: "A launch video and photos for the reopening.", next_action: "Call the general manager",
    next_action_on: "2027-01-10", businesses: [{ business: "capture_films", services: "Launch video", is_primary: true }],
    ...overrides,
  });
  await setFit(db, id, { fit_need: "strong", fit_service: "strong" });
  return { id, org };
}

test("054-056 apply cleanly; the tables are empty and nothing was created automatically", async () => {
  const { db } = await setup();
  const r = await one(db, `SELECT (SELECT count(*)::int FROM public.sales_leads) l, (SELECT count(*)::int FROM public.sales_lead_history) h,
    (SELECT count(*)::int FROM public.organizations) o, (SELECT count(*)::int FROM public.leads) e`);
  assert.deepEqual(r, { l: 0, h: 0, o: 0, e: 1 });
});

test("finance and clients can neither read sales leads nor call any sales lead function (42501)", async () => {
  const { db, ids } = await setup();
  const { id } = await asUser(db, ids.admin, () => readyLead(db, ids));
  for (const who of [ids.finance, ids.c1]) {
    await asUser(db, who, async () => {
      for (const t of ["sales_leads", "sales_lead_businesses", "sales_lead_history"]) {
        assert.equal((await one(db, `SELECT count(*)::int AS n FROM public.${t}`)).n, 0, `${t} hidden`);
      }
      const calls = [
        () => saveLead(db, { title: "Sneaky lead", source: "other" }),
        () => db.query("SELECT public.start_sales_lead_from_enquiry($1)", [ids.enquiry]),
        () => db.query("SELECT public.link_sales_lead_organization($1, NULL)", [id]),
        () => setBusinesses(db, id, []),
        () => setStatus(db, id, "assessing"),
        () => setFit(db, id, { fit_need: "weak" }),
        () => db.query("SELECT public.verify_sales_lead_info($1)", [id]),
        () => db.query("SELECT public.archive_sales_lead($1, true)", [id]),
        () => db.query("SELECT public.sales_lead_qualification_gaps($1)", [id]),
        () => db.query("SELECT * FROM public.find_open_sales_leads(NULL)"),
      ];
      for (const [i, c] of calls.entries()) {
        assert.equal(await code(c(), `call ${i}`), "42501", `call ${i} refused with 42501`);
      }
    });
  }
});

test("signed-in users cannot write the tables directly, even as admin", async () => {
  const { db, ids } = await setup();
  const { id } = await asUser(db, ids.admin, () => readyLead(db, ids));
  await asUser(db, ids.admin, async () => {
    await rejects(db.query("INSERT INTO public.sales_leads (reference, title, source) VALUES ('LD-2026-9999', 'Direct', 'other')"), "insert");
    const u = await db.query("UPDATE public.sales_leads SET title = 'Changed' WHERE id = $1", [id]).catch((e) => e);
    assert.ok(u instanceof Error || u.affectedRows === 0, "direct update refused");
    await rejects(db.query("INSERT INTO public.sales_lead_history (sales_lead_id, event) VALUES ($1, 'created')", [id]), "history insert");
    await rejects(db.query("DELETE FROM public.sales_leads WHERE id = $1", [id]).then((r) => { if (r.affectedRows === 0) throw new Error("blocked"); }), "delete");
  });
  assert.equal((await lead(db, id)).title, "Hotel launch video");
});

test("staff workflow: create, businesses, fit, qualify; audited and recorded in history; nothing marked won", async () => {
  const { db, ids } = await setup();
  const { id, org } = await asUser(db, ids.staff, () => readyLead(db, ids));
  let l = await lead(db, id);
  assert.match(l.reference, /^LD-\d{4}-0001$/);
  assert.equal(l.status, "new");
  assert.equal(l.created_by, ids.staff);
  assert.equal(l.organization_id, org);

  await asUser(db, ids.staff, async () => {
    await setBusinesses(db, id, [
      { business: "capture_films", services: "Launch video", is_primary: true },
      { business: "creative_hub", services: "Brochure" },
    ]);
    await setStatus(db, id, "assessing");
    await setStatus(db, id, "qualified");
  });
  l = await lead(db, id);
  assert.equal(l.status, "qualified");
  assert.equal(l.qualified_by, ids.staff);
  assert.equal(l.fit_band, "insufficient", "two criteria assessed is not enough information");
  assert.equal(l.budget_status, "unknown", "budget may stay unknown");
  assert.equal(l.timeline, "unknown");
  assert.equal(l.decision_status, "unknown");

  const h = await history(db, id);
  assert.deepEqual(h.map((x) => [x.event, x.from_status, x.to_status]), [
    ["created", null, "new"], ["status_changed", "new", "assessing"], ["status_changed", "assessing", "qualified"]]);
  assert.ok(h.every((x) => x.actor_id === ids.staff));
  assert.equal((await audit(db, "sales_lead.created")).length, 1);
  assert.equal((await audit(db, "sales_lead.status_changed")).length, 2);
  assert.equal((await audit(db, "sales_lead.businesses_set")).length, 1);
  assert.equal((await audit(db, "sales_lead.fit_updated")).length, 1);

  const biz = (await asUser(db, ids.staff, () => db.query("SELECT business, is_primary FROM public.sales_lead_businesses WHERE sales_lead_id = $1 ORDER BY business", [id]))).rows;
  assert.deepEqual(biz, [{ business: "capture_films", is_primary: true }, { business: "creative_hub", is_primary: false }]);
  await asUser(db, ids.staff, () => rejects(setStatus(db, id, "won"), "won is not a status"));
});

test("qualification gate: each missing requirement blocks Qualified, by function and by constraint", async () => {
  const { db, ids } = await setup();
  const cases = [
    ["organisation", { organization_id: null }],
    ["business", { businesses: [] }],
    ["needs", { needs: null }],
    ["owner", { owner_id: null }],
    ["next_action", { next_action: null }],
    ["next_action_date", { next_action_on: null }],
    ["verification", { info_origin: "external_source" }],
    ["verification", { info_origin: "ai_suggested" }],
  ];
  for (const [gap, override] of cases) {
    await asUser(db, ids.staff, async () => {
      const { id } = await readyLead(db, ids, override);
      const err = await rejects(setStatus(db, id, "qualified"), `qualify without ${gap}`);
      assert.equal(err.message, "not_ready_to_qualify");
      assert.ok(err.detail.split(",").includes(gap), `${gap} listed in ${err.detail}`);
      assert.deepEqual((await db.query("SELECT public.sales_lead_qualification_gaps($1) g", [id])).rows[0].g, [gap]);
    });
  }
  for (const [key, gap] of [["fit_need", "fit_need"], ["fit_service", "fit_service"]]) {
    await asUser(db, ids.staff, async () => {
      const { id } = await readyLead(db, ids);
      await setFit(db, id, { fit_need: "strong", fit_service: "strong", [key]: "unknown" });
      const err = await rejects(setStatus(db, id, "qualified"), `qualify without ${gap}`);
      assert.equal(err.detail, gap);
    });
  }
  // Exactly one primary business.
  await asUser(db, ids.staff, async () => {
    const { id } = await readyLead(db, ids);
    await rejects(setBusinesses(db, id, [{ business: "capture_films" }]), "no primary");
    await rejects(setBusinesses(db, id, [{ business: "capture_films", is_primary: true }, { business: "academy", is_primary: true }]), "two primaries");
    await rejects(setBusinesses(db, id, [{ business: "shop", is_primary: true }]), "unknown business");
  });
  // The constraint holds even for a trusted server write that skips the function.
  const { id } = await asUser(db, ids.staff, () => readyLead(db, ids, { needs: null }));
  await asService(db, () => rejects(db.query("UPDATE public.sales_leads SET status = 'qualified' WHERE id = $1", [id]), "constraint"));
  const { id: noBiz } = await asUser(db, ids.staff, () => readyLead(db, ids, { businesses: [] }));
  await asService(db, () => rejects(db.query("UPDATE public.sales_leads SET status = 'qualified' WHERE id = $1", [noBiz]), "deferred business check"));
  // A verified external lead qualifies; a qualified lead cannot lose what made it qualified.
  await asUser(db, ids.staff, async () => {
    const { id: ext } = await readyLead(db, ids, { info_origin: "external_source" });
    await db.query("SELECT public.verify_sales_lead_info($1)", [ext]);
    await setStatus(db, ext, "qualified");
    await rejects(setBusinesses(db, ext, []), "remove all businesses");
    await rejects(setFit(db, ext, { fit_need: "unknown", fit_service: "strong" }), "unassess need");
    await rejects(db.query("SELECT public.link_sales_lead_organization($1, NULL)", [ext]), "unlink organisation");
    const l = await leadNow(db, ext);
    const e = await rejects(saveLead(db, { ...l, owner_id: null }, { id: ext }), "remove owner");
    assert.match(e.message, /sales_leads_qualified_gate/);
  });
});

test("statuses: reasons required and matched, awaiting info needs a next action, reopening needs a note", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const id = await saveLead(db, { title: "Tender for school video", source: "procurement_notice" });
    await rejects(setStatus(db, id, "new"), "back to new");
    await rejects(setStatus(db, id, "on_hold"), "hold without reason");
    await rejects(setStatus(db, id, "disqualified"), "disqualify without reason");
    await rejects(setStatus(db, id, "on_hold", "spam"), "a disqualification reason for on hold");
    await rejects(setStatus(db, id, "disqualified", "capacity"), "an on-hold reason for disqualified");
    await rejects(setStatus(db, id, "awaiting_info"), "awaiting info without next action");

    await setStatus(db, id, "on_hold", "timing", "They decide in March");
    let l = await leadNow(db, id);
    assert.deepEqual([l.status, l.status_reason, l.status_note], ["on_hold", "timing", "They decide in March"]);
    await setStatus(db, id, "disqualified", "no_budget");
    await rejects(setStatus(db, id, "qualified"), "disqualified straight to qualified");
    await rejects(setStatus(db, id, "assessing"), "reopen without a note");
    await setStatus(db, id, "assessing", null, "New budget approved");
    l = await leadNow(db, id);
    assert.equal(l.status_reason, null, "reason cleared when leaving on hold / disqualified");
    const h = (await db.query("SELECT * FROM public.sales_lead_history WHERE sales_lead_id = $1 ORDER BY created_at", [id])).rows;
    assert.deepEqual(h.filter((x) => x.event === "status_changed").map((x) => [x.to_status, x.reason]),
      [["on_hold", "timing"], ["disqualified", "no_budget"], ["assessing", null]]);
  });
});

test("history is append-only, even for the service role", async () => {
  const { db, ids } = await setup();
  const { id } = await asUser(db, ids.staff, () => readyLead(db, ids));
  await asService(db, async () => {
    await rejects(db.query("UPDATE public.sales_lead_history SET note = 'x' WHERE sales_lead_id = $1", [id]), "update");
    await rejects(db.query("DELETE FROM public.sales_lead_history WHERE sales_lead_id = $1", [id]), "delete");
  });
  await rejects(db.query("TRUNCATE public.sales_lead_history CASCADE"), "truncate");
  assert.equal((await history(db, id)).length, 1);
});

test("fit band: database and lib/sales-leads/fit.ts agree on all 4096 combinations", async () => {
  const { db } = await setup();
  const combos = [];
  for (const a of FIT_RATINGS) for (const b of FIT_RATINGS) for (const c of FIT_RATINGS)
    for (const d of FIT_RATINGS) for (const e of FIT_RATINGS) for (const f of FIT_RATINGS) combos.push([a, b, c, d, e, f]);
  const rows = (await db.query(`SELECT x.v, public.sales_lead_fit_band(x.v[1], x.v[2], x.v[3], x.v[4], x.v[5], x.v[6]) AS band
    FROM jsonb_array_elements($1::jsonb) j, LATERAL (SELECT ARRAY(SELECT jsonb_array_elements_text(j.value)) AS v) x`, [JSON.stringify(combos)])).rows;
  assert.equal(rows.length, 4096);
  for (const r of rows) {
    const [fit_need, fit_service, fit_budget, fit_timing, fit_access, fit_value] = r.v;
    assert.equal(r.band, fitBand({ fit_need, fit_service, fit_budget, fit_timing, fit_access, fit_value }), r.v.join(","));
  }
  // The truth table as written in the plan.
  const band = (...v) => fitBand({ fit_need: v[0], fit_service: v[1], fit_budget: v[2], fit_timing: v[3], fit_access: v[4], fit_value: v[5] });
  assert.equal(band("weak", "strong", "strong", "strong", "strong", "strong"), "weak", "weak need");
  assert.equal(band("strong", "weak", "strong", "strong", "strong", "strong"), "weak", "weak service fit");
  assert.equal(band("strong", "strong", "weak", "weak", "weak", "strong"), "weak", "three weak");
  assert.equal(band("strong", "strong", "unknown", "unknown", "unknown", "unknown"), "insufficient", "two assessed");
  assert.equal(band("unknown", "unknown", "unknown", "unknown", "unknown", "unknown"), "insufficient", "nothing known");
  assert.equal(band("strong", "strong", "strong", "strong", "unknown", "unknown"), "strong", "unknown is not negative");
  assert.equal(band("strong", "strong", "strong", "strong", "weak", "unknown"), "possible", "a weak point stops strong");
  assert.equal(band("partial", "partial", "partial", "unknown", "unknown", "unknown"), "possible");
});

test("fit override: needs a reason, keeps the computed band, recorded in history and audit", async () => {
  const { db, ids } = await setup();
  const { id } = await asUser(db, ids.staff, () => readyLead(db, ids));
  await asUser(db, ids.staff, async () => {
    await rejects(setFit(db, id, { fit_need: "strong", fit_service: "strong", fit_override: "strong" }), "override without reason");
    await rejects(setFit(db, id, { fit_need: "strong", fit_service: "strong", fit_override: "strong", fit_override_reason: "ok" }), "reason too short");
    await rejects(setFit(db, id, { fit_need: "strong", fit_service: "strong", fit_override: "insufficient", fit_override_reason: "Not a band to choose" }), "invalid band");
    const band = await setFit(db, id, { fit_need: "strong", fit_service: "strong", fit_override: "strong", fit_override_reason: "Referred by the board chair" });
    assert.equal(band, "strong");
  });
  let l = await lead(db, id);
  assert.deepEqual([l.fit_band, l.fit_override, l.fit_band_effective], ["insufficient", "strong", "strong"], "computed band preserved");
  await asUser(db, ids.admin, () => setFit(db, id, { fit_need: "strong", fit_service: "strong", fit_budget: "partial" }));
  l = await lead(db, id);
  assert.deepEqual([l.fit_band, l.fit_override, l.fit_override_reason, l.fit_band_effective], ["possible", null, null, "possible"]);
  const h = (await history(db, id)).filter((x) => x.event.startsWith("fit_"));
  assert.deepEqual(h.map((x) => [x.event, x.fit_band, x.fit_override, x.note, x.actor_id]), [
    ["fit_overridden", "insufficient", "strong", "Referred by the board chair", ids.staff],
    ["fit_override_removed", "possible", null, null, ids.admin]]);
  const a = await audit(db, "sales_lead.fit_updated");
  assert.equal(a.at(-2).details.override, "strong");
});

test("website enquiry: Qualify is idempotent, the enquiry is never changed, no account or contact is created", async () => {
  const { db, ids } = await setup();
  const before = await one(db, "SELECT to_jsonb(l) j FROM public.leads l WHERE id = $1", [ids.enquiry]);
  const counts = () => one(db, "SELECT (SELECT count(*)::int FROM auth.users) u, (SELECT count(*)::int FROM public.profiles) p, (SELECT count(*)::int FROM public.organization_contacts) c");
  const c0 = await counts();
  const a = await asUser(db, ids.staff, () => one(db, "SELECT public.start_sales_lead_from_enquiry($1) id", [ids.enquiry]));
  const b = await asUser(db, ids.staff, () => one(db, "SELECT public.start_sales_lead_from_enquiry($1) id", [ids.enquiry]));
  const c = await asUser(db, ids.admin, () => one(db, "SELECT public.start_sales_lead_from_enquiry($1) id", [ids.enquiry]));
  assert.equal(a.id, b.id);
  assert.equal(a.id, c.id, "a second person gets the same lead");
  assert.equal((await one(db, "SELECT count(*)::int n FROM public.sales_leads")).n, 1);
  assert.equal((await audit(db, "sales_lead.created")).length, 1);
  const l = await lead(db, a.id);
  assert.deepEqual([l.source, l.enquiry_id, l.info_origin, l.status, l.title], ["website_enquiry", ids.enquiry, "enquiry_form", "new", "Website enquiry: wedding video"]);
  assert.equal(l.needs, null, "the enquiry message is not copied");
  assert.deepEqual((await one(db, "SELECT to_jsonb(l) j FROM public.leads l WHERE id = $1", [ids.enquiry])).j, before.j, "enquiry unchanged");
  assert.deepEqual(await counts(), c0, "no sign-in account, profile or contact created");
  // The unique key holds even without the function.
  await asService(db, () => rejects(db.query("INSERT INTO public.sales_leads (reference, title, source, enquiry_id) VALUES ('LD-2026-0999', 'Copy', 'website_enquiry', $1)", [ids.enquiry]), "second lead for the enquiry"));
  await asService(db, () => rejects(db.query("INSERT INTO public.sales_leads (reference, title, source, enquiry_id) VALUES ('LD-2026-0998', 'Copy', 'referral', $1)", [ids.enquiry]), "enquiry on a non-website lead"));
});

test("linking an organisation suggests nothing automatically; the enquirer becomes a contact only on request", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const id = (await one(db, "SELECT public.start_sales_lead_from_enquiry($1) id", [ids.enquiry])).id;
    const org = await saveOrg(db, { name: "Lakeview Hotel" });
    assert.equal((await one(db, "SELECT public.link_sales_lead_organization($1, $2) c", [id, org])).c, null);
    assert.equal((await one(db, "SELECT count(*)::int n FROM public.organization_contacts")).n, 0, "no contact without the explicit option");
    const contact = (await one(db, "SELECT public.link_sales_lead_organization($1, $2, true) c", [id, org])).c;
    const ct = await one(db, "SELECT full_name, email, organization_id, profile_id FROM public.organization_contacts WHERE id = $1", [contact]);
    assert.deepEqual(ct, { full_name: "Grace Namuli", email: "grace@lakeview.example", organization_id: org, profile_id: null });
    assert.equal((await one(db, "SELECT public.link_sales_lead_organization($1, $2, true) c", [id, org])).c, contact, "the same contact is reused");
    assert.equal((await one(db, "SELECT count(*)::int n FROM public.organization_contacts")).n, 1);
    assert.equal((await leadNow(db, id)).contact_id, contact);
    const manual = await saveLead(db, { title: "Referral from a friend", source: "referral" });
    await rejects(db.query("SELECT public.link_sales_lead_organization($1, $2, true)", [manual, org]), "no enquirer on a manual lead");
  });
  assert.equal((await one(db, "SELECT count(*)::int n FROM auth.users")).n, 5, "no sign-in account created");
});

test("contacts and decision makers must belong to the lead's organisation; owners must be team members", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const a = await saveOrg(db, { name: "Acacia Mall" });
    const b = await saveOrg(db, { name: "Kololo Clinic" });
    const ca = await saveContact(db, a, { full_name: "Peter Acacia", email: "peter@acacia.example" });
    const cb = await saveContact(db, b, { full_name: "Ruth Kololo" });
    await rejects(saveLead(db, { title: "Mall signage", source: "walk_in", organization_id: a, contact_id: cb }), "contact of another org");
    await rejects(saveLead(db, { title: "Mall signage", source: "walk_in", organization_id: a, decision_maker_contact_id: cb }), "decision maker of another org");
    await rejects(saveLead(db, { title: "Mall signage", source: "walk_in", contact_id: ca }), "contact without organisation");
    for (const bad of [ids.finance, ids.c1]) {
      await rejects(saveLead(db, { title: "Mall signage", source: "walk_in", owner_id: bad }), "non-staff owner");
    }
    const id = await saveLead(db, { title: "Mall signage", source: "walk_in", organization_id: a, contact_id: ca, decision_maker_contact_id: ca, owner_id: ids.admin });
    await db.query("SELECT public.link_sales_lead_organization($1, $2)", [id, b]);
    const l = await leadNow(db, id);
    assert.deepEqual([l.organization_id, l.contact_id, l.decision_maker_contact_id], [b, null, null], "contacts of the old organisation are cleared");
  });
});

test("duplicate warning: an open lead for the same organisation and business needs confirmation", async () => {
  const { db, ids } = await setup();
  const { first, second } = await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, { name: "Ndere Centre" });
    const first = await saveLead(db, { title: "Cultural show film", source: "research", organization_id: org,
      businesses: [{ business: "capture_films", is_primary: true }] });
    const err = await rejects(saveLead(db, { title: "Another film", source: "referral", organization_id: org,
      businesses: [{ business: "capture_films", is_primary: true }] }), "same org and business");
    assert.equal(err.message, "possible_duplicate");
    const open = (await db.query("SELECT id FROM public.find_open_sales_leads($1, ARRAY['capture_films'])", [org])).rows;
    assert.deepEqual(open.map((r) => r.id), [first]);
    // A different business is a different need.
    await saveLead(db, { title: "Website", source: "referral", organization_id: org, businesses: [{ business: "concepts_hub", is_primary: true }] });
    const second = await saveLead(db, { title: "Another film", source: "referral", organization_id: org,
      businesses: [{ business: "capture_films", is_primary: true }] }, { confirm: true });
    // A disqualified lead does not count as open.
    await setStatus(db, first, "disqualified", "duplicate");
    await setStatus(db, second, "disqualified", "duplicate");
    await saveLead(db, { title: "Third try", source: "referral", organization_id: org, businesses: [{ business: "capture_films", is_primary: true }] });
    return { first, second };
  });
  const log = (await audit(db, "sales_lead.created")).find((x) => x.record_id === second);
  assert.ok(log.details.confirmed_possible_duplicates.includes(first), "the confirmation is audited");
});

test("archive is admin-only, audited, reversible and never deletes; archived leads cannot be changed", async () => {
  const { db, ids } = await setup();
  const { id } = await asUser(db, ids.staff, () => readyLead(db, ids));
  await asUser(db, ids.staff, () => code(db.query("SELECT public.archive_sales_lead($1, true)", [id]), "staff archive")).then((c) => assert.equal(c, "42501"));
  await asUser(db, ids.admin, () => db.query("SELECT public.archive_sales_lead($1, true)", [id]));
  assert.ok((await lead(db, id)).archived_at);
  await asUser(db, ids.staff, async () => {
    await rejects(setStatus(db, id, "assessing"), "status of archived");
    await rejects(setFit(db, id, { fit_need: "weak" }), "fit of archived");
  });
  await asUser(db, ids.admin, () => db.query("SELECT public.archive_sales_lead($1, false)", [id]));
  assert.equal((await lead(db, id)).archived_at, null);
  assert.deepEqual((await history(db, id)).map((x) => x.event).filter((e) => e === "archived" || e === "restored"), ["archived", "restored"]);
  assert.equal((await audit(db, "sales_lead.archived")).length, 1);
  assert.equal((await audit(db, "sales_lead.restored")).length, 1);
  assert.equal((await one(db, "SELECT count(*)::int n FROM public.sales_leads")).n, 1);
});

test("056: staff and admins can no longer delete website enquiries; reading and status updates still work", async () => {
  const { db, ids } = await setup();
  for (const who of [ids.staff, ids.admin]) {
    await asUser(db, who, async () => {
      const r = await db.query("DELETE FROM public.leads WHERE id = $1", [ids.enquiry]).catch((e) => e);
      assert.ok(r instanceof Error || r.affectedRows === 0, "delete refused");
      assert.equal((await one(db, "SELECT count(*)::int n FROM public.leads")).n, 1);
    });
  }
  await asUser(db, ids.staff, () => db.query("UPDATE public.leads SET status = 'contacted' WHERE id = $1", [ids.enquiry]));
  assert.equal((await one(db, "SELECT status::text s FROM public.leads WHERE id = $1", [ids.enquiry])).s, "contacted");
  const pol = (await db.query("SELECT policyname FROM pg_policies WHERE tablename = 'leads' ORDER BY 1")).rows.map((r) => r.policyname);
  assert.deepEqual(pol, ["leads_select_staff", "leads_update_staff"]);
  // An enquiry with a sales lead cannot be removed even by the service role.
  await asUser(db, ids.staff, () => db.query("SELECT public.start_sales_lead_from_enquiry($1)", [ids.enquiry]));
  await asService(db, () => rejects(db.query("DELETE FROM public.leads WHERE id = $1", [ids.enquiry]), "service delete of a qualified enquiry"));
});

test("down migrations remove 059-054 cleanly (Phase 3 first); enquiries, organisations and contacts stay", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const { org } = await readyLead(db, ids);
    await saveContact(db, org, { full_name: "Kept Contact" });
    await db.query("SELECT public.start_sales_lead_from_enquiry($1)", [ids.enquiry]);
  });
  for (const f of ["073_prospect_import", "071_reports", "070_proposal_documents", "069_delivery_links", "068_proposal_functions", "067_proposals", "066_tender_activity_links", "065_tender_functions", "064_tender_documents", "063_tenders", "062_activity_functions", "061_activity_notices", "060_activities", "059_lead_conversion_safeguards", "058_opportunity_functions", "057_opportunities",
    "056_enquiry_safeguards", "055_sales_lead_functions", "054_sales_leads"]) {
    await db.exec(readFileSync(new URL(`../supabase/migrations/down/${f}.down.sql`, import.meta.url), "utf8"));
  }
  const left = await one(db, `SELECT to_regclass('public.sales_leads') l, to_regclass('public.sales_lead_history') h,
    to_regprocedure('public.save_sales_lead(uuid,jsonb,boolean)') f, to_regprocedure('public.sales_lead_fit_band(text,text,text,text,text,text)') b,
    (SELECT count(*)::int FROM public.leads) e, (SELECT count(*)::int FROM public.organizations) o,
    (SELECT count(*)::int FROM public.organization_contacts) c,
    (SELECT count(*)::int FROM pg_policies WHERE tablename = 'leads' AND policyname = 'leads_delete_staff') p`);
  assert.deepEqual(left, { l: null, h: null, f: null, b: null, e: 1, o: 1, c: 1, p: 1 });
});
