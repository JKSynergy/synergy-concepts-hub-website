// The Insights report sections (Client Acquisition, Phase 7): which database function each
// one calls, with which arguments, and how it is written to CSV. Shared by the page and the
// export route; pure and unit-tested. The keys match record_report_export's fixed list (071).
import type { InsightFilters } from "./filters.ts";
import { dimensionLabel, humanise, kindLabel, monthLabel, stageName, type ReportRow } from "./format.ts";
import { businessLabel } from "../business-units.ts";

export const SECTION_KEYS = [
  "pipeline", "forecast", "stage_rates", "funnel", "outcomes", "stage_times", "tenders", "proposals", "activity",
  "won_vs_invoiced",
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export const SECTION_TITLES: Record<SectionKey, string> = {
  pipeline: "Pipeline now",
  forecast: "Forecast",
  stage_rates: "Past stage-to-win rates",
  funnel: "Conversion",
  outcomes: "Outcomes",
  stage_times: "Time in stage and stalls",
  tenders: "Tenders",
  proposals: "Proposals",
  activity: "Activity",
  won_vs_invoiced: "Won versus invoiced",
};

/** Sections only an administrator may see or export (R13). */
export const ADMIN_ONLY_SECTIONS: readonly SectionKey[] = ["won_vs_invoiced"];

export function isSectionKey(v: unknown): v is SectionKey {
  return typeof v === "string" && (SECTION_KEYS as readonly string[]).includes(v);
}

export const FORECAST_MONTHS = 6;

/** The database function and its named arguments for a section. */
export function sectionCall(key: SectionKey, f: InsightFilters): { fn: string; args: Record<string, unknown> } {
  const dated = { p_from: f.from, p_to: f.to, p_business: f.business };
  switch (key) {
    case "pipeline": return { fn: "report_pipeline_now", args: { p_business: f.business } };
    case "forecast": return { fn: "report_forecast", args: { p_business: f.business, p_months: FORECAST_MONTHS } };
    case "stage_rates": return { fn: "report_stage_win_rates", args: { p_business: f.business } };
    case "funnel": return { fn: "report_funnel", args: { ...dated, p_dimension: f.dimension } };
    case "outcomes": return { fn: "report_outcomes", args: dated };
    case "stage_times": return { fn: "report_stage_times", args: dated };
    case "tenders": return { fn: "report_tenders", args: dated };
    case "proposals": return { fn: "report_proposals", args: dated };
    case "activity": return { fn: "report_activity", args: { ...dated, p_owner: f.owner } };
    case "won_vs_invoiced": return { fn: "report_won_vs_invoiced", args: dated };
  }
}

/** The filters recorded in the export audit row (only the keys 071 accepts). */
export function auditFilters(key: SectionKey, f: InsightFilters): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (!["pipeline", "forecast", "stage_rates"].includes(key)) {
    out.from = f.from;
    out.to = f.to;
  }
  if (f.business) out.business = f.business;
  if (key === "activity" && f.owner) out.owner = f.owner;
  if (key === "funnel") out.dimension = f.dimension;
  if (key === "forecast") out.months = FORECAST_MONTHS;
  return out;
}

export function exportFileName(key: SectionKey, f: InsightFilters): string {
  const scope = ["pipeline", "forecast", "stage_rates"].includes(key) ? "now" : `${f.from}_to_${f.to}`;
  return `insights-${key.replace(/_/g, "-")}-${f.business ?? "all"}-${scope}.csv`;
}

export type StageRateRow = {
  business: string; stage: string; stage_position: number; won: number; lost: number; closed_without_decision: number;
  still_open: number; decided: number; rate: number | string | null; ci_lower: number | string | null;
  ci_upper: number | string | null; eligible: boolean; reason: string | null;
};

const METRIC_LABELS: Record<string, string> = {
  stage: "Open by stage", late_stage: "Late-stage pipeline", without_value: "Open without a value",
  month: "Expected to close", later: "Expected later", close_date_passed: "Close date passed", no_close_date: "No close date",
  weighted_month: "At past stage-to-win rates, by month", weighted_total: "At past stage-to-win rates, total",
  not_weighted: "Not weighted (insufficient evidence)", coverage: "Weighted coverage",
  created: "Leads created", qualified: "Qualified", opportunity: "Became an opportunity", won: "Won",
  in_progress: "Still in progress", ended: "Ended without a win", disqualified_reason: "Disqualified",
  outcome: "Outcome", win_rate: "Win rate (won of won + lost)", largest_won: "Largest won", largest_lost: "Largest lost",
  stage_time: "Time in stage", stalled: "Open, no stage change for at least (days)", no_recent_activity: "Open, no completed activity in 30 days",
  by_status: "By status", by_type: "By type", by_sector: "By sector", by_business: "By business", by_source: "By source",
  by_month: "By month identified", bid_rate: "Bid rate (bid of decided)", no_bid_reason: "No-bid reason",
  not_awarded_reason: "Not-awarded reason", win_factor: "Win factor", time_to_decision: "Identified to decision",
  time_to_submission: "Decision to submission", late_submission: "Submitted within 24 hours of the deadline",
  lapsed: "Deadlines missed", documents_expiring: "Library documents expiring within (days)", registration: "Supplier registration",
  value_estimated: "Open, estimated value", value_bid: "Submitted bids", value_awarded: "Awarded",
  linked_to_opportunity: "Open tenders also in the sales pipeline", open_pursuits: "Open pursuits (linked pairs once)",
  acceptance_rate: "Acceptance rate (accepted of accepted + declined)", time_to_approval: "Submitted to approved",
  time_to_response: "Sent to response", accepted_value: "Accepted value", expired_unanswered: "Expired without a response",
  completed: "Completed", planned: "Planned", overdue: "Overdue", by_owner: "Completed, by owner",
  note: "Note", invoiced: "Invoiced: issued part (sent, paid or overdue)", draft_invoices: "Invoiced: draft part (not yet sent)",
  invoiced_total: "Invoiced, not cancelled (issued + draft)",
};

