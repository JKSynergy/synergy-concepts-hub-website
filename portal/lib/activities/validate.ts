// Input checks for activities and follow-ups, run by the server actions before the
// database functions (migration 062), which repeat every rule that matters.
// Pure and unit-tested. Dates are Kampala dates; local times are Kampala times.
import { isBusinessCode } from "../business-units.ts";
import { clean, isUuid } from "../organisations/validate.ts";
import { kampalaLocalToIso, normaliseTime, dueMoment } from "./dates.ts";
import {
  HAS_DIRECTION, MAX_LINKS, OUTCOME_REQUIRED, RECORD_ONLY, isDirection, isKind, isPriority,
  type ActivityKind, type Direction, type Priority,
} from "./vocab.ts";

export type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] };
const done = <T>(errors: string[], value: T): Result<T> => (errors.length ? { ok: false, errors } : { ok: true, value });

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function day(v: unknown, label: string, errors: string[]): string | null {
  const s = clean(v, 10);
  if (!s) return null;
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) {
    errors.push(`${label} must be a date.`);
    return null;
  }
  return s;
}
function time(v: unknown, label: string, errors: string[]): string | null {
  if (v === null || v === undefined || v === "") return null;
  const t = normaliseTime(v);
  if (!t) errors.push(`${label} must be a time such as 09:30.`);
  return t;
}
function moment(v: unknown, label: string, errors: string[]): string | null {
  if (v === null || v === undefined || v === "") return null;
  const iso = kampalaLocalToIso(v);
  if (!iso) errors.push(`${label} must be a date and time.`);
  return iso;
}
function uuidOrNull(v: unknown, label: string, errors: string[]): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (!isUuid(v)) {
    errors.push(`Choose a valid ${label}.`);
    return null;
  }
  return v as string;
}
function uuidList(v: unknown, label: string, errors: string[]): string[] {
  if (v === null || v === undefined || v === "") return [];
  const arr = Array.isArray(v) ? v : [v];
  const out: string[] = [];
  for (const x of arr) {
    if (x === "" || x === null) continue;
    if (!isUuid(x)) {
      errors.push(`Choose a valid ${label}.`);
      return [];
    }
    if (!out.includes(x as string)) out.push(x as string);
  }
  return out;
}

/** Not before today (Kampala); a time today must not already have passed. */
function checkDue(on: string | null, t: string | null, today: string, now: Date, errors: string[]) {
  if (!on) {
    errors.push("Choose when the follow-up is due.");
    return;
  }
  if (on < today) errors.push("A follow-up cannot be due in the past.");
  else if (t && (dueMoment(on, t)?.getTime() ?? 0) < now.getTime()) errors.push("That time has already passed today.");
}
function checkOccurred(iso: string | null, now: Date, errors: string[]) {
  if (iso && Date.parse(iso) > now.getTime() + 60_000) errors.push("When it happened cannot be in the future.");
}

/** tenders (Phase 5) is present only when given; a missing key means none, as in the database. */
export type Links = { contacts: string[]; leads: string[]; opportunities: string[]; tenders?: string[] };
export function validateLinks(raw: Record<string, unknown>): Result<Links> {
  const e: string[] = [];
  const v: Links = {
    contacts: uuidList(raw.contacts, "contact", e),
    leads: uuidList(raw.leads, "lead", e),
    opportunities: uuidList(raw.opportunities, "opportunity", e),
  };
  const tenders = uuidList(raw.tenders, "tender", e);
  if (tenders.length) v.tenders = tenders;
  if (v.contacts.length + v.leads.length + v.opportunities.length + tenders.length > MAX_LINKS) {
    e.push(`Link at most ${MAX_LINKS} records to one activity.`);
  }
  return done(e, v);
}

