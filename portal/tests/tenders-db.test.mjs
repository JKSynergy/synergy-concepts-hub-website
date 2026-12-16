// Client Acquisition Phase 5 (migrations 063-066) against the real migrations in PGlite:
// tenders and RFQs, businesses without an issuer relationship, team editing rights,
// the bid/no-bid assessment and band, the fixed status matrix and entry rules, the
// administrator-only decision, approval (self-decision and self-approval recorded),
// waivers, reopening and archiving, requirements, versioned documents and frozen
// submitted copies, the company library with expiry, per-currency values, Kampala
// deadlines, Phase 4 activity links to tenders, the navigation count, no deletion,
// finance/client refusal and the down migrations. Fictional data only.
//
// PGlite has one connection, so nothing here runs truly concurrently; row locks are
// exercised only sequentially (see CLIENT-ACQUISITION-PHASE-5.md, known limitations).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createDb, asUser, rejects, seed } from "./helpers/db.mjs";

const FIN = "00000000-0000-0000-0000-0000000000f1";
const STAFF2 = "00000000-0000-0000-0000-0000000000b2";
const ADMIN2 = "00000000-0000-0000-0000-0000000000a2";

async function setup() {
  const db = await createDb();
  const ids = await seed(db);
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test'), ('${STAFF2}', 'staff2@example.test'),
      ('${ADMIN2}', 'admin2@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
    UPDATE public.profiles SET role = 'staff' WHERE id = '${STAFF2}';
    UPDATE public.profiles SET role = 'admin' WHERE id = '${ADMIN2}';
  `);
  return { db, ids: { ...ids, finance: FIN, staff2: STAFF2, admin2: ADMIN2 } };
}

const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const rows = async (db, sql, params = []) => (await db.query(sql, params)).rows;
/** Inspect rows the current user cannot see, then restore the caller's role and identity. */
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

const DEADLINE = "2027-06-30T10:00:00+03:00";
const rand = () => Math.random().toString(36).slice(2, 7);
const saveOrg = (db, name) => db.query("SELECT public.save_organization(NULL, $1::jsonb, true) AS id", [JSON.stringify({ name })]).then((r) => r.rows[0].id);
const saveContact = (db, org, p) => db.query("SELECT public.save_organization_contact(NULL, $1, $2::jsonb) AS id", [org, JSON.stringify(p)]).then((r) => r.rows[0].id);
const saveTender = (db, id, p, confirm = false) => db.query("SELECT public.save_tender($1, $2::jsonb, $3) AS id", [id, JSON.stringify(p), confirm]).then((r) => r.rows[0].id);
const quick = (db, org, extra = {}) => saveTender(db, null, {
  tender_type: "rfq", title: `Event photography RFQ ${rand()}`, organization_id: org, source: "email_invitation",
  lead_business: "capture_films", submission_deadline_at: DEADLINE, ...extra }, true);
const status = (db, id, s, p = {}) => db.query("SELECT public.set_tender_status($1, $2, $3::jsonb)", [id, s, JSON.stringify(p)]);
const rate = (db, id, p) => db.query("SELECT public.rate_tender_criteria($1, $2::jsonb) AS band", [id, JSON.stringify(p)]).then((r) => r.rows[0].band);
const recommend = (db, id, r, note) => db.query("SELECT public.recommend_tender($1, $2, $3)", [id, r, note]);
const decide = (db, id, d, reason, note) => db.query("SELECT public.decide_tender($1, $2, $3, $4)", [id, d, reason, note]);
const approve = (db, id, note = null) => db.query("SELECT public.approve_tender_submission($1, $2)", [id, note]);
const submit = (db, id, p) => db.query("SELECT public.record_tender_submission($1, $2::jsonb)", [id, JSON.stringify(p)]);
const outcome = (db, id, p) => db.query("SELECT public.record_tender_outcome($1, $2::jsonb)", [id, JSON.stringify(p)]);
const reopen = (db, id, reason, to = null) => db.query("SELECT public.reopen_tender($1, $2, $3) AS s", [id, to, reason]).then((r) => r.rows[0].s);
const requirement = (db, id, tender, p) => db.query("SELECT public.save_tender_requirement($1, $2, $3::jsonb) AS id", [id, tender, JSON.stringify(p)]).then((r) => r.rows[0].id);
const team = (db, id, members) => db.query("SELECT public.set_tender_team($1, $2::jsonb)", [id, JSON.stringify({ members })]);
const businesses = (db, id, list) => db.query("SELECT public.set_tender_businesses($1, $2::jsonb)", [id, JSON.stringify({ businesses: list })]);
const tender = (db, id) => asService(db, () => one(db, "SELECT * FROM public.tenders WHERE id = $1", [id]));
const history = (db, id) => asService(db, () => rows(db, "SELECT * FROM public.tender_history WHERE tender_id = $1 ORDER BY created_at, id", [id]));
const audit = (db, action) => asService(db, () => rows(db, "SELECT * FROM public.audit_logs WHERE action = $1 ORDER BY created_at", [action]));
const kampalaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Kampala" });

const ALL_PASS = {
  services_match: { rating: "pass" }, eligibility: { rating: "pass" }, mandatory_documents_available: { rating: "pass" },
  deadline_feasible: { rating: "pass" }, relevant_experience: { rating: "strong" }, technical_capacity: { rating: "strong" },
  financial_capacity: { rating: "partial" }, delivery_capacity: { rating: "strong" },
  commercial_attractiveness: { rating: "strong" }, risk: { rating: "partial" },
};
const sha = (c) => c.repeat(64);
const doc = (tenderId, extra = {}) => {
  const id = crypto.randomUUID();
  return { id, category: "technical_submission", title: "Technical proposal", storage_path: `${tenderId}/${id}/proposal.pdf`,
    original_name: "proposal.pdf", mime_type: "application/pdf", size_bytes: 2048, sha256: sha("a"), ...extra };
};
const register = (db, tenderId, p) => db.query("SELECT public.register_tender_document($1, $2::jsonb) AS id", [tenderId, JSON.stringify(p)]).then((r) => r.rows[0].id);

/** As the caller: from identified to decision_pending (assessment complete, recommendation bid). */
async function toDecision(db, id) {
  await status(db, id, "screening");
  await status(db, id, "assessing");
  await rate(db, id, ALL_PASS);
  await recommend(db, id, "bid", "Strong fit with our event coverage experience.");
  await status(db, id, "decision_pending");
}
/** As an admin: decide to bid, prepare (one mandatory ready requirement and a document), review, approve. */
async function toApproved(db, id) {
  await decide(db, id, "bid", null, "Good fit and margin.");
  await requirement(db, null, id, { category: "technical_proposal", description: "Technical proposal", status: "ready" });
  await register(db, id, doc(id));
  await saveTender(db, id, { bid_value: 12500000, bid_currency: "UGX" });
  await status(db, id, "internal_review");
  await approve(db, id, "Approved for submission.");
}

// ── schema and access ─────────────────────────────────────────────────────────────────────────────
const TABLES = ["tenders", "tender_businesses", "tender_team", "tender_history", "tender_assessment_items",
  "tender_requirements", "tender_documents", "company_documents"];

test("063-066: RLS on with one staff-only read policy, no direct writes for anyone, helpers private, private bucket", async () => {
  const { db } = await setup();
  for (const t of TABLES) {
    const r = await one(db, `SELECT c.relrowsecurity rls,
      (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = $1) policies,
      (SELECT string_agg(p.cmd || ':' || p.qual, ',') FROM pg_policies p WHERE p.tablename = $1) q,
      has_table_privilege('authenticated', 'public.' || $1, 'INSERT') ins,
      has_table_privilege('authenticated', 'public.' || $1, 'UPDATE') upd,
      has_table_privilege('authenticated', 'public.' || $1, 'DELETE') del,
      has_table_privilege('service_role', 'public.' || $1, 'INSERT') sins,
      has_table_privilege('service_role', 'public.' || $1, 'UPDATE') supd,
      has_table_privilege('anon', 'public.' || $1, 'SELECT') anon,
      has_table_privilege('authenticated', 'public.' || $1, 'SELECT') sel
      FROM pg_class c WHERE c.relname = $1 AND c.relnamespace = 'public'::regnamespace`, [t]);
    assert.deepEqual(r, { rls: true, policies: 1, q: "SELECT:is_staff()", ins: false, upd: false, del: false,
      sins: false, supd: false, anon: false, sel: true }, t);
  }
  for (const f of ["tender_lock(uuid)", "tender_is_editor(public.tenders)", "tender_set_note(text)", "tender_band_of(uuid)",
    "tender_move_allowed(text,text)", "guard_tender()", "record_tender_history()", "tender_assert_ready_for_review(public.tenders)"]) {
    const r = await one(db, `SELECT has_function_privilege('authenticated', 'public.${f}', 'EXECUTE') a,
      has_function_privilege('anon', 'public.${f}', 'EXECUTE') n`);
    assert.deepEqual(r, { a: false, n: false }, f);
  }
  for (const f of ["save_tender(uuid,jsonb,boolean)", "decide_tender(uuid,text,text,text)", "tender_summaries(uuid[])",
    "record_document_download(text,uuid)"]) {
    const r = await one(db, `SELECT has_function_privilege('authenticated', 'public.${f}', 'EXECUTE') a,
      has_function_privilege('anon', 'public.${f}', 'EXECUTE') n`);
    assert.deepEqual(r, { a: true, n: false }, f);
  }
  const bucket = await one(db, "SELECT public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'tender-documents'");
  assert.equal(bucket.public, false);
  assert.equal(Number(bucket.file_size_limit), 20 * 1024 * 1024);
  assert.deepEqual([...bucket.allowed_mime_types].sort(), ["application/pdf",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "image/jpeg", "image/png"]);
  // No macro formats, archives or executables; no object policies anywhere in the migrations for this bucket.
  const all = ["063_tenders", "064_tender_documents", "065_tender_functions", "066_tender_activity_links"]
    .map((f) => readFileSync(new URL(`../supabase/migrations/${f}.sql`, import.meta.url), "utf8")).join("\n");
  assert.doesNotMatch(all, /CREATE POLICY[^;]*storage\.objects/i);
  assert.doesNotMatch(all, /macroEnabled|application\/zip|x-msdownload/i);
});

test("finance and clients read nothing and are refused every tender function (42501)", async () => {
  const { db, ids } = await setup();
  const tid = await asUser(db, ids.staff, async () => quick(db, await saveOrg(db, `Ministry Hall ${rand()}`)));
  for (const who of [ids.finance, ids.c1]) {
    await asUser(db, who, async () => {
      for (const t of TABLES) assert.equal((await rows(db, `SELECT * FROM public.${t}`)).length, 0, `${t} visible`);
      const calls = [
        ["SELECT public.save_tender(NULL, '{}'::jsonb, false)"], ["SELECT public.save_tender($1, '{}'::jsonb, false)", [tid]],
        ["SELECT * FROM public.find_tender_duplicates($1, 'x')", [tid]],
        ["SELECT public.set_tender_businesses($1, '{}'::jsonb)", [tid]], ["SELECT public.set_tender_team($1, '{}'::jsonb)", [tid]],
        ["SELECT public.assign_tender_owner($1, $1, NULL)", [tid]], ["SELECT public.rate_tender_criteria($1, '{}'::jsonb)", [tid]],
        ["SELECT public.recommend_tender($1, 'bid', 'x')", [tid]], ["SELECT public.decide_tender($1, 'bid', NULL, 'x')", [tid]],
        ["SELECT public.set_tender_status($1, 'screening', '{}'::jsonb)", [tid]], ["SELECT public.approve_tender_submission($1, NULL)", [tid]],
        ["SELECT public.record_tender_submission($1, '{}'::jsonb)", [tid]], ["SELECT public.record_tender_outcome($1, '{}'::jsonb)", [tid]],
        ["SELECT public.reopen_tender($1, NULL, 'x')", [tid]], ["SELECT public.archive_tender($1, 'x')", [tid]],
        ["SELECT public.restore_tender($1, 'x')", [tid]], ["SELECT public.save_tender_requirement(NULL, $1, '{}'::jsonb)", [tid]],
        ["SELECT public.register_tender_document($1, '{}'::jsonb)", [tid]], ["SELECT public.mark_tender_submitted_copy($1, true)", [tid]],
        ["SELECT public.archive_tender_document($1, 'x')", [tid]], ["SELECT public.attach_company_document($1, $1, NULL)", [tid]],
        ["SELECT * FROM public.record_document_download('tender', $1)", [tid]], ["SELECT public.save_company_document(NULL, '{}'::jsonb)"],
        ["SELECT public.archive_company_document($1, 'x')", [tid]], ["SELECT * FROM public.tender_summaries(ARRAY[$1]::uuid[])", [tid]],
        ["SELECT public.tender_attention_count()"],
        ["SELECT public.activity_ids_for('tender', $1)", [tid]], ["SELECT * FROM public.activity_summaries('tender', ARRAY[$1]::uuid[])", [tid]],
      ];
      for (const [sql, params = []] of calls) assert.equal(await code(db.query(sql, params), sql), "42501", sql);
    });
  }
  // anon cannot even read.
  await db.exec("SET ROLE anon;");
  try { assert.equal(await code(db.query("SELECT * FROM public.tenders")), "42501"); } finally { await db.exec("RESET ROLE;"); }
});

// ── creation, issuer, businesses and duplicates ───────────────────────────────────────────────────
test("quick capture: TND reference, identified, owner is the creator, lead business without any issuer relationship", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, `Kampala Events Authority ${rand()}`);
    const before = await asService(db, () => one(db, "SELECT count(*)::int n FROM public.organization_businesses"));
    const id = await saveTender(db, null, { tender_type: "rfq", title: "Conference photography", organization_id: org,
      source: "procurement_portal", lead_business: "academy" });
    const t = await tender(db, id);
    assert.match(t.reference, /^TND-\d{4}-0001$/);
    assert.equal(t.status, "identified");
    assert.equal(t.owner_id, ids.staff);
    assert.equal(t.submission_deadline_at, null);
    const b = await rows(db, "SELECT business, is_lead FROM public.tender_businesses WHERE tender_id = $1", [id]);
    assert.deepEqual(b, [{ business: "academy", is_lead: true }]);
    // Q5: no relationship required and none created.
    const after = await asService(db, () => one(db, "SELECT count(*)::int n FROM public.organization_businesses"));
    assert.equal(after.n, before.n);
    assert.equal((await history(db, id))[0].event, "created");
    assert.equal((await audit(db, "tender.created")).length, 1);
    // Required pieces.
    assert.match(await message(saveTender(db, null, { tender_type: "rfq", title: "No issuer", source: "other", lead_business: "academy" })), /issuing organisation/);
    assert.match(await message(saveTender(db, null, { tender_type: "rfq", title: "No business", organization_id: org, source: "other" })), /lead business/);
    assert.equal(await code(saveTender(db, null, { tender_type: "tender", title: "Bad type", organization_id: org, source: "other", lead_business: "academy" }, true)), "23514");
    assert.equal(await code(saveTender(db, null, { tender_type: "rfq", title: "Bad source", organization_id: org, source: "scraped", lead_business: "academy" }, true)), "23514");
    assert.match(await message(saveTender(db, null, { tender_type: "rfq", title: "Two leads", organization_id: org, source: "other",
      businesses: [{ business: "academy", is_lead: true }, { business: "creative_hub", is_lead: true }] }, true)), /duplicate key|one lead/);
    // Moments must carry a time zone; https links only.
    assert.match(await message(saveTender(db, null, { tender_type: "rfq", title: "No zone", organization_id: org, source: "other",
      lead_business: "academy", submission_deadline_at: "2027-03-01T10:00" }, true)), /time zone/);
    assert.equal(await code(saveTender(db, null, { tender_type: "rfq", title: "Insecure link", organization_id: org, source: "issuer_website",
      lead_business: "academy", source_url: "http://example.test/notice" }, true)), "23514");
  });
});

test("the issuer is required and active; the contact and related opportunity must be the issuer's", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.admin, async () => {
    const org = await saveOrg(db, `Issuer ${rand()}`);
    const other = await saveOrg(db, `Other ${rand()}`);
    const contact = await saveContact(db, other, { full_name: "Peter Outsider" });
    assert.match(await message(quick(db, org, { contact_id: contact })), /contact of the issuing organisation/);
    await db.query("SELECT public.archive_organization($1, $2)", [other, "Created in error for the test"]).catch(() => {});
    const archived = await asService(db, () => one(db, "SELECT archived_at FROM public.organizations WHERE id = $1", [other]));
    if (archived.archived_at) assert.match(await message(quick(db, other)), /not found or is archived/);
    // The issuer never changes.
    const id = await quick(db, org);
    await db.exec("RESET ROLE");
    assert.match(await message(db.query("UPDATE public.tenders SET organization_id = $1 WHERE id = $2", [other, id])), /cannot change/);
  });
});

test("T5 duplicates: the same issuer reference is always refused; a similar title or same-day deadline needs confirmation", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, `Uganda Tourism Board ${rand()}`);
    const first = await quick(db, org, { title: "Annual Report Design", issuer_reference: "UTB/RFQ/2026/014" });
    assert.match(await message(saveTender(db, null, { tender_type: "rfq", title: "Something else", organization_id: org, source: "other",
      lead_business: "creative_hub", issuer_reference: "utb/rfq/2026/014" }, true)), /duplicate_issuer_reference/);
    assert.match(await message(saveTender(db, null, { tender_type: "rfq", title: "annual report design!", organization_id: org,
      source: "other", lead_business: "creative_hub" })), /possible_duplicate/);
    const dups = await rows(db, "SELECT reference, reasons FROM public.find_tender_duplicates($1, $2, $3, $4::timestamptz, NULL)",
      [org, "Annual report  design", "UTB/RFQ/2026/014", DEADLINE]);
    assert.equal(dups.length, 1);
    assert.deepEqual(dups[0].reasons, ["same_issuer_reference", "same_title", "same_deadline"]);
    const second = await saveTender(db, null, { tender_type: "rfq", title: "Annual report design", organization_id: org, source: "other",
      lead_business: "creative_hub" }, true);
    assert.notEqual(second, first);
    assert.equal((await audit(db, "tender.created")).at(-1).details.confirmed_duplicate, true);
    // Another issuer may use the same reference.
    const org2 = await saveOrg(db, `Other Board ${rand()}`);
    await quick(db, org2, { issuer_reference: "UTB/RFQ/2026/014" });
    // Editing into a duplicate reference is refused too.
    assert.match(await message(saveTender(db, second, { issuer_reference: "UTB/RFQ/2026/014" })), /duplicate_issuer_reference/);
  });
});

// ── editing rights (T14), team and owner ───────────────────────────────────────────────────────────
test("T14: any staff member creates and reads; only the owner, team members or an admin edit; the owner manages the team", async () => {
  const { db, ids } = await setup();
  const org = await asUser(db, ids.staff, () => saveOrg(db, `Hotel ${rand()}`));
  const id = await asUser(db, ids.staff, () => quick(db, org));
  await asUser(db, ids.staff2, async () => {
    assert.equal((await rows(db, "SELECT id FROM public.tenders WHERE id = $1", [id])).length, 1, "staff read every tender");
    assert.equal(await code(saveTender(db, id, { description: "Taking over" })), "42501");
    assert.equal(await code(status(db, id, "screening")), "42501");
    assert.equal(await code(team(db, id, [{ profile_id: ids.staff2, team_role: "technical" }])), "42501");
    assert.equal(await code(db.query("SELECT public.assign_tender_owner($1, $2, NULL)", [id, ids.staff2])), "42501");
  });
  await asUser(db, ids.staff, async () => {
    assert.match(await message(team(db, id, [{ profile_id: ids.staff, team_role: "technical" }])), /owner is already responsible/);
    assert.match(await message(team(db, id, [{ profile_id: ids.finance, team_role: "technical" }])), /active Synergy team members/);
    await team(db, id, [{ profile_id: ids.staff2, team_role: "documents" }]);
  });
  await asUser(db, ids.staff2, async () => {
    await saveTender(db, id, { description: "Scope: two days of coverage and an edited highlights film." });
    await status(db, id, "screening");
    // A team member is not the owner: cannot change the team or hand the tender over.
    assert.equal(await code(team(db, id, [])), "42501");
  });
  // Staff hand over their own tender; admins reassign anyone's; a new owner leaves the team list.
  await asUser(db, ids.staff, () => db.query("SELECT public.assign_tender_owner($1, $2, 'On leave next week')", [id, ids.staff2]));
  const t = await tender(db, id);
  assert.equal(t.owner_id, ids.staff2);
  assert.equal((await asService(db, () => rows(db, "SELECT * FROM public.tender_team WHERE tender_id = $1 AND removed_at IS NULL", [id]))).length, 0);
  await asUser(db, ids.admin, () => db.query("SELECT public.assign_tender_owner($1, $2, NULL)", [id, ids.staff]));
  const events = (await history(db, id)).map((h) => h.event);
  for (const e of ["created", "team_added", "team_removed", "edited", "status_changed", "owner_changed"]) assert.ok(events.includes(e), e);
  // Business set: one to four, exactly one lead, frozen after approval.
  await asUser(db, ids.staff, async () => {
    await businesses(db, id, [{ business: "capture_films", is_lead: false }, { business: "creative_hub", is_lead: true, services: "Print" }]);
    const b = await rows(db, "SELECT business, is_lead FROM public.tender_businesses WHERE tender_id = $1 AND removed_at IS NULL ORDER BY business", [id]);
    assert.deepEqual(b, [{ business: "capture_films", is_lead: false }, { business: "creative_hub", is_lead: true }]);
    assert.match(await message(businesses(db, id, [{ business: "academy", is_lead: false }])), /exactly one lead/);
    assert.match(await message(businesses(db, id, [])), /one to four/);
    await businesses(db, id, [{ business: "academy", is_lead: true }]);
    const removed = await rows(db, "SELECT business FROM public.tender_businesses WHERE tender_id = $1 AND removed_at IS NOT NULL ORDER BY business", [id]);
    assert.deepEqual(removed.map((r) => r.business), ["capture_films", "creative_hub"]);
  });
});

// ── assessment and band ─────────────────────────────────────────────────────────────────────────────
test("band: blocked, insufficient, favourable, mixed; a bid recommendation on a blocked assessment needs a 20+ character note", async () => {
  const { db, ids } = await setup();
  const band = async (p) => (await one(db, "SELECT public.tender_assessment_band($1::jsonb) b", [JSON.stringify(p)])).b;
  const flat = Object.fromEntries(Object.entries(ALL_PASS).map(([k, v]) => [k, v.rating]));
  assert.equal(await band(flat), "favourable");
  assert.equal(await band({ ...flat, eligibility: "fail" }), "blocked");
  assert.equal(await band({ ...flat, risk: "weak" }), "mixed");
  assert.equal(await band({ ...flat, deadline_feasible: "unknown" }), "mixed");
  assert.equal(await band({}), "insufficient");
  assert.equal(await band({ services_match: "fail" }), "blocked");
  assert.equal(await band({ services_match: "pass", eligibility: "pass", mandatory_documents_available: "pass", deadline_feasible: "pass" }), "insufficient");
  await asUser(db, ids.staff, async () => {
    const id = await quick(db, await saveOrg(db, `Bank ${rand()}`));
    assert.match(await message(recommend(db, id, "bid", "Looks fine")), /being assessed/);
    await status(db, id, "screening");
    await status(db, id, "assessing");
    assert.equal(await code(rate(db, id, { services_match: { rating: "strong" } })), "23514");
    assert.equal(await code(rate(db, id, { risk: { rating: "pass" } })), "23514");
    assert.equal(await code(rate(db, id, { colour: { rating: "pass" } })), "23514");
    assert.equal(await rate(db, id, { ...ALL_PASS, eligibility: { rating: "fail", note: "Requires a local office" } }), "blocked");
    assert.match(await message(recommend(db, id, "bid", "We can do it.")), /at least 20 characters/);
    await recommend(db, id, "bid", "We can partner with a registered local firm to meet eligibility.");
    assert.equal((await tender(db, id)).recommendation, "bid");
    const assessed = (await history(db, id)).filter((h) => h.event === "assessed");
    assert.equal(assessed.length, 10);
    // Re-rating one criterion records only that change.
    await rate(db, id, { risk: { rating: "weak", note: "Tight payment terms" } });
    assert.equal((await history(db, id)).filter((h) => h.event === "assessed").length, 11);
  });
});

// ── lifecycle ─────────────────────────────────────────────────────────────────────────────────────────
test("full lifecycle by a single administrator: self-decided and self-approved are recorded; a win creates nothing else", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.admin, async () => {
    const org = await saveOrg(db, `National Museum ${rand()}`);
    const id = await quick(db, org, { tender_type: "rfp", issuer_reference: "NM/RFP/07" });
    const counts = async () => asService(db, () => one(db, `SELECT (SELECT count(*)::int FROM public.projects) p,
      (SELECT count(*)::int FROM public.invoices) i, (SELECT count(*)::int FROM public.sales_leads) l,
      (SELECT count(*)::int FROM public.opportunities) o, (SELECT count(*)::int FROM public.organization_businesses) ob,
      (SELECT lifecycle FROM public.organizations WHERE id = '${org}') lc`));
    const before = await counts();
    // Decision pending needs every criterion and a recommendation.
    await status(db, id, "screening");
    await status(db, id, "assessing");
    assert.match(await message(status(db, id, "decision_pending")), /Rate every criterion first \(10 not rated\)/);
    await rate(db, id, { ...ALL_PASS, risk: { rating: "unknown" } });
    assert.match(await message(status(db, id, "decision_pending")), /note to every criterion rated unknown/);
    await rate(db, id, { risk: { rating: "unknown", note: "Payment terms not published yet" } });
    assert.match(await message(status(db, id, "decision_pending")), /recommendation first/);
    await recommend(db, id, "bid", "Strong portfolio match.");
    await status(db, id, "decision_pending");
    assert.equal(await tender(db, id).then((t) => t.status), "decision_pending");
    assert.match(await message(status(db, id, "preparing", { note: "skip" })), /administrator records the bid decision/);
    await decide(db, id, "bid", null, "Strategic client, good margin.");
    let t = await tender(db, id);
    assert.deepEqual([t.status, t.decision, t.decided_by, t.decided_by_owner], ["preparing", "bid", ids.admin, true]);
    // Internal review needs the mandatory checklist ready and a submission document.
    const req = await requirement(db, null, id, { category: "statutory_document", description: "Tax clearance certificate" });
    await requirement(db, null, id, { category: "security_or_bond", description: "Bid security (if requested)", mandatory: false });
    assert.match(await message(status(db, id, "internal_review")), /1 mandatory requirement\(s\) are not ready/);
    await requirement(db, req, null, { status: "ready" });
    assert.match(await message(status(db, id, "internal_review")), /technical submission or supporting document/);
    const d1 = await register(db, id, doc(id, { is_submitted_copy: true }));
    await status(db, id, "internal_review");
    // Approval needs the bid value (not for registrations or expressions of interest).
    assert.match(await message(approve(db, id)), /bid value and currency/);
    await status(db, id, "preparing", { note: "Add the bid value" });
    await saveTender(db, id, { bid_value: 48000, bid_currency: "USD", expected_cost: 30000, cost_currency: "USD" });
    await status(db, id, "internal_review");
    await approve(db, id, "Pack checked.");
    t = await tender(db, id);
    assert.deepEqual([t.status, t.submission_approved_by, t.approved_by_owner], ["approved", ids.admin, true]);
    assert.match(await message(saveTender(db, id, { bid_value: 50000 })), /fixed once the submission is approved/);
    // Submission needs a confirmation or a receipt.
    assert.match(await message(submit(db, id, { submission_method: "email" })), /confirmation/);
    await submit(db, id, { submission_method: "email", submission_confirmation: "Email: NM/RFP/07 proposal received" });
    t = await tender(db, id);
    assert.equal(t.status, "submitted");
    assert.equal(t.submitted_by, ids.admin);
    // Submitted copies are frozen.
    assert.match(await message(db.query("SELECT public.mark_tender_submitted_copy($1, false)", [d1])), /submitted copies cannot change/);
    assert.match(await message(db.query("SELECT public.archive_tender_document($1, 'Wrong file')", [d1])), /submitted copies cannot change/);
    assert.match(await message(register(db, id, doc(id, { is_submitted_copy: true }))), /submitted copies cannot change/);
    await register(db, id, doc(id, { category: "clarification", title: "Clarification answers" }));
    await status(db, id, "evaluation");
    // Outcome: win factors and the awarded value (it may be another currency; never converted).
    assert.match(await message(outcome(db, id, { outcome: "awarded", outcome_on: kampalaToday() })), /reason we won/);
    assert.match(await message(outcome(db, id, { outcome: "awarded", outcome_on: kampalaToday(), win_factors: ["portfolio"] })), /awarded value/);
    assert.match(await message(outcome(db, id, { outcome: "awarded", outcome_on: "2099-01-01", win_factors: ["portfolio"],
      awarded_value: 1, awarded_currency: "UGX" })), /future/);
    await outcome(db, id, { outcome: "awarded", outcome_on: kampalaToday(), win_factors: ["portfolio", "quality"],
      awarded_value: 175000000, awarded_currency: "UGX" });
    t = await tender(db, id);
    assert.deepEqual([t.status, t.awarded_currency, t.bid_currency], ["awarded", "UGX", "USD"]);
    // Nothing else was created or changed (T21: the relationship is a manual prompt).
    assert.deepEqual(await counts(), before);
    const events = (await history(db, id)).map((h) => h.event);
    for (const e of ["created", "status_changed", "assessed", "recommended", "decided", "requirement_added", "requirement_changed",
      "document_added", "approved", "submitted", "outcome_recorded", "edited"]) assert.ok(events.includes(e), e);
    const decided = (await history(db, id)).find((h) => h.event === "decided");
    assert.equal(decided.new_value.self_decided, true);
    const approved = (await history(db, id)).find((h) => h.event === "approved");
    assert.equal(approved.new_value.self_approved, true);
    assert.equal((await audit(db, "tender.approved"))[0].details.self_approved, true);
    assert.equal((await audit(db, "tender.decided"))[0].details.self_decided, true);
  });
});

test("staff cannot decide, approve, withdraw after approval, reopen or archive; another admin's decision is not self-decided", async () => {
  const { db, ids } = await setup();
  const id = await asUser(db, ids.staff, async () => { const t = await quick(db, await saveOrg(db, `School ${rand()}`)); await toDecision(db, t); return t; });
  await asUser(db, ids.staff, async () => {
    assert.equal(await code(decide(db, id, "bid", null, "I think so")), "42501");
    assert.equal(await code(decide(db, id, "no_bid", "strategic", "Not for us")), "42501");
  });
  await asUser(db, ids.admin, async () => {
    assert.match(await message(decide(db, id, "no_bid", null, "Not for us")), /main reason/);
    await decide(db, id, "bid", null, "Recommended and we have capacity.");
    assert.equal((await tender(db, id)).decided_by_owner, false);
  });
  await asUser(db, ids.staff, async () => {
    await requirement(db, null, id, { category: "form", description: "Signed bid form", status: "ready" });
    await register(db, id, doc(id));
    await saveTender(db, id, { bid_value: 9000000, bid_currency: "UGX" });
    await status(db, id, "internal_review");
    assert.equal(await code(approve(db, id)), "42501");
    assert.equal(await code(status(db, id, "approved")), "42501");
  });
  await asUser(db, ids.admin, () => approve(db, id));
  assert.equal((await tender(db, id)).approved_by_owner, false);
  await asUser(db, ids.staff, async () => {
    assert.equal(await code(status(db, id, "withdrawn", { reason: "capacity", note: "Team booked" })), "42501");
    assert.equal(await code(status(db, id, "preparing", { note: "Change it" })), "42501");
    assert.equal(await code(db.query("SELECT public.archive_tender($1, 'Created by mistake')", [id])), "42501");
    await status(db, id, "lapsed", { note: "The courier did not reach the office in time." });
    assert.equal(await code(reopen(db, id, "The issuer extended the deadline")), "42501");
  });
  await asUser(db, ids.admin, async () => {
    assert.equal(await reopen(db, id, "The issuer extended the deadline by a week"), "approved");
    await status(db, id, "withdrawn", { reason: "capacity", note: "Team booked for a national event." });
    assert.equal((await tender(db, id)).status, "withdrawn");
  });
});

test("the move matrix: single steps only, nothing skipped, even with direct writes as the database owner", async () => {
  const { db, ids } = await setup();
  const id = await asUser(db, ids.staff, async () => quick(db, await saveOrg(db, `Hospital ${rand()}`)));
  await asUser(db, ids.staff, async () => {
    for (const s of ["assessing", "decision_pending", "preparing", "internal_review", "evaluation", "lapsed", "withdrawn"]) {
      assert.match(await message(status(db, id, s, { note: "Trying to skip", reason: "capacity" })), /cannot move from identified/, s);
    }
    assert.match(await message(status(db, id, "submitted")), /Record the submission/);
    assert.match(await message(status(db, id, "awarded")), /Record the outcome/);
    assert.match(await message(status(db, id, "identified")), /different status/);
  });
  // The trigger enforces the matrix for every writer.
  await db.exec("RESET ROLE");
  assert.match(await message(db.query("UPDATE public.tenders SET status = 'preparing' WHERE id = $1", [id])), /cannot move from identified to preparing/);
  assert.match(await message(db.query(`INSERT INTO public.tenders (reference, tender_type, title, organization_id, source, status)
    SELECT 'TND-2026-9999', 'rfq', 'Inserted directly', organization_id, 'other', 'approved' FROM public.tenders WHERE id = $1`, [id])), /starts as identified/);
  // Matrix function matches the plan exactly.
  const allowed = await rows(db, `SELECT f, t FROM unnest(ARRAY['identified','screening','assessing','decision_pending','preparing',
    'internal_review','approved','submitted','evaluation','awarded','not_awarded','no_bid','dismissed','withdrawn','cancelled_by_issuer','lapsed']) f,
    unnest(ARRAY['identified','screening','assessing','decision_pending','preparing','internal_review','approved','submitted','evaluation',
    'awarded','not_awarded','no_bid','dismissed','withdrawn','cancelled_by_issuer','lapsed']) t WHERE public.tender_move_allowed(f, t) ORDER BY 1, 2`);
  assert.deepEqual(allowed.map((r) => `${r.f}>${r.t}`).sort(), [
    "approved>lapsed", "approved>preparing", "approved>submitted", "approved>withdrawn",
    "assessing>cancelled_by_issuer", "assessing>decision_pending", "assessing>dismissed", "assessing>lapsed",
    "decision_pending>assessing", "decision_pending>no_bid", "decision_pending>preparing",
    "evaluation>awarded", "evaluation>cancelled_by_issuer", "evaluation>not_awarded", "evaluation>withdrawn",
    "identified>cancelled_by_issuer", "identified>dismissed", "identified>screening",
    "internal_review>approved", "internal_review>preparing",
    "preparing>cancelled_by_issuer", "preparing>internal_review", "preparing>lapsed", "preparing>withdrawn",
    "screening>assessing", "screening>cancelled_by_issuer", "screening>dismissed",
    "submitted>awarded", "submitted>cancelled_by_issuer", "submitted>evaluation", "submitted>not_awarded", "submitted>withdrawn",
  ].sort());
});

test("entry rules: deadline from assessing (rolling registrations excepted), reasons and notes for closing, owner may dismiss", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, `Council ${rand()}`);
    const id = await quick(db, org, { submission_deadline_at: null });
    await status(db, id, "screening");
    assert.match(await message(status(db, id, "assessing")), /submission deadline first/);
    const reg = await quick(db, org, { tender_type: "supplier_registration", submission_deadline_at: null, title: "Supplier registration 2027" });
    await status(db, reg, "screening");
    await status(db, reg, "assessing");
    assert.match(await message(status(db, id, "dismissed", { note: "Not relevant" })), /main reason/);
    assert.match(await message(status(db, id, "dismissed", { reason: "not_our_services" })), /at least 5 characters/);
    await status(db, id, "dismissed", { reason: "not_our_services", note: "Civil works only." });
    const t = await tender(db, id);
    assert.deepEqual([t.status, t.status_reason], ["dismissed", "not_our_services"]);
    assert.match(await message(saveTender(db, id, { title: "Edit a closed one" })), /closed/);
    const late = await quick(db, org, { title: "Cancelled by issuer" });
    await status(db, late, "cancelled_by_issuer", { note: "Issuer withdrew the notice." });
    assert.equal((await tender(db, late)).status, "cancelled_by_issuer");
  });
});

test("no bid closes with a reason; reopening returns to the last open status and clears the decision; supplier registration validity", async () => {
  const { db, ids } = await setup();
  const id = await asUser(db, ids.staff, async () => { const t = await quick(db, await saveOrg(db, `Agency ${rand()}`)); await toDecision(db, t); return t; });
  await asUser(db, ids.admin, async () => {
    await decide(db, id, "no_bid", "deadline_too_short", "Three days is not enough to prepare samples.");
    let t = await tender(db, id);
    assert.deepEqual([t.status, t.status_reason, t.decision], ["no_bid", "deadline_too_short", "no_bid"]);
    assert.match(await message(reopen(db, id, "Too short")), /at least 10 characters/);
    assert.match(await message(reopen(db, id, "The issuer extended the deadline", "preparing")), /status it had before it closed \(decision_pending\)/);
    assert.equal(await reopen(db, id, "The issuer extended the deadline by two weeks"), "decision_pending");
    t = await tender(db, id);
    assert.deepEqual([t.status, t.decision, t.decided_by, t.status_reason], ["decision_pending", null, null, null]);
    const reopened = (await history(db, id)).find((h) => h.event === "reopened");
    assert.equal(reopened.old_value.decision, "no_bid");
    assert.equal(reopened.old_value.status_reason, "deadline_too_short");
    // Supplier registration: awarded means registered until a date.
    const reg = await quick(db, await saveOrg(db, `Utility ${rand()}`), { tender_type: "supplier_registration", title: "Prequalification 2027" });
    await toDecision(db, reg);
    await decide(db, reg, "bid", null, "We want to be on the supplier list.");
    await requirement(db, null, reg, { category: "statutory_document", description: "Certificate of incorporation", status: "ready" });
    await register(db, reg, doc(reg, { category: "supporting", title: "Company profile" }));
    await status(db, reg, "internal_review");
    await approve(db, reg); // no bid value needed for a registration
    await submit(db, reg, { submission_method: "portal", submission_confirmation: "Portal ref 55102" });
    assert.match(await message(outcome(db, reg, { outcome: "awarded", outcome_on: kampalaToday(), win_factors: ["portfolio"] })), /registration is valid/);
    await outcome(db, reg, { outcome: "awarded", outcome_on: kampalaToday(), win_factors: ["portfolio"], registration_valid_until: "2027-12-31" });
    assert.equal((await tender(db, reg)).registration_valid_until.toISOString?.().slice(0, 10) ?? String((await tender(db, reg)).registration_valid_until), "2027-12-31");
    // A not-awarded outcome needs a reason.
    const lost = await quick(db, await saveOrg(db, `Lost ${rand()}`));
    await toDecision(db, lost);
    await toApproved(db, lost);
    await submit(db, lost, { submission_method: "physical", submission_confirmation: "Stamped receipt 0098" });
    assert.match(await message(outcome(db, lost, { outcome: "not_awarded", outcome_on: kampalaToday() })), /main reason/);
    await outcome(db, lost, { outcome: "not_awarded", outcome_on: kampalaToday(), reason: "price" });
    assert.equal(await reopen(db, lost, "The award was challenged and re-evaluated"), "submitted");
    const t2 = await tender(db, lost);
    assert.deepEqual([t2.status, t2.outcome_on, t2.status_reason, t2.decision], ["submitted", null, null, "bid"]);
  });
});

test("late submissions need an explanation; the submission time cannot be in the future", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.admin, async () => {
    const id = await quick(db, await saveOrg(db, `Late ${rand()}`), { submission_deadline_at: "2026-01-10T12:00:00+03:00" });
    await toDecision(db, id);
    await toApproved(db, id);
    assert.match(await message(submit(db, id, { submission_method: "email", submission_confirmation: "x123" })), /explain the late submission/);
    assert.match(await message(submit(db, id, { submission_method: "email", submission_confirmation: "x123", submitted_at: "2099-01-01T10:00:00+03:00" })), /future/);
    await submit(db, id, { submission_method: "email", submission_confirmation: "x123", note: "Issuer accepted late bids by email." });
    assert.equal((await history(db, id)).find((h) => h.event === "submitted").new_value.late, true);
  });
});

// ── requirements ────────────────────────────────────────────────────────────────────────────────────────
test("requirements: admin-only waiver, un-mandating and removal of mandatory items; notes; due by the deadline (Kampala date)", async () => {
  const { db, ids } = await setup();
  const id = await asUser(db, ids.staff, async () => quick(db, await saveOrg(db, `Embassy ${rand()}`),
    { submission_deadline_at: "2027-03-10T01:00:00+03:00" })); // 9 March in UTC, 10 March in Kampala
  await asUser(db, ids.staff, async () => {
    const r = await requirement(db, null, id, { category: "security_or_bond", description: "Bid security of 2%" });
    assert.equal(await code(requirement(db, r, null, { status: "waived", status_note: "Issuer confirmed not needed" })), "42501");
    assert.equal(await code(requirement(db, r, null, { mandatory: false })), "42501");
    assert.equal(await code(requirement(db, r, null, { removed: true })), "42501");
    assert.equal(await code(requirement(db, r, null, { status: "not_applicable" })), "23514");
    await requirement(db, r, null, { status: "not_applicable", status_note: "Only for bids above 50 million" });
    await requirement(db, r, null, { due_on: "2027-03-10" }); // the Kampala deadline date is allowed
    assert.match(await message(requirement(db, r, null, { due_on: "2027-03-11" })), /due by the submission deadline/);
    const optional = await requirement(db, null, id, { category: "sample_or_portfolio", description: "Samples of print work", mandatory: false });
    await requirement(db, optional, null, { status: "waived", status_note: "Optional samples not needed" });
    await requirement(db, optional, null, { removed: true });
    assert.match(await message(requirement(db, optional, null, { status: "ready" })), /removed/);
  });
  await asUser(db, ids.admin, async () => {
    const r2 = await requirement(db, null, id, { category: "statutory_document", description: "Trading licence" });
    await requirement(db, r2, null, { status: "waived", status_note: "Issuer waived for registered suppliers" });
    await requirement(db, r2, null, { removed: true });
  });
  const ev = (await history(db, id)).map((h) => h.event);
  for (const e of ["requirement_added", "requirement_changed", "requirement_removed"]) assert.ok(ev.includes(e), e);
  const s = await asUser(db, ids.staff, () => one(db, "SELECT * FROM public.tender_summaries(ARRAY[$1]::uuid[])", [id]));
  assert.deepEqual([s.mandatory_total, s.mandatory_ready, s.requirements_total, s.lead_business], [1, 1, 1, "capture_films"]);
});

// ── documents and library ────────────────────────────────────────────────────────────────────────────────
test("documents: path bound to the tender, exactly one source, versions numbered, rows immutable, archive is admin only", async () => {
  const { db, ids } = await setup();
  const [idA, idB] = await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, `Ministry ${rand()}`);
    return [await quick(db, org), await quick(db, org, { title: "Second tender" })];
  });
  await asUser(db, ids.staff, async () => {
    const p = doc(idA);
    assert.match(await message(register(db, idB, p)), /not stored where this tender/);
    assert.equal(await code(register(db, idA, { ...p, external_url: "https://example.test/notice" })), "23514");
    assert.equal(await code(register(db, idA, { ...p, sha256: "abc" })), "23514");
    assert.equal(await code(register(db, idA, { ...p, mime_type: "application/zip" })), "23514");
    assert.equal(await code(register(db, idA, { ...p, size_bytes: 21 * 1024 * 1024 })), "23514");
    const v1 = await register(db, idA, p);
    const v2 = await register(db, idA, { ...doc(idA), version_of: v1, sha256: sha("b") });
    const v3 = await register(db, idA, { ...doc(idA), version_of: v2, sha256: sha("c") }); // resolves to the first version
    const vs = await rows(db, "SELECT id, version_of, version_no FROM public.tender_documents WHERE tender_id = $1 ORDER BY version_no", [idA]);
    assert.deepEqual(vs.map((v) => [v.version_of, v.version_no]), [[null, 1], [v1, 2], [v1, 3]]);
    assert.ok(vs.some((v) => v.id === v3));
    assert.match(await message(register(db, idB, { ...doc(idB), version_of: v1 })), /earlier version was not found/);
    const link = await register(db, idA, { category: "notice", title: "Notice on the portal", external_url: "https://portal.example.test/notice/77" });
    assert.ok(link);
    assert.equal(await code(db.query("SELECT public.archive_tender_document($1, 'Wrong upload')", [v1])), "42501");
  });
  await asUser(db, ids.staff2, async () => assert.equal(await code(register(db, idA, doc(idA))), "42501"));
  const first = await asService(db, () => one(db, "SELECT id FROM public.tender_documents WHERE tender_id = $1 AND version_no = 1 AND storage_path IS NOT NULL", [idA]));
  await asUser(db, ids.admin, () => db.query("SELECT public.archive_tender_document($1, 'Uploaded the wrong file')", [first.id]));
  await db.exec("RESET ROLE");
  assert.match(await message(db.query("UPDATE public.tender_documents SET title = 'Renamed' WHERE tender_id = $1", [idA])), /never changes/);
  assert.match(await message(db.query("DELETE FROM public.tender_documents WHERE tender_id = $1", [idA])), /never deleted/);
  const ev = (await asService(db, () => rows(db, "SELECT event FROM public.tender_history WHERE tender_id = $1", [idA]))).map((h) => h.event);
  assert.ok(ev.includes("document_added") && ev.includes("document_archived"));
});

test("company library: admin manages versions with optional dates; staff attach the current version, pinned; expiry warnings", async () => {
  const { db, ids } = await setup();
  const libDoc = (extra = {}) => { const id = crypto.randomUUID(); return { id, doc_type: "tax_clearance", title: "Tax clearance 2026",
    storage_path: `library/${id}/tax-clearance.pdf`, original_name: "tax-clearance.pdf", mime_type: "application/pdf", size_bytes: 1000, sha256: sha("d"), ...extra }; };
  const saveLib = (p, id = null) => db.query("SELECT public.save_company_document($1, $2::jsonb) AS id", [id, JSON.stringify(p)]).then((r) => r.rows[0].id);
  assert.equal((await asService(db, () => one(db, "SELECT count(*)::int n FROM public.company_documents"))).n, 0, "the library starts empty");
  await asUser(db, ids.staff, async () => assert.equal(await code(saveLib(libDoc())), "42501"));
  const { first, group } = await asUser(db, ids.admin, async () => {
    const f = await saveLib(libDoc({ business: "capture_films", issued_on: "2026-01-01", expires_on: "2027-01-31" }));
    const g = await saveLib(libDoc({ doc_type: "incorporation", title: "Certificate of incorporation", sha256: sha("e") })); // no dates, group-wide
    assert.equal(await code(saveLib(libDoc({ issued_on: "2026-05-01", expires_on: "2026-04-01" }))), "23514");
    assert.equal(await code(saveLib(libDoc({ doc_type: "ppda_registration" }))), "23514");
    const bad = libDoc();
    assert.match(await message(saveLib({ ...bad, storage_path: `library/${crypto.randomUUID()}/x.pdf` })), /library documents belong/);
    return { first: f, group: g };
  });
  const tid = await asUser(db, ids.staff, async () => quick(db, await saveOrg(db, `Library user ${rand()}`), { submission_deadline_at: "2027-03-01T10:00:00+03:00" }));
  await asUser(db, ids.staff, async () => {
    await db.query("SELECT public.attach_company_document($1, $2, NULL)", [tid, first]);
    assert.match(await message(db.query("SELECT public.attach_company_document($1, $2, NULL)", [tid, first])), /already attached/);
    await db.query("SELECT public.attach_company_document($1, $2, NULL)", [tid, group]);
    const s = await one(db, "SELECT * FROM public.tender_summaries(ARRAY[$1]::uuid[])", [tid]);
    assert.equal(s.expiring_attachments, 1, "tax clearance expires before the deadline");
    assert.equal(s.documents_count, 2);
  });
  // A renewal supersedes the old version; the tender keeps the pinned one.
  const renewal = await asUser(db, ids.admin, () => saveLib(libDoc({ version_of: first, title: "Tax clearance 2027", expires_on: "2028-01-31", sha256: sha("f") })));
  await asService(db, async () => {
    const old = await one(db, "SELECT superseded_by, version_no FROM public.company_documents WHERE id = $1", [first]);
    const now = await one(db, "SELECT version_of, version_no, doc_type, business FROM public.company_documents WHERE id = $1", [renewal]);
    assert.deepEqual([old.superseded_by, old.version_no, now.version_of, now.version_no, now.doc_type, now.business],
      [renewal, 1, first, 2, "tax_clearance", "capture_films"]);
    assert.equal((await one(db, "SELECT count(*)::int n FROM public.tender_documents WHERE company_document_id = $1", [first])).n, 1);
  });
  await asUser(db, ids.staff, async () => {
    const other = await quick(db, await saveOrg(db, `Second user ${rand()}`));
    assert.match(await message(db.query("SELECT public.attach_company_document($1, $2, NULL)", [other, first])), /current version/);
    // Downloads are recorded; the path comes from the database after the role check.
    const dl = await one(db, "SELECT * FROM public.record_document_download('library', $1)", [renewal]);
    assert.match(dl.storage_path, /^library\//);
    const tdoc = await one(db, "SELECT id FROM public.tender_documents WHERE tender_id = $1 AND company_document_id = $2", [tid, first]);
    const dl2 = await one(db, "SELECT * FROM public.record_document_download('tender', $1)", [tdoc.id]);
    assert.match(dl2.storage_path, new RegExp(`^library/${first}/`));
  });
  assert.equal((await audit(db, "tender.document_downloaded")).length, 2);
  await asUser(db, ids.admin, async () => {
    await db.query("SELECT public.save_company_document($1, $2::jsonb)", [renewal, JSON.stringify({ expires_on: "2028-02-28" })]);
    await db.query("SELECT public.archive_company_document($1, 'Replaced by a new certificate')", [group]);
    assert.match(await message(db.query("SELECT public.save_company_document($1, $2::jsonb)", [group, JSON.stringify({ title: "Changed" })])), /archived/);
  });
  await db.exec("RESET ROLE");
  assert.match(await message(db.query("UPDATE public.company_documents SET sha256 = $1 WHERE id = $2", [sha("0"), renewal])), /never change/);
  assert.match(await message(db.query("DELETE FROM public.company_documents")), /never deleted/);
});

// ── values and currencies ─────────────────────────────────────────────────────────────────────────────
test("values: every amount with its own currency, the cost in the bid currency, never combined", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, `Values ${rand()}`);
    const id = await quick(db, org, { estimated_value: 30000000, estimated_currency: "UGX" });
    assert.equal((await tender(db, id)).value_basis, "our_estimate");
    assert.equal(await code(saveTender(db, id, { estimated_currency: null })), "23514");
    assert.equal(await code(saveTender(db, id, { estimated_currency: "EUR" })), "23514");
    assert.equal(await code(saveTender(db, id, { bid_value: 10, bid_currency: "USD", expected_cost: 5, cost_currency: "UGX" })), "23514");
    await saveTender(db, id, { bid_value: 10000, bid_currency: "USD", expected_cost: 6000, cost_currency: "USD" });
    await saveTender(db, id, { estimated_value: null, estimated_currency: null });
    assert.equal((await tender(db, id)).value_basis, "unknown");
    assert.equal(await code(saveTender(db, id, { bid_value: -1 })), "23514");
  });
  // No function adds amounts across currencies: summaries carry no amounts at all.
  const cols = await rows(db, `SELECT p.proname, pg_get_function_result(p.oid) r FROM pg_proc p
    WHERE p.proname IN ('tender_summaries', 'tender_attention_count')`);
  for (const c of cols) assert.doesNotMatch(c.r, /value|amount|total_/i, c.proname);
});

// ── Kampala time ────────────────────────────────────────────────────────────────────────────────────────
test("Kampala deadlines: stored as moments, compared in Kampala whatever the session time zone", async () => {
  const { db, ids } = await setup();
  await db.exec("SET TIME ZONE 'America/Los_Angeles'");
  await asUser(db, ids.staff, async () => {
    const id = await quick(db, await saveOrg(db, `TZ ${rand()}`), { submission_deadline_at: "2027-04-01T00:30:00+03:00",
      internal_review_due_on: "2027-04-01", published_on: "2027-04-01" });
    const t = await tender(db, id);
    assert.equal(new Date(t.submission_deadline_at).toISOString(), "2027-03-31T21:30:00.000Z");
    assert.equal(await code(saveTender(db, id, { internal_review_due_on: "2027-04-02" })), "23514");
    const dups = await rows(db, "SELECT reasons FROM public.find_tender_duplicates((SELECT organization_id FROM public.tenders WHERE id = $1), 'zzz', NULL, '2027-04-01T23:00:00+03:00'::timestamptz, NULL)", [id]);
    assert.deepEqual(dups[0].reasons, ["same_deadline"]);
  });
  await db.exec("SET TIME ZONE 'UTC'");
});

// ── Phase 4 integration (066) ───────────────────────────────────────────────────────────────────────────
test("T11: activities link to tenders of the same issuer; timelines, summaries and the next follow-up keep the tender", async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, `Activity issuer ${rand()}`);
    const other = await saveOrg(db, `Activity other ${rand()}`);
    const id = await quick(db, org);
    const foreign = await quick(db, other);
    const save = (p) => db.query("SELECT public.save_activity(NULL, $1::jsonb) AS id", [JSON.stringify(p)]).then((r) => r.rows[0].id);
    // The organisation and lead business follow from the tender.
    const a = await save({ status: "planned", kind: "task", subject: "Submit clarification questions", due_on: "2027-06-20", tenders: [id] });
    const act = await asService(db, () => one(db, "SELECT organization_id, business FROM public.activities WHERE id = $1", [a]));
    assert.deepEqual([act.organization_id, act.business], [org, "capture_films"]);
    assert.match(await message(save({ status: "planned", kind: "task", subject: "Wrong issuer", due_on: "2027-06-20", organization_id: org, tenders: [foreign] })),
      /issued by the activity's organisation/);
    assert.deepEqual(await one(db, "SELECT public.activity_ids_for('tender', $1) ids", [id]).then((r) => r.ids), [a]);
    assert.ok((await one(db, "SELECT public.activity_ids_for('organization', $1) ids", [org])).ids.includes(a));
    const s = await one(db, "SELECT * FROM public.activity_summaries('tender', ARRAY[$1]::uuid[])", [id]);
    assert.deepEqual([s.next_activity_id, s.open_count], [a, 1]);
    const next = await one(db, "SELECT public.complete_activity($1, $2::jsonb) AS id", [a, JSON.stringify({ outcome: "Sent", next: { subject: "Chase the answers", due_on: "2027-06-25" } })]);
    const kept = await rows(db, "SELECT tender_id FROM public.activity_links WHERE activity_id = $1 AND removed_at IS NULL", [next.id]);
    assert.deepEqual(kept, [{ tender_id: id }]);
    await db.query("SELECT public.set_activity_links($1, $2::jsonb)", [next.id, JSON.stringify({ tenders: [] })]);
    const hist = await asService(db, () => rows(db, "SELECT event, link_kind FROM public.activity_history WHERE activity_id = $1 AND link_kind IS NOT NULL ORDER BY created_at", [next.id]));
    assert.deepEqual(hist, [{ event: "link_added", link_kind: "tender" }, { event: "link_removed", link_kind: "tender" }]);
    // Phase 4 behaviour without tenders is unchanged: exactly one target per link.
    await db.exec("RESET ROLE");
    assert.equal(await code(db.query("INSERT INTO public.activity_links (activity_id) VALUES ($1)", [a])), "23514");
    const c = await asService(db, () => one(db, "SELECT id FROM public.organization_contacts LIMIT 1"));
    const contact = c?.id ?? (await db.query("INSERT INTO public.organization_contacts (organization_id, full_name) VALUES ($1, 'Two Targets') RETURNING id", [org])).rows[0].id;
    assert.equal(await code(db.query("INSERT INTO public.activity_links (activity_id, tender_id, contact_id) VALUES ($1, $2, $3)", [a, foreign, contact])), "23514");
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ids.staff}', false);`);
  });
  await asUser(db, ids.admin, async () => {
    const org = await saveOrg(db, `Archived tender issuer ${rand()}`);
    const id = await quick(db, org);
    await db.query("SELECT public.archive_tender($1, 'Entered twice by mistake')", [id]);
    assert.match(await message(db.query("SELECT public.save_activity(NULL, $1::jsonb)", [JSON.stringify({ status: "completed", kind: "note", subject: "Note", organization_id: org, tenders: [id] })])),
      /archived tender/);
    assert.match(await message(saveTender(db, id, { title: "Edit archived" })), /archived/);
    await db.query("SELECT public.restore_tender($1, 'Restored: it was the original record')", [id]);
    assert.equal((await tender(db, id)).archived_at, null);
  });
});

