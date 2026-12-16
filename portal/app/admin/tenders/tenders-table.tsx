"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { EmptyState, StatusMark, type Tone } from "@/components/ux/primitives";
import { BUSINESS_UNITS, businessLabel } from "@/lib/business-units";
import { SECTORS } from "@/lib/organisations/vocab";
import { BANDS, PRE_SUBMISSION, SHORT_TYPE, SOURCES, STATUSES, TENDER_TYPES, TERMINAL, VIEWS, statusLabel, type Band } from "@/lib/tenders/vocab";
import { deadlineState, formatMoment } from "@/lib/tenders/dates";
import { readiness } from "@/lib/tenders/assessment";
import { displayValue, formatCurrencyTotals, listTotals } from "@/lib/tenders/values";
import type { TenderRow } from "./data";

export const STATUS_TONE = (s: string): Tone =>
  s === "awarded" ? "success" : s === "not_awarded" || s === "lapsed" ? "warning" : TERMINAL.has(s) ? "neutral"
    : s === "decision_pending" || s === "internal_review" ? "warning" : "info";
const DEADLINE_WINDOWS = [
  { value: "passed", label: "Deadline passed" }, { value: "7", label: "Within 7 days" }, { value: "30", label: "Within 30 days" },
  { value: "none", label: "No deadline yet" },
];