/** "opportunity:<id>" / "sales_lead:<id>" or { opportunity_id } / { sales_lead_id }. */
export type NextActionFor = { opportunity_id: string } | { sales_lead_id: string };
export function parseNextActionFor(v: unknown, errors: string[]): NextActionFor | null {
  if (v === null || v === undefined || v === "" || v === false) return null;
  let kind: string | null = null;
  let id: unknown = null;
  if (typeof v === "string") [kind, id] = v.split(":");
  else if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (o.opportunity_id && o.sales_lead_id) {
      errors.push("Choose one lead or opportunity for the next action.");
      return null;
    }
    if (o.opportunity_id) [kind, id] = ["opportunity", o.opportunity_id];
    else if (o.sales_lead_id) [kind, id] = ["sales_lead", o.sales_lead_id];
  }
  if (!isUuid(id) || (kind !== "opportunity" && kind !== "sales_lead")) {
    errors.push("Choose the lead or opportunity whose next action this becomes.");
    return null;
  }
  return kind === "opportunity" ? { opportunity_id: id as string } : { sales_lead_id: id as string };
}
function checkNextActionLinked(n: NextActionFor | null, links: Links, errors: string[]) {
  if (!n) return;
  const ok = "opportunity_id" in n ? links.opportunities.includes(n.opportunity_id) : links.leads.includes(n.sales_lead_id);
  if (!ok) errors.push("The next action can only be set on a lead or opportunity linked to this follow-up.");
}

// ── Creating ───────────────────────────────────────────────────────────────────
export type ActivityCreate = {
  status: "planned" | "completed";
  kind: ActivityKind;
  subject: string;
  details: string | null;
  direction: Direction | null;
  priority: Priority;
  organization_id: string | null;
  business: string | null;
  owner_id: string | null;
  due_on: string | null;
  due_time: string | null;
  occurred_at: string | null;
  starts_at: string | null;
  ends_at: string | null;
  outcome: string | null;
  contacts: string[];
  leads: string[];
  opportunities: string[];
  tenders?: string[];
  next_action_for: NextActionFor | null;
};

/** A logged activity (status completed) or a planned follow-up (status planned). */
export function validateActivityCreate(raw: Record<string, unknown>, today: string, now: Date = new Date()): Result<ActivityCreate> {
  const e: string[] = [];
  const status = raw.status === "planned" ? "planned" : raw.status === "completed" ? "completed" : null;
  if (!status) e.push("Choose whether this is a follow-up to plan or something that happened.");
  const kind = isKind(raw.kind) ? raw.kind : null;
  if (!kind) e.push("Choose the kind of activity.");
  const subject = clean(raw.subject, 200);
  if (!subject || subject.length < 3) e.push("Describe the activity in a few words.");
  const direction = raw.direction === "" || raw.direction == null ? null : isDirection(raw.direction) ? raw.direction : null;
  if (raw.direction && !direction) e.push("Choose inbound or outbound.");
  if (direction && kind && !HAS_DIRECTION.has(kind)) e.push("Direction applies to calls and emails only.");
  const priority = raw.priority === "" || raw.priority == null ? "normal" : isPriority(raw.priority) ? raw.priority : null;
  if (!priority) e.push("Choose a priority.");
  const business = clean(raw.business, 40);
  if (business && !isBusinessCode(business)) e.push("Choose a Synergy business.");
  const links = validateLinks(raw);
  if (!links.ok) e.push(...links.errors);
  const linkValue: Links = links.ok ? links.value : { contacts: [], leads: [], opportunities: [] };
  const organization_id = uuidOrNull(raw.organization_id, "organisation", e);
  if (!organization_id && !linkValue.contacts.length && !linkValue.leads.length && !linkValue.opportunities.length
    && !linkValue.tenders?.length) {
    e.push("Choose the organisation, or the lead if it has no organisation yet.");
  }
  const v: ActivityCreate = {
    status: status ?? "planned",
    kind: kind ?? "other",
    subject: subject ?? "",
    details: clean(raw.details, 8000),
    direction,
    priority: priority ?? "normal",
    organization_id,
    business: business ?? null,
    owner_id: uuidOrNull(raw.owner_id, "owner", e),
    due_on: null, due_time: null, occurred_at: null, starts_at: null, ends_at: null, outcome: null,
    ...linkValue,
    next_action_for: parseNextActionFor(raw.next_action_for, e),
  };
  if (status === "planned") {
    if (kind && RECORD_ONLY.has(kind)) e.push("A note records something that happened; plan a task or call instead.");
    v.due_on = day(raw.due_on, "Due date", e);
    v.due_time = time(raw.due_time, "Due time", e);
    if (!e.some((x) => x.startsWith("Due"))) checkDue(v.due_on, v.due_time, today, now, e);
    if (v.next_action_for) checkNextActionLinked(v.next_action_for, linkValue, e);
  } else if (status === "completed") {
    v.occurred_at = moment(raw.occurred_at, "When it happened", e);
    checkOccurred(v.occurred_at, now, e);
    v.outcome = clean(raw.outcome, 4000);
    if (kind && OUTCOME_REQUIRED.has(kind) && (!v.outcome || v.outcome.length < 2)) {
      e.push("Record the outcome of the call or meeting.");
    }
    if (v.next_action_for) e.push("Only a planned follow-up can become the next action.");
  }
  if (kind === "meeting") {
    v.starts_at = moment(raw.starts_at, "Start", e);
    v.ends_at = moment(raw.ends_at, "End", e);
    if (v.starts_at && v.ends_at && Date.parse(v.ends_at) <= Date.parse(v.starts_at)) e.push("The meeting must end after it starts.");
  }
  return done(e, v);
}

