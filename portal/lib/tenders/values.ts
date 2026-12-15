// Tender values (plan §6.1, §14). Every amount keeps its own currency: nothing here converts
// UGX and USD, adds them together, or weights by status. Totals are plain sums per currency.
import { formatMoney } from "../pipeline/value.ts";
import { CURRENCIES } from "./vocab.ts";

export { formatMoney };
type Amount = number | string | null | undefined;

export type ValueRow = {
  status: string;
  estimated_value?: Amount; estimated_currency?: string | null;
  bid_value?: Amount; bid_currency?: string | null;
  awarded_value?: Amount; awarded_currency?: string | null;
};
const num = (v: Amount): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** The value shown in the list: awarded, else bid, else estimate, with what it is. */
export function displayValue(t: ValueRow): { text: string; kind: "awarded" | "bid" | "estimate" | "none" } {
  const a = num(t.awarded_value);
  if (a !== null && t.awarded_currency) return { text: formatMoney(a, t.awarded_currency), kind: "awarded" };
  const b = num(t.bid_value);
  if (b !== null && t.bid_currency) return { text: formatMoney(b, t.bid_currency), kind: "bid" };
  const e = num(t.estimated_value);
  if (e !== null && t.estimated_currency) return { text: formatMoney(e, t.estimated_currency), kind: "estimate" };
  return { text: "Not known", kind: "none" };
}

export type CurrencyTotals = { UGX: number; USD: number; counted: number; withoutValue: number };
const zero = (): CurrencyTotals => ({ UGX: 0, USD: 0, counted: 0, withoutValue: 0 });
const add = (t: CurrencyTotals, v: Amount, c: string | null | undefined) => {
  const n = num(v);
  if (n === null || !c || !(CURRENCIES as readonly string[]).includes(c)) { t.withoutValue++; return; }
  t[c as "UGX" | "USD"] += n;
  t.counted++;
};
const tidy = (t: CurrencyTotals) => ({ ...t, USD: Math.round(t.USD * 100) / 100, UGX: Math.round(t.UGX * 100) / 100 });

const OPEN_BEFORE_SUBMISSION = new Set(["identified", "screening", "assessing", "decision_pending", "preparing", "internal_review", "approved"]);
const SUBMITTED = new Set(["submitted", "evaluation"]);

/** Open estimated values (before submission) and submitted bid values, each per currency. */
export function listTotals(rows: ValueRow[]): { openEstimated: CurrencyTotals; submittedBids: CurrencyTotals } {
  const openEstimated = zero();
  const submittedBids = zero();
  for (const r of rows) {
    if (OPEN_BEFORE_SUBMISSION.has(r.status)) add(openEstimated, r.estimated_value, r.estimated_currency);
    else if (SUBMITTED.has(r.status)) add(submittedBids, r.bid_value, r.bid_currency);
  }
  return { openEstimated: tidy(openEstimated), submittedBids: tidy(submittedBids) };
}

/** "UGX 12,000,000 · USD 2,500", or "None" when nothing has a value. */
export function formatCurrencyTotals(t: CurrencyTotals): string {
  const parts = CURRENCIES.filter((c) => t[c] > 0).map((c) => formatMoney(t[c], c));
  return parts.length ? parts.join(" · ") : "None";
}
