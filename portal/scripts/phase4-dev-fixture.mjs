// Phase 4 (activities and follow-ups): creates the DEV fixture the browser walkthrough uses,
// so earlier walkthrough records are not changed. A fictional organisation with one contact,
// a qualified lead converted into one Capture Films opportunity, owned by the staff account.
// The walkthrough then logs activities and plans follow-ups against it, including the
// "also make this the next action" option, which changes this opportunity's next action only.
//
// Signs in as the DEV admin test account with the public key, exactly as the app does, and
// uses only the app's own functions. Every write goes through RLS and the role checks, and
// every write is audited. It never deletes or edits existing records. Fictional data only.
// It refuses to run twice: if the fixture organisation already exists, it reports it and stops.
//
//   PHASE2C_CONFIRM_DEV_WRITES=outuocpsotiozkpyksex node --env-file=.env.phase2c scripts/phase4-dev-fixture.mjs
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { assertDevTarget, writesConfirmed } from "./phase2c-guard.mjs";

const DEV_REF = "outuocpsotiozkpyksex";
const ORG_NAME = "Phase 4 Walkthrough Lodge (DEV test)";
const target = assertDevTarget({ ...process.env, PHASE2C_DEV_PROJECT_REF: DEV_REF });
if (target.ref !== DEV_REF || !writesConfirmed(process.env, DEV_REF)) {
  console.error(`Refusing: set PHASE2C_CONFIRM_DEV_WRITES=${DEV_REF} to create the DEV fixture.`);
  process.exit(2);
}
const accts = JSON.parse(readFileSync(".phase2c-accounts.local.json", "utf8"));
const list = Array.isArray(accts) ? accts : (accts.accounts ?? Object.values(accts));
const admin = list.find((a) => a.role === "admin");
const staffEmail = list.find((a) => a.role === "staff")?.email;
const sb = createClient(target.url, target.anonKey, { auth: { persistSession: false } });
const { data: auth, error: authError } = await sb.auth.signInWithPassword({ email: admin.email, password: admin.password });
if (authError) throw new Error(`sign in: ${authError.message}`);

const call = async (fn, args) => {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data;
};

const existing = await sb.from("organizations").select("id").eq("name", ORG_NAME);
if (existing.error) throw new Error(existing.error.message);
if (existing.data.length) {
  console.log(`Fixture organisation already exists (${existing.data[0].id}); nothing created.`);
  process.exit(0);
}
const { data: staff } = await sb.from("profiles").select("id").eq("email", staffEmail).single();
if (!staff) throw new Error("DEV staff profile not found");

const org = await call("save_organization", { p_id: null, p: { name: ORG_NAME, district: "Kabale", notes: "Fictional DEV-only record for the Phase 4 activities walkthrough." }, p_confirm_duplicate: true });
const contact = await call("save_organization_contact", { p_id: null, p_org: org, p: {
  full_name: "Grace Walkthrough (DEV test)", job_title: "General Manager", email: "grace.walkthrough@example.test", contact_role: "decision_maker",
} });
const lead = await call("save_sales_lead", {
  p_id: null, p_confirm_duplicate: true,
  p: {
    title: "Phase 4 walkthrough lead (DEV test)", source: "referral", organization_id: org, owner_id: staff.id, contact_id: contact,
    needs: "Fictional need: a reopening film for the walkthrough lodge, used only to exercise activities and follow-ups.",
    next_action: "Call the general manager", next_action_on: "2027-01-20",
    businesses: [{ business: "capture_films", services: "Reopening film", is_primary: true }],
  },
});
await call("set_sales_lead_fit", { p_id: lead, p: { fit_need: "strong", fit_service: "strong" } });
await call("set_sales_lead_status", { p_id: lead, p_status: "qualified", p_reason: null, p_note: "Qualified as a fixture for the Phase 4 DEV walkthrough." });
const opps = await call("create_opportunities_from_lead", { p_lead: lead, p_rows: [{
  business: "capture_films", title: "Phase 4 walkthrough film (DEV test)", owner_id: staff.id, contact_id: contact,
  next_action: "Send the reopening film outline", next_action_on: "2027-01-22",
}] });

const { data: o } = await sb.from("opportunities").select("id, reference, stage, outcome, next_action, next_action_on").eq("id", opps[0].id).single();
const { data: l } = await sb.from("sales_leads").select("id, reference, status").eq("id", lead).single();
const result = { projectRef: target.ref, timestamp: new Date().toISOString(), organization: { id: org, name: ORG_NAME }, contact, lead: l, opportunity: o };
mkdirSync("phase2c-reports", { recursive: true });
writeFileSync("phase2c-reports/phase4-dev-fixture.json", JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
