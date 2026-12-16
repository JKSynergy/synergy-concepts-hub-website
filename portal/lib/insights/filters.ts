// Filters for /admin/insights and its CSV exports (Client Acquisition, Phase 7).
// Everything here is pure and unit-tested. Periods are Kampala calendar days; "year to
// date" follows the Uganda financial year, which starts on 1 July (Q3).
import { isBusinessCode, type BusinessCode } from "../business-units.ts";

export const PERIODS = [
  { value: "month", label: "This month" },
  { value: "quarter", label: "This quarter" },
  { value: "fytd", label: "Financial year to date (from 1 July)" },
  { value: "last12", label: "Last 12 months" },
  { value: "custom", label: "Custom dates" },
] as const;
export type PeriodKey = (typeof PERIODS)[number]["value"];

export const DIMENSIONS = [
  { value: "business", label: "Business" },
  { value: "sector", label: "Sector" },
  { value: "source", label: "Source" },
] as const;
export type Dimension = (typeof DIMENSIONS)[number]["value"];

export type InsightFilters = {
  period: PeriodKey;
  from: string; // YYYY-MM-DD, Kampala
  to: string;
  business: BusinessCode | null;
  owner: string | null; // honoured for administrators only
  dimension: Dimension;
  periodLabel: string;
  error: string | null;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SPAN_DAYS = 366 * 5;

export function isDay(v: unknown): v is string {
  if (typeof v !== "string" || !DAY.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400e3);
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(day + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
}

/** The first day of the Uganda financial year containing `today` (1 July). */
export function financialYearStart(today: string): string {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  return ymd(m >= 7 ? y : y - 1, 7, 1);
}

/** Start and end (inclusive) of a preset period, ending today at the latest. */
export function periodRange(period: Exclude<PeriodKey, "custom">, today: string): { from: string; to: string } {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  switch (period) {
    case "month":
      return { from: ymd(y, m, 1), to: today };
    case "quarter": {
      const qm = Math.floor((m - 1) / 3) * 3 + 1;
      return { from: ymd(y, qm, 1), to: today };
    }
    case "fytd":
      return { from: financialYearStart(today), to: today };
    case "last12": {
      const start = new Date(Date.UTC(y, m - 1 - 11, 1));
      return { from: start.toISOString().slice(0, 10), to: today };
    }
  }
}

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** Parse untrusted query parameters into safe filters. Never throws. */
export function parseFilters(sp: Record<string, string | string[] | undefined>, today: string, isAdmin: boolean): InsightFilters {
  const raw = first(sp.period);
  const period: PeriodKey = PERIODS.some((p) => p.value === raw) ? (raw as PeriodKey) : "fytd";
  const b = first(sp.business);
  const business = isBusinessCode(b) ? b : null;
  const o = first(sp.owner);
  const owner = isAdmin && o && UUID.test(o) ? o.toLowerCase() : null;
  const d = first(sp.dimension);
  const dimension: Dimension = DIMENSIONS.some((x) => x.value === d) ? (d as Dimension) : "business";

  let error: string | null = null;
  let range = period === "custom" ? null : periodRange(period, today);
  if (period === "custom") {
    const f = first(sp.from);
    const t = first(sp.to);
    if (!isDay(f) || !isDay(t)) error = "Enter both dates as YYYY-MM-DD.";
    else if (f > t) error = "The start date must be on or before the end date.";
    else if (daysBetween(f, t) > MAX_SPAN_DAYS) error = "A custom period can be at most five years.";
    else range = { from: f, to: t };
    if (!range) range = periodRange("fytd", today);
  }
  const label = period === "custom" && !error ? `${range!.from} to ${range!.to}` : PERIODS.find((p) => p.value === (error ? "fytd" : period))!.label;
  return { period: error ? "fytd" : period, from: range!.from, to: range!.to, business, owner, dimension, periodLabel: label, error };
}

/** Query string for links and exports; only known keys, only set values. */
export function filtersQuery(f: InsightFilters, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  q.set("period", f.period);
  if (f.period === "custom") {
    q.set("from", f.from);
    q.set("to", f.to);
  }
  if (f.business) q.set("business", f.business);
  if (f.owner) q.set("owner", f.owner);
  if (f.dimension !== "business") q.set("dimension", f.dimension);
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return q.toString();
}
