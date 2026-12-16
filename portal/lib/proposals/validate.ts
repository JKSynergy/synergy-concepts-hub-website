// Input checks for proposals (Client Acquisition, Phase 6), run by the server actions before
// the database functions in migrations 068-070, which repeat every rule that matters. Pure
// and unit-tested. Nothing here decides totals: the database calculates and freezes them.
import { clean, isUuid } from "../organisations/validate.ts";
import { isBusinessCode } from "../business-units.ts";
import { day, moment, type Result } from "../tenders/validate.ts";
import {
  BILLING_CYCLES, CURRENCIES, DECLINE_REASONS, DOC_TYPES, MAX_LINES, SENT_CHANNELS, WITHDRAW_REASONS,
} from "./vocab.ts";

export type { Result };
const done = <T>(errors: string[], value: T): Result<T> => (errors.length ? { ok: false, errors } : { ok: true, value });
const has = (list: readonly { value: string }[], v: unknown): v is string => typeof v === "string" && list.some((o) => o.value === v);
const present = (raw: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(raw, k);
const empty = (v: unknown) => v === null || v === undefined || v === "";
const bool = (v: unknown) => v === true || v === "true" || v === "on" || v === "1";

function uuidOrNull(v: unknown, label: string, e: string[]): string | null {
  if (empty(v)) return null;
  if (!isUuid(v)) {
    e.push(`Choose a valid ${label}.`);
    return null;
  }
  return v as string;
}
function number(v: unknown, label: string, e: string[], opts: { min?: number; max?: number; allowNegative?: boolean } = {}): number | null {
  if (empty(v)) return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s]/g, ""));
  const min = opts.min ?? (opts.allowNegative ? -99_999_999_999_999 : 0);
  const max = opts.max ?? 99_999_999_999_999;
  if (!Number.isFinite(n) || n < min || n > max) {
    e.push(`${label} must be a number${opts.allowNegative ? "" : " of 0 or more"}.`);
    return null;
  }
  return Math.round(n * 100) / 100;
}

export type ProposalCreate = {
  opportunity_id: string | null; tender_id: string | null; doc_type: string; title: string | null; business: string | null;
  currency: string | null; contact_id: string | null; valid_until: string | null; summary: string | null; package_id: string | null;
};
export function validateProposalCreate(raw: Record<string, unknown>): Result<ProposalCreate> {
  const e: string[] = [];
  const opportunity_id = uuidOrNull(raw.opportunity_id, "opportunity", e);
  const tender_id = uuidOrNull(raw.tender_id, "tender", e);
  if (!opportunity_id && !tender_id && !e.length) e.push("Choose the opportunity or tender this proposal is for.");
  const doc_type = empty(raw.doc_type) ? "quotation" : String(raw.doc_type);
  if (!has(DOC_TYPES, doc_type)) e.push("Choose quotation or proposal.");
  const title = clean(raw.title, 200);
  if (title !== null && title.length < 3) e.push("Give the proposal a title of at least 3 characters.");
  const business = empty(raw.business) ? null : String(raw.business);
  if (business && !isBusinessCode(business)) e.push("Choose a business.");
  const currency = empty(raw.currency) ? null : String(raw.currency);
  if (currency && !(CURRENCIES as readonly string[]).includes(currency)) e.push("Choose UGX or USD.");
  return done(e, {
    opportunity_id, tender_id, doc_type, title, business, currency,
    contact_id: uuidOrNull(raw.contact_id, "contact", e), valid_until: day(raw.valid_until, "Valid until", e),
    summary: clean(raw.summary, 8000), package_id: uuidOrNull(raw.package_id, "package", e),
  });
}

const TEXT_FIELDS: [string, number][] = [
  ["summary", 8000], ["scope_included", 8000], ["scope_excluded", 8000], ["deliverables", 8000],
  ["timeline", 4000], ["assumptions", 4000], ["payment_terms", 4000],
];
export const EDITABLE_KEYS = ["title", "doc_type", "currency", "contact_id", "valid_until", "tax_label", "tax_rate",
  ...TEXT_FIELDS.map(([k]) => k)];

