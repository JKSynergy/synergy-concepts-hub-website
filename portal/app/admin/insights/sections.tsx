import Link from "next/link";
import type { ReactNode } from "react";
import { Section, EmptyState } from "@/components/ux/primitives";
import { businessLabel } from "@/lib/business-units";
import type { InsightFilters } from "@/lib/insights/filters";
import { filtersQuery } from "@/lib/insights/filters";
import {
  currencyList, days, dimensionLabel, formatMoney, humanise, kindLabel, monthLabel, percent, rateText, stageName,
  sumByCurrency, type ReportRow,
} from "@/lib/insights/format";
import { SECTION_TITLES, type SectionKey, type StageRateRow } from "@/lib/insights/sections";
import { stagePosition } from "@/lib/pipeline/stages";
import { SOURCES as TENDER_SOURCES, STATUSES as TENDER_STATUSES, TENDER_TYPES } from "@/lib/tenders/vocab";

const label = (list: readonly { value: string; label: string }[]) => (code: string | null) =>
  list.find((x) => x.value === code)?.label ?? humanise(code);
const tenderType = label(TENDER_TYPES);
const tenderStatus = label(TENDER_STATUSES);
const tenderSource = label(TENDER_SOURCES);

// Server components for each Insights section (Client Acquisition, Phase 7). They only render
// rows already aggregated by the database (migration 071); nothing is summed across currencies.

export type Loaded<T> = { rows: T[]; error: string | null };

const pick = (rows: ReportRow[], metric: string) => rows.filter((r) => r.metric === metric);
const one = (rows: ReportRow[], metric: string) => rows.find((r) => r.metric === metric);
const ESTIMATE = "Estimates, not revenue.";

function Frame({ id, k, f, children, note }: { id: string; k: SectionKey; f: InsightFilters; children: ReactNode; note?: ReactNode }) {
  return (
    <section id={id} style={{ scrollMarginTop: 80 }}>
      <Section title={SECTION_TITLES[k]} aside={
        <a className="ux-link" href={`/api/reports/insights/${k}?${filtersQuery(f)}`} download>Export CSV</a>
      }>
        {note ? <p className="ux-muted" style={{ fontSize: 12.5, margin: "0 0 12px" }}>{note}</p> : null}
        {children}
      </Section>
    </section>
  );
}

function Failed({ error }: { error: string }) {
  return <div className="ux-notice ux-notice--error" role="alert">This section could not be loaded: {error}</div>;
}

