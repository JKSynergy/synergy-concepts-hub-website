// Input checks for tenders (Client Acquisition, Phase 5), run by the server actions before
// the database functions in migration 065, which repeat every rule that matters. Pure and
// unit-tested. Local times are Kampala times and are sent to the database with "+03:00".
import { isBusinessCode } from "../business-units.ts";
import { clean, isUuid } from "../organisations/validate.ts";
import { kampalaLocalToIso } from "../activities/dates.ts";
import {
  CRITERIA, CURRENCIES, LIBRARY_TYPES, MAX_TEAM, RECOMMENDATIONS, REQUIREMENT_CATEGORIES, REQUIREMENT_STATUSES,
  SOURCES, SUBMISSION_METHODS, TEAM_ROLES, TENDER_TYPES, VALUE_BASES, WIN_FACTORS, DOCUMENT_CATEGORIES,
  ratingsFor, reasonsFor,
} from "./vocab.ts";

export type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] };
const done = <T>(errors: string[], value: T): Result<T> => (errors.length ? { ok: false, errors } : { ok: true, value });
const has = (list: readonly { value: string }[], v: unknown): v is string => typeof v === "string" && list.some((o) => o.value === v);
const present = (raw: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(raw, k);
const empty = (v: unknown) => v === null || v === undefined || v === "";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_ZONE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export function day(v: unknown, label: string, e: string[]): string | null {
  if (empty(v)) return null;
  const s = String(v).trim().slice(0, 10);
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) {
    e.push(`${label} must be a date.`);
    return null;
  }
  return s;
}
/** A datetime-local value (Kampala) or an ISO moment with its zone → ISO with a zone. */
export function moment(v: unknown, label: string, e: string[]): string | null {
  if (empty(v)) return null;
  const s = String(v).trim();
  if (ISO_ZONE_RE.test(s) && !Number.isNaN(Date.parse(s))) return s;
  const iso = kampalaLocalToIso(s);
  if (!iso) e.push(`${label} must be a date and time.`);
  return iso;
}
export function amount(v: unknown, label: string, e: string[]): number | null {
  if (empty(v)) return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 99_999_999_999_999) {
    e.push(`${label} must be a positive amount.`);
    return null;
  }
  return Math.round(n * 100) / 100;
}
function currency(v: unknown, label: string, e: string[]): string | null {
  if (empty(v)) return null;
  if (!(CURRENCIES as readonly string[]).includes(String(v))) {
    e.push(`Choose UGX or USD for the ${label}.`);
    return null;
  }
  return String(v);
}
function uuidOrNull(v: unknown, label: string, e: string[]): string | null {
  if (empty(v)) return null;
  if (!isUuid(v)) {
    e.push(`Choose a valid ${label}.`);
    return null;
  }
  return v as string;
}
function httpsUrl(v: unknown, label: string, e: string[]): string | null {
  const s = clean(v, 500);
  if (!s) return null;
  if (!/^https:\/\/\S+$/.test(s)) {
    e.push(`${label} must be a secure link starting with https://`);
    return null;
  }
  return s;
}
function bool(v: unknown): boolean {
  return v === true || v === "true" || v === "on" || v === "1";
}

export type BusinessPick = { business: string; is_lead: boolean; services: string | null };
export function validateBusinesses(v: unknown, e: string[]): BusinessPick[] {
  const list = Array.isArray(v) ? v : [];
  const out: BusinessPick[] = [];
  for (const raw of list) {
    const b = (raw ?? {}) as Record<string, unknown>;
    if (!isBusinessCode(b.business)) {
      e.push("Choose a Synergy business.");
      return [];
    }
    if (out.some((x) => x.business === b.business)) continue;
    out.push({ business: b.business as string, is_lead: bool(b.is_lead), services: clean(b.services, 300) });
  }
  if (out.length < 1 || out.length > 4) e.push("Choose one to four businesses.");
  else if (out.filter((x) => x.is_lead).length !== 1) e.push("Choose exactly one lead business.");
  return out;
}

