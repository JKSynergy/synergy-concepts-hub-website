// Client Acquisition Phase 2, pure code: vocabularies identical to migration 054,
// fit band explanations, and input validation for leads, businesses, fit and status.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as V from "../lib/sales-leads/vocab.ts";
import { FIT_CRITERIA, FIT_OVERRIDES, FIT_RATINGS, explainFit, fitBand } from "../lib/sales-leads/fit.ts";
import { validateBusinesses, validateFit, validateSalesLead, validateStatusChange } from "../lib/sales-leads/validate.ts";

const m054 = readFileSync("supabase/migrations/054_sales_leads.sql", "utf8");
const m055 = readFileSync("supabase/migrations/055_sales_lead_functions.sql", "utf8");

/** The values of `column IN (...)` in the first CHECK constraint for that column. */
function checkList(column: string): string[] {
  const m = m054.match(new RegExp(`${column} TEXT [^\\n]*?CHECK \\(${column} IN \\(([\\s\\S]*?)\\)\\)`));
  assert.ok(m, `no CHECK list for ${column}`);
  return [...m[1].matchAll(/'([a-z0-9_]+)'/gi)].map((x) => x[1]);
}
const values = (list: readonly { value: string }[]) => list.map((o) => o.value);

test("vocabularies match the CHECK constraints of migration 054", () => {
  assert.deepEqual(values(V.LEAD_SOURCES), checkList("source"));
  assert.deepEqual(values(V.LEAD_STATUSES), checkList("status"));
  assert.deepEqual(values(V.BUDGET_STATUSES), checkList("budget_status"));
  assert.deepEqual(values(V.CURRENCIES), checkList("currency"));
  assert.deepEqual(values(V.TIMELINES), checkList("timeline"));
  assert.deepEqual(values(V.DECISION_STATUSES), checkList("decision_status"));
  assert.deepEqual(values(V.INFO_ORIGINS), checkList("info_origin"));
  assert.deepEqual([...FIT_RATINGS], checkList("fit_need"));
  assert.deepEqual([...FIT_OVERRIDES], checkList("fit_override"));
  assert.deepEqual([...new Set([...values(V.HOLD_REASONS), ...values(V.DISQUALIFY_REASONS)])].sort(), [...new Set(checkList("status_reason"))].sort());
  for (const c of FIT_CRITERIA) assert.match(m054, new RegExp(`${c.key} TEXT NOT NULL DEFAULT 'unknown'`));
});

test("every qualification gap code raised by the database has a label", () => {
  const body = m055.slice(m055.indexOf("FUNCTION public.sales_lead_gaps_for"), m055.indexOf("FUNCTION public.sales_lead_qualification_gaps"));
  const codes = [...body.matchAll(/g \|\| '([a-z_]+)'::text/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(codes)].sort(), Object.keys(V.QUALIFICATION_GAPS).sort());
});

test("all approved sources and statuses are present, with staff-facing labels", () => {
  assert.deepEqual(values(V.LEAD_SOURCES), ["website_enquiry", "referral", "direct_outreach", "social_media", "procurement_notice",
    "existing_client", "research", "event", "walk_in", "other"]);
  assert.deepEqual(V.LEAD_STATUSES.map((s) => s.label), ["New", "Under assessment", "Awaiting information", "Qualified", "On hold", "Disqualified"]);
  assert.ok(!values(V.SETTABLE_STATUSES).includes("new"), "New is never chosen by a person");
  assert.equal(V.reasonLabel("no_budget"), "No budget");
});