test("T18 navigation count: my tenders due within 7 days or overdue, plus decisions and approvals for administrators", async () => {
  const { db, ids } = await setup();
  const soon = new Date(Date.now() + 3 * 86400000).toISOString();
  const later = new Date(Date.now() + 20 * 86400000).toISOString();
  const passed = new Date(Date.now() - 86400000).toISOString();
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, `Count ${rand()}`);
    await quick(db, org, { submission_deadline_at: soon, title: "Soon" });
    await quick(db, org, { submission_deadline_at: passed, title: "Passed" });
    await quick(db, org, { submission_deadline_at: later, title: "Later" });
    await quick(db, org, { submission_deadline_at: null, title: "No deadline" });
    const forDecision = await quick(db, org, { title: "For decision" });
    await toDecision(db, forDecision);
    assert.equal((await one(db, "SELECT public.tender_attention_count() n")).n, 2);
  });
  await asUser(db, ids.admin, async () => assert.equal((await one(db, "SELECT public.tender_attention_count() n")).n, 1));
  await asUser(db, ids.staff2, async () => assert.equal((await one(db, "SELECT public.tender_attention_count() n")).n, 0));
});

// ── no deletion ─────────────────────────────────────────────────────────────────────────────────────────
test("nothing is ever deleted, even by the database owner; history is append-only", async () => {
  const { db, ids } = await setup();
  const id = await asUser(db, ids.staff, async () => {
    const t = await quick(db, await saveOrg(db, `Keep ${rand()}`));
    await team(db, t, [{ profile_id: ids.staff2, team_role: "reviewer" }]);
    await requirement(db, null, t, { category: "form", description: "Bid form" });
    await rate(db, t, { risk: { rating: "partial" } });
    return t;
  });
  await db.exec("RESET ROLE");
  for (const t of ["tenders", "tender_businesses", "tender_history", "tender_team", "tender_requirements", "tender_assessment_items"]) {
    assert.match(await message(db.query(`DELETE FROM public.${t}`)), /never deleted|cannot be changed or deleted/, t);
    assert.match(await message(db.query(`TRUNCATE public.${t} CASCADE`)), /never deleted|cannot be changed or deleted/, t);
  }
  assert.match(await message(db.query("UPDATE public.tender_history SET note = 'x' WHERE tender_id = $1", [id])), /cannot be changed/);
});

