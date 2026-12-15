"use server";

// Tenders and RFQs (Client Acquisition, Phase 5). Every write goes through a SECURITY
// DEFINER function from migration 065, which checks the caller's role and editing rights
// again, enforces the status matrix and entry rules, and writes history and the audit log.
// These actions check first so people get a clear message, and validate input before it
// reaches SQL. Nothing here creates or changes a lead, opportunity, client, project,
// invoice, agreement, portal account or organisation relationship, and nothing sends email.
//
// Files: the browser uploads straight to a signed upload URL for one path in the private
// bucket; the server then reads the object, checks its first bytes, rejects macro Office
// files, computes SHA-256 and registers it. If anything fails the object is removed.
// Downloads are recorded, then served by a 60-second signed URL as an attachment.
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { canAdministerBusinessDevelopment, canUseBusinessDevelopment } from "@/lib/security/roles";
import { isUuid } from "@/lib/organisations/validate";
import { todayInKampala } from "@/lib/tenders/dates";
import { extensionMatches, inspectFile, isAllowedMime, safeFileName } from "@/lib/tenders/files";
import { BUCKET, MAX_FILE_BYTES } from "@/lib/tenders/vocab";
import {
  validateDecision, validateDocumentMeta, validateLibraryMeta, validateMove, validateOutcome, validateRatings,
  validateReason, validateRecommendation, validateRequirement, validateSubmission, validateTeam, validateTenderCreate,
  validateTenderEdit, validateBusinesses, day,
} from "@/lib/tenders/validate";

export type TenderActionResult = {
  error?: string;
  success?: boolean;
  id?: string | null;
  /** Possible duplicates found before creating (confirm to save anyway). */
  duplicates?: { id: string; reference: string; title: string; status: string; reasons: string[] }[];
  /** For uploads: where the browser sends the file. */
  upload?: { path: string; token: string; documentId: string };
  url?: string;
  band?: string;
  status?: string;
  count?: number;
};

type DbError = { code?: string; message?: string; details?: string | null } | null;

const CONSTRAINT_MESSAGES: Record<string, string> = {
  tenders_value_pairs: "Enter each amount with its currency, or neither.",
  tenders_cost_currency: "Enter the expected cost in the bid currency.",
  tenders_value_basis: "Without an estimated value the basis is 'Not known'.",
  tenders_deadline_order: "Check the dates: internal review and clarifications come before the submission deadline.",
  tenders_site_visit_flag: "Enter the site visit time to mark it mandatory.",
  tenders_stage_deadline: "Enter the submission deadline first.",
  tenders_stage_owner: "Choose an owner first.",
  tenders_archive_reason: "Give a reason of at least 10 characters.",
  tender_documents_one_source: "Choose one file, link or library document.",
  company_documents_dates: "The expiry date must be after the issue date.",
  tender_requirements_status_note: "Explain why (at least 10 characters).",
  tenders_closing_note: "Add a note (at least 5 characters).",
  tenders_late_submission_note: "Explain the late submission (at least 10 characters).",
  tenders_other_reason_note: "Explain the reason (at least 10 characters).",
};
const SAFE_CODES = new Set(["23514", "23505", "42501", "P0001", "P0002", "22023", "23503"]);
function safeError(e: DbError, fallback: string): string {
  const constraint = Object.keys(CONSTRAINT_MESSAGES).find((k) => e?.message?.includes(k));
  if (constraint) return CONSTRAINT_MESSAGES[constraint];
  if (e?.message === "duplicate_issuer_reference") return "A tender from this issuer with the same reference already exists.";
  if (e?.code === "23503") return fallback;
  if (e?.code && SAFE_CODES.has(e.code) && e.message && e.message.length < 220 && !e.message.includes("constraint")
    && !/violates|relation|column|syntax/i.test(e.message)) {
    return /[.!?]$/.test(e.message) ? e.message : `${e.message}.`;
  }
  // Server log only: code and a short message, never row values.
  if (e) console.error("tender action failed", e.code ?? "unknown", (e.message ?? "").slice(0, 200));
  return fallback;
}

async function caller() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role, archived_at").eq("id", user.id).single();
  const role = profile && !profile.archived_at ? (profile.role as string) : null;
  if (!canUseBusinessDevelopment(role)) return null;
  return { supabase, role: role as string, userId: user.id, admin: canAdministerBusinessDevelopment(role) };
}
type Caller = NonNullable<Awaited<ReturnType<typeof caller>>>;

