import Link from "next/link";
import { PageHeader } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import NewLeadForm from "./new-lead-form";
import { todayInKampala } from "@/lib/sales-leads/dates";
import LeadsTable, { type LeadRow } from "./leads-table";
import { followUpCell, loadSummaries } from "@/lib/activities/load";

export default async function QualificationPage({
  searchParams,
}: {
  searchParams: Promise<{ archived?: string; status?: string }>;
}) {
  const { supabase, user, isAdmin } = await requireBusinessDevelopment();
  const sp = await searchParams;
  const showArchived = isAdmin && sp.archived === "1";

  let query = supabase
    .from("sales_leads")
    .select("id, reference, title, source, status, status_reason, organization_id, contact_id, owner_id, fit_band, fit_override, fit_band_effective, next_action, next_action_on, created_at, archived_at")
    .order("created_at", { ascending: false })
    .limit(2000);
  query = showArchived ? query.not("archived_at", "is", null) : query.is("archived_at", null);

  const [{ data: leads }, people, { data: organisations }] = await Promise.all([
    query,
    loadTeam(supabase),
    supabase.from("organizations").select("id, name").is("archived_at", null).order("name").limit(2000),
  ]);
  const list = leads ?? [];
  const ids = list.map((l) => l.id);
  const orgIds = [...new Set(list.map((l) => l.organization_id).filter(Boolean))] as string[];
  const contactIds = [...new Set(list.map((l) => l.contact_id).filter(Boolean))] as string[];

  const [{ data: businesses }, { data: orgNames }, { data: contacts }, followUps] = await Promise.all([
    ids.length
      ? supabase.from("sales_lead_businesses").select("sales_lead_id, business, is_primary").in("sales_lead_id", ids)
      : Promise.resolve({ data: [] as { sales_lead_id: string; business: string; is_primary: boolean }[] }),
    orgIds.length
      ? supabase.from("organizations").select("id, name").in("id", orgIds)
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    contactIds.length
      ? supabase.from("organization_contacts").select("id, full_name").in("id", contactIds)
      : Promise.resolve({ data: [] as { id: string; full_name: string }[] }),
    loadSummaries(supabase, "sales_lead", ids),
  ]);
  const now = new Date();

  const bizByLead = new Map<string, { code: string; primary: boolean }[]>();
  for (const b of businesses ?? []) {
    const arr = bizByLead.get(b.sales_lead_id) ?? [];
    arr.push({ code: b.business, primary: b.is_primary });
    bizByLead.set(b.sales_lead_id, arr);
  }
  const orgName = new Map((orgNames ?? []).map((o) => [o.id, o.name]));
  const contactName = new Map((contacts ?? []).map((c) => [c.id, c.full_name]));
  const personName = new Map(people.map((p) => [p.id, p.name]));

  const rows: LeadRow[] = list.map((l) => ({
    id: l.id,
    reference: l.reference,
    title: l.title,
    source: l.source,
    status: l.status,
    status_reason: l.status_reason,
    organization_id: l.organization_id,
    organisation: l.organization_id ? orgName.get(l.organization_id) ?? null : null,
    contact: l.contact_id ? contactName.get(l.contact_id) ?? null : null,
    owner_id: l.owner_id,
    owner: l.owner_id ? personName.get(l.owner_id) ?? "Former team member" : null,
    businesses: (bizByLead.get(l.id) ?? []).sort((a, b) => Number(b.primary) - Number(a.primary)),
    fit: l.fit_band_effective,
    overridden: Boolean(l.fit_override),
    next_action: l.next_action,
    next_action_on: l.next_action_on,
    follow_up: followUpCell(followUps.get(l.id), now),
  }));

  return (
    <div className="ux-page ux-page--wide ux-leads">
      <PageHeader
        eyebrow="Business development"
        title="Lead qualification"
        description="Decide which prospects are worth pursuing, for which Synergy business, and what happens next. Website enquiries arrive here when someone presses Qualify on the Enquiries page."
        actions={
          <>
            <Link href="/admin/leads" className="ux-btn ux-btn--secondary">Website enquiries</Link>
            {!showArchived ? (
              <NewLeadForm people={people} organisations={organisations ?? []} currentUserId={user.id} />
            ) : null}
          </>
        }
      />
      <LeadsTable
        rows={rows}
        people={people}
        currentUserId={user.id}
        today={todayInKampala()}
        initialStatus={sp.status ?? ""}
        showArchived={showArchived}
        canSeeArchived={isAdmin}
      />
    </div>
  );
}
