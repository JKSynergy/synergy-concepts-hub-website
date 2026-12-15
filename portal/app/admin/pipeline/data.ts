// Server-side loading for the pipeline screens. Reads run as the signed-in user,
// so RLS applies (admin and staff only).
import type { createClient } from "@/lib/supabase/server";
import type { FollowUpCell, LastCell } from "@/lib/activities/load";

type Supa = Awaited<ReturnType<typeof createClient>>;

export type OpportunityRow = {
  id: string;
  reference: string;
  title: string;
  business: string;
  stage: string;
  outcome: string;
  outcome_reason: string | null;
  sales_lead_id: string;
  organization_id: string;
  organisation: string | null;
  contact: string | null;
  owner_id: string | null;
  owner: string | null;
  collaborator_ids: string[];
  value_status: string;
  estimated_value: number | null;
  confirmed_value: number | null;
  currency: string | null;
  expected_close_on: string | null;
  actual_close_on: string | null;
  next_action: string | null;
  next_action_on: string | null;
  created_at: string;
  /** Phase 4 list columns (A16), set by the pipeline page from activity_summaries. */
  follow_up?: FollowUpCell;
  last?: LastCell;
};

const COLUMNS =
  "id, reference, title, business, stage, outcome, outcome_reason, sales_lead_id, organization_id, contact_id, owner_id, value_status, estimated_value, confirmed_value, currency, expected_close_on, actual_close_on, next_action, next_action_on, created_at";

/** Opportunities with names resolved. Filter by lead or organisation for the sections. */
export async function loadOpportunities(
  supabase: Supa,
  people: { id: string; name: string }[],
  by: { lead?: string; organisation?: string } = {}
): Promise<OpportunityRow[]> {
  let q = supabase.from("opportunities").select(COLUMNS).order("created_at", { ascending: false }).limit(2000);
  if (by.lead) q = q.eq("sales_lead_id", by.lead);
  if (by.organisation) q = q.eq("organization_id", by.organisation);
  const { data } = await q;
  const list = data ?? [];
  if (list.length === 0) return [];
  const ids = list.map((o) => o.id);
  const orgIds = [...new Set(list.map((o) => o.organization_id))];
  const contactIds = [...new Set(list.map((o) => o.contact_id).filter(Boolean))] as string[];
  const [{ data: orgs }, { data: contacts }, { data: collabs }] = await Promise.all([
    supabase.from("organizations").select("id, name").in("id", orgIds),
    contactIds.length
      ? supabase.from("organization_contacts").select("id, full_name").in("id", contactIds)
      : Promise.resolve({ data: [] as { id: string; full_name: string }[] }),
    supabase.from("opportunity_collaborators").select("opportunity_id, profile_id").in("opportunity_id", ids),
  ]);
  const orgName = new Map((orgs ?? []).map((o) => [o.id, o.name as string]));
  const contactName = new Map((contacts ?? []).map((c) => [c.id, c.full_name as string]));
  const personName = new Map(people.map((p) => [p.id, p.name]));
  const collabBy = new Map<string, string[]>();
  for (const c of collabs ?? []) collabBy.set(c.opportunity_id, [...(collabBy.get(c.opportunity_id) ?? []), c.profile_id]);
  return list.map((o) => ({
    id: o.id,
    reference: o.reference,
    title: o.title,
    business: o.business,
    stage: o.stage,
    outcome: o.outcome,
    outcome_reason: o.outcome_reason,
    sales_lead_id: o.sales_lead_id,
    organization_id: o.organization_id,
    organisation: orgName.get(o.organization_id) ?? null,
    contact: o.contact_id ? contactName.get(o.contact_id) ?? null : null,
    owner_id: o.owner_id,
    owner: o.owner_id ? personName.get(o.owner_id) ?? "Former team member" : null,
    collaborator_ids: collabBy.get(o.id) ?? [],
    value_status: o.value_status,
    estimated_value: o.estimated_value === null ? null : Number(o.estimated_value),
    confirmed_value: o.confirmed_value === null ? null : Number(o.confirmed_value),
    currency: o.currency,
    expected_close_on: o.expected_close_on,
    actual_close_on: o.actual_close_on,
    next_action: o.next_action,
    next_action_on: o.next_action_on,
    created_at: o.created_at,
  }));
}

export type TransitionRow = {
  from_stage: string;
  to_stage: string;
  kind: "forward" | "backward" | "win" | "finish";
  allowed: boolean;
  note_required: boolean;
  adjustable: boolean;
  updated_by: string | null;
  updated_at: string;
};

export async function loadTransitions(supabase: Supa): Promise<TransitionRow[]> {
  const { data } = await supabase
    .from("opportunity_stage_transitions")
    .select("from_stage, to_stage, kind, allowed, note_required, adjustable, updated_by, updated_at");
  return (data ?? []) as TransitionRow[];
}
