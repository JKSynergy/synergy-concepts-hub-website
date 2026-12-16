"use server";

// Sales leads and lead qualification (Client Acquisition, Phase 2).
// Every write goes through a SECURITY DEFINER function from migration 055, which
// checks the caller's role again, enforces the qualification rules and writes
// the audit log. These actions check first so people get a clear message, and
// validate input before it reaches SQL. Nothing here creates a sign-in account,
// a client account or an opportunity, or marks anything won.
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { canAdministerBusinessDevelopment, canUseBusinessDevelopment } from "@/lib/security/roles";
import { isUuid } from "@/lib/organisations/validate";
import {
  validateBusinesses, validateFit, validateSalesLead, validateStatusChange,
} from "@/lib/sales-leads/validate";
import { QUALIFICATION_GAPS } from "@/lib/sales-leads/vocab";

export type OpenLead = { id: string; reference: string; title: string; status: string; businesses: string[] };

export type LeadActionResult = {
  error?: string;
  success?: boolean;
  id?: string;
  duplicates?: OpenLead[];
  /** Codes from QUALIFICATION_GAPS when qualification was refused. */
  gaps?: string[];
};

type DbError = { code?: string; message?: string; details?: string | null } | null;

// Readable messages for the rules the database enforces by constraint.
const CONSTRAINT_MESSAGES: Record<string, string> = {
  sales_leads_qualified_gate:
    "A qualified lead must keep its organisation, needs, owner, next action and date, and the Need and Service fit ratings. Change its status first.",
  sales_leads_reason_matches_status: "Choose a reason that matches the status.",
  sales_leads_awaiting_info_has_next_action: "Record the next action (what information is needed) first.",
  sales_leads_budget_amounts: "Check the budget: amounts need a currency and an estimated or confirmed budget.",
  sales_leads_contact_needs_org: "Link an organisation before choosing its contacts.",
  sales_leads_override_has_reason: "Explain why you are overriding the fit band.",
  // Phase 3 (migration 059): a converted business stays on its lead.
  opportunities_lead_business_fk: "A business that already has an opportunity cannot be removed from this lead.",
};

// Messages raised by our own database functions are written for people; any
// other database error is replaced by a generic message.
const SAFE_CODES = new Set(["23514", "23505", "42501", "P0002", "22023"]);
function safeError(e: DbError, fallback: string): string {
  const constraint = Object.keys(CONSTRAINT_MESSAGES).find((k) => e?.message?.includes(k));
  if (constraint) return CONSTRAINT_MESSAGES[constraint];
  if (e?.code && SAFE_CODES.has(e.code) && e.message && e.message.length < 200 && !e.message.includes("constraint")) {
    return e.message;
  }
  // Server log only: code and message, never the error detail (it can contain row values).
  if (e) console.error("sales lead action failed", e.code ?? "unknown", (e.message ?? "").slice(0, 200));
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
const NOT_FOUND = { error: "Lead not found." };

function refresh(id?: string, orgId?: string | null) {
  revalidatePath("/admin/qualification");
  revalidatePath("/admin/leads");
  if (id) revalidatePath(`/admin/qualification/${id}`);
  if (orgId) revalidatePath(`/admin/organisations/${orgId}`);
}

type Supa = Awaited<ReturnType<typeof createClient>>;

async function openLeads(supabase: Supa, org: string | null, businesses: string[] | null, exclude: string | null) {
  if (!org) return [];
  const { data } = await supabase.rpc("find_open_sales_leads", { p_org: org, p_businesses: businesses, p_exclude: exclude });
  return (data ?? []) as OpenLead[];
}

async function currentLead(supabase: Supa, id: string) {
  const { data } = await supabase.from("sales_leads").select("*").eq("id", id).single();
  return (data ?? null) as Record<string, unknown> | null;
}

// ── Create and edit ───────────────────────────────────────────────────────────

/**
 * Create a lead (id null) or edit one. On edit, only the fields sent are changed:
 * the rest are taken from the current lead, so each section can be saved alone.
 */
export async function saveSalesLead(
  id: string | null,
  raw: Record<string, unknown>,
  confirmDuplicate = false
): Promise<LeadActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (id !== null && !isUuid(id)) return NOT_FOUND;
  let input = raw;
  let orgId: string | null = null;
  if (id !== null) {
    const current = await currentLead(c.supabase, id);
    if (!current) return NOT_FOUND;
    orgId = (current.organization_id as string | null) ?? null;
    const { businesses: _ignored, organization_id: _org, ...rest } = raw;
    void _ignored;
    void _org;
    input = { ...current, ...rest };
  }
  const parsed = validateSalesLead(input, { creating: id === null });
  if (!parsed.ok) return { error: parsed.errors.join(" ") };

  const { data, error } = await c.supabase.rpc("save_sales_lead", { p_id: id, p: parsed.value, p_confirm_duplicate: confirmDuplicate });
  if (error) {
    if (error.message === "possible_duplicate") {
      const codes = parsed.value.businesses?.map((b) => b.business) ?? null;
      return { duplicates: await openLeads(c.supabase, parsed.value.organization_id, codes, id) };
    }
    return { error: safeError(error, "The lead could not be saved.") };
  }
  refresh(data as string, orgId ?? parsed.value.organization_id);
  return { success: true, id: data as string };
}