// ── Tender details ───────────────────────────────────────────────────────────────────────────
type Field = { key: string; parse: (v: unknown, e: string[]) => unknown };
const FIELDS: Field[] = [
  { key: "tender_type", parse: (v, e) => (has(TENDER_TYPES, v) ? v : (e.push("Choose the type of tender."), null)) },
  { key: "title", parse: (v, e) => { const s = clean(v, 200); if (!s || s.length < 3) e.push("Give the tender a title (at least 3 characters)."); return s; } },
  { key: "issuer_reference", parse: (v) => clean(v, 120) },
  { key: "contact_id", parse: (v, e) => uuidOrNull(v, "contact", e) },
  { key: "description", parse: (v) => clean(v, 8000) },
  { key: "source", parse: (v, e) => (has(SOURCES, v) ? v : (e.push("Choose where the tender came from."), null)) },
  { key: "source_detail", parse: (v) => clean(v, 300) },
  { key: "source_url", parse: (v, e) => httpsUrl(v, "The notice link", e) },
  { key: "origin_lead_id", parse: (v, e) => uuidOrNull(v, "lead", e) },
  { key: "related_opportunity_id", parse: (v, e) => uuidOrNull(v, "opportunity", e) },
  { key: "district", parse: (v) => clean(v, 80) },
  { key: "location", parse: (v) => clean(v, 300) },
  { key: "published_on", parse: (v, e) => day(v, "Published date", e) },
  { key: "clarification_deadline_at", parse: (v, e) => moment(v, "Clarification deadline", e) },
  { key: "site_visit_at", parse: (v, e) => moment(v, "Site visit", e) },
  { key: "site_visit_mandatory", parse: (v) => bool(v) },
  { key: "internal_review_due_on", parse: (v, e) => day(v, "Internal review date", e) },
  { key: "submission_deadline_at", parse: (v, e) => moment(v, "Submission deadline", e) },
  { key: "submission_method", parse: (v, e) => (empty(v) ? null : has(SUBMISSION_METHODS, v) ? v : (e.push("Choose how bids are submitted."), null)) },
  { key: "submission_address", parse: (v) => clean(v, 500) },
  { key: "opening_at", parse: (v, e) => moment(v, "Bid opening", e) },
  { key: "bid_validity_days", parse: (v, e) => {
    if (empty(v)) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 365) { e.push("Bid validity must be 1 to 365 days."); return null; }
    return n;
  } },
  { key: "expected_decision_on", parse: (v, e) => day(v, "Expected decision date", e) },
  { key: "estimated_value", parse: (v, e) => amount(v, "Estimated value", e) },
  { key: "estimated_currency", parse: (v, e) => currency(v, "estimated value", e) },
  { key: "value_basis", parse: (v, e) => (empty(v) ? null : has(VALUE_BASES, v) ? v : (e.push("Choose what the estimate is based on."), null)) },
  { key: "bid_value", parse: (v, e) => amount(v, "Bid value", e) },
  { key: "bid_currency", parse: (v, e) => currency(v, "bid value", e) },
  { key: "expected_cost", parse: (v, e) => amount(v, "Expected cost", e) },
  { key: "cost_currency", parse: (v, e) => currency(v, "expected cost", e) },
];
export const EDITABLE_KEYS = FIELDS.map((f) => f.key);

/** Each amount comes with its own currency; the cost is in the bid currency. */
function checkPairs(v: Record<string, unknown>, e: string[]) {
  const pairs: [string, string, string][] = [
    ["estimated_value", "estimated_currency", "estimated value"],
    ["bid_value", "bid_currency", "bid value"],
    ["expected_cost", "cost_currency", "expected cost"],
  ];
  for (const [a, c, label] of pairs) {
    if (!(a in v) && !(c in v)) continue;
    if ((v[a] === null) !== (v[c] === null)) e.push(`Enter the ${label} with its currency, or neither.`);
  }
  if (v.expected_cost != null && v.bid_currency != null && v.cost_currency != null && v.cost_currency !== v.bid_currency) {
    e.push("Enter the expected cost in the bid currency.");
  }
  if (v.estimated_value === null && "estimated_value" in v && v.value_basis && v.value_basis !== "unknown") {
    e.push("Without an estimated value the basis is 'Not known'.");
  }
}

export type TenderCreate = Record<string, unknown> & {
  organization_id: string; title: string; tender_type: string; source: string; businesses: BusinessPick[];
};

