// Totals for proposal lines. The database is the authority: proposal_compute_totals in
// migration 068 freezes the figures at approval, and the PDF and pages show the frozen
// values. This preview uses the same rules (quantity and price stored to 2 places, amount = round(quantity × price, 2); tax on the
// net after discounts, rounded to 2 places) so the line editor can show running totals.
// A unit test compares it with the SQL function.

export type LineInput = { quantity?: number | string | null; unit_price?: number | string | null; kind?: string | null };
export type Totals = { subtotal: number; discount_total: number; net: number; tax_amount: number; total: number; charge_lines: number };

const num = (v: unknown): number => {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string" || v.trim() === "") return NaN;
  return Number(v.replace(/[,\s]/g, ""));
};
/** Round half away from zero to 2 places, as Postgres numeric round() does. */
export const round2 = (n: number) => {
  const s = Math.sign(n) || 1;
  return (s * Math.round(Number((Math.abs(n) * 100).toPrecision(15)))) / 100;
};
const B0 = BigInt(0);
const B2 = BigInt(2);
const B100 = BigInt(100);
const B10000 = BigInt(10000);
/** Whole cents (or hundredths) as a BigInt, so products are exact. */
const cents = (n: number) => BigInt(Math.round(round2(n) * 100));
/** a / d rounded half away from zero, for BigInt. */
const divRound = (a: bigint, d: bigint) => {
  const neg = a < B0;
  const q = ((neg ? -a : a) * B2 + d) / (B2 * d);
  return neg ? -q : q;
};
const fromCents = (c: bigint) => Number(c) / 100;

function amountCents(l: LineInput): bigint | null {
  const q = l.quantity === null || l.quantity === undefined || l.quantity === "" ? 1 : num(l.quantity);
  const p = l.unit_price === null || l.unit_price === undefined || l.unit_price === "" ? 0 : num(l.unit_price);
  if (!Number.isFinite(q) || !Number.isFinite(p)) return null;
  // The columns are NUMERIC(10,2) and NUMERIC(16,2): values are stored to 2 places first.
  return divRound(cents(q) * cents(p), B100);
}

export function lineAmount(l: LineInput): number {
  const c = amountCents(l);
  return c === null ? NaN : fromCents(c);
}

export function computeTotals(lines: LineInput[], taxRate: number | string | null | undefined): Totals {
  let subtotal = B0;
  let discount = B0;
  let charges = 0;
  for (const l of lines) {
    const a = amountCents(l);
    if (a === null) continue;
    const isDiscount = l.kind ? l.kind === "discount" : a < B0;
    if (isDiscount) discount += a < B0 ? -a : a;
    else {
      subtotal += a;
      charges++;
    }
  }
  const net = subtotal - discount;
  const rate = num(taxRate ?? 0);
  // tax = round(net × rate / 100, 2), with the rate stored to 2 places (NUMERIC(5,2)).
  const tax = Number.isFinite(rate) && rate > 0 && net > B0 ? divRound(net * cents(rate), B10000) : B0;
  return {
    subtotal: fromCents(subtotal), discount_total: fromCents(discount), net: fromCents(net),
    tax_amount: fromCents(tax), total: fromCents(net + tax), charge_lines: charges,
  };
}

/** Amounts show their currency; decimals only when there are any. UGX and USD are never combined. */
export function formatAmount(amount: number | string | null | undefined, currency: string | null | undefined): string {
  const n = typeof amount === "number" ? amount : amount === null || amount === undefined || amount === "" ? NaN : Number(amount);
  if (!Number.isFinite(n) || !currency) return "";
  const digits = Number.isInteger(n) ? 0 : 2;
  return `${currency} ${n.toLocaleString("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: 2 })}`;
}

/** Days until the price lapses (negative when passed). Dates are Kampala calendar days. */
export function validityState(validUntil: string | null | undefined, today: string):
  { tone: "expired" | "soon" | "ok"; text: string; days: number } | null {
  if (!validUntil) return null;
  const d = Math.round((Date.parse(`${validUntil}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (!Number.isFinite(d)) return null;
  if (d < 0) return { tone: "expired", text: `Price expired ${-d} day${d === -1 ? "" : "s"} ago`, days: d };
  if (d === 0) return { tone: "soon", text: "Price valid until today", days: d };
  if (d <= 7) return { tone: "soon", text: `Price valid for ${d} more day${d === 1 ? "" : "s"}`, days: d };
  return { tone: "ok", text: `Price valid until ${validUntil}`, days: d };
}
