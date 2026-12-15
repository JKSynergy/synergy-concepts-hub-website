import Link from "next/link";
import { PageHeader } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { todayInKampala } from "@/lib/sales-leads/dates";
import { parseFilters } from "@/lib/pipeline/filters";
import { loadOpportunities } from "./data";
import PipelineTable from "./pipeline-table";
import { followUpCell, lastCell, loadSummaries } from "@/lib/activities/load";

export default async function PipelinePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { supabase, user, isAdmin } = await requireBusinessDevelopment();
  const people = await loadTeam(supabase);
  const loaded = await loadOpportunities(supabase, people);
  const summaries = await loadSummaries(supabase, "opportunity", loaded.map((o) => o.id));
  const now = new Date();
  const rows = loaded.map((o) => ({ ...o, follow_up: followUpCell(summaries.get(o.id), now), last: lastCell(summaries.get(o.id)) }));
  const filters = parseFilters(await searchParams);

  return (
    <div className="ux-page ux-page--wide ux-leads">
      <PageHeader
        eyebrow="Business development"
        title="Sales pipeline"
        description="Opportunities being pursued with qualified prospects, one per Synergy business. Values are estimates, not revenue."
        actions={
          <>
            <Link href="/admin/qualification" className="ux-btn ux-btn--secondary">Lead qualification</Link>
            {isAdmin ? <Link href="/admin/pipeline/stages" className="ux-btn ux-btn--secondary">Permitted moves</Link> : null}
            <Link href="/admin/pipeline/board" className="ux-btn ux-btn--primary">Board</Link>
          </>
        }
      />
      <PipelineTable rows={rows} people={people} currentUserId={user.id} today={todayInKampala()} initial={filters} />
    </div>
  );
}
