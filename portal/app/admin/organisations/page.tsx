import Link from "next/link";
import { PageHeader } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import OrganisationForm from "./organisation-form";
import OrganisationsTable, { type OrganisationRow } from "./organisations-table";

export default async function OrganisationsPage({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const { supabase, isAdmin } = await requireBusinessDevelopment();
  const showArchived = (await searchParams).archived === "1";

  let query = supabase
    .from("organizations")
    .select("id, kind, name, sector, district, lifecycle, research_status, owner_id, archived_at, merged_into_id, updated_at")
    .order("name", { ascending: true })
    .limit(2000);
  query = showArchived ? query.not("archived_at", "is", null) : query.is("archived_at", null);

  const [{ data: orgs }, { data: businesses }, { data: contacts }, people, unlinked] = await Promise.all([
    query,
    supabase.from("organization_businesses").select("organization_id, business_code, relationship_status"),
    supabase.from("organization_contacts").select("organization_id").is("archived_at", null),
    loadTeam(supabase),
    isAdmin
      ? supabase.from("profiles").select("id", { count: "exact", head: true }).eq("role", "client").is("organization_id", null)
      : Promise.resolve({ count: 0 }),
  ]);

  const bizByOrg = new Map<string, { code: string; status: string }[]>();
  for (const b of businesses ?? []) {
    const list = bizByOrg.get(b.organization_id) ?? [];
    list.push({ code: b.business_code, status: b.relationship_status });
    bizByOrg.set(b.organization_id, list);
  }
  const contactsByOrg = new Map<string, number>();
  for (const c of contacts ?? []) contactsByOrg.set(c.organization_id, (contactsByOrg.get(c.organization_id) ?? 0) + 1);
  const ownerName = new Map(people.map((p) => [p.id, p.name]));

  const rows: OrganisationRow[] = (orgs ?? []).map((o) => ({
    id: o.id,
    kind: o.kind,
    name: o.name,
    sector: o.sector,
    district: o.district,
    lifecycle: o.lifecycle,
    research_status: o.research_status,
    owner: o.owner_id ? ownerName.get(o.owner_id) ?? null : null,
    merged: Boolean(o.merged_into_id),
    businesses: bizByOrg.get(o.id) ?? [],
    contacts: contactsByOrg.get(o.id) ?? 0,
    updated_at: o.updated_at,
  }));
  const unlinkedCount = unlinked.count ?? 0;

  return (
    <div className="ux-page ux-page--wide">
      <PageHeader
        eyebrow="Customers and contacts"
        title="Organisations"
        description="Every prospect and client, once each, across all four Synergy businesses. Individuals, such as wedding clients, are organisations of the type Individual."
        actions={
          <>
            {isAdmin && unlinkedCount > 0 ? (
              <Link href="/admin/organisations/client-links" className="ux-btn ux-btn--secondary">
                Link client accounts ({unlinkedCount})
              </Link>
            ) : null}
            {!showArchived ? <OrganisationForm people={people} triggerLabel="Add organisation" /> : null}
          </>
        }
      />
      <OrganisationsTable rows={rows} showArchived={showArchived} />
    </div>
  );
}
