import { PageHeader } from "@/components/ux/primitives";
import { BUSINESS_UNITS } from "@/lib/business-units";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { todayInKampala } from "@/lib/sales-leads/dates";
import { DIMENSIONS, PERIODS, parseFilters } from "@/lib/insights/filters";
import type { ReportRow } from "@/lib/insights/format";
import { SECTION_TITLES, sectionCall, type SectionKey, type StageRateRow } from "@/lib/insights/sections";
import {
  Activity, Forecast, Funnel, Outcomes, PipelineNow, Proposals, StageTimes, Tenders, WonVsInvoiced, type Loaded,
} from "./sections";

// Insights (Client Acquisition, Phase 7). Admin and staff only; finance and clients are kept
// out by the route guards. Every figure comes from a read-only report function (migration 071)
// that runs as the signed-in user, so the existing access rules decide what is counted.
export default async function InsightsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { supabase, isAdmin } = await requireBusinessDevelopment();
  const sp = await searchParams;
  const f = parseFilters(sp, todayInKampala(), isAdmin);
  const team = isAdmin ? await loadTeam(supabase) : [];

  const load = async <T,>(key: SectionKey): Promise<Loaded<T>> => {
    const { fn, args } = sectionCall(key, f);
    const { data, error } = await supabase.rpc(fn, args);
    return { rows: (data ?? []) as T[], error: error ? error.message : null };
  };
  const [pipeline, forecast, rates, funnel, outcomes, stageTimes, tenders, proposals, activity, wvi] = await Promise.all([
    load<ReportRow>("pipeline"), load<ReportRow>("forecast"), load<StageRateRow>("stage_rates"), load<ReportRow>("funnel"),
    load<ReportRow>("outcomes"), load<ReportRow>("stage_times"), load<ReportRow>("tenders"), load<ReportRow>("proposals"),
    load<ReportRow>("activity"),
    isAdmin ? load<ReportRow>("won_vs_invoiced") : Promise.resolve(null),
  ]);
  const anchors: SectionKey[] = ["pipeline", "forecast", "funnel", "outcomes", "stage_times", "tenders", "proposals", "activity",
    ...(isAdmin ? (["won_vs_invoiced"] as SectionKey[]) : [])];

  return (
    <div className="ux-page ux-page--wide">
      <PageHeader
        eyebrow="Business development"
        title="Insights"
        description="Pipeline, conversion, outcomes, tenders, proposals and activity. Every amount is shown per currency and never converted. Pipeline, forecast, won, tender and proposal values are estimates, not revenue; revenue is in the Finance reports."
      />

      <form method="get" className="ux-filters" style={{ flexWrap: "wrap", gap: 8, marginBottom: 8 }} aria-label="Filters">
        <select className="ux-input ux-select" name="period" defaultValue={f.period} aria-label="Period">
          {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        <input className="ux-input" type="date" name="from" defaultValue={f.from} aria-label="From (custom period)" />
        <input className="ux-input" type="date" name="to" defaultValue={f.to} aria-label="To (custom period)" />
        <select className="ux-input ux-select" name="business" defaultValue={f.business ?? ""} aria-label="Business">
          <option value="">All businesses</option>
          {BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
        </select>
        <select className="ux-input ux-select" name="dimension" defaultValue={f.dimension} aria-label="Group conversion by">
          {DIMENSIONS.map((d) => <option key={d.value} value={d.value}>Conversion by {d.label.toLowerCase()}</option>)}
        </select>
        {isAdmin ? (
          <select className="ux-input ux-select" name="owner" defaultValue={f.owner ?? ""} aria-label="Activity owner">
            <option value="">Activity: everyone</option>
            {team.map((p) => <option key={p.id} value={p.id}>Activity: {p.name}</option>)}
          </select>
        ) : null}
        <button type="submit" className="ux-btn">Apply</button>
      </form>
      <p className="ux-muted" style={{ fontSize: 12.5, margin: "0 0 4px" }}>
        Period: <b>{f.periodLabel}</b> ({f.from} to {f.to}, Kampala). Custom dates apply when the period is set to custom.
        {" "}Archived leads, activities, tenders and proposals are left out; opportunities cannot be archived and are
        always counted.
      </p>
      {f.error ? <div className="ux-notice ux-notice--error" role="alert">{f.error} Showing the financial year to date instead.</div> : null}
      <nav aria-label="Sections" style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", fontSize: 13, margin: "10px 0 6px" }}>
        {anchors.map((k) => <a key={k} href={`#${k}`}>{SECTION_TITLES[k]}</a>)}
      </nav>

      <PipelineNow f={f} data={pipeline} />
      <Forecast f={f} data={forecast} rates={rates} />
      <Funnel f={f} data={funnel} />
      <Outcomes f={f} data={outcomes} />
      <StageTimes f={f} data={stageTimes} />
      <Tenders f={f} data={tenders} />
      <Proposals f={f} data={proposals} />
      <Activity f={f} data={activity} isAdmin={isAdmin} />
      {isAdmin && wvi ? <WonVsInvoiced f={f} data={wvi} /> : null}
    </div>
  );
}
