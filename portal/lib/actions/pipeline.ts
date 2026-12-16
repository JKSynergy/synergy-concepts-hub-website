"use server";

// Sales pipeline (Client Acquisition, Phase 3). Every write goes through a
// SECURITY DEFINER function from migration 058, which checks the caller's role
// again, enforces the stage rules and entry criteria, and writes the audit log.
// These actions check first so people get a clear message, and validate input
// before it reaches SQL. Nothing here creates a sign-in account, client, project,
// agreement, booking, quotation, invoice or payment, and winning changes nothing
// outside the opportunity.
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { canAdministerBusinessDevelopment, canUseBusinessDevelopment } from "@/lib/security/roles";
import { isUuid } from "@/lib/organisations/validate";
import { todayInKampala } from "@/lib/sales-leads/dates";
import { STAGE_GAPS, isStage } from "@/lib/pipeline/stages";
import {
  validateConversion, validateOpportunityEdit, validatePeople, validateReopen, validateStageMove, validateValue,
} from "@/lib/pipeline/validate";

export type PipelineActionResult = {
  error?: string;
  success?: boolean;
  /** Codes from STAGE_GAPS when a stage change was refused. */
  gaps?: string[];
  /** Business codes that already had an opportunity (conversion refused, nothing created). */
  existing?: string[];
  created?: { id: string; reference: string; business: string }[];
};

export type ConversionPreview = {
  lead_id: string;
  reference: string;
  organization_id: string | null;
  eligible: boolean;
  problems: string[];
  rows: {
    business: string;
    business_name: string;
    is_primary: boolean;
    services: string | null;
    existing_id: string | null;
    existing_reference: string | null;
    title: string;
    description: string | null;
    contact_id: string | null;
    owner_id: string | null;
    value_status: string;
    estimated_value: number | null;
    currency: string | null;
    expected_close_on: string | null;
    next_action: string | null;
    next_action_on: string | null;
  }[];
};

type DbError = { code?: string; message?: string; details?: string | null } | null;

// Readable messages for the rules the database enforces by constraint.
const CONSTRAINT_MESSAGES: Record<string, string> = {
  opportunities_worked_stage: "Once past Opened, an opportunity needs an owner and a next action with a date.",
  opportunities_needs_described: "From Needs confirmed, describe what they need (20 characters or more).",
  opportunities_proposal_valued: "From Proposal submitted, an opportunity needs a value and an expected close date.",
  opportunities_won_confirmed: "A won opportunity needs its agreed value.",
  opportunities_value_rules: "Check the value: amounts need a currency and must match the value status.",
  opportunities_one_per_lead_business: "This lead already has an opportunity for that business.",
  opportunities_other_needs_note: "Explain the reason in the note.",
};

const SAFE_CODES = new Set(["23514", "23505", "42501", "P0002", "22023"]);
function safeError(e: DbError, fallback: string): string {
  const constraint = Object.keys(CONSTRAINT_MESSAGES).find((k) => e?.message?.includes(k));
  if (constraint) return CONSTRAINT_MESSAGES[constraint];
  if (e?.code && SAFE_CODES.has(e.code) && e.message && e.message.length < 200 && !e.message.includes("constraint")) {
    return e.message;
  }
  // Server log only: code and message, never the error detail (it can contain row values).
  if (e) console.error("pipeline action failed", e.code ?? "unknown", (e.message ?? "").slice(0, 200));
  return fallback;
}

async function caller() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { supabase, role: null as string | null, userId: null as string | null };
  const { data: profile } = await supabase.from("profiles").select("role, archived_at").eq("id", user.id).single();
  const role = profile && !profile.archived_at ? (profile.role as string) : null;
  return { supabase, role, userId: user.id };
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
const NOT_FOUND = { error: "Opportunity not found." };

type Supa = Awaited<ReturnType<typeof createClient>>;

async function current(supabase: Supa, id: string) {
  const { data } = await supabase
    .from("opportunities")
    .select("id, sales_lead_id, organization_id, owner_id, value_status, stage, outcome")
    .eq("id", id)
    .single();
  return (data ?? null) as {
    id: string; sales_lead_id: string; organization_id: string; owner_id: string | null;
    value_status: string; stage: string; outcome: string;
  } | null;
}