/** Only the keys present are sent, so a partial form never clears other fields. */
export function validateProposalEdit(raw: Record<string, unknown>): Result<Record<string, unknown>> {
  const e: string[] = [];
  const p: Record<string, unknown> = {};
  if (present(raw, "title")) {
    const t = clean(raw.title, 200);
    if (!t || t.length < 3) e.push("Give the proposal a title of at least 3 characters.");
    p.title = t;
  }
  if (present(raw, "doc_type")) {
    if (!has(DOC_TYPES, raw.doc_type)) e.push("Choose quotation or proposal.");
    p.doc_type = raw.doc_type;
  }
  if (present(raw, "currency")) {
    if (!(CURRENCIES as readonly string[]).includes(String(raw.currency))) e.push("Choose UGX or USD.");
    p.currency = raw.currency;
  }
  if (present(raw, "contact_id")) p.contact_id = uuidOrNull(raw.contact_id, "contact", e);
  if (present(raw, "valid_until")) p.valid_until = day(raw.valid_until, "Valid until", e);
  for (const [k, max] of TEXT_FIELDS) if (present(raw, k)) p[k] = clean(raw[k], max);
  if (present(raw, "tax_rate") || present(raw, "tax_label")) {
    const rate = present(raw, "tax_rate") ? (number(raw.tax_rate, "Tax rate", e, { max: 100 }) ?? 0) : undefined;
    const label = present(raw, "tax_label") ? clean(raw.tax_label, 40) : undefined;
    if (rate !== undefined) p.tax_rate = rate;
    if (label !== undefined) {
      if (label !== null && label.length < 2) e.push("The tax label needs at least 2 characters.");
      p.tax_label = label;
    }
    if (rate !== undefined && rate > 0 && present(raw, "tax_label") && !label) e.push("Name the tax (for example VAT 18%).");
  }
  if (!Object.keys(p).length && !e.length) e.push("Nothing to save.");
  return done(e, p);
}

export type LineItem = { section: string | null; description: string; detail: string | null; quantity: number; unit: string | null; unit_price: number; kind: "charge" | "discount" };
export function validateLines(raw: unknown): Result<LineItem[]> {
  const e: string[] = [];
  const list = Array.isArray(raw) ? raw : null;
  if (!list) return { ok: false, errors: ["Lines must be a list."] };
  if (list.length > MAX_LINES) return { ok: false, errors: [`A proposal can have at most ${MAX_LINES} lines.`] };
  const out: LineItem[] = [];
  list.forEach((r0, i) => {
    const r = (r0 ?? {}) as Record<string, unknown>;
    const n = i + 1;
    const description = clean(r.description, 200);
    if (!description || description.length < 2) e.push(`Line ${n}: add a description.`);
    const quantity = empty(r.quantity) ? 1 : number(r.quantity, `Line ${n}: quantity`, e);
    if (quantity !== null && quantity <= 0) e.push(`Line ${n}: the quantity must be more than 0.`);
    const price = empty(r.unit_price) ? 0 : number(r.unit_price, `Line ${n}: price`, e, { allowNegative: true });
    const kind = r.kind === "discount" || (r.kind !== "charge" && (price ?? 0) < 0) ? "discount" : "charge";
    if (kind === "discount" && (price ?? 0) >= 0) e.push(`Line ${n}: a discount is entered as a negative amount.`);
    if (kind === "charge" && (price ?? 0) < 0) e.push(`Line ${n}: a charge cannot be negative; mark it as a discount.`);
    const unit = clean(r.unit, 24);
    out.push({ section: clean(r.section, 120), description: description ?? "", detail: clean(r.detail, 400),
      quantity: quantity ?? 1, unit, unit_price: price ?? 0, kind });
  });
  return done(e, out);
}

