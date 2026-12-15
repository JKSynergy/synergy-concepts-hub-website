// Opportunity values (Client Acquisition, Phase 3). UGX and USD are always kept
// apart: nothing here converts between currencies or weights by stage. These are
// estimates of possible business, not revenue; revenue comes only from invoices
// and payments.
import { CURRENCIES, type Currency } from "./stages.ts";

export type ValueFields = {
  value_status: string;
  estimated_value: number | string | null;
  confirmed_value: number | string | null;
  currency: string | null;
};

const num = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** The value to count: the agreed amount when there is one, otherwise the estimate. */
export function currentValue(o: ValueFields): { amount: number; currency: Currency; agreed: boolean } | null {
  if (o.value_status === "unknown" || !o.currency || !(CURRENCIES as readonly string[]).includes(o.currency)) return null;
  const confirmed = num(o.confirmed_value);
  if (o.value_status === "confirmed" && confirmed !== null) return { amount: confirmed, currency: o.currency as Currency, agreed: true };
  const estimated = num(o.estimated_value);
  return estimated === null ? null : { amount: estimated, currency: o.currency as Currency, agreed: false };
}

/** "UGX 12,000,000" / "USD 2,500.50". No conversion, no rounding of shillings. */
export function formatMoney(amount: number | string | null | undefined, currency: string | null | undefined): string {
  const n = num(amount);
  if (n === null || !currency) return "";
  const digits = currency === "UGX" ? 0 : Number.isInteger(n) ? 0 : 2;
  return `${currency} ${n.toLocaleString("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: 2 })}`;
}

export function formatValue(o: ValueFields): string {
  const v = currentValue(o);
  if (!v) return "Not yet known";
  return `${formatMoney(v.amount, v.currency)} ${v.agreed ? "(agreed)" : "(estimate)"}`;
}

export type Totals = { UGX: number; USD: number; count: number; withoutValue: number };

/** Sums per currency. Opportunities with no value are counted, never guessed. */
export function totalsByCurrency(rows: ValueFields[]): Totals {
  const t: Totals = { UGX: 0, USD: 0, count: rows.length, withoutValue: 0 };
  for (const r of rows) {
    const v = currentValue(r);
    if (!v) t.withoutValue++;
    else t[v.currency] += v.amount;
  }
  // Avoid binary floating-point noise in USD cents.
  t.USD = Math.round(t.USD * 100) / 100;
  return t;
}

/** "UGX 12,000,000 · USD 2,500" (only the currencies present). */
export function formatTotals(t: Totals): string {
  const parts = CURRENCIES.filter((c) => t[c] > 0).map((c) => formatMoney(t[c], c));
  return parts.length ? parts.join(" · ") : "No values yet";
}
