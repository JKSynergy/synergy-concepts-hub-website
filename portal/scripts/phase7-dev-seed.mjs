// Phase 7 fictional reporting data for DEV (R17). Every record is fictional and labelled
// "(DEV test)"; the organisations and leads start with "P7 " so they are easy to find.
// Everything is created through the same RPCs the portal uses, signed in as the DEV test
// staff account with the public key (exactly as the browser does): no service key, no
// direct table writes, no backdating. Nothing is deleted or merged, no sign-in account is
// created and no organisation's business relationship is changed by hand.
//
//   node --env-file=.env.phase2c scripts/phase7-dev-seed.mjs            seed once (refuses if P7 data exists)
//
// What it creates (all today, Kampala):
//   3 organisations, 7 sales leads, 5 opportunities across stages and outcomes (UGX and USD),
//   4 activities (3 completed, 1 planned) and 1 tender identified with a deadline in 5 days.
// The created ids are written to phase2c-reports/phase7-dev-seed.json (git-ignored).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const TAG = "(DEV test)";
const plusDays = (n) => new Date(Date.now() + 3 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);

/**
 * The seed plan. `rpc(fn, args)` calls a database function with named arguments as the signed-in
 * staff member and returns its result; `staffId` is that member's id. Used by DEV and by the PGlite
 * rehearsal (tests/reports-seed.test.mjs), so the exact same calls are checked before DEV.
 */
