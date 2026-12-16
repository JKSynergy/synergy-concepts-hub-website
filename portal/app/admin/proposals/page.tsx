import Link from "next/link";
import { PageHeader } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { todayInKampala } from "@/lib/tenders/dates";
import { loadProposals } from "./data";
import ProposalsTable from "./proposals-table";

// Proposals and quotations (Client Acquisition, Phase 6). Admin and staff only: finance has no
// list page (R18) and the middleware keeps finance and clients out of this path.
export default async function ProposalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { supabase, user, isAdmin } = await requireBusinessDevelopment();
  const sp = await searchParams;
  const people = await loadTeam(supabase);
  const showArchived = sp.archived === "1";
  const rows = await loadProposals(supabase, people, { includeArchived: showArchived });
  const view = typeof sp.view === "string" ? sp.view : isAdmin ? "review" : "mine";

  return (
    <div className="ux-page ux-page--wide ux-leads">
      <PageHeader
        eyebrow="Business development"
        title="Proposals and quotations"
        description="Priced offers for opportunities and tenders. An administrator approves each version before it is sent, and approved versions never change. Totals are offers, not revenue."
      />
      <p className="ux-muted" style={{ fontSize: 12, margin: "-4px 0 14px" }}>
        Add a proposal from its opportunity or tender page.{" "}
        {showArchived ? <Link href="/admin/proposals">Hide archived</Link> : <Link href="/admin/proposals?archived=1&view=all">Show archived</Link>}
      </p>
      <ProposalsTable rows={rows} people={people} currentUserId={user.id} isAdmin={isAdmin} initialView={view}
        today={todayInKampala()} />
    </div>
  );
}
