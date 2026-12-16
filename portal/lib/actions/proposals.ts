"use server";

// Proposals and quotations (Client Acquisition, Phase 6). Every write goes through a SECURITY
// DEFINER function from migrations 068-070, which checks the caller's role and editing rights
// again, enforces the status matrix, calculates and freezes totals at approval, and writes
// history and the audit log. These actions check first so people get a clear message, and
// validate input before it reaches SQL.
//
// Nothing here creates a portal account, sends email, issues an invoice, takes a payment,
// activates an agreement or changes an organisation-business relationship. The handover
// (administrator only) creates draft records for an existing client account, in one
// transaction in the database.
//
// Signed copies: the browser uploads straight to a signed upload URL for one path in the
// private bucket; the server then reads the object, checks it is a PDF by its first bytes,
// computes SHA-256 and registers it. If anything fails the object is removed. Downloads are
// recorded, then served by a 60-second signed URL as an attachment.
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { canAdministerBusinessDevelopment, canUseBusinessDevelopment, isFinance } from "@/lib/security/roles";
import { isUuid } from "@/lib/organisations/validate";
import { inspectFile, safeFileName } from "@/lib/tenders/files";
import { MAX_SIGNED_BYTES, SIGNED_BUCKET } from "@/lib/proposals/vocab";
import {
  validateHandover, validateLines, validateNote, validateProposalCreate, validateProposalEdit, validateResponse,
  validateSent, validateWithdraw,
} from "@/lib/proposals/validate";

export type ProposalActionResult = {
  error?: string;
  success?: boolean;
  id?: string | null;
  /** The handover result: the records created. */
  created?: { project_id?: string; agreement_id?: string; invoice_id?: string; invoice_number?: string };
  /** The client account must be linked to the organisation first (tick the box to do it in the handover). */
  linkNeeded?: boolean;
  /** Accepting after the validity date needs a note. */
  expiredNeedsNote?: boolean;
  upload?: { path: string; token: string };
  url?: string;
  version?: number;
};

type DbError = { code?: string; message?: string; details?: string | null; hint?: string | null } | null;

const CONSTRAINT_MESSAGES: Record<string, string> = {
  proposal_versions_tax_label: "Name the tax (for example VAT 18%) or set the rate to 0.",
  proposal_items_kind_price: "Charges cannot be negative and discounts must be negative amounts.",
  proposals_archive_complete: "Give a reason for archiving.",
  proposals_withdrawn_reason: "Choose why the proposal is withdrawn.",
  proposals_declined_reason: "Choose why the proposal was declined.",
  check_no_secrets_in_text: "Remove passwords, keys or card numbers from the text.",
};
const SAFE_CODES = new Set(["23514", "23505", "42501", "P0001", "P0002", "22023", "02000"]);
function safeError(e: DbError, fallback: string): string {
  const constraint = Object.keys(CONSTRAINT_MESSAGES).find((k) => e?.message?.includes(k));
  if (constraint) return CONSTRAINT_MESSAGES[constraint];
  if (e?.code && SAFE_CODES.has(e.code) && e.message && e.message.length < 220 && !e.message.includes("constraint")
    && !/violates|relation|column|syntax|_[a-z]+_/i.test(e.message)) {
    return /[.!?]$/.test(e.message) ? e.message : `${e.message}.`;
  }
  // Server log only: code and a short message, never row values.
  if (e) console.error("proposal action failed", e.code ?? "unknown", (e.message ?? "").slice(0, 200));
  return fallback;
}

async function signedIn() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role, archived_at").eq("id", user.id).single();
  const role = profile && !profile.archived_at ? (profile.role as string) : null;
  return { supabase, role, userId: user.id };
}
async function caller() {
  const s = await signedIn();
  if (!s || !canUseBusinessDevelopment(s.role)) return null;
  return { supabase: s.supabase, role: s.role as string, userId: s.userId, admin: canAdministerBusinessDevelopment(s.role) };
}
type Caller = NonNullable<Awaited<ReturnType<typeof caller>>>;

const FORBIDDEN = { error: "You do not have permission to do this." };
const ADMIN_ONLY = { error: "Only an administrator can do this." };
const NOT_FOUND = { error: "Proposal not found." };

type Proposal = {
  id: string; status: string; owner_id: string | null; created_by: string | null; organization_id: string;
  opportunity_id: string | null; tender_id: string | null; archived_at: string | null; current_version: number;
};
async function load(c: Caller, id: string): Promise<Proposal | null> {
  if (!isUuid(id)) return null;
  const { data } = await c.supabase.from("proposals")
    .select("id, status, owner_id, created_by, organization_id, opportunity_id, tender_id, archived_at, current_version")
    .eq("id", id).maybeSingle();
  return (data ?? null) as Proposal | null;
}

