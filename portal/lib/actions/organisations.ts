"use server";

// Organisations and contacts (Client Acquisition, Phase 1).
// Every write goes through a SECURITY DEFINER function from migration 053, which
// checks the caller's role again and writes the audit log. These actions check
// first so people get a clear message, and validate input before it reaches SQL.
// Nothing here creates a sign-in account.
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { canAdministerBusinessDevelopment, canUseBusinessDevelopment } from "@/lib/security/roles";
import {
  isUuid, validateBusinessRelationship, validateContact, validateOrganisation,
} from "@/lib/organisations/validate";
import { isBusinessCode } from "@/lib/business-units";

export type DuplicateCandidate = {
  id: string;
  name: string;
  kind: string;
  lifecycle: string;
  district: string | null;
  reasons: string[];
};

export type OrgActionResult = {
  error?: string;
  success?: boolean;
  id?: string;
  duplicates?: DuplicateCandidate[];
};

// Messages raised by our own database functions are written for people; any
// other database error is replaced by a generic message.
const SAFE_CODES = new Set(["23514", "23505", "42501", "P0002", "22023"]);
function safeError(e: { code?: string; message?: string } | null, fallback: string): string {
  if (e?.code && SAFE_CODES.has(e.code) && e.message && e.message.length < 200 && !e.message.includes("constraint")) {
    return e.message;
  }
  // Server log only: code and message, never the error detail (it can contain row values).
  if (e) console.error("organisations action failed", e.code ?? "unknown", (e.message ?? "").slice(0, 200));
  return fallback;
}

async function caller() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { supabase, role: null as string | null };
  const { data: profile } = await supabase.from("profiles").select("role, archived_at").eq("id", user.id).single();
  const role = profile && !profile.archived_at ? (profile.role as string) : null;
  return { supabase, role };
}

async function staffCaller() {
  const c = await caller();
  return canUseBusinessDevelopment(c.role) ? c : null;
}

async function adminCaller() {
  const c = await caller();
  return canAdministerBusinessDevelopment(c.role) ? c : null;
}

const FORBIDDEN = { error: "You do not have permission to do this." };
const ADMIN_ONLY = { error: "Only an administrator can do this." };

function refreshOrg(id?: string) {
  revalidatePath("/admin/organisations");
  revalidatePath("/admin/contacts");
  if (id) revalidatePath(`/admin/organisations/${id}`);
}

async function duplicatesFor(
  supabase: Awaited<ReturnType<typeof createClient>>,
  input: { name: string; website: string | null; public_phone: string | null; public_email: string | null },
  excludeId: string | null
): Promise<DuplicateCandidate[]> {
  const { data } = await supabase.rpc("find_organization_duplicates", {
    p_name: input.name,
    p_website: input.website,
    p_phone: input.public_phone,
    p_email: input.public_email,
    p_exclude: excludeId,
  });
  return (data ?? []) as DuplicateCandidate[];
}

// ── Organisations ───────────────────────────────────────────────────────────

export async function saveOrganisation(
  id: string | null,
  raw: Record<string, unknown>,
  confirmDuplicate = false
): Promise<OrgActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (id !== null && !isUuid(id)) return { error: "Organisation not found." };
  const parsed = validateOrganisation(raw);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };

  const { data, error } = await c.supabase.rpc("save_organization", {
    p_id: id,
    p: parsed.value,
    p_confirm_duplicate: confirmDuplicate,
  });
  if (error) {
    if (error.message === "possible_duplicate") {
      return { duplicates: await duplicatesFor(c.supabase, parsed.value, id) };
    }
    return { error: safeError(error, "The organisation could not be saved.") };
  }
  refreshOrg(data as string);
  return { success: true, id: data as string };
}

export async function setOrganisationArchived(id: string, archive: boolean): Promise<OrgActionResult> {
  const c = await adminCaller();
  if (!c) return ADMIN_ONLY;
  if (!isUuid(id)) return { error: "Organisation not found." };
  const { error } = await c.supabase.rpc("archive_organization", { p_id: id, p_archive: archive });
  if (error) return { error: safeError(error, "The organisation could not be updated.") };
  refreshOrg(id);
  return { success: true };
}

export async function mergeOrganisation(sourceId: string, targetId: string, reason: string): Promise<OrgActionResult> {
  const c = await adminCaller();
  if (!c) return ADMIN_ONLY;
  if (!isUuid(sourceId) || !isUuid(targetId)) return { error: "Choose the organisation to merge into." };
  const why = (reason ?? "").trim().slice(0, 500);
  if (why.length < 3) return { error: "Give a reason for the merge." };
  const { error } = await c.supabase.rpc("merge_organizations", { p_source: sourceId, p_target: targetId, p_reason: why });
  if (error) return { error: safeError(error, "The organisations could not be merged.") };
  refreshOrg(sourceId);
  refreshOrg(targetId);
  revalidatePath("/admin/clients");
  return { success: true, id: targetId };
}

// ── Relationship with each Synergy business ───────────────────────────────────

export async function setOrganisationBusiness(
  orgId: string,
  raw: { business: unknown; status: unknown; owner: unknown; notes: unknown }
): Promise<OrgActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(orgId)) return { error: "Organisation not found." };
  const parsed = validateBusinessRelationship(raw);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { error } = await c.supabase.rpc("set_organization_business", {
    p_org: orgId,
    p_business: parsed.value.business,
    p_status: parsed.value.status,
    p_owner: parsed.value.owner,
    p_notes: parsed.value.notes,
  });
  if (error) return { error: safeError(error, "The relationship could not be saved.") };
  refreshOrg(orgId);
  return { success: true };
}