const FORBIDDEN = { error: "You do not have permission to do this." };
const ADMIN_ONLY = { error: "Only an administrator can do this." };
const NOT_FOUND = { error: "Tender not found." };
const NOT_EDITOR = { error: "Only the tender owner, its team or an administrator can change this." };

type Tender = { id: string; status: string; owner_id: string | null; organization_id: string; archived_at: string | null; submitted_at: string | null };

async function loadTender(c: Caller, id: string): Promise<Tender | null> {
  if (!isUuid(id)) return null;
  const { data } = await c.supabase.from("tenders")
    .select("id, status, owner_id, organization_id, archived_at, submitted_at").eq("id", id).maybeSingle();
  return (data ?? null) as Tender | null;
}
async function isEditor(c: Caller, t: Tender): Promise<boolean> {
  if (c.admin || t.owner_id === c.userId) return true;
  const { data } = await c.supabase.from("tender_team").select("id")
    .eq("tender_id", t.id).eq("profile_id", c.userId).is("removed_at", null).maybeSingle();
  return Boolean(data);
}

type Gate = { c: Caller; t: Tender } | { error: string };
/** Signed-in admin or staff, an existing tender, and (unless readOnly) not archived and an editor. */
async function gate(id: string, opts: { editor?: boolean; admin?: boolean; allowArchived?: boolean } = {}): Promise<Gate> {
  const c = await caller();
  if (!c) return FORBIDDEN;
  if (opts.admin && !c.admin) return ADMIN_ONLY;
  const t = await loadTender(c, id);
  if (!t) return NOT_FOUND;
  if (t.archived_at && !opts.allowArchived) return { error: "This tender was archived and cannot be changed." };
  if (opts.editor && !(await isEditor(c, t))) return NOT_EDITOR;
  return { c, t };
}

function refresh(t?: { id?: string | null; organization_id?: string | null } | null) {
  revalidatePath("/admin/tenders");
  if (t?.id) revalidatePath(`/admin/tenders/${t.id}`);
  if (t?.organization_id) revalidatePath(`/admin/organisations/${t.organization_id}`);
  revalidatePath("/admin", "layout");
}

async function rpc(c: Caller, name: string, params: Record<string, unknown>, fallback: string) {
  const { data, error } = await c.supabase.rpc(name, params);
  return error ? { error: safeError(error, fallback) } : { data };
}

// ── Creating and editing ─────────────────────────────────────────────────────────────────────

/** Quick capture. A similar tender returns `duplicates` unless confirmDuplicate is set. */
export async function createTender(raw: Record<string, unknown>, confirmDuplicate = false): Promise<TenderActionResult> {
  const c = await caller();
  if (!c) return FORBIDDEN;
  const parsed = validateTenderCreate(raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const p: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed.value)) if (v !== null && v !== undefined) p[k] = v;
  const { data, error } = await c.supabase.rpc("save_tender", { p_id: null, p, p_confirm_duplicate: Boolean(confirmDuplicate) });
  if (error?.message === "possible_duplicate") {
    const { data: dups } = await c.supabase.rpc("find_tender_duplicates", {
      p_org: parsed.value.organization_id, p_title: parsed.value.title,
      p_issuer_reference: (parsed.value.issuer_reference as string | undefined) ?? null,
      p_deadline: (parsed.value.submission_deadline_at as string | undefined) ?? null, p_exclude: null,
    });
    return { error: "This looks like a tender already recorded. Check the list, then confirm to save anyway.", duplicates: (dups ?? []) as TenderActionResult["duplicates"] };
  }
  if (error) return { error: safeError(error, "The tender could not be saved.") };
  const id = data as string;
  refresh({ id, organization_id: parsed.value.organization_id });
  return { success: true, id };
}

