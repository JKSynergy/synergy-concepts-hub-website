// Input checks for sales leads, run by the server actions before the database
// functions (migration 055), which repeat the essentials. Pure and unit-tested.
// Only the title and source are required to save; everything else may be empty
// or explicitly "not yet known".
import { isBusinessCode } from "../business-units.ts";
import { clean, isUuid } from "../organisations/validate.ts";
import { FIT_CRITERIA, FIT_OVERRIDES, FIT_RATINGS } from "./fit.ts";
import {
  BUDGET_STATUSES, CURRENCIES, DECISION_STATUSES, DISQUALIFY_REASONS, HOLD_REASONS, INFO_ORIGINS, LEAD_SOURCES,
  SETTABLE_STATUSES, TIMELINES, inList,
} from "./vocab.ts";

export type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] };

export type SalesLeadInput = {
  title: string;
  source: string;
  source_detail: string | null;
  organization_id: string | null;
  contact_id: string | null;
  decision_maker_contact_id: string | null;
  owner_id: string | null;
  needs: string | null;
  budget_status: string;
  budget_min: string | null;
  budget_max: string | null;
  currency: string | null;
  timeline: string;
  decision_date: string | null;
  decision_status: string;
  next_action: string | null;
  next_action_on: string | null;
  notes: string | null;
  info_origin: string;
  businesses?: BusinessInput[];
};

export type BusinessInput = { business: string; services: string | null; is_primary: boolean };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function date(v: unknown, label: string, errors: string[]): string | null {
  const s = v instanceof Date && !Number.isNaN(v.getTime()) ? v.toISOString().slice(0, 10) : clean(v, 10);
  if (!s) return null;
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) {
    errors.push(`${label} must be a date.`);
    return null;
  }
  return s;
}

function amount(v: unknown, label: string, errors: string[]): string | null {
  const s = clean(typeof v === "number" ? String(v) : v, 30)?.replace(/[,\s]/g, "") ?? null;
  if (!s) return null;
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) {
    errors.push(`${label} must be an amount such as 2500000.`);
    return null;
  }
  return s;
}

function id(v: unknown, label: string, errors: string[]): string | null {
  const s = clean(v, 40);
  if (!s) return null;
  if (!isUuid(s)) {
    errors.push(`Choose a valid ${label}.`);
    return null;
  }
  return s;
}

