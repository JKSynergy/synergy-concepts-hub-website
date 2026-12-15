// Pipeline list filters (Client Acquisition, Phase 3). Pure, so the page and the
// tests share them. Dates are Kampala dates as YYYY-MM-DD.
import { isBusinessCode } from "../business-units.ts";
import { isUuid } from "../organisations/validate.ts";
import { CURRENCIES, isStage } from "./stages.ts";

export const CLOSE_PERIODS = [
  { value: "this_month", label: "This month" },
  { value: "next_month", label: "Next month" },
  { value: "this_quarter", label: "This quarter" },
  { value: "overdue", label: "Past expected close" },
  { value: "none", label: "No expected close" },
] as const;

export const OUTCOME_TABS = ["open", "won", "lost", "closed", "all"] as const;
export type OutcomeTab = (typeof OUTCOME_TABS)[number];

export type PipelineFilters = {
  outcome: OutcomeTab;
  q: string | null;
  business: string | null;
  stage: string | null;
  owner: string | null; // "mine" | "involved" | "none" | uuid
  currency: string | null;
  close: string | null;
  overdue: boolean;
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

export function parseFilters(sp: Record<string, string | string[] | undefined>): PipelineFilters {
  const outcome = first(sp.outcome);
  const owner = first(sp.owner);
  const close = first(sp.close);
  const q = first(sp.q)?.trim().slice(0, 80) || null;
  return {
    outcome: (OUTCOME_TABS as readonly string[]).includes(outcome ?? "") ? (outcome as OutcomeTab) : "open",
    q,
    business: isBusinessCode(first(sp.business)) ? first(sp.business) : null,
    stage: isStage(first(sp.stage)) ? first(sp.stage) : null,
    owner: owner && (["mine", "involved", "none"].includes(owner) || isUuid(owner)) ? owner : null,
    currency: (CURRENCIES as readonly string[]).includes(first(sp.currency) ?? "") ? first(sp.currency) : null,
    close: CLOSE_PERIODS.some((p) => p.value === close) ? close : null,
    overdue: first(sp.overdue) === "1",
  };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** [from, to] inclusive for a closing period, relative to today (YYYY-MM-DD). */
export function closeRange(period: string, today: string): [string, string] | null {
  const [y, m] = today.split("-").map(Number);
  const monthStart = (yy: number, mm: number) => new Date(Date.UTC(yy, mm - 1, 1));
  const monthEnd = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0));
  if (period === "this_month") return [iso(monthStart(y, m)), iso(monthEnd(y, m))];
  if (period === "next_month") return [iso(monthStart(y, m + 1)), iso(monthEnd(y, m + 1))];
  if (period === "this_quarter") {
    const q0 = Math.floor((m - 1) / 3) * 3 + 1;
    return [iso(monthStart(y, q0)), iso(monthEnd(y, q0 + 2))];
  }
  return null;
}

/** Keeps the current filters in links, changing only what is given. */
export function filterHref(base: string, f: PipelineFilters, change: Partial<Record<keyof PipelineFilters, string | null>>): string {
  const params = new URLSearchParams();
  const merged: Record<string, string | null> = {
    outcome: f.outcome === "open" ? null : f.outcome,
    q: f.q, business: f.business, stage: f.stage, owner: f.owner, currency: f.currency, close: f.close,
    overdue: f.overdue ? "1" : null,
    ...change,
  };
  for (const [k, v] of Object.entries(merged)) if (v) params.set(k, v);
  const s = params.toString();
  return s ? `${base}?${s}` : base;
}