// ── rollback ─────────────────────────────────────────────────────────────────────────────────────────────
test("down migrations 066-063: refuse while tender data or tender links exist; never delete files; Phase 1-4 records stay", async () => {
  const { db, ids } = await setup();
  const down = (f) => db.exec(readFileSync(new URL(`../supabase/migrations/down/${f}.down.sql`, import.meta.url), "utf8"));
  await asUser(db, ids.staff, async () => {
    const org = await saveOrg(db, `Rollback ${rand()}`);
    const id = await quick(db, org);
    await db.query("SELECT public.save_activity(NULL, $1::jsonb)", [JSON.stringify({ status: "completed", kind: "note", subject: "Met the buyer", tenders: [id] })]);
    await register(db, id, doc(id));
  });
  await db.exec("INSERT INTO storage.objects (bucket_id, name) VALUES ('tender-documents', 'probe/kept.pdf')");
  await assert.rejects(down("066_tender_activity_links"), /linked to tenders/);
  await db.exec("ROLLBACK");
  // Without links the rollback chain runs, with explicit confirmation for the data.
  const { db: db2, ids: ids2 } = await setup();
  const down2 = (f) => db2.exec(readFileSync(new URL(`../supabase/migrations/down/${f}.down.sql`, import.meta.url), "utf8"));
  await asUser(db2, ids2.staff, async () => {
    const org = await saveOrg(db2, `Rollback two ${rand()}`);
    const id = await quick(db2, org);
    await db2.query("SELECT public.save_activity(NULL, $1::jsonb)", [JSON.stringify({ status: "completed", kind: "note", subject: "A Phase 4 note", organization_id: org })]);
    await register(db2, id, doc(id));
  });
  await db2.exec("INSERT INTO storage.objects (bucket_id, name) VALUES ('tender-documents', 'probe/kept.pdf')");
  // Phase 6 builds on tenders and is reversed first (no proposals exist here).
  for (const f of ["071_reports", "070_proposal_documents", "069_delivery_links", "068_proposal_functions", "067_proposals"]) await down2(f);
  await down2("066_tender_activity_links");
  await down2("065_tender_functions");
  await assert.rejects(down2("064_tender_documents"), /SET app.confirm_drop_tenders/);
  await db2.exec("ROLLBACK");
  await db2.exec("SET app.confirm_drop_tenders = 'yes'");
  await down2("064_tender_documents");
  await db2.exec("RESET app.confirm_drop_tenders");
  await assert.rejects(down2("063_tenders"), /Tenders exist/);
  await db2.exec("ROLLBACK");
  await db2.exec("SET app.confirm_drop_tenders = 'yes'");
  await down2("063_tenders");
  const left = await one(db2, `SELECT to_regclass('public.tenders') t, to_regclass('public.company_documents') c,
    to_regprocedure('public.save_tender(uuid,jsonb,boolean)') f,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'activity_links' AND column_name = 'tender_id') col,
    (SELECT count(*)::int FROM public.activities) a, (SELECT count(*)::int FROM public.organizations) o,
    (SELECT count(*)::int FROM storage.buckets WHERE id = 'tender-documents') b,
    (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'tender-documents') obj,
    (SELECT count(*)::int FROM public.document_counters WHERE kind = 'tender') k`);
  assert.deepEqual(left, { t: null, c: null, f: null, col: 0, a: 1, o: 1, b: 1, obj: 1, k: 0 });
  // Phase 4 is back to its 060/062 definitions and still works.
  await asUser(db2, ids2.staff, async () => {
    const org = (await one(db2, "SELECT id FROM public.organizations LIMIT 1")).id;
    await db2.query("SELECT public.save_activity(NULL, $1::jsonb)", [JSON.stringify({ status: "planned", kind: "call", subject: "Call back", organization_id: org, due_on: "2027-06-01" })]);
  });
  const fn = await one(db2, "SELECT pg_get_functiondef('public.activity_create(jsonb,uuid)'::regprocedure) d");
  assert.doesNotMatch(fn.d, /tender/);
});
