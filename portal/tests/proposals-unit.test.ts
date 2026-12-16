// Pure helpers for proposals (Client Acquisition, Phase 6): the vocabulary and move matrix
// match migration 067, the totals preview matches the database's proposal_compute_totals
// (see proposals-totals.test.mjs for the database comparisons), validity labels, and the input checks.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DECLINE_REASONS, DOC_TYPES, SENT_CHANNELS, STATUSES, WITHDRAW_REASONS, BILLING_CYCLES,
} from "../lib/proposals/vocab.ts";
import { computeTotals, formatAmount, lineAmount, validityState } from "../lib/proposals/totals.ts";
import {
  validateHandover, validateLines, validateProposalCreate, validateProposalEdit, validateResponse, validateSent, validateWithdraw,
} from "../lib/proposals/validate.ts";

const sql067 = readFileSync(new URL("../supabase/migrations/067_proposals.sql", import.meta.url), "utf8");
const values = (list: readonly { value: string }[]) => list.map((o) => o.value);
const inList = (col: string) => {
  const m = new RegExp(`${col} TEXT[^\\n]*?IN \\(([^)]*)\\)`).exec(sql067.replace(/\n\s+/g, " "));
  assert.ok(m, col);
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
};

test("vocabulary matches the CHECK constraints in 067", () => {
  assert.deepEqual(values(DOC_TYPES), inList("doc_type"));
  assert.deepEqual(values(DECLINE_REASONS), inList("declined_reason"));
  assert.deepEqual(values(WITHDRAW_REASONS), inList("withdrawn_reason"));
  assert.deepEqual(values(SENT_CHANNELS), inList("sent_channel"));
  const statusBlock = /status TEXT NOT NULL DEFAULT 'draft' CHECK \(status IN \(([^)]*)\)/.exec(sql067.replace(/\n\s+/g, " "));
  assert.ok(statusBlock);
  assert.deepEqual(values(STATUSES), [...statusBlock[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]));
  assert.deepEqual(values(BILLING_CYCLES), ["monthly", "quarterly", "semi_annual", "annual"]);
});

test("totals preview: amounts, discounts, tax on the net, rounding", () => {
  assert.equal(lineAmount({ quantity: 2, unit_price: 1250000.5 }), 2500001);
  assert.equal(lineAmount({ quantity: "3", unit_price: "1,000" }), 3000);
  assert.equal(lineAmount({ unit_price: 10 }), 10, "quantity defaults to 1");
  const t = computeTotals([
    { quantity: 1, unit_price: 30000000 }, { quantity: 2, unit_price: 1250000.5 }, { quantity: 3, unit_price: 500000 },
    { quantity: 1, unit_price: -1000000, kind: "discount" },
  ], 18);
  assert.deepEqual(t, { subtotal: 34000001, discount_total: 1000000, net: 33000001, tax_amount: 5940000.18, total: 38940001.18, charge_lines: 3 });
  assert.deepEqual(computeTotals([], 18), { subtotal: 0, discount_total: 0, net: 0, tax_amount: 0, total: 0, charge_lines: 0 });
  assert.equal(computeTotals([{ quantity: 1, unit_price: 0.125 }], 0).total, 0.13, "half away from zero");
  assert.equal(computeTotals([{ quantity: 1, unit_price: "abc" }], 0).charge_lines, 0, "unreadable lines are skipped in the preview");
});

test("formatting and validity labels", () => {
  assert.equal(formatAmount(38940001.18, "UGX"), "UGX 38,940,001.18");
  assert.equal(formatAmount("1500", "USD"), "USD 1,500");
  assert.equal(formatAmount(null, "UGX"), "");
  assert.equal(validityState("2027-01-10", "2027-01-12")?.tone, "expired");
  assert.equal(validityState("2027-01-12", "2027-01-12")?.tone, "soon");
  assert.equal(validityState("2027-01-19", "2027-01-12")?.tone, "soon");
  assert.equal(validityState("2027-01-20", "2027-01-12")?.tone, "ok");
  assert.equal(validityState(null, "2027-01-12"), null);
});

