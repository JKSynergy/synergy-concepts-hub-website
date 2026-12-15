// Pure helpers for the sales pipeline (Client Acquisition, Phase 3): the stage list and
// transition matrix match migration 057, values stay per currency (never converted or
// weighted), input validation, and the list filters.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDb } from "./helpers/db.mjs";
import {
  CLOSED_REASONS, LOST_REASONS, OPEN_STAGES, STAGES, WON_REASONS, allowedMoves, defaultTransitions, stageRequirements,
} from "../lib/pipeline/stages.ts";
import { currentValue, formatMoney, formatTotals, formatValue, totalsByCurrency } from "../lib/pipeline/value.ts";
import {
  validateConversion, validateOpportunityEdit, validatePeople, validateReopen, validateStageMove, validateValue,
} from "../lib/pipeline/validate.ts";
import { closeRange, filterHref, parseFilters } from "../lib/pipeline/filters.ts";

const SQL = readFileSync(new URL("../supabase/migrations/057_opportunities.sql", import.meta.url), "utf8");
const listIn = (constraintStart: string, when: string) => {
  const block = SQL.slice(SQL.indexOf(constraintStart));
  const m = block.match(new RegExp(`WHEN '${when}' THEN outcome_reason IN \\(([^)]*)\\)`));
  return [...(m?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
};

test("the 12 stages, their order and outcomes match the database seed", async () => {
  const db = await createDb();
  const rows = (await db.query("SELECT code, position, label, outcome FROM public.opportunity_stages ORDER BY position")).rows as Record<string, unknown>[];
  assert.deepEqual(rows.map((r) => [r.code, r.position, r.label, r.outcome]),
    STAGES.map((s) => [s.value, s.position, s.label, s.outcome]));
  assert.equal(OPEN_STAGES.length, 9);
});

test("the transition matrix in TypeScript is the seeded matrix", async () => {
  const db = await createDb();
  const rows = (await db.query(`SELECT from_stage, to_stage, kind, allowed, note_required, adjustable
    FROM public.opportunity_stage_transitions ORDER BY from_stage, to_stage`)).rows as Record<string, unknown>[];
  const ts = defaultTransitions().sort((a, b) => (a.from_stage + a.to_stage).localeCompare(b.from_stage + b.to_stage));
  const key = (r: Record<string, unknown>) => `${r.from_stage}>${r.to_stage}`;
  assert.deepEqual(new Map(ts.map((t) => [key(t), t])), new Map(rows.map((r) => [key(r), { ...r }])));
  // Moves offered from Discovery: everything later, Solution..Decision pending, plus lost and closed; not won.
  const from = allowedMoves("discovery", defaultTransitions()).map((t) => t.to_stage);
  assert.ok(!from.includes("won") && !from.includes("opened") && from.includes("lost") && from.includes("closed"));
  assert.ok(allowedMoves("proposal_submitted", defaultTransitions()).some((t) => t.to_stage === "won"));
});

test("the outcome reasons match the constraint lists", () => {
  assert.deepEqual(WON_REASONS.map((r) => r.value), listIn("opportunities_outcome_reason", "won"));
  assert.deepEqual(LOST_REASONS.map((r) => r.value), listIn("opportunities_outcome_reason", "lost"));
  assert.deepEqual(CLOSED_REASONS.map((r) => r.value), listIn("opportunities_outcome_reason", "closed"));
});

test("stage requirements follow the entry criteria", () => {
  assert.deepEqual(stageRequirements("opened"), []);
  assert.equal(stageRequirements("discovery").length, 2);
  assert.equal(stageRequirements("needs_confirmed").length, 3);
  assert.equal(stageRequirements("proposal_submitted").length, 5);
  assert.ok(stageRequirements("won").includes("the agreed value and currency"));
});

test("values: agreed beats estimate; unknown counts separately; UGX and USD are never added together", () => {
  assert.deepEqual(currentValue({ value_status: "confirmed", estimated_value: "100", confirmed_value: "90", currency: "USD" }),
    { amount: 90, currency: "USD", agreed: true });
  assert.equal(currentValue({ value_status: "unknown", estimated_value: null, confirmed_value: null, currency: null }), null);
  const t = totalsByCurrency([
    { value_status: "estimated", estimated_value: "12000000", confirmed_value: null, currency: "UGX" },
    { value_status: "confirmed", estimated_value: null, confirmed_value: 2500.1, currency: "USD" },
    { value_status: "estimated", estimated_value: 0.2, confirmed_value: null, currency: "USD" },
    { value_status: "unknown", estimated_value: null, confirmed_value: null, currency: null },
  ]);
  assert.deepEqual(t, { UGX: 12000000, USD: 2500.3, count: 4, withoutValue: 1 });
  assert.equal(formatTotals(t), "UGX 12,000,000 · USD 2,500.30");
  assert.equal(formatMoney(12000000, "UGX"), "UGX 12,000,000");
  assert.equal(formatValue({ value_status: "estimated", estimated_value: 3000, confirmed_value: null, currency: "USD" }), "USD 3,000 (estimate)");
  assert.equal(formatValue({ value_status: "unknown", estimated_value: null, confirmed_value: null, currency: null }), "Not yet known");
  // No weighting, no conversion: nothing in the value module refers to rates or probabilities.
  const src = readFileSync(new URL("../lib/pipeline/value.ts", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
  assert.ok(!/rate|probab|weight/i.test(src));
});

test("validation: edits, values, stage moves, reopening, conversion rows and people", () => {
  assert.deepEqual(validateOpportunityEdit({ title: "ab" }), { ok: false, errors: ["Describe the opportunity in a few words."] });
  assert.deepEqual(validateOpportunityEdit({ notes: "  hi  " }), { ok: true, value: { notes: "hi" } });
  assert.equal(validateOpportunityEdit({ next_action: "Call", next_action_on: "" }).ok, false);
  assert.equal(validateOpportunityEdit({ expected_close_on: "31/12/2027" }).ok, false);

  assert.equal(validateValue({ status: "estimated", estimated: "12,000,000", currency: "UGX" }, { revising: false }).ok, true);
  assert.deepEqual(validateValue({ status: "estimated", estimated: "5", currency: "EUR" }, { revising: false }),
    { ok: false, errors: ["Choose UGX or USD."] });
  assert.deepEqual(validateValue({ status: "estimated", estimated: "5", currency: "UGX" }, { revising: true }),
    { ok: false, errors: ["Say why the value changed."] });
  assert.equal(validateValue({ status: "confirmed", estimated: "5", currency: "USD" }, { revising: false }).ok, false);
  const unknown = validateValue({ status: "unknown", estimated: "5", currency: "USD", note: "Withdrawn figure" }, { revising: true });
  assert.deepEqual(unknown.ok && [unknown.value.estimated, unknown.value.currency], [null, null]);

  const today = "2026-12-15";
  assert.equal(validateStageMove({ stage: "opened" }, today).ok, false);
  assert.equal(validateStageMove({ stage: "won", reason: "competitor" }, today).ok, false);
  assert.equal(validateStageMove({ stage: "lost", reason: "other", note: "no" }, today).ok, false);
  assert.equal(validateStageMove({ stage: "lost", reason: "timing", actual_close_on: "2027-01-01" }, today).ok, false);
  const won = validateStageMove({ stage: "won", reason: "price", confirmed_value: "1,500", currency: "USD" }, today);
  assert.deepEqual(won.ok && won.value, { stage: "won", reason: "price", note: null, confirmed_value: "1500", currency: "USD", actual_close_on: today });
  const fwd = validateStageMove({ stage: "discovery", reason: "price" }, today);
  assert.deepEqual(fwd.ok && [fwd.value.reason, fwd.value.actual_close_on], [null, null]);

  assert.equal(validateReopen({ reason: "Too short" }).ok, false);
  assert.equal(validateReopen({ reason: "They came back with budget", stage: "opened" }).ok, false);
  assert.equal(validateReopen({ reason: "They came back with budget", stage: "won" }).ok, false);
  assert.equal(validateReopen({ reason: "They came back with budget" }).ok, true);

  assert.equal(validateConversion([]).ok, false);
  assert.equal(validateConversion([{ business: "capture_films", title: "Film" }, { business: "capture_films", title: "Film" }]).ok, false);
  assert.equal(validateConversion([{ business: "marketing", title: "Film" }]).ok, false);
  const conv = validateConversion([{ business: "capture_films", title: "Lodge film", estimated_value: "9,000,000", currency: "UGX",
    next_action: "", next_action_on: "2027-01-10" }, { business: "academy", title: "Staff course" }]);
  assert.ok(conv.ok);
  assert.deepEqual(conv.ok && conv.value.map((r) => [r.value_status, r.estimated_value, r.currency, r.next_action_on]),
    [["estimated", "9000000", "UGX", null], ["unknown", null, null, null]]);
  assert.equal(validateConversion([{ business: "academy", title: "Course", estimated_value: "10" }]).ok, false, "estimate needs a currency");

  assert.equal(validatePeople(["not-a-uuid"]).ok, false);
  assert.deepEqual(validatePeople([]), { ok: true, value: [] });
});

test("filters: parsing rejects unknown values; closing periods; links keep other filters", () => {
  const f = parseFilters({ outcome: "won", business: "academy", stage: "nope", owner: "mine", currency: "EUR", close: "this_quarter", overdue: "1" });
  assert.deepEqual(f, { outcome: "won", q: null, business: "academy", stage: null, owner: "mine", currency: null, close: "this_quarter", overdue: true });
  assert.equal(parseFilters({}).outcome, "open");
  assert.deepEqual(closeRange("this_month", "2026-12-15"), ["2026-12-01", "2026-12-31"]);
  assert.deepEqual(closeRange("next_month", "2026-12-15"), ["2027-01-01", "2027-01-31"]);
  assert.deepEqual(closeRange("this_quarter", "2026-11-03"), ["2026-10-01", "2026-12-31"]);
  assert.equal(closeRange("overdue", "2026-12-15"), null);
  assert.equal(filterHref("/admin/pipeline", f, { business: null }), "/admin/pipeline?outcome=won&owner=mine&close=this_quarter&overdue=1");
});
