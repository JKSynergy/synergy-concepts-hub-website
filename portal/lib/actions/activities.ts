"use server";

// Activities and follow-ups (Client Acquisition, Phase 4). Every write goes through a
// SECURITY DEFINER function from migration 062, which checks the caller's role and
// ownership again, enforces the lifecycle and writes history, notices and the audit
// log. These actions check first so people get a clear message, and validate input
// before it reaches SQL. Nothing here sends email, changes an opportunity's stage,
// value or outcome, or sets a next action unless the person explicitly asks.
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { canAdministerBusinessDevelopment, canUseBusinessDevelopment } from "@/lib/security/roles";
import { isUuid } from "@/lib/organisations/validate";
import { todayInKampala } from "@/lib/activities/dates";
import {
  completionPayload, createPayload, validateActivityCreate, validateActivityEdit, validateCompletion, validateLinks,
  validatePreferences, validateReason, validateReopen, validateReschedule,
} from "@/lib/activities/validate";

export type ActivityActionResult = {
  error?: string;
  success?: boolean;
  /** The activity created (or, on completion, the next follow-up created). */
  id?: string | null;
  count?: number;
};

type DbError = { code?: string; message?: string; details?: string | null } | null;

// Readable messages for the rules the database enforces by constraint.
const CONSTRAINT_MESSAGES: Record<string, string> = {
  activities_outcome_required: "Record the outcome of the call or meeting.",
  activities_direction_kind: "Direction applies to calls and emails only.",
  activities_note_not_planned: "A note records something that happened; plan a task or call instead.",
  activities_ends_after_start: "The meeting must end after it starts.",
  activities_time_needs_date: "Choose a date for the time.",
  activity_links_one_target: "Choose one record to link.",
};

const SAFE_CODES = new Set(["23514", "23505", "42501", "P0002", "22023"]);
function safeError(e: DbError, fallback: string): string {
  const constraint = Object.keys(CONSTRAINT_MESSAGES).find((k) => e?.message?.includes(k));
  if (constraint) return CONSTRAINT_MESSAGES[constraint];
  if (e?.code && SAFE_CODES.has(e.code) && e.message && e.message.length < 200 && !e.message.includes("constraint")) {
    return /[.!?]$/.test(e.message) ? e.message : `${e.message}.`;
  }
  // Server log only: code and message, never the error detail (it can contain row values).
  if (e) console.error("activity action failed", e.code ?? "unknown", (e.message ?? "").slice(0, 200));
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
  return canUseBusinessDevelopment(c.role) && c.userId ? c : null;
}

const FORBIDDEN = { error: "You do not have permission to do this." };
const ADMIN_ONLY = { error: "Only an administrator can do this." };
const NOT_FOUND = { error: "Activity not found." };

type Supa = Awaited<ReturnType<typeof createClient>>;
type Current = {
  id: string; kind: string; status: string; owner_id: string; created_by: string | null;
  organization_id: string | null; archived_at: string | null;
};

async function current(supabase: Supa, id: string): Promise<Current | null> {
  const { data } = await supabase
    .from("activities")
    .select("id, kind, status, owner_id, created_by, organization_id, archived_at")
    .eq("id", id)
    .single();
  return (data ?? null) as Current | null;
}

/** Activity pages, the records they appear on, and the navigation count. */
function refresh(a?: { id?: string | null; organization_id?: string | null } | null) {
  revalidatePath("/admin/activities");
  if (a?.id) revalidatePath(`/admin/activities/${a.id}`);
  if (a?.organization_id) revalidatePath(`/admin/organisations/${a.organization_id}`);
  revalidatePath("/admin", "layout");
}

type Gate = { c: NonNullable<Awaited<ReturnType<typeof staffCaller>>>; a: Current } | { error: string };
const isAdmin = (role: string | null) => canAdministerBusinessDevelopment(role);

async function load(id: string): Promise<Gate> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (!isUuid(id)) return NOT_FOUND;
  const a = await current(c.supabase, id);
  if (!a) return NOT_FOUND;
  if (a.archived_at) return { error: "This activity is archived and cannot be changed." };
  return { c, a };
}

// ── Creating and editing ────────────────────────────────────────────────────────