export function metricLabel(m: string): string {
  return METRIC_LABELS[m] ?? humanise(m);
}

/** Human labels for the two label columns of a row, by section and metric. */
export function rowLabels(key: SectionKey, r: ReportRow, f?: InsightFilters): [string, string] {
  const m = r.metric;
  if (key === "pipeline" && m === "stage") return [stageName(r.dim1), businessLabel(r.dim2 ?? "")];
  if (key === "forecast" && (m === "month" || m === "weighted_month")) return [monthLabel(r.dim1), ""];
  if (key === "funnel") return [dimensionLabel(f?.dimension ?? "business", r.dim1), r.dim2 ? humanise(r.dim2) : ""];
  if (key === "outcomes" && m === "outcome") return [r.dim1 === "closed" ? "Closed without decision" : humanise(r.dim1), humanise(r.dim2)];
  if (key === "stage_times" && m === "stage_time") return [stageName(r.dim1), ""];
  if (key === "tenders" && m === "by_business") return [businessLabel(r.dim1 ?? ""), ""];
  if (key === "tenders" && m === "by_month") return [monthLabel(r.dim1), ""];
  if (key === "tenders" && m === "by_sector") return [dimensionLabel("sector", r.dim1), ""];
  if (key === "activity" && m === "completed") return [kindLabel(r.dim1), monthLabel(r.dim2)];
  if (key === "activity" && m === "note") return ["The owner filter applies to administrators only and was ignored", ""];
  if (r.dim1 && /^[a-z_]+$/.test(r.dim1)) return [humanise(r.dim1), r.dim2 ? humanise(r.dim2) : ""];
  return [r.dim1 ?? "", r.dim2 ?? ""];
}

const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

/** CSV headers and rows for a section. No contact details are ever included. */
/**
 * Won versus invoiced: the approved definition (plan §6.1) is the total of non-cancelled invoices.
 * The database returns its two parts (issued, draft); this adds the total per opportunity and
 * currency, so the export carries the approved figure and its breakdown.
 */
export function withInvoicedTotals(rows: ReportRow[]): ReportRow[] {
  const out: ReportRow[] = [];
  const parts = rows.filter((r) => r.metric === "invoiced" || r.metric === "draft_invoices");
  for (const w of rows.filter((r) => r.metric === "won")) {
    out.push(w);
    const mine = parts.filter((p) => p.ref_id === w.ref_id).map((p) => ({ ...p, dim1: w.dim1 }));
    for (const cur of [...new Set(mine.map((p) => p.currency))]) {
      const c = mine.filter((p) => p.currency === cur);
      out.push({ metric: "invoiced_total", dim1: w.dim1, dim2: null, currency: cur, n: c.reduce((s, p) => s + Number(p.n ?? 0), 0),
        amount: Math.round(c.reduce((s, p) => s + Number(p.amount ?? 0), 0) * 100) / 100, num: null, den: null,
        median_days: null, avg_days: null, ref_id: w.ref_id });
      out.push(...c);
    }
  }
  // Anything else the function returns (none today) is kept, after the comparison rows.
  out.push(...rows.filter((r) => r.metric !== "won" && r.metric !== "invoiced" && r.metric !== "draft_invoices"));
  return out;
}

export function sectionCsv(key: SectionKey, rows: ReportRow[] | StageRateRow[], f: InsightFilters): { headers: string[]; rows: unknown[][] } {
  if (key === "won_vs_invoiced") rows = withInvoicedTotals(rows as ReportRow[]);
  if (key === "stage_rates") {
    return {
      headers: ["Business", "Stage", "Won", "Lost", "Decided (denominator)", "Closed without decision", "Still open",
        "Rate", "95% interval low", "95% interval high", "Used for weighting", "Reason not used"],
      rows: (rows as StageRateRow[]).map((r) => [businessLabel(r.business), stageName(r.stage), r.won, r.lost, r.decided,
        r.closed_without_decision, r.still_open, n(r.rate), n(r.ci_lower), n(r.ci_upper), r.eligible ? "yes" : "no", r.reason ?? ""]),
    };
  }
  return {
    headers: ["Measure", "Label", "Detail", "Currency", "Count", "Amount", "Numerator", "Denominator", "Median days", "Average days"],
    rows: (rows as ReportRow[]).map((r) => {
      const [a, b] = rowLabels(key, r, f);
      return [metricLabel(r.metric), a, b, r.currency ?? "", n(r.n), n(r.amount), n(r.num), n(r.den), n(r.median_days), n(r.avg_days)];
    }),
  };
}