export function validateSent(raw: Record<string, unknown>, now: Date = new Date()): Result<{ channel: string; sent_to: string | null; sent_at: string | null; note: string | null }> {
  const e: string[] = [];
  if (!has(SENT_CHANNELS, raw.channel)) e.push("Say how the proposal was sent.");
  const sent_at = moment(raw.sent_at, "Sent at", e);
  if (sent_at && Date.parse(sent_at) > now.getTime() + 60_000) e.push("The sending time cannot be in the future.");
  return done(e, { channel: String(raw.channel), sent_to: clean(raw.sent_to, 300), sent_at, note: clean(raw.note, 2000) });
}

export function validateResponse(raw: Record<string, unknown>, now: Date = new Date()): Result<Record<string, unknown>> {
  const e: string[] = [];
  const outcome = raw.outcome;
  const at = moment(raw.at, "Response time", e);
  if (at && Date.parse(at) > now.getTime() + 60_000) e.push("The response time cannot be in the future.");
  const note = clean(raw.note, 2000);
  if (outcome === "accepted") {
    const name = clean(raw.accepted_by_name, 120);
    if (!name || name.length < 2) e.push("Record who accepted the proposal.");
    return done(e, { outcome, accepted_by_name: name, accepted_by_title: clean(raw.accepted_by_title, 120), at, note });
  }
  if (outcome === "declined") {
    if (!has(DECLINE_REASONS, raw.reason)) e.push("Choose why the proposal was declined.");
    if (raw.reason === "other" && (!note || note.length < 5)) e.push("Explain the reason (at least 5 characters).");
    return done(e, { outcome, reason: raw.reason, at, note });
  }
  return { ok: false, errors: ["Choose accepted or declined."] };
}

export function validateWithdraw(reason: unknown, note: unknown): Result<{ reason: string; note: string | null }> {
  const e: string[] = [];
  if (!has(WITHDRAW_REASONS, reason)) e.push("Choose why the proposal is withdrawn.");
  const n = clean(note, 2000);
  if (reason === "other" && (!n || n.length < 5)) e.push("Explain the reason (at least 5 characters).");
  return done(e, { reason: String(reason), note: n });
}

export function validateNote(v: unknown, min: number, label: string): Result<string> {
  const s = clean(v, 2000);
  if (!s || s.length < min) return { ok: false, errors: [`${label} (at least ${min} characters).`] };
  return { ok: true, value: s };
}

export type Handover = { link_organization: boolean; project?: Record<string, unknown>; agreement?: Record<string, unknown>; invoice?: Record<string, unknown> };
/** projectExists: a project was already created from this proposal (an invoice may follow later). */
export function validateHandover(raw: Record<string, unknown>, projectExists = false): Result<Handover> {
  const e: string[] = [];
  const out: Handover = { link_organization: bool(raw.link_organization) };
  const want = (k: string) => bool(raw[`create_${k}`]);
  if (want("project")) {
    const start = day(raw.project_start_date, "Project start date", e);
    const target = day(raw.project_target_date, "Project target date", e);
    if (start && target && target < start) e.push("The target date must be on or after the start date.");
    out.project = { title: clean(raw.project_title, 200), start_date: start, target_date: target };
  }
  if (want("agreement")) {
    const start = day(raw.agreement_start_date, "Agreement start date", e);
    if (!start) e.push("Choose the agreement's start date.");
    if (!has(BILLING_CYCLES, raw.billing_cycle)) e.push("Choose a billing cycle.");
    out.agreement = { name: clean(raw.agreement_name, 200), start_date: start, billing_cycle: raw.billing_cycle };
  }
  if (want("invoice")) {
    if (!want("project") && !projectExists) e.push("A draft invoice needs a project from this proposal: create the project too.");
    out.invoice = { due_date: day(raw.invoice_due_date, "Invoice due date", e) };
  }
  if (!out.project && !out.agreement && !out.invoice) e.push("Choose at least one record to create.");
  return done(e, out);
}

export { bool as parseBool };