function refresh(o?: { id?: string; sales_lead_id?: string | null; organization_id?: string | null } | null) {
  revalidatePath("/admin/pipeline");
  revalidatePath("/admin/pipeline/board");
  if (o?.id) revalidatePath(`/admin/pipeline/${o.id}`);
  if (o?.sales_lead_id) revalidatePath(`/admin/qualification/${o.sales_lead_id}`);
  if (o?.organization_id) revalidatePath(`/admin/organisations/${o.organization_id}`);
}

function gapsError(error: DbError, prefix: string): PipelineActionResult {
  const gaps = (error?.details ?? "").split(",").filter(Boolean);
  return { error: `${prefix}: ${gaps.map((g) => STAGE_GAPS[g] ?? g).join("; ")}.`, gaps };
}

// ── Conversion ─────────────────────────────────────────────────────────────────

/** What converting this lead would create. Read only. */
export async function previewConversion(leadId: string): Promise<{ error?: string; preview?: ConversionPreview }> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(leadId)) return { error: "Lead not found." };
  const { data, error } = await c.supabase.rpc("preview_opportunities_from_lead", { p_lead: leadId });
  if (error) return { error: safeError(error, "The lead could not be checked.") };
  return { preview: data as ConversionPreview };
}

/** One opportunity per chosen business. All or nothing; a repeat creates nothing. */
export async function convertLeadToOpportunities(leadId: string, rawRows: unknown): Promise<PipelineActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(leadId)) return { error: "Lead not found." };
  const parsed = validateConversion(rawRows);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { data, error } = await c.supabase.rpc("create_opportunities_from_lead", { p_lead: leadId, p_rows: parsed.value });
  if (error) {
    if (error.message === "opportunity_exists") {
      const existing = (error.details ?? "").split(",").filter(Boolean);
      return {
        error: "An opportunity already exists for one of these businesses, so nothing was created. The list has been refreshed.",
        existing,
      };
    }
    return { error: safeError(error, "The opportunities could not be created.") };
  }
  const created = (data ?? []) as PipelineActionResult["created"];
  const { data: lead } = await c.supabase.from("sales_leads").select("organization_id").eq("id", leadId).single();
  refresh({ sales_lead_id: leadId, organization_id: (lead?.organization_id as string | null) ?? null });
  return { success: true, created };
}

// ── Editing ────────────────────────────────────────────────────────────────────

export async function saveOpportunity(id: string, raw: Record<string, unknown>): Promise<PipelineActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  const o = await current(c.supabase, id);
  if (!o) return NOT_FOUND;
  const parsed = validateOpportunityEdit(raw);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  if (Object.keys(parsed.value).length === 0) return { success: true };
  const { error } = await c.supabase.rpc("save_opportunity", { p_id: id, p: parsed.value });
  if (error) return { error: safeError(error, "The opportunity could not be saved.") };
  refresh(o);
  return { success: true };
}

export async function setOpportunityValue(id: string, raw: Record<string, unknown>): Promise<PipelineActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  const o = await current(c.supabase, id);
  if (!o) return NOT_FOUND;
  if (o.outcome !== "open") return { error: "The value of a closed opportunity cannot change. An administrator can reopen it." };
  const parsed = validateValue(raw, { revising: o.value_status !== "unknown" });
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const v = parsed.value;
  const { error } = await c.supabase.rpc("set_opportunity_value", {
    p_id: id, p_status: v.status, p_estimated: v.estimated, p_confirmed: v.confirmed, p_currency: v.currency, p_note: v.note,
  });
  if (error) return { error: safeError(error, "The value could not be saved.") };
  refresh(o);
  return { success: true };
}

// ── Stages ─────────────────────────────────────────────────────────────────────

export async function moveOpportunity(id: string, raw: Record<string, unknown>): Promise<PipelineActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  const o = await current(c.supabase, id);
  if (!o) return NOT_FOUND;
  const parsed = validateStageMove(raw, todayInKampala());
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const m = parsed.value;
  const p: Record<string, string> = {};
  if (m.actual_close_on) p.actual_close_on = m.actual_close_on;
  if (m.confirmed_value) p.confirmed_value = m.confirmed_value;
  if (m.currency) p.currency = m.currency;
  const { error } = await c.supabase.rpc("set_opportunity_stage", {
    p_id: id, p_stage: m.stage, p_reason: m.reason, p_note: m.note, p,
  });
  if (error) {
    if (error.message === "not_ready_for_stage") return gapsError(error, "Still needed for this stage");
    if (error.message === "transition_not_allowed") {
      return { error: "This move is not permitted. An administrator manages the permitted moves." };
    }
    return { error: safeError(error, "The stage could not be changed.") };
  }
  refresh(o);
  return { success: true };
}