test("fit explanation says why, and never counts unknown against the prospect", () => {
  const strong = explainFit({ fit_need: "strong", fit_service: "strong", fit_budget: "strong", fit_access: "strong" });
  assert.equal(strong.band, "strong");
  assert.equal(strong.summary, "4 strong (need, service fit, budget, access), 2 not yet known");
  assert.match(strong.reason, /none is weak/);

  const thin = explainFit({ fit_need: "strong", fit_service: "partial" });
  assert.equal(thin.band, "insufficient");
  assert.match(thin.reason, /Only 2 of 6.*Unknown is not counted against/);

  const weakNeed = explainFit({ fit_need: "weak", fit_service: "strong", fit_budget: "strong", fit_timing: "strong", fit_access: "strong", fit_value: "strong" });
  assert.equal(weakNeed.band, "weak");
  assert.equal(weakNeed.reason, "Need is weak.");
  assert.equal(explainFit({ fit_need: "strong", fit_service: "weak" }).reason, "Service fit is weak.");
  assert.equal(explainFit({ fit_budget: "weak", fit_timing: "weak", fit_access: "weak" }).reason, "Three or more criteria are weak.");
  assert.equal(fitBand({}), "insufficient");
  assert.equal(fitBand({ fit_need: "nonsense" }), "insufficient", "unexpected values are treated as unknown");
});

test("a lead saves with only a title and source; everything else may be unknown", () => {
  const r = validateSalesLead({ title: "Hotel launch video", source: "referral" }, { creating: true });
  assert.ok(r.ok);
  assert.equal(r.value.budget_status, "unknown");
  assert.equal(r.value.timeline, "unknown");
  assert.equal(r.value.decision_status, "unknown");
  assert.equal(r.value.info_origin, "staff");

  const bad = validateSalesLead({ title: "x", source: "carrier_pigeon", owner_id: "me", next_action_on: "tomorrow" }, { creating: true });
  assert.ok(!bad.ok);
  const msg = bad.errors.join(" ");
  assert.match(msg, /few words/);
  assert.match(msg, /where the lead came from/);
  assert.match(msg, /valid owner/);
  assert.match(msg, /next action date must be a date/);
});

test("budget: amounts only for estimated or confirmed budgets, with a currency and in order", () => {
  const dropped = validateSalesLead({ title: "Budget test", source: "other", budget_status: "unknown", budget_min: "100", currency: "UGX" }, { creating: true });
  assert.ok(dropped.ok);
  assert.deepEqual([dropped.value.budget_min, dropped.value.currency], [null, null], "amounts are dropped when the budget is unknown");
  const ok = validateSalesLead({ title: "Budget test", source: "other", budget_status: "estimated", budget_min: "2,500,000", budget_max: "4000000", currency: "UGX" }, { creating: true });
  assert.ok(ok.ok);
  assert.deepEqual([ok.value.budget_min, ok.value.budget_max], ["2500000", "4000000"]);
  const noCur = validateSalesLead({ title: "Budget test", source: "other", budget_status: "confirmed", budget_max: "100" }, { creating: true });
  assert.ok(!noCur.ok && /currency/.test(noCur.errors.join()));
  const reversed = validateSalesLead({ title: "Budget test", source: "other", budget_status: "confirmed", budget_min: "5", budget_max: "1", currency: "USD" }, { creating: true });
  assert.ok(!reversed.ok && /cannot be more/.test(reversed.errors.join()));
});

test("businesses: known codes, no repeats, exactly one primary", () => {
  assert.ok(validateBusinesses([]).ok, "none yet is allowed");
  assert.ok(validateBusinesses([{ business: "capture_films", is_primary: true }, { business: "academy" }]).ok);
  assert.ok(!validateBusinesses([{ business: "capture_films" }]).ok, "no primary");
  assert.ok(!validateBusinesses([{ business: "capture_films", is_primary: true }, { business: "academy", is_primary: true }]).ok, "two primaries");
  assert.ok(!validateBusinesses([{ business: "capture_films", is_primary: true }, { business: "capture_films" }]).ok, "repeat");
  assert.ok(!validateBusinesses([{ business: "shop", is_primary: true }]).ok, "unknown business");
});