/** Quick capture (§4.1.2): type, title, issuer, source and the lead business; the rest optional. */
export function validateTenderCreate(raw: Record<string, unknown>): Result<TenderCreate> {
  const e: string[] = [];
  const v: Record<string, unknown> = {};
  for (const f of FIELDS) {
    if (["tender_type", "title", "source"].includes(f.key) || !empty(raw[f.key])) v[f.key] = f.parse(raw[f.key], e);
  }
  v.organization_id = uuidOrNull(raw.organization_id, "issuing organisation", e);
  if (!v.organization_id && !e.some((x) => x.includes("issuing organisation"))) e.push("Choose the issuing organisation.");
  v.owner_id = uuidOrNull(raw.owner_id, "owner", e);
  if (!v.owner_id) delete v.owner_id;
  const businesses = Array.isArray(raw.businesses) && raw.businesses.length
    ? raw.businesses
    : isBusinessCode(raw.lead_business) ? [{ business: raw.lead_business, is_lead: true }] : [];
  if (!businesses.length) e.push("Choose the lead business.");
  v.businesses = businesses.length ? validateBusinesses(businesses, e) : [];
  if (v.estimated_value != null && !v.value_basis) v.value_basis = "our_estimate";
  checkPairs(v, e);
  return done(e, v as TenderCreate);
}

/** Edit: only the keys present change; an empty value clears an optional field. */
export function validateTenderEdit(raw: Record<string, unknown>): Result<Record<string, unknown>> {
  const e: string[] = [];
  const v: Record<string, unknown> = {};
  for (const f of FIELDS) if (present(raw, f.key)) v[f.key] = f.parse(raw[f.key], e);
  for (const k of Object.keys(raw)) if (!EDITABLE_KEYS.includes(k)) e.push("Some of these details cannot be changed here.");
  if ("estimated_value" in v && v.estimated_value === null && !("value_basis" in v)) v.value_basis = "unknown";
  if ("estimated_value" in v && v.estimated_value !== null && !v.value_basis) v.value_basis = "our_estimate";
  checkPairs(v, e);
  return done([...new Set(e)], v);
}

// ── Assessment ─────────────────────────────────────────────────────────────────────────────────
export type RatingInput = Record<string, { rating: string; note: string | null }>;
export function validateRatings(raw: Record<string, unknown>): Result<RatingInput> {
  const e: string[] = [];
  const v: RatingInput = {};
  for (const [k, r] of Object.entries(raw ?? {})) {
    if (!(CRITERIA as readonly string[]).includes(k)) { e.push("Unknown criterion."); continue; }
    const o = (r ?? {}) as Record<string, unknown>;
    const rating = String(o.rating ?? "");
    if (!ratingsFor(k).includes(rating)) { e.push("Choose a rating for each criterion."); continue; }
    v[k] = { rating, note: clean(o.note, 1000) };
  }
  if (!Object.keys(v).length && !e.length) e.push("Rate at least one criterion.");
  return done([...new Set(e)], v);
}

export function validateRecommendation(rec: unknown, note: unknown, band: string | null): Result<{ recommendation: string; note: string }> {
  const e: string[] = [];
  if (!has(RECOMMENDATIONS, rec)) e.push("Choose a recommendation.");
  const n = clean(note, 2000) ?? "";
  if (n.length < 5) e.push("Explain the recommendation (at least 5 characters).");
  if (rec === "bid" && band === "blocked" && n.length < 20) {
    e.push("A knockout criterion fails: explain why we should still bid (at least 20 characters).");
  }
  return done(e, { recommendation: String(rec), note: n });
}

export function validateDecision(decision: unknown, reason: unknown, note: unknown): Result<{ decision: string; reason: string | null; note: string }> {
  const e: string[] = [];
  if (decision !== "bid" && decision !== "no_bid") e.push("Choose bid or no bid.");
  const r = empty(reason) ? null : String(reason);
  if (decision === "no_bid" && !has(reasonsFor("no_bid"), r)) e.push("Choose the main reason for not bidding.");
  const n = clean(note, 2000) ?? "";
  if (n.length < 5) e.push("Add a note on the decision (at least 5 characters).");
  if (decision === "no_bid" && r === "other" && n.length < 10) e.push("Explain the reason (at least 10 characters).");
  return done(e, { decision: String(decision), reason: decision === "no_bid" ? r : null, note: n });
}