export async function removeOrganisationBusiness(orgId: string, business: string): Promise<OrgActionResult> {
  const c = await adminCaller();
  if (!c) return ADMIN_ONLY;
  if (!isUuid(orgId) || !isBusinessCode(business)) return { error: "Relationship not found." };
  const { error } = await c.supabase.rpc("remove_organization_business", { p_org: orgId, p_business: business });
  if (error) return { error: safeError(error, "The relationship could not be removed.") };
  refreshOrg(orgId);
  return { success: true };
}

// ── Contacts ────────────────────────────────────────────────────────────────

export async function saveContact(
  id: string | null,
  orgId: string,
  raw: Record<string, unknown>
): Promise<OrgActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if ((id !== null && !isUuid(id)) || !isUuid(orgId)) return { error: "Choose an organisation for this contact." };
  const parsed = validateContact(raw);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { data, error } = await c.supabase.rpc("save_organization_contact", { p_id: id, p_org: orgId, p: parsed.value });
  if (error) return { error: safeError(error, "The contact could not be saved.") };
  refreshOrg(orgId);
  return { success: true, id: data as string };
}

export async function setContactArchived(id: string, orgId: string, archive: boolean): Promise<OrgActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return { error: "Contact not found." };
  const { error } = await c.supabase.rpc("archive_organization_contact", { p_id: id, p_archive: archive });
  if (error) return { error: safeError(error, "The contact could not be updated.") };
  refreshOrg(isUuid(orgId) ? orgId : undefined);
  return { success: true };
}

// ── Client accounts (admin) ─────────────────────────────────────────────────────

export async function linkClientAccount(profileId: string, orgId: string, recordContact = true): Promise<OrgActionResult> {
  const c = await adminCaller();
  if (!c) return ADMIN_ONLY;
  if (!isUuid(profileId) || !isUuid(orgId)) return { error: "Choose a client account and an organisation." };
  const { error } = await c.supabase.rpc("link_client_to_organization", {
    p_profile: profileId,
    p_org: orgId,
    p_create_contact: recordContact,
  });
  if (error) return { error: safeError(error, "The client account could not be linked.") };
  refreshOrg(orgId);
  revalidatePath("/admin/organisations/client-links");
  revalidatePath(`/admin/clients/${profileId}`);
  return { success: true };
}

export async function unlinkClientAccount(profileId: string, orgId: string): Promise<OrgActionResult> {
  const c = await adminCaller();
  if (!c) return ADMIN_ONLY;
  if (!isUuid(profileId)) return { error: "Client account not found." };
  const { error } = await c.supabase.rpc("unlink_client_from_organization", { p_profile: profileId });
  if (error) return { error: safeError(error, "The client account could not be unlinked.") };
  refreshOrg(isUuid(orgId) ? orgId : undefined);
  revalidatePath("/admin/organisations/client-links");
  revalidatePath(`/admin/clients/${profileId}`);
  return { success: true };
}

export async function createOrganisationFromClients(
  profileIds: string[],
  raw: { name: unknown; kind: unknown },
  confirmDuplicate = false
): Promise<OrgActionResult> {
  const c = await adminCaller();
  if (!c) return ADMIN_ONLY;
  const ids = Array.from(new Set(profileIds)).filter(isUuid);
  if (ids.length === 0 || ids.length !== profileIds.length) return { error: "Choose at least one client account." };
  const parsed = validateOrganisation({ name: raw.name, kind: raw.kind, lifecycle: "client", lead_source: "existing_client" });
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { data, error } = await c.supabase.rpc("create_organization_from_clients", {
    p_profiles: ids,
    p: { name: parsed.value.name, kind: parsed.value.kind },
    p_confirm_duplicate: confirmDuplicate,
  });
  if (error) {
    if (error.message === "possible_duplicate") {
      return { duplicates: await duplicatesFor(c.supabase, parsed.value, null) };
    }
    return { error: safeError(error, "The organisation could not be created.") };
  }
  refreshOrg(data as string);
  revalidatePath("/admin/organisations/client-links");
  revalidatePath("/admin/clients");
  return { success: true, id: data as string };
}

// ── Do not contact (migration 073) ────────────────────────────────────────────

/**
 * Staff can mark an organisation or contact "do not contact" (with a reason); only an
 * administrator can allow contact again (also with a reason). The database checks both again.
 */
export async function setDoNotContact(
  kind: "organization" | "contact", id: string, on: boolean, reason: string, orgId?: string,
): Promise<OrgActionResult> {
  const c = on ? await staffCaller() : await adminCaller();
  if (!c) return on ? FORBIDDEN : ADMIN_ONLY;
  if ((kind !== "organization" && kind !== "contact") || !isUuid(id)) return { error: "Record not found." };
  const why = (reason ?? "").trim().slice(0, 500);
  if (why.length < 5) return { error: "Give the reason (at least 5 characters)." };
  const { error } = await c.supabase.rpc("set_do_not_contact", { p_kind: kind, p_id: id, p_on: on, p_reason: why });
  if (error) return { error: safeError(error, "The record could not be updated.") };
  refreshOrg(kind === "organization" ? id : orgId && isUuid(orgId) ? orgId : undefined);
  return { success: true };
}
