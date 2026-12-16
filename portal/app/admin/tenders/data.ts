// Server-side loading for the tender screens. Reads run as the signed-in user, so RLS
// applies (admin and staff only; finance and clients read nothing).
import type { createClient } from "@/lib/supabase/server";
import type { FollowUpCell, LastCell } from "@/lib/activities/load";

type Supa = Awaited<ReturnType<typeof createClient>>;

export type TenderRow = {
  id: string;
  reference: string;
  title: string;
  tender_type: string;
  status: string;
  status_reason: string | null;
  issuer_reference: string | null;
  organization_id: string;
  organisation: string | null;
  sector: string | null;
  source: string;
  owner_id: string | null;
  owner: string | null;
  team_ids: string[];
  businesses: string[];
  lead_business: string | null;
  submission_deadline_at: string | null;
  estimated_value: number | null;
  estimated_currency: string | null;
  bid_value: number | null;
  bid_currency: string | null;
  awarded_value: number | null;
  awarded_currency: string | null;
  submitted_at: string | null;
  decided_by_owner: boolean | null;
  approved_by_owner: boolean | null;
  archived_at: string | null;
  created_at: string;
  band: string | null;
  mandatory_total: number;
  mandatory_ready: number;
  expiring_attachments: number;
  follow_up?: FollowUpCell;
  last?: LastCell;
};

const COLUMNS =
  "id, reference, title, tender_type, status, status_reason, issuer_reference, organization_id, source, owner_id, submission_deadline_at, estimated_value, estimated_currency, bid_value, bid_currency, awarded_value, awarded_currency, submitted_at, decided_by_owner, approved_by_owner, archived_at, created_at";

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Tenders with names, businesses, team and readiness resolved. */
export async function loadTenders(
  supabase: Supa,
  people: { id: string; name: string }[],
  by: { organisations?: string[]; contact?: string; ids?: string[]; includeArchived?: boolean } = {}
): Promise<TenderRow[]> {
  let q = supabase.from("tenders").select(COLUMNS).order("created_at", { ascending: false }).limit(2000);
  if (by.organisations) q = q.in("organization_id", by.organisations);
  if (by.contact) q = q.eq("contact_id", by.contact);
  if (by.ids) q = q.in("id", by.ids);
  if (!by.includeArchived) q = q.is("archived_at", null);
  const { data } = await q;
  const list = data ?? [];
  if (list.length === 0) return [];
  const ids = list.map((t) => t.id);
  const orgIds = [...new Set(list.map((t) => t.organization_id))];
  const [{ data: orgs }, { data: biz }, { data: team }, { data: summaries }] = await Promise.all([
    supabase.from("organizations").select("id, name, sector").in("id", orgIds),
    supabase.from("tender_businesses").select("tender_id, business, is_lead").in("tender_id", ids).is("removed_at", null),
    supabase.from("tender_team").select("tender_id, profile_id").in("tender_id", ids).is("removed_at", null),
    supabase.rpc("tender_summaries", { p_ids: ids }),
  ]);
  const org = new Map((orgs ?? []).map((o) => [o.id, o as { name: string; sector: string | null }]));
  const personName = new Map(people.map((p) => [p.id, p.name]));
  const bizBy = new Map<string, { business: string; is_lead: boolean }[]>();
  for (const b of biz ?? []) bizBy.set(b.tender_id, [...(bizBy.get(b.tender_id) ?? []), b]);
  const teamBy = new Map<string, string[]>();
  for (const m of team ?? []) teamBy.set(m.tender_id, [...(teamBy.get(m.tender_id) ?? []), m.profile_id]);
  const sum = new Map(((summaries ?? []) as { tender_id: string; band: string; mandatory_total: number; mandatory_ready: number; expiring_attachments: number }[])
    .map((s) => [s.tender_id, s]));
  return list.map((t) => {
    const b = bizBy.get(t.id) ?? [];
    const s = sum.get(t.id);
    return {
      ...t,
      organisation: org.get(t.organization_id)?.name ?? null,
      sector: org.get(t.organization_id)?.sector ?? null,
      owner: t.owner_id ? personName.get(t.owner_id) ?? "Former team member" : null,
      team_ids: teamBy.get(t.id) ?? [],
      businesses: b.map((x) => x.business),
      lead_business: b.find((x) => x.is_lead)?.business ?? null,
      estimated_value: num(t.estimated_value),
      bid_value: num(t.bid_value),
      awarded_value: num(t.awarded_value),
      band: s?.band ?? null,
      mandatory_total: Number(s?.mandatory_total ?? 0),
      mandatory_ready: Number(s?.mandatory_ready ?? 0),
      expiring_attachments: Number(s?.expiring_attachments ?? 0),
    } as TenderRow;
  });
}