test("fit input: ratings default to unknown; an override needs a reason", () => {
  const r = validateFit({ fit_need: "strong" });
  assert.ok(r.ok);
  assert.equal(r.value.fit_value, "unknown");
  assert.equal(r.value.fit_override_reason, null);
  assert.ok(!validateFit({ fit_need: "great" }).ok);
  assert.ok(!validateFit({ fit_override: "strong" }).ok, "override without reason");
  assert.ok(!validateFit({ fit_override: "insufficient", fit_override_reason: "Because I say so" }).ok, "not a band a person can choose");
  const o = validateFit({ fit_override: "strong", fit_override_reason: "Board chair referral" });
  assert.ok(o.ok && o.value.fit_override === "strong");
  const dropped = validateFit({ fit_override: "", fit_override_reason: "left over" });
  assert.ok(dropped.ok && dropped.value.fit_override_reason === null, "a reason without an override is dropped");
});

test("status change: reasons match the status, New cannot be chosen, reopening needs a note", () => {
  assert.ok(validateStatusChange({ status: "assessing" }).ok);
  assert.ok(!validateStatusChange({ status: "new" }).ok);
  assert.ok(!validateStatusChange({ status: "won" }).ok);
  assert.ok(!validateStatusChange({ status: "on_hold" }).ok);
  assert.ok(!validateStatusChange({ status: "on_hold", reason: "spam" }).ok);
  assert.ok(validateStatusChange({ status: "on_hold", reason: "timing" }).ok);
  assert.ok(!validateStatusChange({ status: "disqualified", reason: "capacity" }).ok);
  const d = validateStatusChange({ status: "assessing", reason: "spam" });
  assert.ok(d.ok && d.value.reason === null, "a reason is dropped for other statuses");
  assert.ok(!validateStatusChange({ status: "qualified" }, "disqualified").ok);
  assert.ok(!validateStatusChange({ status: "assessing" }, "disqualified").ok, "note required");
  assert.ok(validateStatusChange({ status: "assessing", note: "Budget approved" }, "disqualified").ok);
  assert.ok(!validateStatusChange({ status: "qualified" }, "qualified").ok);
});

test("D2: Enquiries offers Qualify, not Convert to client; convertLead is admin-only", () => {
  const actions = readFileSync("app/admin/leads/lead-actions.tsx", "utf8");
  assert.ok(!actions.includes("convertLead"), "the Enquiries page no longer converts enquiries into portal accounts");
  assert.ok(!/Convert to client"?\s*[<}]/.test(actions.replace("Converted to client", "")), "no Convert button");
  assert.match(actions, /startQualificationFromEnquiry/);
  const bookings = readFileSync("lib/actions/bookings.ts", "utf8");
  const fn = bookings.slice(bookings.indexOf("export async function convertLead"));
  const guard = fn.slice(0, fn.indexOf("inviteUserByEmail"));
  assert.match(guard, /role !== "admin"\) return \{ error:/, "refused before any invitation is sent");
});

test("lead screens are admin and staff only: finance and clients are redirected", async () => {
  const { adminRouteRedirect } = await import("../lib/security/roles.ts");
  for (const p of ["/admin/qualification", "/admin/qualification/00000000-0000-0000-0000-000000000001"]) {
    assert.equal(adminRouteRedirect("admin", p), null);
    assert.equal(adminRouteRedirect("staff", p), null);
    assert.equal(adminRouteRedirect("finance", p), "/admin/invoices");
    assert.equal(adminRouteRedirect("client", p), "/client");
  }
  const page = readFileSync("app/admin/qualification/page.tsx", "utf8");
  const detail = readFileSync("app/admin/qualification/[id]/page.tsx", "utf8");
  assert.match(page, /requireBusinessDevelopment\(\)/);
  assert.match(detail, /requireBusinessDevelopment\(\)/);
  assert.match(detail, /isAdmin \? <ArchiveButton/, "archive is shown to administrators only");
});
