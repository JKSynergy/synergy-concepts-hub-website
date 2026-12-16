import { NavLink as Link } from "@/components/nav-link";
import { Section } from "@/components/ux/primitives";
import type { createClient } from "@/lib/supabase/server";
import { todayInKampala } from "@/lib/sales-leads/dates";
import { currencyList, sumByCurrency, type ReportRow } from "@/lib/insights/format";

// Business development cards on /admin (Client Acquisition, Phase 7, plan §8.10). Admin and
// staff only (the dashboard already sends everyone else away). Pipeline and won are team
// figures from the 071 report functions; follow-ups are the signed-in person's own and match
// the Follow-ups badge exactly (A15). Values are per currency and are estimates, not revenue.
const OPEN_TENDER = ["identified", "screening", "assessing", "decision_pending", "preparing", "internal_review", "approved"];

export default async function BusinessDevelopmentCards({
  supabase, userId,
}: {
  supabase: Awaited<ReturnType<typeof createClient>>;
  userId: string;
}) {
  const today = todayInKampala();
  const monthStart = today.slice(0, 8) + "01";
  const in7 = new Date(Date.now() + 7 * 86400e3).toISOString();
  const [pipeline, outcomes, followups, tenders, proposals] = await Promise.all([
    supabase.rpc("report_pipeline_now", { p_business: null }),
    supabase.rpc("report_outcomes", { p_from: monthStart, p_to: today, p_business: null }),
    supabase.from("activities").select("id", { count: "exact", head: true })
      .eq("owner_id", userId).eq("status", "planned").is("archived_at", null).lte("due_on", today),
    supabase.from("tenders").select("id", { count: "exact", head: true })
      .is("archived_at", null).in("status", OPEN_TENDER)
      .gte("submission_deadline_at", new Date().toISOString()).lte("submission_deadline_at", in7),
    supabase.rpc("proposal_attention_count", {}),
  ]);
  const stages = ((pipeline.data ?? []) as ReportRow[]).filter((r) => r.metric === "stage");
  const openCount = stages.reduce((s, r) => s + Number(r.n ?? 0), 0);
  const won = ((outcomes.data ?? []) as ReportRow[]).filter((r) => r.metric === "outcome" && r.dim1 === "won");
  const wonCount = won.reduce((s, r) => s + Number(r.n ?? 0), 0);
  const unavailable = <span className="ux-muted">Unavailable</span>;

  return (
    <Section title="Business development" aside={<Link href="/admin/insights">Insights →</Link>}>
      <div className="ux-figures">
        <Link href="/admin/pipeline?outcome=open" className="ux-figure">
          <span>Open pipeline</span>
          <b>{pipeline.error ? unavailable : openCount}</b>
          <small className="ux-cell-sub">{pipeline.error ? "" : `${currencyList(sumByCurrency(stages))} · estimates`}</small>
        </Link>
        <Link href="/admin/insights?period=month#outcomes" className="ux-figure">
          <span>Won this month</span>
          <b>{outcomes.error ? unavailable : wonCount}</b>
          <small className="ux-cell-sub">{outcomes.error ? "" : currencyList(sumByCurrency(won), "No value yet")}</small>
        </Link>
        <Link href="/admin/activities" className="ux-figure">
          <span>My follow-ups due</span>
          <b className={(followups.count ?? 0) > 0 ? "ux-late" : undefined}>{followups.error ? unavailable : followups.count ?? 0}</b>
          <small className="ux-cell-sub">Overdue or due today</small>
        </Link>
        <Link href="/admin/tenders" className="ux-figure">
          <span>Tenders due in 7 days</span>
          <b>{tenders.error ? unavailable : tenders.count ?? 0}</b>
          <small className="ux-cell-sub">Open, deadline within a week</small>
        </Link>
        <Link href="/admin/proposals" className="ux-figure">
          <span>Proposals needing attention</span>
          <b>{proposals.error ? unavailable : typeof proposals.data === "number" ? proposals.data : 0}</b>
          <small className="ux-cell-sub">Same count as the Proposals badge</small>
        </Link>
      </div>
    </Section>
  );
}
