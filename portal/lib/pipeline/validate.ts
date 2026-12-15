// Input checks for the sales pipeline, run by the server actions before the
// database functions (migration 058), which repeat every rule that matters.
// Pure and unit-tested.
import { isBusinessCode } from "../business-units.ts";
import { clean, isUuid } from "../organisations/validate.ts";
import { CURRENCIES, isStage, reasonsFor, stageOutcome } from "./stages.ts";

export type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function date(v: unknown, label: string, errors: string[]): string | null {
  const s = v instanceof Date && !Number.isNaN(v.getTime()) ? v.toISOString().slice(0, 10) : clean(v, 10);
  if (!s) return null;
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) {
    errors.push(`${label} must be a date.`);
    return null;
  }
  return s;
}

export function amount(v: unknown, label: string, errors: string[]): string | null {
  const s = clean(typeof v === "number" ? String(v) : v, 30)?.replace(/[,\s]/g, "") ?? null;
  if (!s) return null;
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) {
    errors.push(`${label} must be an amount such as 2500000.`);
    return null;
  }
  return s;
}

const uuidOrNull = (v: unknown, label: string, errors: string[]): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (!isUuid(v)) {
    errors.push(`Choose a valid ${label}.`);
    return null;
  }
  return v as string;
};

const done = <T>(errors: string[], value: T): Result<T> => (errors.length ? { ok: false, errors } : { ok: true, value });

// ── Editing ────────────────────────────────────────────────────────────────────
export type OpportunityEdit = Partial<{
  title: string;
  description: string | null;
  contact_id: string | null;
  expected_close_on: string | null;
  next_action: string | null;
  next_action_on: string | null;
  notes: string | null;
}>;

/** Only the keys present are checked and returned (each section saves alone). */
export function validateOpportunityEdit(raw: Record<string, unknown>): Result<OpportunityEdit> {
  const e: string[] = [];
  const v: OpportunityEdit = {};
  if ("title" in raw) {
    const t = clean(raw.title, 160);
    if (!t || t.length < 3) e.push("Describe the opportunity in a few words.");
    else v.title = t;
  }
  if ("description" in raw) v.description = clean(raw.description, 4000);
  if ("contact_id" in raw) v.contact_id = uuidOrNull(raw.contact_id, "contact", e);
  if ("expected_close_on" in raw) v.expected_close_on = date(raw.expected_close_on, "Expected close", e);
  if ("next_action" in raw) v.next_action = clean(raw.next_action, 300);
  if ("next_action_on" in raw) v.next_action_on = date(raw.next_action_on, "Next action date", e);
  if ("notes" in raw) v.notes = clean(raw.notes, 8000);
  if (v.next_action && "next_action_on" in raw && !v.next_action_on && !e.length) e.push("Give the next action a date.");
  return done(e, v);
}

// ── Value ──────────────────────────────────────────────────────────────────────
export type ValueInput = {
  status: "unknown" | "estimated" | "confirmed";
  estimated: string | null;
  confirmed: string | null;
  currency: string | null;
  note: string | null;
};

export function validateValue(raw: Record<string, unknown>, opts: { revising: boolean }): Result<ValueInput> {
  const e: string[] = [];
  const status = raw.status;
  if (status !== "unknown" && status !== "estimated" && status !== "confirmed") {
    return { ok: false, errors: ["Choose whether the value is unknown, an estimate or agreed."] };
  }
  const estimated = status === "unknown" ? null : amount(raw.estimated, "The estimate", e);
  const confirmed = status === "confirmed" ? amount(raw.confirmed, "The agreed value", e) : null;
  const currency = status === "unknown" ? null : clean(raw.currency, 3);
  if (status === "estimated" && !estimated && !e.length) e.push("Enter the estimate.");
  if (status === "confirmed" && !confirmed && !e.length) e.push("Enter the agreed value.");
  if (status !== "unknown" && !(CURRENCIES as readonly string[]).includes(currency ?? "")) e.push("Choose UGX or USD.");
  const note = clean(raw.note, 2000);
  if (opts.revising && (!note || note.length < 3)) e.push("Say why the value changed.");
  return done(e, { status, estimated, confirmed, currency, note });
}

// ── Stage moves ─────────────────────────────────────────────────────────────────
export type StageMove = {
  stage: string;
  reason: string | null;
  note: string | null;
  confirmed_value: string | null;
  currency: string | null;
  actual_close_on: string | null;
};