export default function TendersTable({
  rows, people, currentUserId, isAdmin, initialView, showArchived, now,
}: {
  rows: TenderRow[];
  people: { id: string; name: string }[];
  currentUserId: string;
  isAdmin: boolean;
  initialView: string;
  showArchived: boolean;
  now: string;
}) {
  const views = VIEWS.filter((v) => isAdmin || !v.admin);
  const [view, setView] = useState(views.some((v) => v.value === initialView) ? initialView : "open");
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [business, setBusiness] = useState("");
  const [status, setStatus] = useState("");
  const [sector, setSector] = useState("");
  const [source, setSource] = useState("");
  const [deadlineWindow, setDeadlineWindow] = useState("");
  const [owner, setOwner] = useState("");
  const at = useMemo(() => new Date(now), [now]);

  const base = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (type && r.tender_type !== type) return false;
      if (business && !r.businesses.includes(business)) return false;
      if (status && r.status !== status) return false;
      if (sector && r.sector !== sector) return false;
      if (source && r.source !== source) return false;
      if (owner && r.owner_id !== owner) return false;
      if (deadlineWindow) {
        if (deadlineWindow === "none") { if (r.submission_deadline_at) return false; }
        else {
          if (!r.submission_deadline_at) return false;
          const d = deadlineState(r.submission_deadline_at, "Submission", at);
          if (deadlineWindow === "passed" && d?.tone !== "passed") return false;
          if (deadlineWindow !== "passed" && (d?.tone === "passed" || (d?.days ?? 999) > Number(deadlineWindow))) return false;
        }
      }
      if (!term) return true;
      return [r.reference, r.title, r.organisation, r.issuer_reference].some((v) => v?.toLowerCase().includes(term));
    });
  }, [rows, q, type, business, status, sector, source, deadlineWindow, owner, at]);

  const inView = (r: TenderRow, v: string) => {
    switch (v) {
      case "open": return !TERMINAL.has(r.status) && !r.archived_at;
      case "mine": return !TERMINAL.has(r.status) && (r.owner_id === currentUserId || r.team_ids.includes(currentUserId));
      case "decision": return r.status === "decision_pending";
      case "review": return r.status === "internal_review";
      case "submitted": return r.status === "submitted" || r.status === "evaluation";
      case "closed": return TERMINAL.has(r.status);
      default: return true;
    }
  };
  const counts = Object.fromEntries(views.map((v) => [v.value, base.filter((r) => inView(r, v.value)).length]));
  const filtered = base.filter((r) => inView(r, view)).slice().sort((a, b) =>
    view === "open" || view === "mine" || view === "decision" || view === "review"
      ? String(a.submission_deadline_at ?? "9999").localeCompare(String(b.submission_deadline_at ?? "9999"))
      : String(b.created_at).localeCompare(String(a.created_at)));
  const totals = listTotals(base);
  const filtering = Boolean(q.trim() || type || business || status || sector || source || deadlineWindow || owner);

  return (
    <>
      <div className="ux-pipeline-totals" aria-label="Tender totals">
        <div><span>Open, estimated</span><b>{formatCurrencyTotals(totals.openEstimated)}</b>
          <small>{totals.openEstimated.counted} with an estimate{totals.openEstimated.withoutValue ? ` · ${totals.openEstimated.withoutValue} without` : ""}</small></div>
        <div><span>Submitted bids</span><b>{formatCurrencyTotals(totals.submittedBids)}</b>
          <small>{totals.submittedBids.counted} awaiting a result</small></div>
      </div>
      <p className="ux-muted" style={{ fontSize: 12, margin: "-4px 0 14px" }}>
        Plain sums per currency. UGX and USD are never converted or combined, and nothing is weighted. Tenders are captured by hand; nothing is collected automatically.
        {" "}{showArchived ? <Link href="/admin/tenders">Hide archived</Link> : <Link href="/admin/tenders?archived=1&view=all">Show archived</Link>}
      </p>

      <div className="ux-statustabs" role="group" aria-label="View">
        {views.map((v) => (
          <button key={v.value} type="button" aria-pressed={view === v.value} onClick={() => setView(v.value)}>
            {v.label}<span className="ux-count">{counts[v.value] ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="ux-toolbar">
        <div className="ux-filters">
          <input type="search" className="ux-input ux-search" placeholder="Search reference, title, issuer, issuer reference"
            aria-label="Search tenders" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="ux-input ux-select" aria-label="Type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            {TENDER_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Synergy business" value={business} onChange={(e) => setBusiness(e.target.value)}>
            <option value="">All businesses</option>
            {BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.shortName}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Sector" value={sector} onChange={(e) => setSector(e.target.value)}>
            <option value="">All sectors</option>
            {SECTORS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">All sources</option>
            {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Deadline" value={deadlineWindow} onChange={(e) => setDeadlineWindow(e.target.value)}>
            <option value="">Any deadline</option>
            {DEADLINE_WINDOWS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">All owners</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <span className="ux-muted" style={{ fontSize: 13 }}>
          {filtering || view !== "all" ? `${filtered.length} of ${rows.length}` : rows.length} {rows.length === 1 ? "tender" : "tenders"}
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState title="No tenders yet.">Add a tender, RFQ or supplier registration when you hear of one.</EmptyState>
      ) : filtered.length === 0 ? (
        <EmptyState title="No matches">Nothing matches this view and these filters.</EmptyState>
      ) : (
        <div className="ux-tablewrap">
          <table className="ux-table ux-table--stack ux-opptable">
            <thead>
              <tr>
                <th>Tender</th><th>Issuer</th><th>Type</th><th>Lead business</th><th>Status</th><th>Deadline</th>
                <th>Readiness</th><th>Value</th><th>Owner</th><th>Next follow-up</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const d = PRE_SUBMISSION.has(r.status) ? deadlineState(r.submission_deadline_at, "Submission", at) : null;
                const ready = readiness(r.mandatory_total, r.mandatory_ready);
                const v = displayValue(r);
                return (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/admin/tenders/${r.id}`} className="ux-cell-main">{r.title}</Link>
                      <span className="ux-cell-sub">{r.reference}{r.issuer_reference ? ` · ${r.issuer_reference}` : ""}{r.archived_at ? " · Archived" : ""}</span>
                    </td>
                    <td data-label="Issuer"><Link href={`/admin/organisations/${r.organization_id}`}>{r.organisation ?? "Organisation"}</Link></td>
                    <td data-label="Type">{SHORT_TYPE[r.tender_type] ?? r.tender_type}</td>
                    <td data-label="Lead business">{r.lead_business ? businessLabel(r.lead_business) : ""}
                      {r.businesses.length > 1 ? <span className="ux-cell-sub">+{r.businesses.length - 1} more</span> : null}</td>
                    <td data-label="Status">
                      <StatusMark tone={STATUS_TONE(r.status)}>{statusLabel(r.status)}</StatusMark>
                      {r.band && !TERMINAL.has(r.status) && PRE_SUBMISSION.has(r.status) ? <span className="ux-cell-sub">{BANDS[r.band as Band]?.label ?? r.band}</span> : null}
                    </td>
                    <td data-label="Deadline">
                      {r.submission_deadline_at ? (
                        <>{formatMoment(r.submission_deadline_at)}
                          {d ? <span className={`ux-cell-sub${d.tone === "passed" || d.tone === "today" ? " ux-overdue" : ""}`}>{d.text}</span> : null}</>
                      ) : <span className="ux-muted">Not set</span>}
                    </td>
                    <td data-label="Readiness">
                      {PRE_SUBMISSION.has(r.status) && r.mandatory_total ? <span className={ready.ready ? undefined : "ux-muted"}>{ready.label}</span>
                        : <span className="ux-muted">{PRE_SUBMISSION.has(r.status) ? "No checklist yet" : ""}</span>}
                      {r.expiring_attachments ? <span className="ux-cell-sub ux-overdue">{r.expiring_attachments} attached document(s) expire before the deadline</span> : null}
                    </td>
                    <td data-label="Value">{v.kind === "none" ? <span className="ux-muted">Not known</span> : <>{v.text}<span className="ux-cell-sub">{v.kind === "awarded" ? "Awarded" : v.kind === "bid" ? "Our bid" : "Estimate"}</span></>}</td>
                    <td data-label="Owner">{r.owner ?? <span className="ux-muted">Not assigned</span>}</td>
                    <td data-label="Next follow-up">
                      {r.follow_up ? (
                        <>
                          <Link href={`/admin/activities/${r.follow_up.id}`}>{r.follow_up.subject}</Link>
                          <span className={`ux-cell-sub${r.follow_up.state === "overdue" ? " ux-overdue" : ""}`}>
                            {r.follow_up.state === "overdue" ? "Overdue · " : r.follow_up.state === "today" ? "Today · " : ""}{r.follow_up.due}
                          </span>
                        </>
                      ) : <span className="ux-muted">None planned</span>}
                    </td>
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
