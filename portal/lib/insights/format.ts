// Display helpers for /admin/insights (Client Acquisition, Phase 7). Pure and unit-tested.
import { businessLabel } from "../business-units.ts";
import { SECTORS, LEAD_SOURCES } from "../organisations/vocab.ts";
import { stageLabel } from "../pipeline/stages.ts";
import { KIND_LABELS } from "../activities/vocab.ts";
import { formatMoney } from "../pipeline/value.ts";

export { formatMoney };

/** A row as returned by the report functions in migration 071. */
export type ReportRow = {
  metric: string;
  dim1: string | null;
  dim2: string | null;
  currency: string | null;
  n: number | null;
  amount: number | string | null;
  num: number | null;
  den: number | null;
  median_days: number | string | null;
  avg_days: number | string | null;
  ref_id: string | null;
};

/** Below this denominator a percentage is not shown (R7). */
export const SMALL_N = 5;

/** "12 of 31 (39%)", or "2 of 3 (n too small)". Numerator and denominator are always shown. */
export function rateText(num: number | null | undefined, den: number | null | undefined): string {
  const n = Number(num ?? 0);
  const d = Number(den ?? 0);
  if (d <= 0) return "none yet";
  if (d < SMALL_N) return `${n} of ${d} (n too small)`;
  return `${n} of ${d} (${Math.round((n / d) * 100)}%)`;
}

export function percent(x: number | string | null | undefined): string {
  if (x === null || x === undefined || x === "") return "";
  return `${Math.round(Number(x) * 100)}%`;
}

export function days(x: number | string | null | undefined): string {
  if (x === null || x === undefined || x === "") return "";
  const v = Number(x);
  return `${v.toFixed(v < 10 ? 1 : 0)} day${v === 1 ? "" : "s"}`;
}

export function humanise(code: string | null | undefined): string {
  if (!code) return "Not recorded";
  const s = code.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const SECTOR_LABEL = Object.fromEntries(SECTORS.map((s) => [s.value, s.label])) as Record<string, string>;
const SOURCE_LABEL = Object.fromEntries(LEAD_SOURCES.map((s) => [s.value, s.label])) as Record<string, string>;

export function dimensionLabel(dimension: string, code: string | null): string {
  if (!code || code === "unknown") return "Not recorded";
  if (dimension === "business") return businessLabel(code);
  if (dimension === "sector") return SECTOR_LABEL[code] ?? humanise(code);
  if (dimension === "source") return SOURCE_LABEL[code] ?? humanise(code);
  return humanise(code);
}

export function stageName(code: string | null): string {
  return code ? stageLabel(code) : "";
}

export function kindLabel(code: string | null): string {
  return code ? (KIND_LABELS as Record<string, string>)[code] ?? humanise(code) : "";
}

/** "2026-07" → "Jul 2026". */
export function monthLabel(ym: string | null): string {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym ?? "";
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1));
  return d.toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** Sum amounts per currency, never across currencies. Rows without a currency are skipped. */
export function sumByCurrency(rows: ReportRow[]): { currency: string; amount: number; n: number }[] {
  const m = new Map<string, { amount: number; n: number }>();
  for (const r of rows) {
    if (!r.currency) continue;
    const cur = m.get(r.currency) ?? { amount: 0, n: 0 };
    cur.amount += Number(r.amount ?? 0);
    cur.n += Number(r.n ?? 0);
    m.set(r.currency, cur);
  }
  return [...m.entries()].sort(([a], [b]) => (a === "UGX" ? -1 : b === "UGX" ? 1 : a.localeCompare(b)))
    .map(([currency, v]) => ({ currency, ...v }));
}

/** "UGX 1,000,000 · USD 2,500" (per currency; never combined), or the fallback. */
export function currencyList(rows: { currency: string; amount: number }[], fallback = "None"): string {
  return rows.length ? rows.map((r) => formatMoney(r.amount, r.currency)).join(" · ") : fallback;
}