/** The payload for save_activity(NULL, p): drop empty keys so database defaults apply. */
export function createPayload(v: ActivityCreate): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (x === null || x === undefined) continue;
    if (Array.isArray(x) && x.length === 0) continue;
    p[k] = x;
  }
  return p;
}

// ── Editing (details only; status, owner, due and links have their own actions) ──
export type ActivityEdit = Partial<{
  subject: string;
  details: string | null;
  direction: Direction | null;
  priority: Priority;
  business: string | null;
  organization_id: string;
  outcome: string | null;
  occurred_at: string;
  starts_at: string | null;
  ends_at: string | null;
}>;
export const EDIT_KEYS = ["subject", "details", "direction", "priority", "business", "organization_id", "outcome", "occurred_at", "starts_at", "ends_at"];

export function validateActivityEdit(
  raw: Record<string, unknown>,
  current: { kind: string; status: string },
  now: Date = new Date()
): Result<ActivityEdit> {
  const e: string[] = [];
  const v: ActivityEdit = {};
  for (const k of Object.keys(raw)) if (!EDIT_KEYS.includes(k)) e.push("Use complete, reschedule, hand over or links to change that.");
  if ("subject" in raw) {
    const s = clean(raw.subject, 200);
    if (!s || s.length < 3) e.push("Describe the activity in a few words.");
    else v.subject = s;
  }
  if ("details" in raw) v.details = clean(raw.details, 8000);
  if ("direction" in raw) {
    const d = raw.direction === "" || raw.direction == null ? null : isDirection(raw.direction) ? raw.direction : undefined;
    if (d === undefined) e.push("Choose inbound or outbound.");
    else if (d && !HAS_DIRECTION.has(current.kind as ActivityKind)) e.push("Direction applies to calls and emails only.");
    else v.direction = d;
  }
  if ("priority" in raw) {
    if (!isPriority(raw.priority)) e.push("Choose a priority.");
    else v.priority = raw.priority;
  }
  if ("business" in raw) {
    const b = clean(raw.business, 40);
    if (b && !isBusinessCode(b)) e.push("Choose a Synergy business.");
    else v.business = b;
  }
  if ("organization_id" in raw) {
    const o = uuidOrNull(raw.organization_id, "organisation", e);
    if (o) v.organization_id = o;
  }
  if ("outcome" in raw || "occurred_at" in raw) {
    if (current.status !== "completed") e.push("The outcome and when it happened belong to a completed activity.");
    if ("outcome" in raw) {
      v.outcome = clean(raw.outcome, 4000);
      if (OUTCOME_REQUIRED.has(current.kind as ActivityKind) && (!v.outcome || v.outcome.length < 2)) {
        e.push("Record the outcome of the call or meeting.");
      }
    }
    if ("occurred_at" in raw) {
      const m = moment(raw.occurred_at, "When it happened", e);
      if (m) {
        checkOccurred(m, now, e);
        v.occurred_at = m;
      }
    }
  }
  if ("starts_at" in raw) v.starts_at = moment(raw.starts_at, "Start", e);
  if ("ends_at" in raw) v.ends_at = moment(raw.ends_at, "End", e);
  if (v.starts_at && v.ends_at && Date.parse(v.ends_at) <= Date.parse(v.starts_at)) e.push("The meeting must end after it starts.");
  return done(e, v);
}

// ── Lifecycle ──────────────────────────────────────────────────────────────────
export type Reschedule = { due_on: string; due_time: string | null; note: string | null };
export function validateReschedule(raw: Record<string, unknown>, today: string, now: Date = new Date()): Result<Reschedule> {
  const e: string[] = [];
  const on = day(raw.due_on, "Due date", e);
  const t = time(raw.due_time, "Due time", e);
  if (!e.length) checkDue(on, t, today, now, e);
  return done(e, { due_on: on ?? "", due_time: t, note: clean(raw.note, 2000) });
}

