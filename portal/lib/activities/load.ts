// Server-side loading for activities and follow-ups. Reads run as the signed-in
// user, so RLS applies (admin and staff only; finance and clients read nothing).
// Timelines use activity_ids_for (migration 062), which returns each activity once
// however many links it has, and includes merged organisation sources (A14).
import type { createClient } from "@/lib/supabase/server";
import { dueState, formatDue, formatMoment } from "./dates.ts";

type Supa = Awaited<ReturnType<typeof createClient>>;
export type Person = { id: string; name: string };

export type LinkRef = { kind: "contact" | "lead" | "opportunity" | "tender"; id: string; label: string; href: string; removed?: boolean };

export type ActivityRow = {
  id: string;
  reference: string;
  kind: string;
  direction: string | null;
  status: string;
  subject: string;
  details: string | null;
  priority: string;
  business: string | null;
  organization_id: string | null;
  organisation: string | null;
  owner_id: string;
  owner: string;
  created_by: string | null;
  creator: string;
  due_on: string | null;
  due_time: string | null;
  due_at: string | null;
  occurred_at: string | null;
  starts_at: string | null;
  ends_at: string | null;
  outcome: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  reschedule_count: number;
  follows_activity_id: string | null;
  archived_at: string | null;
  archive_reason: string | null;
  created_at: string;
  links: LinkRef[];
};

const COLUMNS =
  "id, reference, kind, direction, status, subject, details, priority, business, organization_id, owner_id, created_by, due_on, due_time, due_at, occurred_at, starts_at, ends_at, outcome, completed_at, cancelled_at, cancel_reason, reschedule_count, follows_activity_id, archived_at, archive_reason, created_at";

export type ActivityQuery = {
  ids?: string[];
  owner?: string;
  createdOrOwnedBy?: string;
  status?: string[];
  dueOnOrBefore?: string;
  includeArchived?: boolean;
  order?: "due" | "recent";
  limit?: number;
};

/** Activities with names and active links resolved. */
export async function loadActivities(supabase: Supa, people: Person[], q: ActivityQuery = {}): Promise<ActivityRow[]> {
  if (q.ids && q.ids.length === 0) return [];
  let query = supabase.from("activities").select(COLUMNS);
  if (q.ids) query = query.in("id", q.ids.slice(0, 1000));
  if (q.owner) query = query.eq("owner_id", q.owner);
  if (q.createdOrOwnedBy) query = query.or(`owner_id.eq.${q.createdOrOwnedBy},created_by.eq.${q.createdOrOwnedBy}`);
  if (q.status?.length) query = query.in("status", q.status);
  if (q.dueOnOrBefore) query = query.lte("due_on", q.dueOnOrBefore);
  if (!q.includeArchived) query = query.is("archived_at", null);
  query = q.order === "due"
    ? query.order("due_at", { ascending: true, nullsFirst: false }).order("created_at", { ascending: true })
    : query.order("created_at", { ascending: false });
  const { data } = await query.limit(q.limit ?? 500);
  const list = (data ?? []) as Omit<ActivityRow, "organisation" | "owner" | "creator" | "links">[];
  if (list.length === 0) return [];
  return resolve(supabase, people, list);
}