export async function seedPhase7({ rpc, staffId, log = () => {} }) {
  const made = { organizations: [], leads: [], opportunities: [], activities: [], tenders: [] };
  const org = async (name, sector) => {
    const id = await rpc("save_organization", { p_id: null, p: { name: `${name} ${TAG}`, sector, kind: "organisation" }, p_confirm_duplicate: true });
    made.organizations.push({ id, name: `${name} ${TAG}` });
    return id;
  };
  const lead = async (o, title, source, business, extra = {}) => {
    const id = await rpc("save_sales_lead", { p_id: null, p_confirm_duplicate: true, p: {
      title: `${title} ${TAG}`, source, organization_id: o, owner_id: staffId,
      needs: "Fictional need recorded for the Phase 7 reporting walkthrough.",
      next_action: "Call the contact", next_action_on: plusDays(7), decision_date: plusDays(60),
      businesses: [{ business, services: "Fictional services (DEV test)", is_primary: true }], ...extra } });
    made.leads.push({ id, title: `${title} ${TAG}`, business });
    return id;
  };
  const qualify = async (id) => {
    await rpc("set_sales_lead_fit", { p_id: id, p: { fit_need: "strong", fit_service: "strong" } });
    await rpc("set_sales_lead_status", { p_id: id, p_status: "qualified", p_reason: null, p_note: null });
  };
  const opportunity = async (leadId, business) => {
    const [row] = await rpc("create_opportunities_from_lead", { p_lead: leadId, p_rows: [{ business, owner_id: staffId }] });
    made.opportunities.push({ id: row.id, reference: row.reference, business });
    return row.id;
  };
  const prepare = async (id, cur, est, closeIn) => {
    await rpc("save_opportunity", { p_id: id, p: { description: "Fictional scope for the Phase 7 reporting walkthrough (DEV test).",
      next_action: "Follow up on the proposal", next_action_on: plusDays(5), expected_close_on: plusDays(closeIn) } });
    await rpc("set_opportunity_value", { p_id: id, p_status: "estimated", p_estimated: est, p_confirmed: null, p_currency: cur, p_note: null });
  };
  const move = (id, stage, reason = null, note = null, p = {}) =>
    rpc("set_opportunity_stage", { p_id: id, p_stage: stage, p_reason: reason, p_note: note, p });
  const walk = async (id, stages) => { for (const s of stages) await move(id, s); };

  log("organisations");
  const hotel = await org("P7 Lakeside Hotel", "hospitality");
  const schools = await org("P7 Northern Schools Trust", "education");
  const clinic = await org("P7 Riverside Clinic", "healthcare");

  log("leads and opportunities");
  // 1. Open, late stage, UGX: Proposal submitted, expected next month.
  const l1 = await lead(hotel, "P7 Hotel booking system", "referral", "concepts_hub");
  await qualify(l1);
  const o1 = await opportunity(l1, "concepts_hub");
  await prepare(o1, "UGX", 18000000, 35);
  await walk(o1, ["discovery", "needs_confirmed", "solution", "proposal_preparation", "proposal_submitted"]);
  // 2. Open, negotiation, USD.
  const l2 = await lead(schools, "P7 Schools graduation film", "event", "capture_films");
  await qualify(l2);
  const o2 = await opportunity(l2, "capture_films");
  await prepare(o2, "USD", 4500, 60);
  await walk(o2, ["discovery", "needs_confirmed", "solution", "proposal_preparation", "proposal_submitted", "negotiation"]);
  // 3. Won today, confirmed UGX value.
  const l3 = await lead(clinic, "P7 Clinic brand refresh", "website_enquiry", "creative_hub");
  await qualify(l3);
  const o3 = await opportunity(l3, "creative_hub");
  await prepare(o3, "UGX", 6000000, 20);
  await walk(o3, ["discovery", "needs_confirmed", "solution", "proposal_preparation", "proposal_submitted"]);
  await move(o3, "won", "quality", "Fictional win for the walkthrough.", { confirmed_value: 6500000, currency: "UGX" });
  // 4. Lost today to a competitor.
  const l4 = await lead(schools, "P7 Teachers digital skills course", "existing_client", "academy");
  await qualify(l4);
  const o4 = await opportunity(l4, "academy");
  await prepare(o4, "UGX", 3000000, 15);
  await walk(o4, ["discovery", "needs_confirmed", "solution", "proposal_preparation", "proposal_submitted"]);
  await move(o4, "lost", "competitor", "Fictional loss for the walkthrough.");
  // 5. Closed without a decision (kept apart from won and lost).
  const l5 = await lead(hotel, "P7 Hotel website refresh", "social_media", "concepts_hub");
  await qualify(l5);
  const o5 = await opportunity(l5, "concepts_hub");
  await rpc("save_opportunity", { p_id: o5, p: { next_action: "Ask about the brief", next_action_on: plusDays(3) } });
  await move(o5, "discovery");
  await move(o5, "closed", "withdrawn", "The fictional client withdrew the request.");
  // 6. Disqualified (no budget). 7. Still new: in progress, never counted as a loss.
  const l6 = await lead(clinic, "P7 Clinic drone survey", "walk_in", "capture_films");
  await rpc("set_sales_lead_status", { p_id: l6, p_status: "disqualified", p_reason: "no_budget", p_note: "No budget this year (DEV test)." });
  await lead(hotel, "P7 Hotel staff training", "research", "academy");

  log("activities");
  for (const [kind, subject, o] of [["call", "P7 call about the booking system", hotel], ["meeting", "P7 meeting with the schools trust", schools],
    ["email", "P7 sent the brand refresh proposal", clinic]]) {
    const id = await rpc("save_activity", { p_id: null, p: { status: "completed", kind, subject: `${subject} ${TAG}`, organization_id: o,
      outcome: "Fictional outcome recorded for the walkthrough.", ...(kind === "call" || kind === "email" ? { direction: "outbound" } : {}) } });
    made.activities.push({ id, subject: `${subject} ${TAG}`, status: "completed" });
  }
  const planned = await rpc("save_activity", { p_id: null, p: { status: "planned", kind: "call", subject: `P7 follow up the hotel proposal ${TAG}`,
    organization_id: hotel, due_on: plusDays(2) } });
  made.activities.push({ id: planned, status: "planned" });

  log("tender");
  const deadline = new Date(Date.now() + 5 * 86400e3);
  deadline.setUTCHours(9, 0, 0, 0);
  const t = await rpc("save_tender", { p_id: null, p_confirm_duplicate: true, p: {
    tender_type: "rfq", title: `P7 Schools trust photography RFQ ${TAG}`, organization_id: schools, source: "email_invitation",
    lead_business: "capture_films", submission_deadline_at: deadline.toISOString(),
    estimated_value: 2500000, estimated_currency: "UGX", value_basis: "issuer_budget" } });
  made.tenders.push({ id: t, title: `P7 Schools trust photography RFQ ${TAG}` });
  return made;
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("phase7-dev-seed.mjs");
if (isMain) {
  const { createClient } = await import("@supabase/supabase-js");
  const { assertDevTarget } = await import("./phase2c-guard.mjs");
  const target = assertDevTarget({ ...process.env, PHASE2C_DEV_PROJECT_REF: "outuocpsotiozkpyksex" });
  if (target.ref !== "outuocpsotiozkpyksex") throw new Error("DEV only");
  console.log(`[phase7-seed] Target verified as DEV (${target.ref}).`);
  const accts = JSON.parse(readFileSync(".phase2c-accounts.local.json", "utf8"));
  const list = Array.isArray(accts) ? accts : (accts.accounts ?? Object.values(accts));
  const staff = list.find((a) => a.email === "phase2c.staff@example.test");
  if (!staff) throw new Error("The DEV staff test account is not in .phase2c-accounts.local.json");
  const sb = createClient(target.url, target.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error: e } = await sb.auth.signInWithPassword({ email: staff.email, password: staff.password });
  if (e) throw new Error(`Sign-in failed: ${e.message}`);
  const existing = await sb.from("organizations").select("id").like("name", "P7 %(DEV test)").limit(1);
  if (existing.error) throw new Error(existing.error.message);
  if (existing.data.length) { console.error("[phase7-seed] STOPPED: P7 data already exists; nothing created."); process.exit(1); }
  const rpc = async (fn, args) => {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}${error.details ? ` (${error.details})` : ""}`);
    return data;
  };
  const made = await seedPhase7({ rpc, staffId: auth.user.id, log: (s) => console.log(`[phase7-seed] ${s}`) });
  mkdirSync("phase2c-reports", { recursive: true });
  writeFileSync("phase2c-reports/phase7-dev-seed.json", JSON.stringify({ projectRef: target.ref, at: new Date().toISOString(), made }, null, 2));
  console.log(`[phase7-seed] Created ${Object.entries(made).map(([k, v]) => `${v.length} ${k}`).join(", ")}; ids in phase2c-reports/phase7-dev-seed.json`);
  await sb.auth.signOut();
}