function Table({ head, rows, empty }: { head: string[]; rows: ReactNode[][]; empty: string }) {
  if (!rows.length) return <EmptyState title={empty} />;
  return (
    <div className="ux-tablewrap">
      <table className="ux-table">
        <thead><tr>{head.map((h, i) => <th key={i} className={i > 0 ? "ux-num" : undefined}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={j > 0 ? "ux-num" : undefined}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Figure({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="ux-figure">
      <span>{label}</span>
      <b style={{ fontSize: 18 }}>{value}</b>
      {sub ? <small className="ux-cell-sub">{sub}</small> : null}
    </div>
  );
}

function Bar({ value, max }: { value: number; max: number }) {
  const v = max > 0 ? Math.max(0, Math.min(100, Math.round((value / max) * 100))) : 0;
  return (
    <div className="ux-progress" role="presentation" style={{ minWidth: 80 }}><i style={{ width: `${v}%` }} /></div>
  );
}

// 8.1 Pipeline now -------------------------------------------------------------------------
export function PipelineNow({ f, data }: { f: InsightFilters; data: Loaded<ReportRow> }) {
  const stages = pick(data.rows, "stage");
  const open = sumByCurrency(stages);
  const count = stages.reduce((s, r) => s + Number(r.n ?? 0), 0);
  const byStage = new Map<string, ReportRow[]>();
  for (const r of stages) byStage.set(r.dim1 ?? "", [...(byStage.get(r.dim1 ?? "") ?? []), r]);
  const q = (extra: Record<string, string>) => {
    const p = new URLSearchParams(extra);
    if (f.business) p.set("business", f.business);
    return `/admin/pipeline?${p.toString()}`;
  };
  return (
    <Frame id="pipeline" k="pipeline" f={f} note={`Open opportunities today. ${ESTIMATE}`}>
      {data.error ? <Failed error={data.error} /> : (
        <>
          <div className="ux-figures" style={{ marginBottom: 16 }}>
            <Figure label="Open opportunities" value={<Link href={q({ outcome: "open" })}>{count}</Link>} sub={currencyList(open)} />
            <Figure label="Late stage" value={currencyList(sumByCurrency(pick(data.rows, "late_stage")))}
              sub="Proposal submitted onwards" />
            <Figure label="Without a value" value={one(data.rows, "without_value")?.n ?? 0} sub="Not in any total" />
          </div>
          <Table head={["Stage", "Open", "Value (per currency)"]} empty="No open opportunities."
            rows={[...byStage.entries()].sort(([a], [b]) => stagePosition(a) - stagePosition(b)).map(([stage, rs]) => [
              <Link key="s" href={q({ outcome: "open", stage })}>{stageName(stage)}</Link>,
              rs.reduce((s, r) => s + Number(r.n ?? 0), 0),
              currencyList(sumByCurrency(rs), "No value"),
            ])} />
        </>
      )}
    </Frame>
  );
}

// 8.2 Forecast and 8.2.1 historical stage-to-win rates --------------------------------------
export function Forecast({ f, data, rates }: { f: InsightFilters; data: Loaded<ReportRow>; rates: Loaded<StageRateRow> }) {
  const months = [...new Set(pick(data.rows, "month").map((r) => r.dim1 ?? ""))].sort();
  const weightedByMonth = pick(data.rows, "weighted_month");
  const cov = one(data.rows, "coverage");
  const weightedTotal = sumByCurrency(pick(data.rows, "weighted_total"));
  const notWeighted = pick(data.rows, "not_weighted");
  const href = (close: string) => `/admin/pipeline?outcome=open&close=${close}${f.business ? `&business=${f.business}` : ""}`;
  return (
    <Frame id="forecast" k="forecast" f={f}
      note={<>Open value by expected close month, not weighted. {ESTIMATE} The line at past stage-to-win rates is shown beside it only for stages with enough history (see below).</>}>
      {data.error ? <Failed error={data.error} /> : (
        <>
          <Table head={["Expected close", "Opportunities", "Value (not weighted)", "At past stage-to-win rates"]}
            empty="No open opportunity is expected to close in the next six months."
            rows={months.map((m) => {
              const rs = pick(data.rows, "month").filter((r) => r.dim1 === m);
              const w = weightedByMonth.filter((r) => r.dim1 === m);
              return [monthLabel(m), rs.reduce((s, r) => s + Number(r.n ?? 0), 0), currencyList(sumByCurrency(rs)),
                w.length ? currencyList(sumByCurrency(w)) : <span className="ux-muted">Not weighted</span>];
            })} />
          <div className="ux-figures" style={{ marginTop: 16 }}>
            <Figure label="Close date passed" value={<Link href={href("overdue")}>{pick(data.rows, "close_date_passed").reduce((s, r) => s + Number(r.n ?? 0), 0)}</Link>}
              sub={currencyList(sumByCurrency(pick(data.rows, "close_date_passed")))} />
            <Figure label="No close date" value={<Link href={href("none")}>{pick(data.rows, "no_close_date").reduce((s, r) => s + Number(r.n ?? 0), 0)}</Link>}
              sub={currencyList(sumByCurrency(pick(data.rows, "no_close_date")))} />
            <Figure label="Later than six months" value={pick(data.rows, "later").reduce((s, r) => s + Number(r.n ?? 0), 0)}
              sub={currencyList(sumByCurrency(pick(data.rows, "later")))} />
          </div>
          <h3 style={{ fontSize: 14, margin: "20px 0 6px" }}>At past stage-to-win rates</h3>
          {weightedTotal.length ? (
            <p style={{ margin: "0 0 6px" }}>
              <b>{currencyList(weightedTotal)}</b> — an estimate, not revenue. It covers {cov?.num ?? 0} of {cov?.den ?? 0} open
              opportunities with a value.
            </p>
          ) : (
            <p className="ux-muted" style={{ margin: "0 0 6px" }}>
              No weighted figure: no open opportunity is at a stage with enough decided history. The figures above are not weighted.
            </p>
          )}
          {notWeighted.length ? (
            <p className="ux-muted" style={{ fontSize: 12.5, margin: 0 }}>
              Not weighted (insufficient evidence): {notWeighted.reduce((s, r) => s + Number(r.n ?? 0), 0)} opportunities,{" "}
              {currencyList(sumByCurrency(notWeighted))}. They are not estimated with any other rate.
            </p>
          ) : null}
          <StageRates rates={rates} />
        </>
      )}
    </Frame>
  );
}

function StageRates({ rates }: { rates: Loaded<StageRateRow> }) {
  if (rates.error) return <Failed error={rates.error} />;
  return (
    <details style={{ marginTop: 14 }}>
      <summary style={{ cursor: "pointer", fontSize: 13 }}>
        Evidence per stage (won of decided in the last 24 months; used only with at least 20 decided and a 95% range no wider than 30 points)
      </summary>
      <Table head={["Business · stage", "Won of decided", "95% range", "Closed without decision", "Still open", "Rate used"]}
        empty="No opportunities yet."
        rows={rates.rows.map((r) => [
          `${businessLabel(r.business)} · ${stageName(r.stage)}`,
          `${r.won} of ${r.decided}`,
          r.decided > 0 ? `${percent(r.ci_lower)}–${percent(r.ci_upper)}` : "",
          r.closed_without_decision, r.still_open,
          r.eligible ? <b key="r">{percent(r.rate)}</b> : <span key="r" className="ux-muted">{r.reason}</span>,
        ])} />
    </details>
  );
}

// 8.3 Conversion ----------------------------------------------------------------------------
export function Funnel({ f, data }: { f: InsightFilters; data: Loaded<ReportRow> }) {
  const groups = [...new Set(pick(data.rows, "created").map((r) => r.dim1 ?? ""))];
  const v = (m: string, g: string) => Number(data.rows.find((r) => r.metric === m && r.dim1 === g)?.n ?? 0);
  const total = (m: string) => groups.reduce((s, g) => s + v(m, g), 0);
  const steps = ["created", "qualified", "opportunity", "won", "in_progress", "ended"] as const;
  const reasons = pick(data.rows, "disqualified_reason");
  return (
    <Frame id="funnel" k="funnel" f={f}
      note={`Leads created ${f.periodLabel.toLowerCase().startsWith("custom") ? "in the period" : `(${f.periodLabel})`}, and what has happened to them since. Leads still being worked are "in progress", never counted as lost.`}>
      {data.error ? <Failed error={data.error} /> : (
        <>
          <Table head={[`By ${f.dimension}`, "Created", "Qualified", "Opportunity", "Won", "In progress", "Ended without a win"]}
            empty="No leads were created in this period."
            rows={[...groups.sort((a, b) => v("created", b) - v("created", a)).map((g) => [
              dimensionLabel(f.dimension, g), v("created", g), rateText(v("qualified", g), v("created", g)),
              rateText(v("opportunity", g), v("created", g)), rateText(v("won", g), v("created", g)),
              v("in_progress", g), v("ended", g),
            ]), ...(groups.length > 1 ? [[<b key="t">All</b>, total("created"), rateText(total("qualified"), total("created")),
              rateText(total("opportunity"), total("created")), rateText(total("won"), total("created")), total("in_progress"), total("ended")]] : [])]} />
          {groups.length ? (
            <div style={{ display: "grid", gridTemplateColumns: "160px 1fr 60px", gap: "6px 12px", alignItems: "center", marginTop: 14, maxWidth: 520 }}>
              {steps.slice(0, 4).map((s) => (
                <div key={s} style={{ display: "contents" }}>
                  <span style={{ fontSize: 12.5 }}>{humanise(s === "created" ? "leads created" : s)}</span>
                  <Bar value={total(s)} max={total("created")} />
                  <span className="ux-num" style={{ fontSize: 12.5 }}>{total(s)}</span>
                </div>
              ))}
            </div>
          ) : null}
          {reasons.length ? (
            <p className="ux-muted" style={{ fontSize: 12.5, marginTop: 12 }}>
              Disqualified: {reasons.map((r) => `${humanise(r.dim2)} ${r.n}`).join(" · ")}
            </p>
          ) : null}
        </>
      )}
    </Frame>
  );
}

// 8.4 Outcomes ------------------------------------------------------------------------------
export function Outcomes({ f, data }: { f: InsightFilters; data: Loaded<ReportRow> }) {
  const wr = one(data.rows, "win_rate");
  const byOutcome = (o: string) => pick(data.rows, "outcome").filter((r) => r.dim1 === o);
  // One line per outcome and reason; each currency's value listed apart, never added together.
  const reasonKeys = [...new Set(pick(data.rows, "outcome").map((r) => `${r.dim1}|${r.dim2}`))];
  const reasons = reasonKeys.map((k) => {
    const rs = pick(data.rows, "outcome").filter((r) => `${r.dim1}|${r.dim2}` === k);
    return { dim1: rs[0].dim1, dim2: rs[0].dim2, n: rs.reduce((s, r) => s + Number(r.n ?? 0), 0),
      valued: sumByCurrency(rs), noValue: rs.filter((r) => !r.currency).reduce((s, r) => s + Number(r.n ?? 0), 0) };
  }).sort((a, b) => `${a.dim1}`.localeCompare(`${b.dim1}`) || b.n - a.n);
  const largest = [...pick(data.rows, "largest_won"), ...pick(data.rows, "largest_lost")];
  return (
    <Frame id="outcomes" k="outcomes" f={f} note={`Opportunities closed in the period. ${ESTIMATE} "Closed without decision" is kept apart and is not in the win rate.`}>
      {data.error ? <Failed error={data.error} /> : (
        <>
          <div className="ux-figures" style={{ marginBottom: 16 }}>
            <Figure label="Win rate" value={rateText(wr?.num, wr?.den)} sub="Won of won + lost" />
            {(["won", "lost", "closed"] as const).map((o) => (
              <Figure key={o} label={o === "closed" ? "Closed without decision" : humanise(o)}
                value={byOutcome(o).reduce((s, r) => s + Number(r.n ?? 0), 0)} sub={currencyList(sumByCurrency(byOutcome(o)), "No value")} />
            ))}
          </div>
          <Table head={["Outcome · reason", "Count", "Value (per currency)"]} empty="Nothing closed in this period."
            rows={reasons.map((r) => [`${r.dim1 === "closed" ? "Closed without decision" : humanise(r.dim1)} · ${humanise(r.dim2)}`, r.n,
              <span key="v">{r.valued.length ? currencyList(r.valued) : null}
                {r.noValue ? <span className="ux-muted">{r.valued.length ? ` · ${r.noValue} without a value` : "No value"}</span> : null}</span>])} />
          {largest.length ? (
            <Table head={["Largest", "Organisation", "Value"]} empty=""
              rows={largest.map((r) => [<span key="l">{r.metric === "largest_won" ? "Won" : "Lost"} ·{" "}
                <Link href={`/admin/pipeline/${r.ref_id}`}>{r.dim1}</Link></span>, r.dim2 ?? "", formatMoney(Number(r.amount), r.currency)])} />
          ) : null}
        </>
      )}
    </Frame>
  );
}

// 8.5 Time in stage and stalls ---------------------------------------------------------------
export function StageTimes({ f, data }: { f: InsightFilters; data: Loaded<ReportRow> }) {
  const times = pick(data.rows, "stage_time").sort((a, b) => stagePosition(a.dim1 ?? "") - stagePosition(b.dim1 ?? ""));
  const stalled = pick(data.rows, "stalled");
  const quiet = one(data.rows, "no_recent_activity");
  return (
    <Frame id="stage_times" k="stage_times" f={f} note="Time spent in each stage by opportunities closed in the period, and open opportunities that have stalled.">
      {data.error ? <Failed error={data.error} /> : (
        <>
          <div className="ux-figures" style={{ marginBottom: 16 }}>
            {stalled.map((s) => <Figure key={s.dim1} label={`No stage change for ${s.dim1}+ days`} value={rateText(s.n, s.den)} sub="of open opportunities" />)}
            <Figure label="No completed activity in 30 days" value={rateText(quiet?.n, quiet?.den)} sub="of open opportunities" />
          </div>
          <Table head={["Stage", "Times entered", "Median", "Average"]} empty="No opportunity closed in this period."
            rows={times.map((r) => [stageName(r.dim1), r.n ?? 0, days(r.median_days), days(r.avg_days)])} />
        </>
      )}
    </Frame>
  );
}

// 8.6 Tenders --------------------------------------------------------------------------------
export function Tenders({ f, data }: { f: InsightFilters; data: Loaded<ReportRow> }) {
  const r1 = (m: string) => one(data.rows, m);
  const list = (m: string, label: (r: ReportRow) => string = (r) => humanise(r.dim1)) =>
    pick(data.rows, m).map((r) => `${label(r)} ${r.n}`).join(" · ") || "None";
  const linked = r1("linked_to_opportunity");
  const pursuits = r1("open_pursuits");
  const dur = (m: string) => { const r = r1(m); return r ? `${days(r.median_days)} median (${r.n})` : "None"; };
  const exp = (d: string) => pick(data.rows, "documents_expiring").find((r) => r.dim1 === d)?.n ?? 0;
  return (
    <Frame id="tenders" k="tenders" f={f}
      note={`Tenders identified, decided, submitted or resolved in the period. Each value is in its own currency, and tender values are never added to the sales pipeline. ${ESTIMATE}`}>
      {data.error ? <Failed error={data.error} /> : (
        <>
          <div className="ux-figures" style={{ marginBottom: 16 }}>
            <Figure label="Bid rate" value={rateText(r1("bid_rate")?.num, r1("bid_rate")?.den)} sub="Decided to bid, of decided" />
            <Figure label="Win rate" value={rateText(r1("win_rate")?.num, r1("win_rate")?.den)} sub="Awarded, of awarded + not awarded" />
            <Figure label="Open pursuits" value={pursuits?.n ?? 0}
              sub={`${pursuits?.num ?? 0} open opportunities + ${pursuits?.den ?? 0} open tenders; ${linked?.n ?? 0} linked pair${linked?.n === 1 ? "" : "s"} counted once`} />
          </div>
          <dl className="ux-dl">
            <div><dt>Identified, by status</dt><dd>{list("by_status", (r) => tenderStatus(r.dim1))}</dd></div>
            <div><dt>By type</dt><dd>{list("by_type", (r) => tenderType(r.dim1))}</dd></div>
            <div><dt>By sector</dt><dd>{list("by_sector", (r) => dimensionLabel("sector", r.dim1))}</dd></div>
            <div><dt>By business</dt><dd>{list("by_business", (r) => businessLabel(r.dim1 ?? ""))}</dd></div>
            <div><dt>By source</dt><dd>{list("by_source", (r) => tenderSource(r.dim1))}</dd></div>
            <div><dt>By month identified</dt><dd>{list("by_month", (r) => monthLabel(r.dim1))}</dd></div>
            <div><dt>No-bid reasons</dt><dd>{list("no_bid_reason")}</dd></div>
            <div><dt>Not-awarded reasons</dt><dd>{list("not_awarded_reason")}</dd></div>
            <div><dt>Win factors</dt><dd>{list("win_factor")}</dd></div>
            <div><dt>Identified to decision</dt><dd>{dur("time_to_decision")}</dd></div>
            <div><dt>Decision to submission</dt><dd>{dur("time_to_submission")}</dd></div>
            <div><dt>Submitted within 24 hours of the deadline</dt><dd>{rateText(r1("late_submission")?.num, r1("late_submission")?.den)}</dd></div>
            <div><dt>Deadlines missed</dt><dd>{r1("lapsed")?.n ?? 0}</dd></div>
            <div><dt>Library documents expiring</dt><dd>{exp("30")} within 30 days · {exp("60")} within 60 days</dd></div>
            <div><dt>Supplier registrations</dt><dd>{list("registration", (r) => `${r.dim1} (${r.dim2})`)}</dd></div>
            <div><dt>Open tenders, estimated</dt><dd>{currencyList(sumByCurrency(pick(data.rows, "value_estimated")))}</dd></div>
            <div><dt>Bids submitted</dt><dd>{currencyList(sumByCurrency(pick(data.rows, "value_bid")))}</dd></div>
            <div><dt>Awarded</dt><dd>{currencyList(sumByCurrency(pick(data.rows, "value_awarded")))}</dd></div>
          </dl>
        </>
      )}
    </Frame>
  );
}

// 8.7 Proposals ------------------------------------------------------------------------------
export function Proposals({ f, data }: { f: InsightFilters; data: Loaded<ReportRow> }) {
  const r1 = (m: string) => one(data.rows, m);
  const dur = (m: string) => { const r = r1(m); return r ? `${days(r.median_days)} median (${r.n})` : "None yet"; };
  return (
    <Frame id="proposals" k="proposals" f={f} note={`Proposals and quotations created in the period (archived ones left out). Totals are offers, not revenue.`}>
      {data.error ? <Failed error={data.error} /> : (
        <>
          <div className="ux-figures" style={{ marginBottom: 16 }}>
            <Figure label="Acceptance rate" value={rateText(r1("acceptance_rate")?.num, r1("acceptance_rate")?.den)} sub="Accepted, of accepted + declined" />
            <Figure label="Accepted value" value={currencyList(sumByCurrency(pick(data.rows, "accepted_value")))} />
            <Figure label="Submitted to approved" value={dur("time_to_approval")} />
            <Figure label="Sent to response" value={dur("time_to_response")} />
            <Figure label="Expired without a response" value={r1("expired_unanswered")?.n ?? 0} />
          </div>
          <Table head={["Status · type", "Count"]} empty="No proposals were created in this period."
            rows={pick(data.rows, "by_status").map((r) => [`${humanise(r.dim1)} · ${humanise(r.dim2)}`, r.n ?? 0])} />
        </>
      )}
    </Frame>
  );
}

// 8.8 Activity -------------------------------------------------------------------------------
export function Activity({ f, data, isAdmin }: { f: InsightFilters; data: Loaded<ReportRow>; isAdmin: boolean }) {
  const done = pick(data.rows, "completed");
  const kinds = [...new Set(done.map((r) => r.dim1 ?? ""))];
  const months = [...new Set(done.map((r) => r.dim2 ?? ""))].sort();
  const byOwner = pick(data.rows, "by_owner").sort((a, b) => Number(b.n) - Number(a.n));
  const ignored = one(data.rows, "note");
  return (
    <Frame id="activity" k="activity" f={f}
      note={isAdmin ? "Completed calls, meetings and other activities. Figures per person are shown to administrators only." : "Completed calls, meetings and other activities for the team."}>
      {data.error ? <Failed error={data.error} /> : (
        <>
          {ignored ? <div className="ux-notice" style={{ marginBottom: 12 }}>The owner filter is for administrators only and was ignored.</div> : null}
          <div className="ux-figures" style={{ marginBottom: 16 }}>
            <Figure label="Completed" value={done.reduce((s, r) => s + Number(r.n ?? 0), 0)} />
            <Figure label="Planned" value={one(data.rows, "planned")?.n ?? 0} />
            <Figure label="Overdue" value={one(data.rows, "overdue")?.n ?? 0} />
          </div>
          <Table head={["Kind", ...months.map(monthLabel), "Total"]} empty="No completed activity in this period."
            rows={kinds.map((k) => {
              const per = months.map((m) => Number(done.find((r) => r.dim1 === k && r.dim2 === m)?.n ?? 0));
              return [kindLabel(k), ...per, per.reduce((s, x) => s + x, 0)];
            })} />
          {isAdmin && byOwner.length ? (
            <Table head={["Completed by", "Count"]} empty=""
              rows={byOwner.map((r) => [r.dim1 ?? "", r.n ?? 0])} />
          ) : null}
        </>
      )}
    </Frame>
  );
}

// 8.9 Won versus invoiced (administrators only) --------------------------------------------
export function WonVsInvoiced({ f, data }: { f: InsightFilters; data: Loaded<ReportRow> }) {
  const won = pick(data.rows, "won");
  const inv = (id: string | null, m: string) => data.rows.filter((r) => r.metric === m && r.ref_id === id);
  return (
    <Frame id="won_vs_invoiced" k="won_vs_invoiced" f={f}
      note="Administrators only. Comparison only; revenue is in the Finance reports. Invoiced means every invoice that is not cancelled (plan §6.1), on projects handed over from each won opportunity; the part still in draft is shown beneath it. Different currencies are shown apart, never added.">
      {data.error ? <Failed error={data.error} /> : (
        <Table head={["Won", "Organisation", "Won value", "Projects", "Invoiced (not cancelled)", "Difference"]}
          empty="No opportunity was won in this period."
          rows={won.map((w) => {
            // Non-cancelled = issued + draft, per currency (the function returns the two parts).
            const parts = [...inv(w.ref_id, "invoiced"), ...inv(w.ref_id, "draft_invoices")];
            const total = sumByCurrency(parts);
            const same = total.find((r) => r.currency === w.currency);
            const other = total.filter((r) => r.currency !== w.currency);
            const draft = sumByCurrency(inv(w.ref_id, "draft_invoices")).find((r) => r.currency === w.currency);
            const value = Number(w.amount ?? 0);
            return [
              <Link key="w" href={`/admin/pipeline/${w.ref_id}`}>{w.dim1}</Link>, w.dim2 ?? "",
              w.amount === null ? <span key="v" className="ux-muted">No confirmed value</span> : formatMoney(value, w.currency),
              w.n ? w.n : <span key="p" className="ux-muted">Not handed over</span>,
              <span key="i">{formatMoney(same?.amount ?? 0, w.currency)}
                {draft ? <small className="ux-cell-sub">of which {formatMoney(draft.amount, draft.currency)} still in draft</small> : null}
                {other.length ? <small className="ux-cell-sub">Also {currencyList(other)} (other currency, not compared)</small> : null}</span>,
              w.amount === null ? "" : formatMoney(value - Number(same?.amount ?? 0), w.currency),
            ];
          })} />
      )}
    </Frame>
  );
}