/** A generic move: notes and reasons as the database will require. */
export function validateMove(from: string, to: string, raw: Record<string, unknown>): Result<{ note: string | null; reason: string | null }> {
  const e: string[] = [];
  const note = clean(raw.note, 2000);
  const reason = empty(raw.reason) ? null : String(raw.reason);
  const needsReason = to === "dismissed" || to === "withdrawn";
  if (needsReason && !has(reasonsFor(to), reason)) e.push("Choose the main reason.");
  const back = ["decision_pending>assessing", "internal_review>preparing", "approved>preparing"].includes(`${from}>${to}`);
  if ((back || ["dismissed", "withdrawn", "cancelled_by_issuer", "lapsed"].includes(to)) && (note ?? "").length < 5) {
    e.push("Add a note (at least 5 characters).");
  }
  if (reason === "other" && (note ?? "").length < 10) e.push("Explain the reason (at least 10 characters).");
  return done(e, { note, reason: needsReason ? reason : null });
}

export function validateSubmission(raw: Record<string, unknown>, now: Date = new Date()): Result<Record<string, unknown>> {
  const e: string[] = [];
  const v: Record<string, unknown> = {};
  v.submitted_at = moment(raw.submitted_at, "Submission time", e);
  if (v.submitted_at && Date.parse(v.submitted_at as string) > now.getTime() + 60_000) e.push("The submission time cannot be in the future.");
  if (!v.submitted_at) delete v.submitted_at;
  if (!has(SUBMISSION_METHODS, raw.submission_method)) e.push("Choose how it was submitted.");
  else v.submission_method = raw.submission_method;
  v.submission_confirmation = clean(raw.submission_confirmation, 500);
  v.submission_address = clean(raw.submission_address, 500);
  v.note = clean(raw.note, 2000);
  for (const k of Object.keys(v)) if (v[k] === null) delete v[k];
  return done(e, v);
}

export function validateOutcome(raw: Record<string, unknown>, today: string): Result<Record<string, unknown>> {
  const e: string[] = [];
  const outcome = raw.outcome;
  if (outcome !== "awarded" && outcome !== "not_awarded") e.push("Choose awarded or not awarded.");
  const v: Record<string, unknown> = { outcome };
  v.outcome_on = day(raw.outcome_on, "Outcome date", e);
  if (!v.outcome_on) e.push("Enter the date of the outcome.");
  else if ((v.outcome_on as string) > today) e.push("The outcome date cannot be in the future.");
  v.note = clean(raw.note, 2000);
  if (outcome === "awarded") {
    const factors = (Array.isArray(raw.win_factors) ? raw.win_factors : empty(raw.win_factors) ? [] : [raw.win_factors]).map(String);
    if (!factors.length || factors.some((f) => !has(WIN_FACTORS, f))) e.push("Choose at least one reason we won.");
    v.win_factors = [...new Set(factors)];
    v.awarded_value = amount(raw.awarded_value, "Awarded value", e);
    v.awarded_currency = currency(raw.awarded_currency, "awarded value", e);
    if ((v.awarded_value === null) !== (v.awarded_currency === null)) e.push("Enter the awarded value with its currency.");
    v.registration_valid_until = day(raw.registration_valid_until, "Registration valid until", e);
  } else if (outcome === "not_awarded") {
    const r = empty(raw.reason) ? null : String(raw.reason);
    if (!has(reasonsFor("not_awarded"), r)) e.push("Choose the main reason.");
    v.reason = r;
    if (r === "other" && (v.note as string | null ?? "").length < 10) e.push("Explain the reason (at least 10 characters).");
  }
  for (const k of Object.keys(v)) if (v[k] === null) delete v[k];
  return done(e, v);
}

export function validateReason(v: unknown, min: number, label: string): Result<string> {
  const s = clean(v, 2000) ?? "";
  return s.length >= min ? { ok: true, value: s } : { ok: false, errors: [`${label} (at least ${min} characters).`] };
}