/** What a stage still needs, for the Move dialog. Read only. */
export async function stageGaps(id: string, stage: string): Promise<{ error?: string; gaps?: string[] }> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id) || !isStage(stage)) return NOT_FOUND;
  const { data, error } = await c.supabase.rpc("opportunity_stage_gaps", { p_id: id, p_stage: stage });
  if (error) return { error: safeError(error, "The opportunity could not be checked.") };
  return { gaps: (data ?? []) as string[] };
}

export async function reopenOpportunity(id: string, raw: Record<string, unknown>): Promise<PipelineActionResult> {
  const c = await adminCaller();
  if (!c) return ADMIN_ONLY;
  if (!isUuid(id)) return NOT_FOUND;
  const o = await current(c.supabase, id);
  if (!o) return NOT_FOUND;
  const parsed = validateReopen(raw);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { error } = await c.supabase.rpc("reopen_opportunity", {
    p_id: id, p_stage: parsed.value.stage, p_reason: parsed.value.reason,
  });
  if (error) {
    if (error.message === "not_ready_for_stage") return gapsError(error, "Still needed to reopen at that stage");
    if (error.message === "delivery_started") {
      return { error: "This opportunity has an accepted proposal or delivery records (project or agreement), so it stays won." };
    }
    return { error: safeError(error, "The opportunity could not be reopened.") };
  }
  refresh(o);
  return { success: true };
}

// ── Ownership and collaborators ─────────────────────────────────────────────────

/** Staff: only while unassigned (claim, or assign a colleague). Admin: any time. */
export async function assignOpportunityOwner(id: string, ownerId: string | null, note?: string): Promise<PipelineActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  if (ownerId !== null && !isUuid(ownerId)) return { error: "Choose a team member." };
  const o = await current(c.supabase, id);
  if (!o) return NOT_FOUND;
  if (o.owner_id && o.owner_id !== ownerId && !canAdministerBusinessDevelopment(c.role)) {
    return { error: "Only an administrator can reassign an opportunity that already has an owner." };
  }
  const { error } = await c.supabase.rpc("assign_opportunity_owner", {
    p_id: id, p_owner: ownerId, p_note: typeof note === "string" ? note.slice(0, 2000) : null,
  });
  if (error) return { error: safeError(error, "The owner could not be changed.") };
  refresh(o);
  return { success: true };
}

export async function claimOpportunity(id: string): Promise<PipelineActionResult> {
  const c = await staffCaller();
  if (!c?.userId) return FORBIDDEN;
  return assignOpportunityOwner(id, c.userId);
}

export async function setOpportunityCollaborators(id: string, raw: unknown): Promise<PipelineActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  const o = await current(c.supabase, id);
  if (!o) return NOT_FOUND;
  const parsed = validatePeople(raw);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { error } = await c.supabase.rpc("set_opportunity_collaborators", { p_id: id, p_people: parsed.value });
  if (error) return { error: safeError(error, "The collaborators could not be saved.") };
  refresh(o);
  return { success: true };
}

// ── Transition configuration (admin) ──────────────────────────────────────────

export async function setStageTransition(
  from: string, to: string, allowed: boolean, noteRequired: boolean
): Promise<PipelineActionResult> {
  const c = await adminCaller();
  if (!c) return ADMIN_ONLY;
  if (!isStage(from) || !isStage(to) || typeof allowed !== "boolean" || typeof noteRequired !== "boolean") {
    return { error: "There is no such move between stages." };
  }
  const { error } = await c.supabase.rpc("set_opportunity_transition", {
    p_from: from, p_to: to, p_allowed: allowed, p_note_required: noteRequired,
  });
  if (error) return { error: safeError(error, "The move could not be changed.") };
  revalidatePath("/admin/pipeline/stages");
  refresh();
  return { success: true };
}