test("validation: create, edit, lines", () => {
  assert.equal(validateProposalCreate({}).ok, false);
  assert.equal(validateProposalCreate({ opportunity_id: "nope" }).ok, false);
  const ok = validateProposalCreate({ opportunity_id: "11111111-1111-4111-8111-111111111111", currency: "USD", valid_until: "2027-02-01" });
  assert.ok(ok.ok && ok.value.doc_type === "quotation" && ok.value.currency === "USD");
  assert.equal(validateProposalCreate({ tender_id: "11111111-1111-4111-8111-111111111111", currency: "EUR" }).ok, false);
  assert.equal(validateProposalCreate({ tender_id: "11111111-1111-4111-8111-111111111111", business: "nowhere" }).ok, false);

  assert.equal(validateProposalEdit({}).ok, false, "nothing to save");
  assert.equal(validateProposalEdit({ title: "ab" }).ok, false);
  assert.equal(validateProposalEdit({ tax_rate: 18, tax_label: "" }).ok, false, "tax needs a name");
  assert.equal(validateProposalEdit({ tax_rate: 120, tax_label: "VAT" }).ok, false);
  const e = validateProposalEdit({ summary: "  Hello  ", tax_rate: "18", tax_label: "VAT 18%" });
  assert.ok(e.ok);
  assert.deepEqual(e.ok && e.value, { summary: "Hello", tax_rate: 18, tax_label: "VAT 18%" });

  assert.equal(validateLines("x").ok, false);
  assert.equal(validateLines(Array.from({ length: 201 }, () => ({ description: "Line", unit_price: 1 }))).ok, false);
  const l = validateLines([{ description: "Design", quantity: "2", unit_price: "1,500" }, { description: "Discount", unit_price: -100 }]);
  assert.ok(l.ok);
  assert.equal(l.ok && l.value[1].kind, "discount");
  assert.equal(validateLines([{ description: "Bad", unit_price: 10, kind: "discount" }]).ok, false);
  assert.equal(validateLines([{ description: "Bad", unit_price: -10, kind: "charge" }]).ok, false);
  assert.equal(validateLines([{ description: "Zero qty", quantity: 0, unit_price: 10 }]).ok, false);
  assert.equal(validateLines([{ description: "", unit_price: 10 }]).ok, false);
});

test("validation: sent, response, withdraw, handover", () => {
  const now = new Date("2027-01-12T09:00:00Z");
  assert.equal(validateSent({}, now).ok, false);
  assert.equal(validateSent({ channel: "email", sent_at: "2027-01-13T10:00" }, now).ok, false, "future");
  assert.ok(validateSent({ channel: "email", sent_at: "2027-01-12T10:00" }, now).ok, "Kampala time before now");
  assert.equal(validateResponse({ outcome: "maybe" }, now).ok, false);
  assert.equal(validateResponse({ outcome: "accepted" }, now).ok, false);
  assert.ok(validateResponse({ outcome: "accepted", accepted_by_name: "Grace" }, now).ok);
  assert.equal(validateResponse({ outcome: "declined", reason: "other" }, now).ok, false);
  assert.ok(validateResponse({ outcome: "declined", reason: "price" }, now).ok);
  assert.equal(validateWithdraw("nope", null).ok, false);
  assert.equal(validateWithdraw("other", "x").ok, false);
  assert.ok(validateWithdraw("error", null).ok);

  assert.equal(validateHandover({}).ok, false, "nothing chosen");
  assert.equal(validateHandover({ create_invoice: "on" }).ok, false, "invoice without a project");
  assert.ok(validateHandover({ create_invoice: "on" }, true).ok, "invoice after an earlier project");
  assert.equal(validateHandover({ create_agreement: "on" }).ok, false, "agreement needs start and cycle");
  const h = validateHandover({ create_project: "on", create_invoice: "on", link_organization: "on", project_target_date: "2027-06-30" });
  assert.ok(h.ok);
  assert.equal(h.ok && h.value.link_organization, true);
  assert.equal(validateHandover({ create_project: "on", project_start_date: "2027-06-30", project_target_date: "2027-06-01" }).ok, false);
});