async function resolve(
  supabase: Supa, people: Person[], list: Omit<ActivityRow, "organisation" | "owner" | "creator" | "links">[]
): Promise<ActivityRow[]> {
  const ids = list.map((a) => a.id);
  const orgIds = [...new Set(list.map((a) => a.organization_id).filter(Boolean))] as string[];
  const [{ data: orgs }, { data: linkRows }] = await Promise.all([
    orgIds.length ? supabase.from("organizations").select("id, name").in("id", orgIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    supabase.from("activity_links").select("activity_id, contact_id, sales_lead_id, opportunity_id, tender_id").in("activity_id", ids).is("removed_at", null),
  ]);
  const links = linkRows ?? [];
  const contactIds = [...new Set(links.map((l) => l.contact_id).filter(Boolean))] as string[];
  const leadIds = [...new Set(links.map((l) => l.sales_lead_id).filter(Boolean))] as string[];
  const oppIds = [...new Set(links.map((l) => l.opportunity_id).filter(Boolean))] as string[];
  const tenderIds = [...new Set(links.map((l) => l.tender_id).filter(Boolean))] as string[];
  const empty = Promise.resolve({ data: [] as Record<string, string>[] });
  const [{ data: contacts }, { data: leads }, { data: opps }, { data: tenders }] = await Promise.all([
    contactIds.length ? supabase.from("organization_contacts").select("id, full_name").in("id", contactIds) : empty,
    leadIds.length ? supabase.from("sales_leads").select("id, reference, title").in("id", leadIds) : empty,
    oppIds.length ? supabase.from("opportunities").select("id, reference, title").in("id", oppIds) : empty,
    tenderIds.length ? supabase.from("tenders").select("id, reference, title").in("id", tenderIds) : empty,
  ]);
  const orgName = new Map((orgs ?? []).map((o) => [o.id, o.name as string]));
  const contactName = new Map((contacts ?? []).map((c) => [c.id, c.full_name as string]));
  const leadName = new Map((leads ?? []).map((l) => [l.id, `${l.reference} · ${l.title}`]));
  const oppName = new Map((opps ?? []).map((o) => [o.id, `${o.reference} · ${o.title}`]));
  const tenderName = new Map((tenders ?? []).map((t) => [t.id, `${t.reference} · ${t.title}`]));
  const personName = new Map(people.map((p) => [p.id, p.name]));
  const linksBy = new Map<string, LinkRef[]>();
  for (const l of links) {
    const ref: LinkRef | null = l.contact_id
      ? { kind: "contact", id: l.contact_id, label: contactName.get(l.contact_id) ?? "Contact", href: `/admin/contacts/${l.contact_id}` }
      : l.sales_lead_id
        ? { kind: "lead", id: l.sales_lead_id, label: leadName.get(l.sales_lead_id) ?? "Lead", href: `/admin/qualification/${l.sales_lead_id}` }
        : l.opportunity_id
          ? { kind: "opportunity", id: l.opportunity_id, label: oppName.get(l.opportunity_id) ?? "Opportunity", href: `/admin/pipeline/${l.opportunity_id}` }
          : l.tender_id
            ? { kind: "tender", id: l.tender_id, label: tenderName.get(l.tender_id) ?? "Tender", href: `/admin/tenders/${l.tender_id}` }
            : null;
    if (ref) linksBy.set(l.activity_id, [...(linksBy.get(l.activity_id) ?? []), ref]);
  }
  const who = (id: string | null) => (id ? personName.get(id) ?? "A former team member" : "System");
  return list.map((a) => ({
    ...a,
    reschedule_count: Number(a.reschedule_count ?? 0),
    organisation: a.organization_id ? orgName.get(a.organization_id) ?? null : null,
    owner: who(a.owner_id),
    creator: who(a.created_by),
    links: linksBy.get(a.id) ?? [],
  }));
}

export type TimelineKind = "organization" | "contact" | "sales_lead" | "opportunity" | "tender";

/** Every activity about a record (no duplicates), newest first, archived excluded. */
export async function loadTimeline(supabase: Supa, people: Person[], kind: TimelineKind, id: string): Promise<ActivityRow[]> {
  const { data, error } = await supabase.rpc("activity_ids_for", { p_kind: kind, p_id: id });
  if (error || !Array.isArray(data)) return [];
  const rows = await loadActivities(supabase, people, { ids: data as string[], limit: 1000 });
  return sortTimeline(rows);
}

/** Planned first (soonest due), then what happened (most recent first), then cancelled. */
export function sortTimeline(rows: ActivityRow[]): ActivityRow[] {
  const when = (a: ActivityRow) => Date.parse(a.occurred_at ?? a.cancelled_at ?? a.created_at);
  const planned = rows.filter((a) => a.status === "planned").sort((a, b) => Date.parse(a.due_at ?? "9999-12-31") - Date.parse(b.due_at ?? "9999-12-31"));
  const rest = rows.filter((a) => a.status !== "planned").sort((a, b) => when(b) - when(a));
  return [...planned, ...rest];
}

/** Columns returned by the activity_summaries RPC (migration 062). */
type SummaryRow = {
  record_id: string;
  next_activity_id: string | null;
  next_subject: string | null;
  next_due_at: string | null;
  next_due_on: string | null;
  next_owner: string | null;
  open_count: number;
  overdue_count: number;
  last_activity_id: string | null;
  last_kind: string | null;
  last_occurred_at: string | null;
};

/** A summary row plus the next follow-up's time and the last interaction's subject. */
export type Summary = SummaryRow & {
  next_due_time: string | null;
  last_subject: string | null;
};

/**
 * Next follow-up and last interaction per lead or opportunity, for the lists (A16). The RPC
 * returns the ids; the due time and the last subject are read from `activities` (RLS-checked)
 * so a timed follow-up turns overdue at its time, not at the end of the day.
 */
export async function loadSummaries(supabase: Supa, kind: "opportunity" | "sales_lead" | "tender", ids: string[]): Promise<Map<string, Summary>> {
  if (ids.length === 0) return new Map();
  const { data } = await supabase.rpc("activity_summaries", { p_kind: kind, p_ids: ids.slice(0, 2000) });
  const rows = (data ?? []) as SummaryRow[];
  const wanted = [...new Set(rows.flatMap((r) => [r.next_activity_id, r.last_activity_id]).filter((v): v is string => !!v))];
  const detail = new Map<string, { subject: string; due_time: string | null }>();
  for (let i = 0; i < wanted.length; i += 500) {
    const { data: acts } = await supabase.from("activities").select("id, subject, due_time").in("id", wanted.slice(i, i + 500));
    for (const a of (acts ?? []) as { id: string; subject: string; due_time: string | null }[]) detail.set(a.id, a);
  }
  return new Map(rows.map((r) => [r.record_id, {
    ...r,
    next_due_time: r.next_activity_id ? detail.get(r.next_activity_id)?.due_time ?? null : null,
    last_subject: r.last_activity_id ? detail.get(r.last_activity_id)?.subject ?? null : null,
  }]));
}

/** A list cell for the next follow-up, computed on the server at page load (Kampala time). */
export type FollowUpCell = { id: string; subject: string; due: string; state: "overdue" | "today" | "upcoming" | null; open: number } | null;
export function followUpCell(s: Summary | undefined, now: Date = new Date()): FollowUpCell {
  if (!s?.next_activity_id) return null;
  return {
    id: s.next_activity_id,
    subject: s.next_subject ?? "",
    due: formatDue(s.next_due_on, s.next_due_time),
    state: dueState("planned", s.next_due_on, s.next_due_time, now),
    open: Number(s.open_count ?? 0),
  };
}

/** "Last interaction" cell: the most recent completed activity, computed on the server. */
export type LastCell = { id: string; subject: string; kind: string; at: string } | null;
export function lastCell(s: Summary | undefined): LastCell {
  if (!s?.last_activity_id) return null;
  return { id: s.last_activity_id, subject: s.last_subject || "Activity", kind: s.last_kind ?? "", at: s.last_occurred_at ? formatMoment(s.last_occurred_at) : "" };
}

/** Pickers for the activity form: organisations, and their contacts, leads and opportunities. */
export type PickerData = {
  organisations: { id: string; name: string }[];
  contacts: { id: string; label: string; organization_id: string }[];
  leads: { id: string; label: string; organization_id: string | null }[];
  opportunities: { id: string; label: string; organization_id: string; business: string }[];
  /** Open, non-archived tenders (Phase 5); an activity may link only to its organisation's tenders. */
  tenders: { id: string; label: string; organization_id: string }[];
};

export async function loadPickers(supabase: Supa, organisationId?: string | null): Promise<PickerData> {
  let orgQ = supabase.from("organizations").select("id, name").is("archived_at", null).is("merged_into_id", null).order("name").limit(2000);
  let contactQ = supabase.from("organization_contacts").select("id, full_name, job_title, organization_id").is("archived_at", null).order("full_name").limit(3000);
  let leadQ = supabase.from("sales_leads").select("id, reference, title, organization_id").is("archived_at", null).order("created_at", { ascending: false }).limit(2000);
  let oppQ = supabase.from("opportunities").select("id, reference, title, organization_id, business").order("created_at", { ascending: false }).limit(2000);
  let tenderQ = supabase.from("tenders").select("id, reference, title, organization_id").is("archived_at", null).order("created_at", { ascending: false }).limit(2000);
  if (organisationId) {
    orgQ = orgQ.eq("id", organisationId);
    contactQ = contactQ.eq("organization_id", organisationId);
    leadQ = leadQ.eq("organization_id", organisationId);
    oppQ = oppQ.eq("organization_id", organisationId);
    tenderQ = tenderQ.eq("organization_id", organisationId);
  }
  const [{ data: orgs }, { data: contacts }, { data: leads }, { data: opps }, { data: tenders }] =
    await Promise.all([orgQ, contactQ, leadQ, oppQ, tenderQ]);
  return {
    organisations: (orgs ?? []).map((o) => ({ id: o.id, name: o.name })),
    contacts: (contacts ?? []).map((c) => ({ id: c.id, label: c.job_title ? `${c.full_name}, ${c.job_title}` : c.full_name, organization_id: c.organization_id })),
    leads: (leads ?? []).map((l) => ({ id: l.id, label: `${l.reference} · ${l.title}`, organization_id: l.organization_id })),
    opportunities: (opps ?? []).map((o) => ({ id: o.id, label: `${o.reference} · ${o.title}`, organization_id: o.organization_id, business: o.business })),
    tenders: (tenders ?? []).map((t) => ({ id: t.id, label: `${t.reference} · ${t.title}`, organization_id: t.organization_id })),
  };
}