export type TeamMember = { profile_id: string; team_role: string; note: string | null };
export function validateTeam(raw: unknown): Result<TeamMember[]> {
  const e: string[] = [];
  const list = Array.isArray(raw) ? raw : [];
  const out: TeamMember[] = [];
  for (const m of list) {
    const o = (m ?? {}) as Record<string, unknown>;
    if (!isUuid(o.profile_id)) { e.push("Choose a team member."); continue; }
    if (!has(TEAM_ROLES, o.team_role)) { e.push("Choose each person's role."); continue; }
    if (out.some((x) => x.profile_id === o.profile_id)) continue;
    out.push({ profile_id: o.profile_id as string, team_role: o.team_role as string, note: clean(o.note, 300) });
  }
  if (out.length > MAX_TEAM) e.push(`A tender team has at most ${MAX_TEAM} people.`);
  return done([...new Set(e)], out);
}

// ── Requirements ───────────────────────────────────────────────────────────────────────────────
export function validateRequirement(raw: Record<string, unknown>, creating: boolean): Result<Record<string, unknown>> {
  const e: string[] = [];
  const v: Record<string, unknown> = {};
  if (creating || present(raw, "category")) {
    if (has(REQUIREMENT_CATEGORIES, raw.category)) v.category = raw.category;
    else e.push("Choose the kind of requirement.");
  }
  if (creating || present(raw, "description")) {
    const d = clean(raw.description, 500);
    if (!d || d.length < 3) e.push("Describe the requirement.");
    v.description = d;
  }
  if (present(raw, "mandatory")) v.mandatory = bool(raw.mandatory);
  if (present(raw, "status")) {
    if (has(REQUIREMENT_STATUSES, raw.status)) v.status = raw.status;
    else e.push("Choose a status.");
  }
  if (present(raw, "status_note")) v.status_note = clean(raw.status_note, 1000);
  if ((v.status === "waived" || v.status === "not_applicable") && ((v.status_note as string | null) ?? "").length < 10) {
    e.push("Explain why (at least 10 characters).");
  }
  if (present(raw, "assignee_id")) v.assignee_id = uuidOrNull(raw.assignee_id, "person", e);
  if (present(raw, "due_on")) v.due_on = day(raw.due_on, "Due date", e);
  if (present(raw, "removed") && bool(raw.removed)) v.removed = true;
  return done(e, v);
}

// ── Documents ─────────────────────────────────────────────────────────────────────────────────
export type UploadMeta = { category: string; title: string; requirement_id: string | null; version_of: string | null; is_submitted_copy: boolean };
export function validateDocumentMeta(raw: Record<string, unknown>): Result<UploadMeta> {
  const e: string[] = [];
  if (!has(DOCUMENT_CATEGORIES, raw.category)) e.push("Choose the kind of document.");
  const title = clean(raw.title, 200);
  if (!title || title.length < 3) e.push("Give the document a title.");
  return done(e, {
    category: String(raw.category), title: title ?? "",
    requirement_id: uuidOrNull(raw.requirement_id, "requirement", e),
    version_of: uuidOrNull(raw.version_of, "earlier version", e),
    is_submitted_copy: bool(raw.is_submitted_copy),
  });
}

export type LibraryMeta = { business: string | null; doc_type: string; title: string; issued_on: string | null; expires_on: string | null; version_of: string | null };
export function validateLibraryMeta(raw: Record<string, unknown>, creating: boolean): Result<LibraryMeta> {
  const e: string[] = [];
  const business = empty(raw.business) || raw.business === "group" ? null : String(raw.business);
  if (business && !isBusinessCode(business)) e.push("Choose a Synergy business or the group.");
  const version_of = uuidOrNull(raw.version_of, "earlier version", e);
  if (creating && !version_of && !has(LIBRARY_TYPES, raw.doc_type)) e.push("Choose the type of document.");
  const title = clean(raw.title, 200);
  if (!title || title.length < 3) e.push("Give the document a title.");
  const issued_on = day(raw.issued_on, "Issue date", e);
  const expires_on = day(raw.expires_on, "Expiry date", e);
  if (issued_on && expires_on && expires_on <= issued_on) e.push("The expiry date must be after the issue date.");
  return done(e, { business, doc_type: String(raw.doc_type ?? ""), title: title ?? "", issued_on, expires_on, version_of });
}

export { bool as parseBool };