/** Log something that happened (status completed) or plan a follow-up (status planned). */
export async function createActivity(raw: Record<string, unknown>): Promise<ActivityActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  const parsed = validateActivityCreate(raw ?? {}, todayInKampala());
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { data, error } = await c.supabase.rpc("save_activity", { p_id: null, p: createPayload(parsed.value) });
  if (error) return { error: safeError(error, "The activity could not be saved.") };
  const id = data as string;
  refresh({ id, organization_id: parsed.value.organization_id });
  return { success: true, id };
}

/** Edit details. Staff: activities they created or own. Admin: any. */
export async function updateActivity(id: string, raw: Record<string, unknown>): Promise<ActivityActionResult> {
  const g = await load(id);
  if ("error" in g) return g;
  const { c, a } = g;
  if (!isAdmin(c.role) && a.owner_id !== c.userId && a.created_by !== c.userId) return FORBIDDEN;
  const parsed = validateActivityEdit(raw ?? {}, a);
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  if (Object.keys(parsed.value).length === 0) return { success: true };
  const { error } = await c.supabase.rpc("save_activity", { p_id: id, p: parsed.value });
  if (error) return { error: safeError(error, "The activity could not be saved.") };
  refresh(a);
  return { success: true, id };
}

/** Replace the linked contacts, leads and opportunities. Removed links stay on record. */
export async function setActivityLinks(id: string, raw: Record<string, unknown>): Promise<ActivityActionResult> {
  const g = await load(id);
  if ("error" in g) return g;
  const { c, a } = g;
  if (!isAdmin(c.role) && a.owner_id !== c.userId && a.created_by !== c.userId) return FORBIDDEN;
  const parsed = validateLinks(raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { error } = await c.supabase.rpc("set_activity_links", { p_id: id, p: parsed.value });
  if (error) return { error: safeError(error, "The links could not be saved.") };
  refresh(a);
  return { success: true, id };
}

// ── Ownership ──────────────────────────────────────────────────────────────────

/** Staff hand over their own planned follow-ups; an administrator reassigns any. */
export async function assignActivity(id: string, ownerId: string, note?: string): Promise<ActivityActionResult> {
  const g = await load(id);
  if ("error" in g) return g;
  const { c, a } = g;
  if (!isUuid(ownerId)) return { error: "Choose who will own it." };
  if (!isAdmin(c.role) && a.owner_id !== c.userId) {
    return { error: "Only the owner can hand over this follow-up. An administrator can reassign it." };
  }
  if (a.status !== "planned") return { error: "Only a planned follow-up can change owner; reopen it first." };
  const { error } = await c.supabase.rpc("assign_activity", {
    p_id: id, p_owner: ownerId, p_note: typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null,
  });
  if (error) return { error: safeError(error, "The owner could not be changed.") };
  refresh(a);
  return { success: true, id };
}

// ── Lifecycle ──────────────────────────────────────────────────────────────────

export async function rescheduleActivity(id: string, raw: Record<string, unknown>): Promise<ActivityActionResult> {
  const g = await load(id);
  if ("error" in g) return g;
  const { c, a } = g;
  if (!isAdmin(c.role) && a.owner_id !== c.userId) return { error: "Only the owner or an administrator can reschedule this." };
  if (a.status !== "planned") return { error: "Only a planned follow-up can be rescheduled; reopen it first." };
  const parsed = validateReschedule(raw ?? {}, todayInKampala());
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { error } = await c.supabase.rpc("reschedule_activity", {
    p_id: id, p_due_on: parsed.value.due_on, p_due_time: parsed.value.due_time, p_note: parsed.value.note,
  });
  if (error) return { error: safeError(error, "The follow-up could not be rescheduled.") };
  refresh(a);
  return { success: true, id };
}

/** Mark done with an outcome; optionally plan the next follow-up in the same step. */
export async function completeActivity(id: string, raw: Record<string, unknown>): Promise<ActivityActionResult> {
  const g = await load(id);
  if ("error" in g) return g;
  const { c, a } = g;
  if (!isAdmin(c.role) && a.owner_id !== c.userId) return { error: "Only the owner or an administrator can complete this." };
  if (a.status !== "planned") return { error: "This activity is not planned; reopen it first." };
  const parsed = validateCompletion(raw ?? {}, a, todayInKampala());
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { data, error } = await c.supabase.rpc("complete_activity", { p_id: id, p: completionPayload(parsed.value) });
  if (error) return { error: safeError(error, "The activity could not be completed.") };
  refresh(a);
  return { success: true, id: (data as string | null) ?? null };
}

/** The owner, or the creator while it is still planned, or an administrator. A reason is required. */
export async function cancelActivity(id: string, reason: unknown): Promise<ActivityActionResult> {
  const g = await load(id);
  if ("error" in g) return g;
  const { c, a } = g;
  if (!isAdmin(c.role) && a.owner_id !== c.userId && a.created_by !== c.userId) return FORBIDDEN;
  if (a.status !== "planned") return { error: "Only a planned follow-up can be cancelled." };
  const r = validateReason(reason, 5, "Say why it is cancelled");
  if (!r.ok) return { error: r.errors.join(" ") };
  const { error } = await c.supabase.rpc("cancel_activity", { p_id: id, p_reason: r.value });
  if (error) return { error: safeError(error, "The follow-up could not be cancelled.") };
  refresh(a);
  return { success: true, id };
}

/** Decision A7: the owner or an administrator, with a reason and a new due date. */
export async function reopenActivity(id: string, raw: Record<string, unknown>): Promise<ActivityActionResult> {
  const g = await load(id);
  if ("error" in g) return g;
  const { c, a } = g;
  if (!isAdmin(c.role) && a.owner_id !== c.userId) return { error: "Only the owner or an administrator can reopen this." };
  if (a.status === "planned") return { error: "This follow-up is already planned." };
  if (a.kind === "note") return { error: "A note cannot be reopened; add a new follow-up instead." };
  const parsed = validateReopen(raw ?? {}, todayInKampala());
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { error } = await c.supabase.rpc("reopen_activity", {
    p_id: id, p_due_on: parsed.value.due_on, p_due_time: parsed.value.due_time, p_reason: parsed.value.reason,
  });
  if (error) return { error: safeError(error, "The activity could not be reopened.") };
  refresh(a);
  return { success: true, id };
}

/** Decision A4: never deleted; an administrator archives a mistaken record with a reason. */
export async function archiveActivity(id: string, reason: unknown): Promise<ActivityActionResult> {
  const g = await load(id);
  if ("error" in g) return g;
  const { c, a } = g;
  if (!isAdmin(c.role)) return ADMIN_ONLY;
  const r = validateReason(reason, 5, "Say why it is archived");
  if (!r.ok) return { error: r.errors.join(" ") };
  const { error } = await c.supabase.rpc("archive_activity", { p_id: id, p_reason: r.value });
  if (error) return { error: safeError(error, "The activity could not be archived.") };
  refresh(a);
  return { success: true, id };
}

// ── Notices and preferences ─────────────────────────────────────────────────────

/** Mark the caller's own notices read (all of them when no ids are given). */
export async function markNoticesRead(ids?: string[] | null): Promise<ActivityActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  const list = Array.isArray(ids) ? ids.filter((x) => isUuid(x)).slice(0, 500) : null;
  if (Array.isArray(ids) && list && list.length === 0) return { success: true, count: 0 };
  const { data, error } = await c.supabase.rpc("mark_activity_notices_read", { p_ids: list });
  if (error) return { error: safeError(error, "The notices could not be updated.") };
  revalidatePath("/admin/activities");
  revalidatePath("/admin", "layout");
  return { success: true, count: (data as number | null) ?? 0 };
}

/** Own preferences; an administrator may set anyone's. */
export async function saveNotificationPreferences(userId: string | null, raw: Record<string, unknown>): Promise<ActivityActionResult> {
  const c = await staffCaller();
  if (!c) return FORBIDDEN;
  if (userId !== null && !isUuid(userId)) return { error: "Choose a team member." };
  if (userId && userId !== c.userId && !isAdmin(c.role)) return ADMIN_ONLY;
  const parsed = validatePreferences(raw ?? {});
  if (!parsed.ok) return { error: parsed.errors.join(" ") };
  const { error } = await c.supabase.rpc("save_notification_preferences", { p_user: userId, p: parsed.value });
  if (error) return { error: safeError(error, "The settings could not be saved.") };
  revalidatePath("/admin/activities");
  return { success: true };
}
