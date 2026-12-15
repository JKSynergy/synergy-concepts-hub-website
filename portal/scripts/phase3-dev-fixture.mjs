// Phase 3 (sales pipeline): creates the DEV fixture the read-only verification needs, a
// qualified, non-archived lead with one business and no opportunities.
//
// The browser walkthrough converted both earlier DEV leads, so the conversion probes in
// `apply-migrations-057-059.mjs --verify-only` had no lead to run against (26/27).
//
// Signs in as the DEV admin test account with the public key, exactly as the app does, and
// uses only the app's own functions (save_organization, save_sales_lead, set_sales_lead_fit,
// set_sales_lead_status). Every write goes through RLS and the role checks, and every write is
// audited. It never deletes or edits existing records. Fictional data only, clearly labelled.
//
// It refuses to run twice: if the fixture organisation already exists, it reports it and stops.
//
//   PHASE2C_CONFIRM_DEV_WRITES=outuocpsotiozkpyksex node --env-file=.env.phase2c scripts/phase3-dev-fixture.mjs
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { assertDevTarget, writesConfirmed } from "./phase2c-guard.mjs";

const DEV_REF = "outuocpsotiozkpyksex";
const ORG_NAME = "Phase 3 Verification Fixture Ltd (DEV test)";
const target = assertDevTarget({ ...process.env, PHASE2C_DEV_PROJECT_REF: DEV_REF });
if (target.ref !== DEV_REF || !writesConfirmed(process.env, DEV_REF)) {
  console.error(`Refusing: set PHASE2C_CONFIRM_DEV_WRITES=${DEV_REF} to create the DEV fixture.`);
  process.exit(2);
}
const accts = JSON.parse(readFileSync(".phase2c-accounts.local.json", "utf8"));
const list = Array.isArray(accts) ? accts : (accts.accounts ?? Object.values(accts));
const admin = list.find((a) => a.role === "admin");
const sb = createClient(target.url, target.anonKey, { auth: { persistSession: false } });
const { data: auth, error: authError } = await sb.auth.signInWithPassword({ email: admin.email, password: admin.password });
if (authError) throw new Error(`sign in: ${authError.message}`);
const me = auth.user.id;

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

const org = await call("save_organization", { p_id: null, p: { name: ORG_NAME, notes: "Fictional DEV-only record for the Phase 3 verification probes. Do not convert." }, p_confirm_duplicate: true });
const lead = await call("save_sales_lead", {
  p_id: null,
  p_confirm_duplicate: true,
  p: {
    title: "Phase 3 verification fixture lead (DEV test, do not convert)",
    source: "referral",
    organization_id: org,
    owner_id: me,
    needs: "Fictional need used only by the read-only DEV verification probes; they roll back every change.",
    next_action: "Leave unconverted for verification",
    next_action_on: "2027-01-15",
    businesses: [{ business: "capture_films", services: "Verification fixture", is_primary: true }],
  },
});
await call("set_sales_lead_fit", { p_id: lead, p: { fit_need: "strong", fit_service: "strong" } });
await call("set_sales_lead_status", { p_id: lead, p_status: "qualified", p_reason: null, p_note: "Qualified as a fixture for the Phase 3 DEV verification." });

const { data: row, error } = await sb.from("sales_leads").select("id, reference, status, archived_at").eq("id", lead).single();
if (error) throw new Error(error.message);
const result = { projectRef: target.ref, timestamp: new Date().toISOString(), organization: { id: org, name: ORG_NAME }, lead: row };
mkdirSync("phase2c-reports", { recursive: true });
writeFileSync("phase2c-reports/phase3-dev-fixture.json", JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