/** Edit details. The owner, team members or an administrator; open tenders only. */
export async function updateTender(id: string, raw: Record<string, unknown>): Promise<TenderActionResult> {
  const g = await gate(id, { editor: true });
  if ("error" in g) return g;
  const parsed = validateTenderEdit(raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  if (!Object.keys(parsed.value).length) return { success: true, id };
  const r = await rpc(g.c, "save_tender", { p_id: id, p: parsed.value, p_confirm_duplicate: true }, "The tender could not be saved.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

export async function setTenderBusinesses(id: string, list: unknown): Promise<TenderActionResult> {
  const g = await gate(id, { editor: true });
  if ("error" in g) return g;
  const e: string[] = [];
  const businesses = validateBusinesses(list, e);
  if (e.length) return { error: e.join(" ") };
  const r = await rpc(g.c, "set_tender_businesses", { p_id: id, p: { businesses } }, "The businesses could not be saved.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

/** The owner or an administrator chooses the team (T14). */
export async function setTenderTeam(id: string, members: unknown): Promise<TenderActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  if (!g.c.admin && g.t.owner_id !== g.c.userId) return { error: "Only the owner or an administrator can change the team." };
  const parsed = validateTeam(members);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const r = await rpc(g.c, "set_tender_team", { p_id: id, p: { members: parsed.value } }, "The team could not be saved.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

/** Staff hand over their own tender; an administrator reassigns any. */
export async function assignTenderOwner(id: string, ownerId: string, note?: string): Promise<TenderActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  if (!isUuid(ownerId)) return { error: "Choose who will own it." };
  if (!g.c.admin && g.t.owner_id !== g.c.userId) return { error: "Only the owner can hand over this tender. An administrator can reassign it." };
  const r = await rpc(g.c, "assign_tender_owner", {
    p_id: id, p_owner: ownerId, p_note: typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null,
  }, "The owner could not be changed.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

// ── Assessment and decision ──────────────────────────────────────────────────────────────────

export async function rateTender(id: string, raw: Record<string, unknown>): Promise<TenderActionResult> {
  const g = await gate(id, { editor: true });
  if ("error" in g) return g;
  const parsed = validateRatings(raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const r = await rpc(g.c, "rate_tender_criteria", { p_id: id, p: parsed.value }, "The assessment could not be saved.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id, band: r.data as string };
}

export async function recommendTender(id: string, recommendation: unknown, note: unknown): Promise<TenderActionResult> {
  const g = await gate(id, { editor: true });
  if ("error" in g) return g;
  const { data: band } = await g.c.supabase.rpc("tender_summaries", { p_ids: [id] });
  const parsed = validateRecommendation(recommendation, note, (band as { band?: string }[] | null)?.[0]?.band ?? null);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const r = await rpc(g.c, "recommend_tender", { p_id: id, p_recommendation: parsed.value.recommendation, p_note: parsed.value.note },
    "The recommendation could not be saved.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

/** Administrator only (T8). Deciding one's own tender is allowed and recorded (Q3). */
export async function decideTender(id: string, decision: unknown, reason: unknown, note: unknown): Promise<TenderActionResult> {
  const g = await gate(id, { admin: true });
  if ("error" in g) return g;
  const parsed = validateDecision(decision, reason, note);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const r = await rpc(g.c, "decide_tender", {
    p_id: id, p_decision: parsed.value.decision, p_reason: parsed.value.reason, p_note: parsed.value.note,
  }, "The decision could not be saved.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

// ── Moves ────────────────────────────────────────────────────────────────────────────────────

/** A generic move along the matrix. Decision, approval, submission and outcome have their own actions. */
export async function moveTender(id: string, to: string, raw: Record<string, unknown> = {}): Promise<TenderActionResult> {
  const g = await gate(id, { editor: true });
  if ("error" in g) return g;
  if (typeof to !== "string") return { error: "Choose where to move it." };
  const parsed = validateMove(g.t.status, to, raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const p: Record<string, unknown> = {};
  if (parsed.value.note) p.note = parsed.value.note;
  if (parsed.value.reason) p.reason = parsed.value.reason;
  const r = await rpc(g.c, "set_tender_status", { p_id: id, p_status: to, p }, "The tender could not be moved.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id, status: to };
}

/** Administrator only; self-approval is allowed, recorded and shown (T16, Q3). */
export async function approveTender(id: string, note?: unknown): Promise<TenderActionResult> {
  const g = await gate(id, { admin: true });
  if ("error" in g) return g;
  const n = typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null;
  const r = await rpc(g.c, "approve_tender_submission", { p_id: id, p_note: n }, "The submission could not be approved.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

export async function recordSubmission(id: string, raw: Record<string, unknown>): Promise<TenderActionResult> {
  const g = await gate(id, { editor: true });
  if ("error" in g) return g;
  const parsed = validateSubmission(raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const r = await rpc(g.c, "record_tender_submission", { p_id: id, p: parsed.value }, "The submission could not be recorded.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

/** Recording a win creates nothing else; the page prompts an administrator about the relationship (T21). */
export async function recordOutcome(id: string, raw: Record<string, unknown>): Promise<TenderActionResult> {
  const g = await gate(id, { editor: true });
  if ("error" in g) return g;
  const parsed = validateOutcome(raw ?? {}, todayInKampala());
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const r = await rpc(g.c, "record_tender_outcome", { p_id: id, p: parsed.value }, "The outcome could not be recorded.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

export async function reopenTender(id: string, reason: unknown, to?: string | null): Promise<TenderActionResult> {
  const g = await gate(id, { admin: true });
  if ("error" in g) return g;
  const r0 = validateReason(reason, 10, "Say why it is reopened");
  if (!r0.ok) return { error: r0.errors.join(" ") };
  const r = await rpc(g.c, "reopen_tender", { p_id: id, p_status: to || null, p_reason: r0.value }, "The tender could not be reopened.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id, status: r.data as string };
}

export async function archiveTender(id: string, reason: unknown): Promise<TenderActionResult> {
  const g = await gate(id, { admin: true });
  if ("error" in g) return g;
  const r0 = validateReason(reason, 10, "Say why it is archived");
  if (!r0.ok) return { error: r0.errors.join(" ") };
  const r = await rpc(g.c, "archive_tender", { p_id: id, p_reason: r0.value }, "The tender could not be archived.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

export async function restoreTender(id: string, reason: unknown): Promise<TenderActionResult> {
  const g = await gate(id, { admin: true, allowArchived: true });
  if ("error" in g) return g;
  const r0 = validateReason(reason, 10, "Say why it is restored");
  if (!r0.ok) return { error: r0.errors.join(" ") };
  const r = await rpc(g.c, "restore_tender", { p_id: id, p_reason: r0.value }, "The tender could not be restored.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id };
}

// ── Requirements ─────────────────────────────────────────────────────────────────────────────

/** Add (requirementId null) or change one checklist item. Waiving a mandatory item is admin only. */
export async function saveRequirement(requirementId: string | null, tenderId: string, raw: Record<string, unknown>): Promise<TenderActionResult> {
  const g = await gate(tenderId, { editor: true });
  if ("error" in g) return g;
  if (requirementId !== null && !isUuid(requirementId)) return { error: "Requirement not found." };
  const parsed = validateRequirement(raw ?? {}, requirementId === null);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const r = await rpc(g.c, "save_tender_requirement", {
    p_id: requirementId, p_tender: requirementId ? null : tenderId, p: parsed.value,
  }, "The requirement could not be saved.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id: r.data as string };
}

// ── Tender documents ─────────────────────────────────────────────────────────────────────────

type FileDecl = { name: string; size: number; type: string };
function checkDeclared(file: FileDecl): string | null {
  if (!file || typeof file.size !== "number" || file.size <= 0) return "Choose a file.";
  if (file.size > MAX_FILE_BYTES) return "The file must be 20 MB or smaller.";
  if (!isAllowedMime(file.type)) return "Upload a PDF, Word, Excel, PowerPoint, JPEG or PNG file. Macro-enabled Office files are not accepted.";
  if (!extensionMatches(String(file.name ?? ""), file.type)) return "The file name does not match its type.";
  return null;
}

/** Step 1: a signed upload URL for one new path `<tender>/<document>/<safe name>`. */
export async function prepareTenderUpload(tenderId: string, file: FileDecl, raw: Record<string, unknown>): Promise<TenderActionResult> {
  const g = await gate(tenderId, { editor: true });
  if ("error" in g) return g;
  const bad = checkDeclared(file);
  if (bad) return { error: bad };
  const meta = validateDocumentMeta(raw ?? {});
  if (!meta.ok) return { error: meta.errors.join(" ") };
  if (meta.value.is_submitted_copy && g.t.submitted_at) return { error: "The submission was recorded; submitted copies cannot change." };
  const documentId = randomUUID();
  const path = `${tenderId}/${documentId}/${safeFileName(file.name, file.type as never)}`;
  const { data, error } = await createAdminClient().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { error: "The upload could not be prepared." };
  return { success: true, upload: { path: data.path ?? path, token: data.token, documentId } };
}

const PATH_RE = /^([0-9a-f-]{36})\/([0-9a-f-]{36})\/([A-Za-z0-9][A-Za-z0-9._-]{0,119})$/;

/** Read the stored object, check it, and register it; remove it on any failure. */
async function checkStoredObject(path: string, declaredType: string, name: string) {
  const admin = createAdminClient();
  const remove = async () => { await admin.storage.from(BUCKET).remove([path]); };
  const { data: blob, error } = await admin.storage.from(BUCKET).download(path);
  if (error || !blob) return { error: "The uploaded file was not found." as string, remove };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const check = inspectFile(bytes, declaredType, name);
  if (!check.ok) {
    await remove();
    return { error: check.error, remove };
  }
  return { check, remove };
}

/** Step 2: after the browser upload. */
export async function registerTenderUpload(tenderId: string, upload: { path: string; documentId: string; name: string; type: string }, raw: Record<string, unknown>): Promise<TenderActionResult> {
  const g = await gate(tenderId, { editor: true });
  if ("error" in g) return g;
  const m = PATH_RE.exec(String(upload?.path ?? ""));
  if (!m || m[1] !== tenderId || m[2] !== upload.documentId) return { error: "Invalid upload." };
  const meta = validateDocumentMeta(raw ?? {});
  if (!meta.ok) return { error: meta.errors.join(" ") };
  const stored = await checkStoredObject(upload.path, upload.type, m[3]);
  if (!("check" in stored) || !stored.check) return { error: stored.error };
  const { check } = stored;
  const p = {
    id: upload.documentId, category: meta.value.category, title: meta.value.title, requirement_id: meta.value.requirement_id,
    version_of: meta.value.version_of, is_submitted_copy: meta.value.is_submitted_copy, storage_path: upload.path,
    original_name: String(upload.name ?? m[3]).slice(0, 255) || m[3], mime_type: check.mime, size_bytes: check.size, sha256: check.sha256,
  };
  const r = await rpc(g.c, "register_tender_document", { p_tender: tenderId, p }, "The document could not be saved.");
  if ("error" in r) {
    await stored.remove();
    return r;
  }
  refresh(g.t);
  return { success: true, id: r.data as string };
}

/** A link to a document held elsewhere (shown as a link and never fetched). */
export async function addTenderLink(tenderId: string, raw: Record<string, unknown>): Promise<TenderActionResult> {
  const g = await gate(tenderId, { editor: true });
  if ("error" in g) return g;
  const meta = validateDocumentMeta(raw ?? {});
  if (!meta.ok) return { error: meta.errors.join(" ") };
  const url = typeof raw.external_url === "string" ? raw.external_url.trim() : "";
  if (!/^https:\/\/\S+$/.test(url) || url.length > 500) return { error: "Enter a secure link starting with https://" };
  const r = await rpc(g.c, "register_tender_document", {
    p_tender: tenderId,
    p: { category: meta.value.category, title: meta.value.title, requirement_id: meta.value.requirement_id, version_of: meta.value.version_of,
      is_submitted_copy: meta.value.is_submitted_copy, external_url: url },
  }, "The link could not be saved.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id: r.data as string };
}

async function documentTender(c: Caller, documentId: string): Promise<Tender | null> {
  if (!isUuid(documentId)) return null;
  const { data } = await c.supabase.from("tender_documents").select("tender_id").eq("id", documentId).maybeSingle();
  const tid = (data as { tender_id?: string } | null)?.tender_id;
  return tid ? loadTender(c, tid) : null;
}

export async function markSubmittedCopy(documentId: string, value: boolean): Promise<TenderActionResult> {
  const c = await caller();
  if (!c) return FORBIDDEN;
  const t = await documentTender(c, documentId);
  if (!t) return { error: "Document not found." };
  if (!(await isEditor(c, t))) return NOT_EDITOR;
  const r = await rpc(c, "mark_tender_submitted_copy", { p_id: documentId, p_value: Boolean(value) }, "The document could not be changed.");
  if ("error" in r) return r;
  refresh(t);
  return { success: true, id: documentId };
}

/** Administrator only. The row and the file are kept. */
export async function archiveTenderDocument(documentId: string, reason: unknown): Promise<TenderActionResult> {
  const c = await caller();
  if (!c) return FORBIDDEN;
  if (!c.admin) return ADMIN_ONLY;
  const t = await documentTender(c, documentId);
  if (!t) return { error: "Document not found." };
  const r0 = validateReason(reason, 5, "Say why it is archived");
  if (!r0.ok) return { error: r0.errors.join(" ") };
  const r = await rpc(c, "archive_tender_document", { p_id: documentId, p_reason: r0.value }, "The document could not be archived.");
  if ("error" in r) return r;
  refresh(t);
  return { success: true, id: documentId };
}

/** Attach the current version of a library document; the tender keeps that version. */
export async function attachLibraryDocument(tenderId: string, companyDocumentId: string, requirementId?: string | null): Promise<TenderActionResult> {
  const g = await gate(tenderId, { editor: true });
  if ("error" in g) return g;
  if (!isUuid(companyDocumentId)) return { error: "Choose a library document." };
  if (requirementId && !isUuid(requirementId)) return { error: "Choose a valid requirement." };
  const r = await rpc(g.c, "attach_company_document", {
    p_tender: tenderId, p_company_document: companyDocumentId, p_requirement: requirementId || null,
  }, "The document could not be attached.");
  if ("error" in r) return r;
  refresh(g.t);
  return { success: true, id: r.data as string };
}

/** Admin or staff only: record the download, then a 60-second signed URL served as an attachment. */
export async function documentDownloadUrl(kind: "tender" | "library", id: string): Promise<TenderActionResult> {
  const c = await caller();
  if (!c) return FORBIDDEN;
  if ((kind !== "tender" && kind !== "library") || !isUuid(id)) return { error: "Document not found." };
  const { data, error } = await c.supabase.rpc("record_document_download", { p_kind: kind, p_id: id });
  const row = Array.isArray(data) ? (data[0] as { storage_path: string; original_name: string } | undefined) : undefined;
  if (error || !row?.storage_path) return { error: safeError(error, "This document has no stored file.") };
  const { data: signed, error: e2 } = await createAdminClient().storage.from(BUCKET)
    .createSignedUrl(row.storage_path, 60, { download: row.original_name || true });
  if (e2 || !signed) return { error: "The document could not be opened." };
  return { success: true, url: signed.signedUrl };
}

// ── Company library (administrator) ──────────────────────────────────────────────────────────

async function adminCaller() {
  const c = await caller();
  if (!c) return FORBIDDEN;
  if (!c.admin) return ADMIN_ONLY;
  return c;
}

export async function prepareLibraryUpload(file: FileDecl): Promise<TenderActionResult> {
  const c = await adminCaller();
  if ("error" in c) return c;
  const bad = checkDeclared(file);
  if (bad) return { error: bad };
  const documentId = randomUUID();
  const path = `library/${documentId}/${safeFileName(file.name, file.type as never)}`;
  const { data, error } = await createAdminClient().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { error: "The upload could not be prepared." };
  return { success: true, upload: { path: data.path ?? path, token: data.token, documentId } };
}

const LIBRARY_PATH_RE = /^library\/([0-9a-f-]{36})\/([A-Za-z0-9][A-Za-z0-9._-]{0,119})$/;

/** New document or new version (raw.version_of). Type and business follow the first version. */
export async function registerLibraryUpload(upload: { path: string; documentId: string; name: string; type: string }, raw: Record<string, unknown>): Promise<TenderActionResult> {
  const c = await adminCaller();
  if ("error" in c) return c;
  const m = LIBRARY_PATH_RE.exec(String(upload?.path ?? ""));
  if (!m || m[1] !== upload.documentId) return { error: "Invalid upload." };
  const meta = validateLibraryMeta(raw ?? {}, true);
  if (!meta.ok) return { error: meta.errors.join(" ") };
  const stored = await checkStoredObject(upload.path, upload.type, m[2]);
  if (!("check" in stored) || !stored.check) return { error: stored.error };
  const { check } = stored;
  const p: Record<string, unknown> = {
    id: upload.documentId, title: meta.value.title, issued_on: meta.value.issued_on, expires_on: meta.value.expires_on,
    storage_path: upload.path, original_name: String(upload.name ?? m[2]).slice(0, 255) || m[2], mime_type: check.mime,
    size_bytes: check.size, sha256: check.sha256,
  };
  if (meta.value.version_of) p.version_of = meta.value.version_of;
  else { p.doc_type = meta.value.doc_type; p.business = meta.value.business; }
  const r = await rpc(c, "save_company_document", { p_id: null, p }, "The document could not be saved.");
  if ("error" in r) {
    await stored.remove();
    return r;
  }
  revalidatePath("/admin/tenders/library");
  return { success: true, id: r.data as string };
}

/** Title and dates only; the file never changes (upload a new version instead). */
export async function updateLibraryDocument(id: string, raw: Record<string, unknown>): Promise<TenderActionResult> {
  const c = await adminCaller();
  if ("error" in c) return c;
  if (!isUuid(id)) return { error: "Document not found." };
  const e: string[] = [];
  const p: Record<string, unknown> = {};
  if ("title" in raw) {
    const t = typeof raw.title === "string" ? raw.title.trim().slice(0, 200) : "";
    if (t.length < 3) e.push("Give the document a title.");
    p.title = t;
  }
  if ("issued_on" in raw) p.issued_on = day(raw.issued_on, "Issue date", e);
  if ("expires_on" in raw) p.expires_on = day(raw.expires_on, "Expiry date", e);
  if (p.issued_on && p.expires_on && (p.expires_on as string) <= (p.issued_on as string)) e.push("The expiry date must be after the issue date.");
  if (e.length) return { error: e.join(" ") };
  const r = await rpc(c, "save_company_document", { p_id: id, p }, "The document could not be saved.");
  if ("error" in r) return r;
  revalidatePath("/admin/tenders/library");
  return { success: true, id };
}

export async function archiveLibraryDocument(id: string, reason: unknown): Promise<TenderActionResult> {
  const c = await adminCaller();
  if ("error" in c) return c;
  if (!isUuid(id)) return { error: "Document not found." };
  const r0 = validateReason(reason, 5, "Say why it is archived");
  if (!r0.ok) return { error: r0.errors.join(" ") };
  const r = await rpc(c, "archive_company_document", { p_id: id, p_reason: r0.value }, "The document could not be archived.");
  if ("error" in r) return r;
  revalidatePath("/admin/tenders/library");
  return { success: true, id };
}

// ── Plan follow-ups (plan §12.3) ─────────────────────────────────────────────────────────────

/**
 * Create the follow-ups the person ticked, as ordinary Phase 4 activities owned by the
 * tender owner and linked to the tender. Nothing is planned automatically.
 */
export async function planTenderFollowUps(tenderId: string, items: unknown): Promise<TenderActionResult> {
  const g = await gate(tenderId, { editor: true });
  if ("error" in g) return g;
  const list = Array.isArray(items) ? items.slice(0, 10) : [];
  if (!list.length) return { error: "Tick at least one follow-up." };
  const today = todayInKampala();
  const rows: Record<string, unknown>[] = [];
  for (const it of list) {
    const o = (it ?? {}) as Record<string, unknown>;
    const subject = typeof o.subject === "string" ? o.subject.trim().slice(0, 200) : "";
    const e: string[] = [];
    const due = day(o.due_on, "Due date", e);
    const kind = ["task", "call", "meeting"].includes(String(o.kind)) ? String(o.kind) : "task";
    const time = typeof o.due_time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(o.due_time) ? o.due_time : null;
    if (subject.length < 3 || !due || e.length) return { error: "Give each follow-up a subject and a due date." };
    if (due < today) return { error: "A follow-up cannot be due in the past." };
    rows.push({ status: "planned", kind, subject, due_on: due, ...(time ? { due_time: time } : {}),
      organization_id: g.t.organization_id, owner_id: g.t.owner_id ?? g.c.userId, tenders: [tenderId] });
  }
  let created = 0;
  for (const p of rows) {
    const { error } = await g.c.supabase.rpc("save_activity", { p_id: null, p });
    if (error) {
      refresh(g.t);
      return { error: `${created ? `${created} follow-up(s) were planned; ` : ""}${safeError(error, "The follow-up could not be planned.")}`, count: created };
    }
    created++;
  }
  refresh(g.t);
  revalidatePath("/admin/activities");
  return { success: true, count: created };
}

/** Current navigation count (T18). */
export async function tenderAttentionCount(): Promise<number> {
  const c = await caller();
  if (!c) return 0;
  const { data } = await c.supabase.rpc("tender_attention_count", {});
  return typeof data === "number" ? data : 0;
}
