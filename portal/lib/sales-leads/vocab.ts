// Closed vocabularies for sales leads (Client Acquisition, Phase 2). Each list
// mirrors a CHECK constraint in migration 054; tests/sales-leads-unit.test.ts
// keeps them identical.

type Option<T extends string> = { value: T; label: string };
const opts = <T extends string>(o: Option<T>[]) => o;

export const LEAD_SOURCES = opts([
  { value: "website_enquiry", label: "Website enquiry" },
  { value: "referral", label: "Referral" },
  { value: "direct_outreach", label: "Direct outreach" },
  { value: "social_media", label: "Social media" },
  { value: "procurement_notice", label: "Tender or RFQ" },
  { value: "existing_client", label: "Existing client" },
  { value: "research", label: "Research" },
  { value: "event", label: "Event" },
  { value: "walk_in", label: "Walk-in" },
  { value: "other", label: "Other" },
] as const);

export const LEAD_STATUSES = opts([
  { value: "new", label: "New" },
  { value: "assessing", label: "Under assessment" },
  { value: "awaiting_info", label: "Awaiting information" },
  { value: "qualified", label: "Qualified" },
  { value: "on_hold", label: "On hold" },
  { value: "disqualified", label: "Disqualified" },
] as const);
export type LeadStatus = (typeof LEAD_STATUSES)[number]["value"];

/** Statuses a person can choose (New is set only when a lead is created). */
export const SETTABLE_STATUSES = LEAD_STATUSES.filter((s) => s.value !== "new");

export const HOLD_REASONS = opts([
  { value: "timing", label: "Not the right time" },
  { value: "budget_pending", label: "Budget not yet approved" },
  { value: "awaiting_decision", label: "Waiting for their decision" },
  { value: "capacity", label: "Our capacity" },
  { value: "other", label: "Other" },
] as const);

export const DISQUALIFY_REASONS = opts([
  { value: "no_need", label: "No real need" },
  { value: "no_budget", label: "No budget" },
  { value: "not_a_fit", label: "Not a fit for Synergy" },
  { value: "outside_service_area", label: "Outside our service area" },
  { value: "unresponsive", label: "Not responding" },
  { value: "duplicate", label: "Duplicate of another lead" },
  { value: "chose_competitor", label: "Chose another supplier" },
  { value: "spam", label: "Spam or not genuine" },
  { value: "other", label: "Other" },
] as const);

export const BUDGET_STATUSES = opts([
  { value: "unknown", label: "Not yet known" },
  { value: "not_disclosed", label: "Not disclosed" },
  { value: "estimated", label: "Estimated" },
  { value: "confirmed", label: "Confirmed" },
] as const);

export const CURRENCIES = opts([
  { value: "UGX", label: "UGX" },
  { value: "USD", label: "USD" },
] as const);

export const TIMELINES = opts([
  { value: "unknown", label: "Not yet known" },
  { value: "immediate", label: "Immediately" },
  { value: "within_3_months", label: "Within 3 months" },
  { value: "3_to_6_months", label: "3 to 6 months" },
  { value: "6_to_12_months", label: "6 to 12 months" },
  { value: "over_12_months", label: "More than 12 months" },
  { value: "no_fixed_date", label: "No fixed date" },
] as const);

export const DECISION_STATUSES = opts([
  { value: "unknown", label: "Not yet known" },
  { value: "not_identified", label: "Decision maker not identified" },
  { value: "identified", label: "Decision maker identified" },
  { value: "engaged", label: "In contact with the decision maker" },
  { value: "confirmed", label: "Decision maker confirmed interest" },
] as const);

export const INFO_ORIGINS = opts([
  { value: "staff", label: "Recorded by the team" },
  { value: "enquiry_form", label: "From the prospect's enquiry" },
  { value: "external_source", label: "External source (unverified)" },
  { value: "ai_suggested", label: "AI-suggested (unverified)" },
] as const);
export const UNVERIFIED_ORIGINS = ["external_source", "ai_suggested"] as const;

/** Codes returned by sales_lead_qualification_gaps / not_ready_to_qualify. */
export const QUALIFICATION_GAPS: Record<string, string> = {
  organisation: "Link an organisation",
  business: "Choose at least one Synergy business",
  primary_business: "Mark one business as primary",
  needs: "Describe their needs",
  owner: "Assign an owner",
  next_action: "Record the next action",
  next_action_date: "Set the next action date",
  fit_need: "Assess Need",
  fit_service: "Assess Service fit",
  verification: "Verify the externally sourced information",
};

type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export const STATUS_TONE: Record<string, Tone> = {
  new: "neutral", assessing: "info", awaiting_info: "warning", qualified: "success", on_hold: "neutral", disqualified: "danger",
};
export const FIT_TONE: Record<string, Tone> = { strong: "success", possible: "info", weak: "danger", insufficient: "neutral" };

export const inList = (list: readonly { value: string }[], v: unknown): v is string =>
  typeof v === "string" && list.some((o) => o.value === v);

export function labelOf(list: readonly { value: string; label: string }[], v: string | null | undefined): string {
  if (!v) return "";
  return list.find((o) => o.value === v)?.label ?? v;
}

export function reasonLabel(v: string | null | undefined): string {
  return labelOf([...HOLD_REASONS, ...DISQUALIFY_REASONS], v);
}

/** Lead priority (migration 073): 1 (low) to 5 (high). */
export const PRIORITY_LABELS: Record<number, string> = { 1: "1 · Low", 2: "2", 3: "3 · Medium", 4: "4", 5: "5 · High" };