/** Open the sales lead for a website enquiry, creating it the first time. Safe to repeat. */
export async function startQualificationFromEnquiry(enquiryId: string): Promise<LeadActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(enquiryId)) return { error: "Enquiry not found." };
  const { data, error } = await c.supabase.rpc("start_sales_lead_from_enquiry", { p_enquiry: enquiryId });
  if (error) return { error: safeError(error, "Qualification could not be started.") };
  refresh(data as string);
  return { success: true, id: data as string };
}

// ── Organisation and contact ──────────────────────────────────────────────────

export async function linkSalesLeadOrganisation(
  id: string,
  orgId: string | null,
  opts: { addEnquirer?: boolean; confirmDuplicate?: boolean } = {}
): Promise<LeadActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  if (orgId !== null && !isUuid(orgId)) return { error: "Choose an organisation." };
  const before = await currentLead(c.supabase, id);
  const { data, error } = await c.supabase.rpc("link_sales_lead_organization", {
    p_id: id,
    p_org: orgId,
    p_add_enquirer: opts.addEnquirer === true,
    p_confirm_duplicate: opts.confirmDuplicate === true,
  });
  if (error) {
    if (error.message === "possible_duplicate") return { duplicates: await openLeads(c.supabase, orgId, null, id) };
    return { error: safeError(error, "The organisation could not be linked.") };
  }
  refresh(id, orgId);
  if (before?.organization_id) revalidatePath(`/admin/organisations/${before.organization_id}`);
  if (opts.addEnquirer) revalidatePath("/admin/contacts");
  return { success: true, id: (data as string | null) ?? undefined };
}

// ── Businesses ───────────────────────────────────────────────────────────────

export async function setSalesLeadBusinesses(id: string, raw: unknown): Promise<LeadActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  const parsed = validateBusinesses(raw);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { error } = await c.supabase.rpc("set_sales_lead_businesses", { p_id: id, p: parsed.value });
  if (error) return { error: safeError(error, "The businesses could not be saved.") };
  refresh(id);
  return { success: true };
}

// ── Status ──────────────────────────────────────────────────────────────────

export async function setSalesLeadStatus(
  id: string,
  raw: { status: unknown; reason?: unknown; note?: unknown }
): Promise<LeadActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  const current = await currentLead(c.supabase, id);
  if (!current) return NOT_FOUND;
  const parsed = validateStatusChange(raw, current.status as string);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { error } = await c.supabase.rpc("set_sales_lead_status", {
    p_id: id,
    p_status: parsed.value.status,
    p_reason: parsed.value.reason,
    p_note: parsed.value.note,
  });
  if (error) {
    if (error.message === "not_ready_to_qualify") {
      const gaps = (error.details ?? "").split(",").filter(Boolean);
      return { error: `Still needed to qualify: ${gaps.map((g) => QUALIFICATION_GAPS[g] ?? g).join("; ")}.`, gaps };
    }
    return { error: safeError(error, "The status could not be changed.") };
  }
  refresh(id, current.organization_id as string | null);
  return { success: true };
}

// ── Fit assessment ───────────────────────────────────────────────────────────

export async function setSalesLeadFit(id: string, raw: Record<string, unknown>): Promise<LeadActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  const parsed = validateFit(raw);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { error } = await c.supabase.rpc("set_sales_lead_fit", { p_id: id, p: parsed.value });
  if (error) return { error: safeError(error, "The fit assessment could not be saved.") };
  refresh(id);
  return { success: true };
}

export async function verifySalesLeadInfo(id: string): Promise<LeadActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  const { error } = await c.supabase.rpc("verify_sales_lead_info", { p_id: id });
  if (error) return { error: safeError(error, "The lead could not be updated.") };
  refresh(id);
  return { success: true };
}

// ── Archive (admin) ───────────────────────────────────────────────────────────

export async function setSalesLeadArchived(id: string, archive: boolean): Promise<LeadActionResult> {
  const c = await adminCaller();
  if (!c) return ADMIN_ONLY;
  if (!isUuid(id)) return NOT_FOUND;
  const { error } = await c.supabase.rpc("archive_sales_lead", { p_id: id, p_archive: archive });
  if (error) return { error: safeError(error, "The lead could not be updated.") };
  refresh(id);
  return { success: true };
}

// ── Priority (migration 073) ──────────────────────────────────────────────────

/** 1 (low) to 5 (high), or null to clear. */
export async function setSalesLeadPriority(id: string, priority: number | null): Promise<LeadActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  if (priority !== null && !(Number.isInteger(priority) && priority >= 1 && priority <= 5)) {
    return { error: "Priority runs from 1 (low) to 5 (high)." };
  }
  const { error } = await c.supabase.rpc("set_sales_lead_priority", { p_id: id, p_priority: priority });
  if (error) return { error: safeError(error, "The lead could not be updated.") };
  refresh(id);
  return { success: true };
}