export function validateBusinesses(raw: unknown): Result<BusinessInput[]> {
  if (raw == null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, errors: ["Choose the Synergy businesses involved."] };
  const errors: string[] = [];
  const seen = new Set<string>();
  const value: BusinessInput[] = [];
  for (const item of raw) {
    const b = (item ?? {}) as Record<string, unknown>;
    if (!isBusinessCode(b.business)) {
      errors.push("Choose a valid Synergy business.");
      continue;
    }
    if (seen.has(b.business)) {
      errors.push("Each business can be listed once.");
      continue;
    }
    seen.add(b.business);
    value.push({ business: b.business, services: clean(b.services, 1000), is_primary: b.is_primary === true || b.is_primary === "true" });
  }
  const primaries = value.filter((b) => b.is_primary).length;
  if (value.length > 0 && primaries !== 1) errors.push("Choose exactly one primary business.");
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

export function validateSalesLead(raw: Record<string, unknown>, { creating }: { creating: boolean }): Result<SalesLeadInput> {
  const errors: string[] = [];
  const title = clean(raw.title, 160);
  if (!title || title.length < 3) errors.push("Describe the lead in a few words.");
  const source = clean(raw.source, 40);
  if (!inList(LEAD_SOURCES, source)) errors.push("Choose where the lead came from.");

  const pick = (list: readonly { value: string }[], key: string, fallback: string, label: string) => {
    const v = clean(raw[key], 40) ?? fallback;
    if (!inList(list, v)) errors.push(`Choose a valid ${label}.`);
    return v;
  };
  const budget_status = pick(BUDGET_STATUSES, "budget_status", "unknown", "budget status");
  const timeline = pick(TIMELINES, "timeline", "unknown", "timeline");
  const decision_status = pick(DECISION_STATUSES, "decision_status", "unknown", "decision status");
  const info_origin = pick(INFO_ORIGINS, "info_origin", "staff", "information source");

  let budget_min = amount(raw.budget_min, "The lowest budget", errors);
  let budget_max = amount(raw.budget_max, "The highest budget", errors);
  let currency = clean(raw.currency, 3);
  if (budget_status !== "estimated" && budget_status !== "confirmed") {
    budget_min = null;
    budget_max = null;
  }
  if (budget_min === null && budget_max === null) currency = null;
  else if (!inList(CURRENCIES, currency)) errors.push("Choose the budget currency.");
  if (budget_min !== null && budget_max !== null && Number(budget_min) > Number(budget_max)) {
    errors.push("The lowest budget cannot be more than the highest.");
  }

  const value: SalesLeadInput = {
    title: title ?? "",
    source: source ?? "",
    source_detail: clean(raw.source_detail, 300),
    organization_id: id(raw.organization_id, "organisation", errors),
    contact_id: id(raw.contact_id, "contact", errors),
    decision_maker_contact_id: id(raw.decision_maker_contact_id, "decision maker", errors),
    owner_id: id(raw.owner_id, "owner", errors),
    needs: clean(raw.needs, 4000),
    budget_status,
    budget_min,
    budget_max,
    currency,
    timeline,
    decision_date: date(raw.decision_date, "The decision date", errors),
    decision_status,
    next_action: clean(raw.next_action, 300),
    next_action_on: date(raw.next_action_on, "The next action date", errors),
    notes: clean(raw.notes, 8000),
    info_origin,
  };
  if ((value.contact_id || value.decision_maker_contact_id) && !value.organization_id && creating) {
    errors.push("Link an organisation before choosing its contacts.");
  }
  if (creating && raw.businesses !== undefined) {
    const b = validateBusinesses(raw.businesses);
    if (!b.ok) errors.push(...b.errors);
    else value.businesses = b.value;
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

export type FitInput = Record<(typeof FIT_CRITERIA)[number]["key"], string> & {
  fit_notes: string | null;
  fit_override: string | null;
  fit_override_reason: string | null;
};

export function validateFit(raw: Record<string, unknown>): Result<FitInput> {
  const errors: string[] = [];
  const value = { fit_notes: clean(raw.fit_notes, 4000) } as FitInput;
  for (const c of FIT_CRITERIA) {
    const v = clean(raw[c.key], 10) ?? "unknown";
    if (!(FIT_RATINGS as readonly string[]).includes(v)) errors.push(`Choose a rating for ${c.label}.`);
    value[c.key] = v;
  }
  const override = clean(raw.fit_override, 10);
  const reason = clean(raw.fit_override_reason, 1000);
  if (override && !(FIT_OVERRIDES as readonly string[]).includes(override)) errors.push("Choose a valid fit band.");
  if (override && (!reason || reason.length < 5)) errors.push("Explain why you are overriding the fit band.");
  value.fit_override = override;
  value.fit_override_reason = override ? reason : null;
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

export type StatusInput = { status: string; reason: string | null; note: string | null };

export function validateStatusChange(raw: { status: unknown; reason?: unknown; note?: unknown }, current?: string): Result<StatusInput> {
  const errors: string[] = [];
  const status = clean(raw.status, 20);
  if (!inList(SETTABLE_STATUSES, status)) errors.push("Choose a valid status.");
  const note = clean(raw.note, 2000);
  let reason = clean(raw.reason, 40);
  if (status === "on_hold") {
    if (!inList(HOLD_REASONS, reason)) errors.push("Choose why the lead is on hold.");
  } else if (status === "disqualified") {
    if (!inList(DISQUALIFY_REASONS, reason)) errors.push("Choose why the lead is disqualified.");
  } else {
    reason = null;
  }
  if (current && status === current) errors.push("The lead already has this status.");
  if (current === "disqualified") {
    if (status !== "assessing") errors.push("Reopen a disqualified lead to Under assessment first.");
    if (!note) errors.push("Explain why the lead is being reopened.");
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: { status: status ?? "", reason, note } };
}
