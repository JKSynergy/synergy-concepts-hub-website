"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { EmptyState, StatusMark } from "@/components/ux/primitives";
import { BUSINESS_UNITS, businessLabel } from "@/lib/business-units";
import { formatDay } from "@/lib/sales-leads/dates";
import { CLOSE_PERIODS, OUTCOME_TABS, closeRange, type PipelineFilters } from "@/lib/pipeline/filters";
import { CURRENCIES, OPEN_STAGES, STAGES, reasonLabel, stageLabel, stagePosition } from "@/lib/pipeline/stages";
import { currentValue, formatMoney, formatTotals, totalsByCurrency } from "@/lib/pipeline/value";
import type { OpportunityRow } from "./data";

const OUTCOME_TONE: Record<string, "info" | "success" | "warning" | "neutral"> = {
  open: "info", won: "success", lost: "warning", closed: "neutral",
};
const TAB_LABEL: Record<string, string> = { open: "Open", won: "Won", lost: "Lost", closed: "Closed", all: "All" };

export default function PipelineTable({
  rows, people, currentUserId, today, initial,
}: {
  rows: OpportunityRow[];
  people: { id: string; name: string }[];
  currentUserId: string;
  today: string;
  initial: PipelineFilters;
}) {
  const [outcome, setOutcome] = useState<string>(initial.outcome);
  const [q, setQ] = useState(initial.q ?? "");
  const [business, setBusiness] = useState(initial.business ?? "");
  const [stage, setStage] = useState(initial.stage ?? "");
  const [owner, setOwner] = useState(initial.owner ?? "");
  const [currency, setCurrency] = useState(initial.currency ?? "");
  const [close, setClose] = useState(initial.close ?? "");
  const [overdueOnly, setOverdueOnly] = useState(initial.overdue);

  const actionOverdue = (r: OpportunityRow) => r.outcome === "open" && Boolean(r.next_action_on) && String(r.next_action_on) < today;
  const closeLate = (r: OpportunityRow) => r.outcome === "open" && Boolean(r.expected_close_on) && String(r.expected_close_on) < today;

  // Everything except the outcome tab, so the tab counts follow the other filters.
  const base = useMemo(() => {
    const term = q.trim().toLowerCase();
    const range = close ? closeRange(close, today) : null;
    return rows.filter((r) => {
      if (business && r.business !== business) return false;
      if (stage && r.stage !== stage) return false;
      if (owner === "mine" && r.owner_id !== currentUserId) return false;
      if (owner === "involved" && r.owner_id !== currentUserId && !r.collaborator_ids.includes(currentUserId)) return false;
      if (owner === "none" && r.owner_id) return false;
      if (owner && !["mine", "involved", "none"].includes(owner) && r.owner_id !== owner) return false;
      if (currency && r.currency !== currency) return false;
      if (close === "none" && r.expected_close_on) return false;
      if (close === "overdue" && !closeLate(r)) return false;
      if (range && !(r.expected_close_on && r.expected_close_on >= range[0] && r.expected_close_on <= range[1])) return false;
      if (overdueOnly && !actionOverdue(r)) return false;
      if (!term) return true;
      return [r.reference, r.title, r.organisation, r.contact].some((v) => v?.toLowerCase().includes(term));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, business, stage, owner, currency, close, overdueOnly, currentUserId, today]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: base.length };
    for (const r of base) c[r.outcome] = (c[r.outcome] ?? 0) + 1;
    return c;
  }, [base]);
  const filtered = (outcome === "all" ? base : base.filter((r) => r.outcome === outcome))
    .slice()
    .sort((a, b) => outcome === "open"
      ? stagePosition(b.stage) - stagePosition(a.stage) || String(a.next_action_on ?? "9").localeCompare(String(b.next_action_on ?? "9"))
      : String(b.actual_close_on ?? b.created_at).localeCompare(String(a.actual_close_on ?? a.created_at)));

  const open = base.filter((r) => r.outcome === "open");
  const openTotals = totalsByCurrency(open);
  const lateTotals = totalsByCurrency(open.filter((r) => stagePosition(r.stage) >= 6));
  const wonTotals = totalsByCurrency(base.filter((r) => r.outcome === "won"));
  const lostTotals = totalsByCurrency(base.filter((r) => r.outcome === "lost"));
  const unassigned = open.filter((r) => !r.owner_id).length;
  const filtering = Boolean(q.trim() || business || stage || owner || currency || close || overdueOnly);

  return (
    <>
      <div className="ux-pipeline-totals" aria-label="Pipeline totals">
        <div><span>Open pipeline</span><b>{formatTotals(openTotals)}</b>
          <small>{open.length} open{openTotals.withoutValue ? ` · ${openTotals.withoutValue} with no value yet` : ""}</small></div>
        <div><span>From Proposal submitted</span><b>{formatTotals(lateTotals)}</b><small>{lateTotals.count} opportunities</small></div>
        <div><span>Won</span><b>{formatTotals(wonTotals)}</b><small>Agreed values</small></div>
        <div><span>Lost</span><b>{formatTotals(lostTotals)}</b><small>Last recorded values</small></div>
      </div>
      <p className="ux-muted" style={{ fontSize: 12, margin: "-4px 0 14px" }}>
        Estimates of possible business, not revenue. UGX and USD are totalled separately and never converted; nothing is weighted by stage.
        {unassigned ? <> · <button type="button" className="ux-textbtn" onClick={() => { setOwner("none"); setOutcome("open"); }}>{unassigned} open without an owner</button></> : null}
      </p>

      <div className="ux-statustabs" role="group" aria-label="Outcome">
        {OUTCOME_TABS.map((t) => (
          <button key={t} type="button" aria-pressed={outcome === t} onClick={() => setOutcome(t)}>
            {TAB_LABEL[t]}<span className="ux-count">{counts[t] ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="ux-toolbar">
        <div className="ux-filters">
          <input type="search" className="ux-input ux-search" placeholder="Search reference, title, organisation, contact"
            aria-label="Search opportunities" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="ux-input ux-select" aria-label="Synergy business" value={business} onChange={(e) => setBusiness(e.target.value)}>
            <option value="">All businesses</option>
            {BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.shortName}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Stage" value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">All stages</option>
            {(outcome === "open" ? OPEN_STAGES : STAGES).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">All owners</option>
            <option value="mine">Mine</option>
            <option value="involved">Involving me</option>
            <option value="none">Not assigned</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            <option value="">Any currency</option>
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Expected close" value={close} onChange={(e) => setClose(e.target.value)}>
            <option value="">Any close date</option>
            {CLOSE_PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
          <label className="ux-muted" style={{ fontSize: 13, display: "inline-flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={overdueOnly} onChange={(e) => setOverdueOnly(e.target.checked)} />
            Next action overdue
          </label>
        </div>
        <span className="ux-muted" style={{ fontSize: 13 }}>
          {filtering || outcome !== "all" ? `${filtered.length} of ${rows.length}` : rows.length} {rows.length === 1 ? "opportunity" : "opportunities"}
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState title="No opportunities yet.">
          Opportunities are created from qualified leads: open a qualified lead in Lead qualification and press Create opportunities.
        </EmptyState>
      ) : filtered.length === 0 ? (
        <EmptyState title="No matches">Nothing matches these filters.</EmptyState>
      ) : (
        <div className="ux-tablewrap">
          <table className="ux-table ux-table--stack ux-opptable">
            <thead>
              <tr>
                <th>Opportunity</th>
                <th>Organisation</th>
                <th>Business</th>
                <th>Stage</th>
                <th>Value</th>
                <th>Expected close</th>
                <th>Next action</th>
                <th>Next follow-up</th>
                <th>Last interaction</th>
                <th>Owner</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const v = currentValue(r);
                return (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/admin/pipeline/${r.id}`} className="ux-cell-main">{r.title}</Link>
                      <span className="ux-cell-sub">{r.reference}</span>
                    </td>
                    <td data-label="Organisation">
                      <Link href={`/admin/organisations/${r.organization_id}`}>{r.organisation ?? "Organisation"}</Link>
                      {r.contact ? <span className="ux-cell-sub">{r.contact}</span> : null}
                    </td>
                    <td data-label="Business">{businessLabel(r.business)}</td>
                    <td data-label="Stage">
                      <StatusMark tone={OUTCOME_TONE[r.outcome] ?? "neutral"}>{stageLabel(r.stage)}</StatusMark>
                      {r.outcome !== "open" && r.outcome_reason ? <span className="ux-cell-sub">{reasonLabel(r.outcome, r.outcome_reason)}</span> : null}
                    </td>
                    <td data-label="Value">
                      {v ? <>{formatMoney(v.amount, v.currency)}<span className="ux-cell-sub">{v.agreed ? "Agreed" : "Estimate"}</span></>
                        : <span className="ux-muted">Not yet known</span>}
                    </td>
                    <td data-label="Expected close">
                      {r.outcome !== "open" ? (
                        <>{formatDay(r.actual_close_on)}<span className="ux-cell-sub">Closed</span></>
                      ) : r.expected_close_on ? (
                        <span className={closeLate(r) ? "ux-overdue" : undefined}>{closeLate(r) ? "Past · " : ""}{formatDay(r.expected_close_on)}</span>
                      ) : <span className="ux-muted">Not set</span>}
                    </td>
                    <td data-label="Next action">
                      {r.outcome !== "open" ? <span className="ux-muted">None</span> : r.next_action ? (
                        <>
                          <span>{r.next_action}</span>
                          <span className={`ux-cell-sub ${actionOverdue(r) ? "ux-overdue" : ""}`}>
                            {actionOverdue(r) ? "Overdue · " : ""}{formatDay(r.next_action_on)}
                          </span>
                        </>
                      ) : <span className="ux-muted">None set</span>}
                    </td>
                    <td data-label="Next follow-up">
                      {r.follow_up ? (
                        <>
                          <Link href={`/admin/activities/${r.follow_up.id}`}>{r.follow_up.subject}</Link>
                          <span className={`ux-cell-sub${r.follow_up.state === "overdue" ? " ux-overdue" : ""}`}>
                            {r.outcome !== "open" ? "Still open after closing · " : r.follow_up.state === "overdue" ? "Overdue · " : r.follow_up.state === "today" ? "Today · " : ""}
                            {r.follow_up.due}{r.follow_up.open > 1 ? ` · ${r.follow_up.open} planned` : ""}
                          </span>
                        </>
                      ) : <span className="ux-muted">None planned</span>}
                    </td>
                    <td data-label="Last interaction">
                      {r.last ? (
                        <>
                          <Link href={`/admin/activities/${r.last.id}`}>{r.last.subject}</Link>
                          <span className="ux-cell-sub">{r.last.at}</span>
                        </>
                      ) : <span className="ux-muted">None recorded</span>}
                    </td>
                    <td data-label="Owner">{r.owner ?? <span className="ux-muted">Not assigned</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