type Gate = { c: Caller; p: Proposal } | { error: string };
async function gate(id: string, opts: { admin?: boolean; allowArchived?: boolean } = {}): Promise<Gate> {
  const c = await caller();
  if (!c) return FORBIDDEN;
  if (opts.admin && !c.admin) return ADMIN_ONLY;
  const p = await load(c, id);
  if (!p) return NOT_FOUND;
  if (p.archived_at && !opts.allowArchived) return { error: "This proposal was archived and cannot be changed." };
  return { c, p };
}

function refresh(p?: Partial<Proposal> | null) {
  revalidatePath("/admin/proposals");
  if (p?.id) revalidatePath(`/admin/proposals/${p.id}`);
  if (p?.opportunity_id) revalidatePath(`/admin/pipeline/${p.opportunity_id}`);
  if (p?.tender_id) revalidatePath(`/admin/tenders/${p.tender_id}`);
  if (p?.organization_id) revalidatePath(`/admin/organisations/${p.organization_id}`);
  revalidatePath("/admin", "layout");
}

async function rpc(c: Caller, name: string, params: Record<string, unknown>, fallback: string) {
  const { data, error } = await c.supabase.rpc(name, params);
  return error ? { error: safeError(error, fallback), raw: error } : { data };
}

// ── Creating and editing ─────────────────────────────────────────────────────────────────────