export type NextFollowUp = { subject: string; kind: ActivityKind; due_on: string; due_time: string | null; priority: Priority; owner_id?: string };
export type Completion = {
  outcome: string | null;
  occurred_at: string | null;
  next: NextFollowUp | null;
  next_action_for: NextActionFor | null;
};
export function validateCompletion(
  raw: Record<string, unknown>,
  current: { kind: string },
  today: string,
  now: Date = new Date()
): Result<Completion> {
  const e: string[] = [];
  const outcome = clean(raw.outcome, 4000);
  if (OUTCOME_REQUIRED.has(current.kind as ActivityKind) && (!outcome || outcome.length < 2)) {
    e.push("Record the outcome of the call or meeting.");
  }
  const occurred_at = moment(raw.occurred_at, "When it happened", e);
  checkOccurred(occurred_at, now, e);
  let next: NextFollowUp | null = null;
  const n = raw.next as Record<string, unknown> | null | undefined;
  if (n && typeof n === "object" && (clean(n.subject, 200) || n.due_on)) {
    const subject = clean(n.subject, 200);
    if (!subject || subject.length < 3) e.push("Describe the next follow-up in a few words.");
    const kind = n.kind ? (isKind(n.kind) ? n.kind : null) : "task";
    if (!kind || RECORD_ONLY.has(kind)) e.push("Choose the kind of the next follow-up.");
    const on = day(n.due_on, "Next follow-up date", e);
    const t = time(n.due_time, "Next follow-up time", e);
    checkDue(on, t, today, now, e);
    const priority = n.priority ? (isPriority(n.priority) ? n.priority : null) : "normal";
    if (!priority) e.push("Choose a priority.");
    next = { subject: subject ?? "", kind: kind ?? "task", due_on: on ?? "", due_time: t, priority: priority ?? "normal" };
    const owner = uuidOrNull(n.owner_id, "owner", e);
    if (owner) next.owner_id = owner;
  }
  const next_action_for = parseNextActionFor(raw.next_action_for, e);
  if (next_action_for && !next) e.push("Plan the next follow-up to make it the next action.");
  return done(e, { outcome, occurred_at, next, next_action_for });
}

/** The payload for complete_activity(p_id, p). */
export function completionPayload(v: Completion): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  if (v.outcome) p.outcome = v.outcome;
  if (v.occurred_at) p.occurred_at = v.occurred_at;
  if (v.next) {
    const next: Record<string, unknown> = { ...v.next };
    if (!next.due_time) delete next.due_time;
    if (v.next_action_for) next.next_action_for = v.next_action_for;
    p.next = next;
  }
  return p;
}

export function validateReason(v: unknown, min: number, label: string): Result<string> {
  const r = clean(v, 2000);
  if (!r || r.length < min) return { ok: false, errors: [`${label} (at least ${min} characters).`] };
  return { ok: true, value: r };
}

export type Reopen = { due_on: string; due_time: string | null; reason: string };
export function validateReopen(raw: Record<string, unknown>, today: string, now: Date = new Date()): Result<Reopen> {
  const e: string[] = [];
  const reason = validateReason(raw.reason, 10, "Explain why it is being reopened");
  if (!reason.ok) e.push(...reason.errors);
  const on = day(raw.due_on, "Due date", e);
  const t = time(raw.due_time, "Due time", e);
  if (!e.some((x) => x.startsWith("Due"))) checkDue(on, t, today, now, e);
  return done(e, { due_on: on ?? "", due_time: t, reason: reason.ok ? reason.value : "" });
}

export type Preferences = Partial<Record<"notify_assigned" | "notify_rescheduled" | "notify_completed" | "notify_cancelled" | "notify_reopened", boolean>>;
export function validatePreferences(raw: Record<string, unknown>): Result<Preferences> {
  const e: string[] = [];
  const v: Preferences = {};
  for (const k of ["notify_assigned", "notify_rescheduled", "notify_completed", "notify_cancelled", "notify_reopened"] as const) {
    if (!(k in raw)) continue;
    const x = raw[k];
    if (typeof x === "boolean") v[k] = x;
    else if (x === "on" || x === "true") v[k] = true;
    else if (x === "off" || x === "false" || x === null) v[k] = false;
    else e.push("Notification settings must be on or off.");
  }
  return done(e, v);
}
