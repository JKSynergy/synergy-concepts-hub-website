import Link from "next/link";
import { PageHeader } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { followUpCell, lastCell, loadSummaries } from "@/lib/activities/load";
import { loadTenders } from "./data";
import TendersTable from "./tenders-table";
import { AddTenderButton } from "./tender-editors";

export default async function TendersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { supabase, user, isAdmin } = await requireBusinessDevelopment();
  const sp = await searchParams;
  const people = await loadTeam(supabase);
  const loaded = await loadTenders(supabase, people, { includeArchived: sp.archived === "1" });
  const summaries = await loadSummaries(supabase, "tender", loaded.map((t) => t.id));
  const now = new Date();
  const rows = loaded.map((t) => ({ ...t, follow_up: followUpCell(summaries.get(t.id), now), last: lastCell(summaries.get(t.id)) }));
  const { data: orgs } = await supabase.from("organizations").select("id, name").is("archived_at", null).is("merged_into_id", null).order("name").limit(2000);
  const view = typeof sp.view === "string" ? sp.view : "open";

  return (
    <div className="ux-page ux-page--wide ux-leads">
      <PageHeader
        eyebrow="Business development"
        title="Tenders and RFQs"
        description="Supplier opportunities captured by hand: RFQs, RFPs, tenders, expressions of interest and supplier registrations. Values are estimates or bids, not revenue."
        actions={
          <>
            <Link href="/admin/tenders/library" className="ux-btn ux-btn--secondary">Company documents</Link>
            <AddTenderButton organisations={(orgs ?? []).map((o) => ({ id: o.id, name: o.name }))} people={people} currentUserId={user.id} />
          </>
        }
      />
      <TendersTable rows={rows} people={people} currentUserId={user.id} isAdmin={isAdmin} initialView={view}
        showArchived={sp.archived === "1"} now={now.toISOString()} />
    </div>
  );
}