export async function createProposal(raw: Record<string, unknown>): Promise<ProposalActionResult> {
  const c = await caller();
  if (!c) return FORBIDDEN;
  const parsed = validateProposalCreate(raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const p = Object.fromEntries(Object.entries(parsed.value).filter(([, v]) => v !== null));
  const r = await rpc(c, "create_proposal", { p }, "The proposal could not be created.");
  if ("error" in r) return { error: r.error };
  const id = r.data as string;
  refresh({ id, opportunity_id: parsed.value.opportunity_id, tender_id: parsed.value.tender_id });
  return { success: true, id };
}

/** Header and current-version fields of a draft. Only the fields present are changed. */
export async function saveProposal(id: string, raw: Record<string, unknown>): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  if (g.p.status !== "draft") return { error: "Only a draft can be edited; revise the proposal first." };
  const parsed = validateProposalEdit(raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const r = await rpc(g.c, "save_proposal", { p_id: id, p: parsed.value }, "The proposal could not be saved.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

/** Replaces every line of the current draft version. Totals are calculated by the database. */
export async function saveProposalLines(id: string, lines: unknown): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  if (g.p.status !== "draft") return { error: "Only a draft can be edited; revise the proposal first." };
  const parsed = validateLines(lines);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const r = await rpc(g.c, "replace_proposal_items", { p_id: id, p_items: parsed.value }, "The lines could not be saved.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

/** Copies a package's lines once (no live link). The currencies must match. */
export async function copyPackageIntoProposal(id: string, packageId: string): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  if (!isUuid(packageId)) return { error: "Choose a package." };
  const r = await rpc(g.c, "copy_package_into_proposal", { p_id: id, p_package: packageId }, "The package could not be copied.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

// ── Approval ─────────────────────────────────────────────────────────────────────────────────

export async function submitProposal(id: string, note?: unknown): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  const n = typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null;
  const r = await rpc(g.c, "submit_proposal", { p_id: id, p_note: n }, "The proposal could not be sent for approval.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

export async function returnProposal(id: string, note: unknown): Promise<ProposalActionResult> {
  const g = await gate(id, { admin: true });
  if ("error" in g) return g;
  const n = validateNote(note, 5, "Say what needs to change");
  if (!n.ok) return { error: n.errors.join(" ") };
  const r = await rpc(g.c, "return_proposal", { p_id: id, p_note: n.value }, "The proposal could not be returned.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

/** Administrator only. Freezes the current version and its totals; self-approval is recorded. */
export async function approveProposal(id: string, note?: unknown): Promise<ProposalActionResult> {
  const g = await gate(id, { admin: true });
  if ("error" in g) return g;
  const n = typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null;
  const r = await rpc(g.c, "approve_proposal", { p_id: id, p_note: n }, "The proposal could not be approved.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

// ── With the client ──────────────────────────────────────────────────────────────────────────

/** Records that the approved version was sent. Nothing is emailed from the portal. */
export async function recordProposalSent(id: string, raw: Record<string, unknown>): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  const parsed = validateSent(raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const p = Object.fromEntries(Object.entries(parsed.value).filter(([, v]) => v !== null));
  const r = await rpc(g.c, "record_proposal_sent", { p_id: id, p }, "The sending could not be recorded.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

/** A new draft version, copied from the current one. Earlier versions stay frozen and on record. */
export async function reviseProposal(id: string, note?: unknown): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  const n = typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null;
  const r = await rpc(g.c, "revise_proposal", { p_id: id, p_note: n }, "The proposal could not be revised.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id, version: r.data as number };
}

export async function recordProposalResponse(id: string, raw: Record<string, unknown>): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  const parsed = validateResponse(raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const p = Object.fromEntries(Object.entries(parsed.value).filter(([, v]) => v !== null));
  const r = await rpc(g.c, "record_proposal_response", { p_id: id, p }, "The response could not be recorded.");
  if ("error" in r) {
    if (r.raw?.message === "expired_needs_note") {
      return { error: "The price had expired. Add a note confirming the client accepted it anyway.", expiredNeedsNote: true };
    }
    return { error: r.error };
  }
  refresh(g.p);
  return { success: true, id };
}

export async function withdrawProposal(id: string, reason: unknown, note?: unknown): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  const parsed = validateWithdraw(reason, note);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const r = await rpc(g.c, "withdraw_proposal", { p_id: id, p_reason: parsed.value.reason, p_note: parsed.value.note },
    "The proposal could not be withdrawn.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

// ── Ownership and records ────────────────────────────────────────────────────────────────────

export async function assignProposalOwner(id: string, ownerId: string, note?: unknown): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  if (!g.c.admin && g.p.owner_id !== g.c.userId) return { error: "Only the owner or an administrator can hand this proposal over." };
  if (!isUuid(ownerId)) return { error: "Choose the new owner." };
  const n = typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null;
  const r = await rpc(g.c, "assign_proposal_owner", { p_id: id, p_owner: ownerId, p_note: n }, "The owner could not be changed.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

export async function archiveProposal(id: string, reason: unknown): Promise<ProposalActionResult> {
  const g = await gate(id, { admin: true });
  if ("error" in g) return g;
  const n = validateNote(reason, 5, "Give a reason for archiving");
  if (!n.ok) return { error: n.errors.join(" ") };
  const r = await rpc(g.c, "archive_proposal", { p_id: id, p_reason: n.value }, "The proposal could not be archived.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

export async function restoreProposal(id: string, note?: unknown): Promise<ProposalActionResult> {
  const g = await gate(id, { admin: true, allowArchived: true });
  if ("error" in g) return g;
  const n = typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null;
  const r = await rpc(g.c, "restore_proposal", { p_id: id, p_note: n }, "The proposal could not be restored.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

/** Administrator only, and only before any handover: the proposal goes back to Sent. */
export async function revokeProposalAcceptance(id: string, reason: unknown): Promise<ProposalActionResult> {
  const g = await gate(id, { admin: true });
  if ("error" in g) return g;
  const n = validateNote(reason, 10, "Give a reason");
  if (!n.ok) return { error: n.errors.join(" ") };
  const r = await rpc(g.c, "revoke_proposal_acceptance", { p_id: id, p_reason: n.value }, "The acceptance could not be revoked.");
  if ("error" in r) return { error: r.error };
  refresh(g.p);
  return { success: true, id };
}

// ── Handover (administrator only) ────────────────────────────────────────────────────────────

/**
 * Creates the ticked draft records for an existing client account, all or nothing. Never
 * creates an account, sends anything, issues the invoice or changes the organisation's
 * relationships. An unlinked account is linked only when the administrator ticks the box.
 */
export async function startDeliveryFromProposal(id: string, clientId: string, raw: Record<string, unknown>): Promise<ProposalActionResult> {
  const g = await gate(id, { admin: true });
  if ("error" in g) return g;
  if (g.p.status !== "accepted") return { error: "Only an accepted proposal can be handed over to delivery." };
  if (!isUuid(clientId)) return { error: "Choose an existing client account." };
  const { data: existing } = await g.c.supabase.from("projects").select("id").eq("proposal_id", id).maybeSingle();
  const parsed = validateHandover(raw ?? {}, Boolean(existing));
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const strip = (o?: Record<string, unknown>) => (o ? Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null)) : undefined);
  const p: Record<string, unknown> = { link_organization: parsed.value.link_organization };
  for (const k of ["project", "agreement", "invoice"] as const) if (parsed.value[k]) p[k] = strip(parsed.value[k]);
  const r = await rpc(g.c, "start_delivery_from_proposal", { p_id: id, p_client: clientId, p }, "The handover could not be completed.");
  if ("error" in r) {
    if (r.raw?.message === "link_needed") {
      return { error: "This client account is not linked to the proposal's organisation. Tick the box to link it.", linkNeeded: true };
    }
    return { error: r.error };
  }
  const created = (r.data ?? {}) as ProposalActionResult["created"];
  refresh(g.p);
  revalidatePath("/admin/projects");
  revalidatePath("/admin/agreements");
  revalidatePath("/admin/invoices");
  revalidatePath(`/admin/clients/${clientId}`);
  return { success: true, id, created };
}

// ── Bookings ─────────────────────────────────────────────────────────────────────────────────

/** Link a booking to an opportunity (or unlink with null). The client must belong to its organisation. */
export async function setBookingOpportunity(bookingId: string, opportunityId: string | null): Promise<ProposalActionResult> {
  const c = await caller();
  if (!c) return FORBIDDEN;
  if (!isUuid(bookingId)) return { error: "Booking not found." };
  if (opportunityId !== null && !isUuid(opportunityId)) return { error: "Opportunity not found." };
  const r = await rpc(c, "set_booking_opportunity", { p_booking: bookingId, p_opportunity: opportunityId }, "The booking could not be linked.");
  if ("error" in r) return { error: r.error };
  revalidatePath(`/admin/bookings/${bookingId}`);
  if (opportunityId) revalidatePath(`/admin/pipeline/${opportunityId}`);
  return { success: true, id: bookingId };
}

// ── Signed acceptance copy ───────────────────────────────────────────────────────────────────

type FileDecl = { name: string; size: number; type: string };
const SIGNED_PATH_RE = /^([0-9a-f-]{36})\/([0-9a-f-]{36})-([A-Za-z0-9][A-Za-z0-9._-]{0,119}\.pdf)$/;

/** Step 1: a signed upload URL for `<proposal>/<random>-<safe name>.pdf`. */
export async function prepareSignedCopyUpload(id: string, file: FileDecl): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  if (g.p.status !== "accepted") return { error: "A signed copy can be added once the proposal is accepted." };
  if (!file || typeof file.size !== "number" || file.size <= 0) return { error: "Choose a file." };
  if (file.size > MAX_SIGNED_BYTES) return { error: "The file must be 10 MB or smaller." };
  if (file.type !== "application/pdf" || !/\.pdf$/i.test(String(file.name ?? ""))) return { error: "Upload the signed copy as a PDF." };
  const path = `${id}/${randomUUID()}-${safeFileName(file.name, "application/pdf")}`;
  const { data, error } = await createAdminClient().storage.from(SIGNED_BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { error: "The upload could not be prepared." };
  return { success: true, upload: { path: data.path ?? path, token: data.token } };
}

/** Step 2: check the stored object really is a PDF, hash it and record it. Removed on any failure. */
export async function registerSignedCopy(id: string, upload: { path: string; name: string }): Promise<ProposalActionResult> {
  const g = await gate(id);
  if ("error" in g) return g;
  const m = SIGNED_PATH_RE.exec(String(upload?.path ?? ""));
  if (!m || m[1] !== id) return { error: "Invalid upload." };
  const admin = createAdminClient();
  const remove = async () => { await admin.storage.from(SIGNED_BUCKET).remove([upload.path]); };
  const { data: blob, error } = await admin.storage.from(SIGNED_BUCKET).download(upload.path);
  if (error || !blob) return { error: "The uploaded file was not found." };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const check = bytes.length > MAX_SIGNED_BYTES ? { ok: false as const, error: "The file must be 10 MB or smaller." }
    : inspectFile(bytes, "application/pdf", m[3]);
  if (!check.ok) {
    await remove();
    return { error: check.error };
  }
  const name = String(upload.name ?? m[3]).slice(0, 200) || m[3];
  const r = await rpc(g.c, "register_proposal_signed_copy", {
    p_id: id, p_path: upload.path, p_name: name, p_sha256: check.sha256, p_size: check.size,
  }, "The signed copy could not be saved.");
  if ("error" in r) {
    await remove();
    return { error: r.error };
  }
  refresh(g.p);
  return { success: true, id };
}

/** Staff and admin; finance for an accepted proposal. Recorded first, then a 60-second link. */
export async function signedCopyDownloadUrl(id: string): Promise<ProposalActionResult> {
  const s = await signedIn();
  if (!s || !(canUseBusinessDevelopment(s.role) || isFinance(s.role))) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  const { data, error } = await s.supabase.rpc("record_proposal_signed_copy_download", { p_id: id });
  if (error || typeof data !== "string" || !data) return { error: safeError(error, "There is no signed copy.") };
  const { data: row } = await s.supabase.from("proposals").select("signed_copy_name").eq("id", id).maybeSingle();
  const name = (row as { signed_copy_name?: string } | null)?.signed_copy_name || true;
  const { data: signed, error: e2 } = await createAdminClient().storage.from(SIGNED_BUCKET)
    .createSignedUrl(data, 60, { download: name });
  if (e2 || !signed) return { error: "The document could not be opened." };
  return { success: true, url: signed.signedUrl };
}

/** Current navigation count. */
export async function proposalAttentionCount(): Promise<number> {
  const c = await caller();
  if (!c) return 0;
  const { data } = await c.supabase.rpc("proposal_attention_count", {});
  return typeof data === "number" ? data : 0;
}
