// Server-side loading for the proposal screens. Reads run as the signed-in user, so RLS
// applies (admin and staff read everything; finance only accepted proposals; clients nothing).
import type { createClient } from "@/lib/supabase/server";
import { computeTotals } from "@/lib/proposals/totals";

type Supa = Awaited<ReturnType<typeof createClient>>;

export type ProposalRow = {
  id: string;
  reference: string;
  title: string;
  doc_type: string;
  status: string;
  business: string;
  currency: string;
  owner_id: string | null;
  owner: string | null;
  created_by: string | null;
  organization_id: string;
  organisation: string | null;
  opportunity_id: string | null;
  opportunity_ref: string | null;
  tender_id: string | null;
  tender_ref: string | null;
  current_version: number;
  valid_until: string | null;
  /** Frozen total of the current version once approved; otherwise a preview from its lines. */
  total: number | null;
  total_frozen: boolean;
  sent_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

const COLUMNS =
  "id, reference, title, doc_type, status, business, currency, owner_id, created_by, organization_id, opportunity_id, tender_id, current_version, archived_at, created_at, updated_at";

export async function loadProposals(
  supabase: Supa,
  people: { id: string; name: string }[],
  by: { opportunity?: string; tender?: string; organisation?: string; includeArchived?: boolean } = {}
): Promise<ProposalRow[]> {
  let q = supabase.from("proposals").select(COLUMNS).order("created_at", { ascending: false }).limit(2000);
  if (by.opportunity) q = q.eq("opportunity_id", by.opportunity);
  if (by.tender) q = q.eq("tender_id", by.tender);
  if (by.organisation) q = q.eq("organization_id", by.organisation);
  if (!by.includeArchived) q = q.is("archived_at", null);
  const { data } = await q;
  const list = data ?? [];
  if (!list.length) return [];
  const ids = list.map((p) => p.id);
  const orgIds = [...new Set(list.map((p) => p.organization_id))];
  const oppIds = [...new Set(list.map((p) => p.opportunity_id).filter(Boolean))] as string[];
  const tenderIds = [...new Set(list.map((p) => p.tender_id).filter(Boolean))] as string[];
  const [{ data: versions }, { data: orgs }, { data: opps }, { data: tenders }] = await Promise.all([
    supabase.from("proposal_versions").select("id, proposal_id, version, valid_until, tax_rate, total, approved_at, sent_at").in("proposal_id", ids),
    supabase.from("organizations").select("id, name").in("id", orgIds),
    oppIds.length ? supabase.from("opportunities").select("id, reference").in("id", oppIds) : Promise.resolve({ data: [] as { id: string; reference: string }[] }),
    tenderIds.length ? supabase.from("tenders").select("id, reference").in("id", tenderIds) : Promise.resolve({ data: [] as { id: string; reference: string }[] }),
  ]);
  const current = new Map<string, NonNullable<typeof versions>[number]>();
  for (const v of versions ?? []) {
    const p = list.find((x) => x.id === v.proposal_id);
    if (p && v.version === p.current_version) current.set(p.id, v);
  }
  // Preview totals for drafts: one query for all draft versions' lines.
  const draftVersionIds = [...current.values()].filter((v) => !v.approved_at).map((v) => v.id);
  const { data: lines } = draftVersionIds.length
    ? await supabase.from("proposal_items").select("version_id, quantity, unit_price, kind").in("version_id", draftVersionIds)
    : { data: [] as { version_id: string; quantity: number; unit_price: number; kind: string }[] };
  const linesBy = new Map<string, { quantity: number; unit_price: number; kind: string }[]>();
  for (const l of lines ?? []) linesBy.set(l.version_id, [...(linesBy.get(l.version_id) ?? []), l]);

  const orgName = new Map((orgs ?? []).map((o) => [o.id, o.name as string]));
  const oppRef = new Map((opps ?? []).map((o) => [o.id, o.reference as string]));
  const tenderRef = new Map((tenders ?? []).map((t) => [t.id, t.reference as string]));
  const personName = new Map(people.map((p) => [p.id, p.name]));
  return list.map((p) => {
    const v = current.get(p.id);
    const frozen = Boolean(v?.approved_at);
    const total = !v ? null : frozen ? Number(v.total) : (linesBy.get(v.id)?.length ? computeTotals(linesBy.get(v.id) ?? [], v.tax_rate).total : null);
    return {
      ...p,
      owner: p.owner_id ? personName.get(p.owner_id) ?? "Former team member" : null,
      organisation: orgName.get(p.organization_id) ?? null,
      opportunity_ref: p.opportunity_id ? oppRef.get(p.opportunity_id) ?? null : null,
      tender_ref: p.tender_id ? tenderRef.get(p.tender_id) ?? null : null,
      valid_until: v?.valid_until ?? null,
      total,
      total_frozen: frozen,
      sent_at: v?.sent_at ?? null,
    } as ProposalRow;
  });
}

/** Sums per currency, never combined or converted. */
export function currencyTotals(rows: { currency: string; total: number | null }[]): { UGX: number; USD: number; counted: number } {
  const t = { UGX: 0, USD: 0, counted: 0 };
  for (const r of rows) {
    if (r.total === null || (r.currency !== "UGX" && r.currency !== "USD")) continue;
    t[r.currency] = Math.round((t[r.currency] + r.total) * 100) / 100;
    t.counted++;
  }
  return t;
}