export function validateStageMove(raw: Record<string, unknown>, today: string): Result<StageMove> {
  const e: string[] = [];
  const stage = raw.stage;
  if (!isStage(stage) || stage === "opened") return { ok: false, errors: ["Choose a stage."] };
  const outcome = stageOutcome(stage);
  const note = clean(raw.note, 2000);
  let reason: string | null = null;
  let actual: string | null = null;
  let confirmed: string | null = null;
  let currency: string | null = null;
  if (outcome !== "open") {
    reason = clean(raw.reason, 40);
    if (!reason || !reasonsFor(outcome).some((r) => r.value === reason)) e.push("Choose a reason.");
    if (reason === "other" && (!note || note.length < 5)) e.push("Explain the reason in the note.");
    actual = date(raw.actual_close_on, "Close date", e) ?? today;
    if (actual > today) e.push("The close date cannot be in the future.");
    if (outcome === "won") {
      confirmed = amount(raw.confirmed_value, "The agreed value", e);
      currency = confirmed ? clean(raw.currency, 3) : null;
      if (confirmed && !(CURRENCIES as readonly string[]).includes(currency ?? "")) e.push("Choose UGX or USD.");
    }
  }
  return done(e, { stage, reason, note, confirmed_value: confirmed, currency, actual_close_on: actual });
}

export function validateReopen(raw: Record<string, unknown>): Result<{ stage: string | null; reason: string }> {
  const reason = clean(raw.reason, 2000);
  const e: string[] = [];
  if (!reason || reason.length < 10) e.push("Give a reason of at least 10 characters for reopening.");
  const stage = clean(raw.stage, 40);
  if (stage && (!isStage(stage) || stage === "opened" || stageOutcome(stage) !== "open")) e.push("Reopen to an open stage after Opened.");
  return done(e, { stage, reason: reason ?? "" });
}

// ── Conversion ─────────────────────────────────────────────────────────────────
export type ConversionRow = {
  business: string;
  title: string;
  description: string | null;
  contact_id: string | null;
  owner_id: string | null;
  value_status: "unknown" | "estimated";
  estimated_value: string | null;
  currency: string | null;
  expected_close_on: string | null;
  next_action: string | null;
  next_action_on: string | null;
};

export function validateConversion(raw: unknown): Result<ConversionRow[]> {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, errors: ["Choose at least one business."] };
  if (raw.length > 4) return { ok: false, errors: ["A lead has at most four businesses."] };
  const e: string[] = [];
  const seen = new Set<string>();
  const rows: ConversionRow[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!isBusinessCode(r?.business)) {
      e.push("Choose a Synergy business.");
      continue;
    }
    if (seen.has(r.business)) e.push("Each business can be chosen once.");
    seen.add(r.business);
    const title = clean(r.title, 160);
    if (!title || title.length < 3) e.push("Give each opportunity a title.");
    const est = amount(r.estimated_value, "The estimate", e);
    const currency = est ? clean(r.currency, 3) : null;
    if (est && !(CURRENCIES as readonly string[]).includes(currency ?? "")) e.push("Choose UGX or USD for each estimate.");
    const nextAction = clean(r.next_action, 300);
    const nextOn = date(r.next_action_on, "Next action date", e);
    rows.push({
      business: r.business,
      title: title ?? "",
      description: clean(r.description, 4000),
      contact_id: uuidOrNull(r.contact_id, "contact", e),
      owner_id: uuidOrNull(r.owner_id, "owner", e),
      value_status: est ? "estimated" : "unknown",
      estimated_value: est,
      currency,
      expected_close_on: date(r.expected_close_on, "Expected close", e),
      next_action: nextAction,
      next_action_on: nextAction ? nextOn : null,
    });
  }
  return done(e, rows);
}

// ── Collaborators and transitions ───────────────────────────────────────────────
export function validatePeople(raw: unknown): Result<string[]> {
  if (!Array.isArray(raw)) return { ok: false, errors: ["Choose colleagues."] };
  const ids = [...new Set(raw.filter((x) => x !== null && x !== ""))];
  if (!ids.every(isUuid)) return { ok: false, errors: ["Choose valid colleagues."] };
  if (ids.length > 10) return { ok: false, errors: ["Add at most 10 collaborators."] };
  return { ok: true, value: ids as string[] };
}
