"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { EmptyState, StatusMark } from "@/components/ux/primitives";
import { BUSINESS_UNITS, businessLabel } from "@/lib/business-units";
import { FIT_BANDS, FIT_BAND_LABELS, type FitBand } from "@/lib/sales-leads/fit";
import { formatDay, isOverdue as overdue } from "@/lib/sales-leads/dates";
import type { FollowUpCell } from "@/lib/activities/load";
import { FIT_TONE, LEAD_SOURCES, LEAD_STATUSES, STATUS_TONE, labelOf, reasonLabel } from "@/lib/sales-leads/vocab";

export type LeadRow = {
  id: string;
  reference: string;
  title: string;
  source: string;
  status: string;
  status_reason: string | null;
  organization_id: string | null;
  organisation: string | null;
  contact: string | null;
  owner_id: string | null;
  owner: string | null;
  businesses: { code: string; primary: boolean }[];
  fit: string;
  overridden: boolean;
  next_action: string | null;
  next_action_on: string | null;
  /** Phase 4: the earliest planned follow-up (lead and its opportunities), computed on the server. */
  follow_up?: FollowUpCell;
};

const fmtDate = formatDay;

export default function LeadsTable({
  rows, people, currentUserId, today, initialStatus, showArchived, canSeeArchived,
}: {
  rows: LeadRow[];
  people: { id: string; name: string }[];
  currentUserId: string;
  today: string;
  initialStatus: string;
  showArchived: boolean;
  canSeeArchived: boolean;
}) {
  const [status, setStatus] = useState(LEAD_STATUSES.some((s) => s.value === initialStatus) ? initialStatus : "");
  const [q, setQ] = useState("");
  const [business, setBusiness] = useState("");
  const [owner, setOwner] = useState("");
  const [source, setSource] = useState("");
  const [fit, setFit] = useState("");
  const [overdueOnly, setOverdueOnly] = useState(false);

  const isOverdue = (r: LeadRow) => overdue(r.status, r.next_action_on, today);

  // Everything except the status tab, so the tab counts follow the other filters.
  const base = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (business && !r.businesses.some((b) => b.code === business)) return false;
      if (owner === "mine" && r.owner_id !== currentUserId) return false;
      if (owner === "none" && r.owner_id) return false;
      if (owner && owner !== "mine" && owner !== "none" && r.owner_id !== owner) return false;
      if (source && r.source !== source) return false;
      if (fit && r.fit !== fit) return false;
      if (overdueOnly && !isOverdue(r)) return false;
      if (!term) return true;
      return [r.reference, r.title, r.organisation, r.contact].some((v) => v?.toLowerCase().includes(term));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, business, owner, source, fit, overdueOnly, currentUserId, today]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of base) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [base]);
  const filtered = status ? base.filter((r) => r.status === status) : base;
  const filtering = Boolean(q.trim() || business || owner || source || fit || overdueOnly || status);
  const overdueCount = rows.filter(isOverdue).length;

  return (
    <>
      <div className="ux-statustabs" role="group" aria-label="Status">
        <button type="button" aria-pressed={status === ""} onClick={() => setStatus("")}>
          All<span className="ux-count">{base.length}</span>
        </button>
        {LEAD_STATUSES.map((s) => (
          <button key={s.value} type="button" aria-pressed={status === s.value} onClick={() => setStatus(s.value)}>
            {s.label}<span className="ux-count">{counts[s.value] ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="ux-toolbar">
        <div className="ux-filters">
          <input
            type="search" className="ux-input ux-search" placeholder="Search reference, lead, organisation, contact"
            aria-label="Search leads" value={q} onChange={(e) => setQ(e.target.value)}
          />
          <select className="ux-input ux-select" aria-label="Synergy business" value={business} onChange={(e) => setBusiness(e.target.value)}>
            <option value="">All businesses</option>
            {BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.shortName}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">All owners</option>
            <option value="mine">Mine</option>
            <option value="none">Not assigned</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">All sources</option>
            {LEAD_SOURCES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Fit" value={fit} onChange={(e) => setFit(e.target.value)}>
            <option value="">Any fit</option>
            {FIT_BANDS.map((b) => <option key={b} value={b}>{FIT_BAND_LABELS[b]}</option>)}
          </select>
          <label className="ux-muted" style={{ fontSize: 13, display: "inline-flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={overdueOnly} onChange={(e) => setOverdueOnly(e.target.checked)} />
            Next action overdue{overdueCount ? ` (${overdueCount})` : ""}
          </label>
        </div>
        <span className="ux-muted" style={{ fontSize: 13 }}>
          {filtering ? `${filtered.length} of ${rows.length}` : rows.length} {showArchived ? "archived " : ""}
          {rows.length === 1 ? "lead" : "leads"}
          {canSeeArchived ? (
            <> · {showArchived ? <Link href="/admin/qualification">Show active</Link> : <Link href="/admin/qualification?archived=1">Show archived</Link>}</>
          ) : null}
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState title={showArchived ? "No archived leads." : "No leads yet."}>
          {showArchived
            ? "Leads an administrator archived appear here."
            : "Press Qualify on a website enquiry, or record a referral, tender or other prospect with New lead."}
        </EmptyState>
      ) : filtered.length === 0 ? (
        <EmptyState title="No matches">Nothing matches these filters.</EmptyState>
      ) : (
        <div className="ux-tablewrap">
          <table className="ux-table ux-table--stack ux-leadtable">
            <thead>
              <tr>
                <th>Lead</th>
                <th>Organisation and contact</th>
                <th>Businesses</th>
                <th>Fit</th>
                <th>Next action</th>
                <th>Next follow-up</th>
                <th>Owner</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/admin/qualification/${r.id}`} className="ux-cell-main">{r.title}</Link>
                    <span className="ux-cell-sub">{r.reference} · {labelOf(LEAD_SOURCES, r.source)}</span>
                  </td>
                  <td data-label="Organisation">
                    {r.organisation ? (
                      <Link href={`/admin/organisations/${r.organization_id}`}>{r.organisation}</Link>
                    ) : <span className="ux-muted">Not linked yet</span>}
                    {r.contact ? <span className="ux-cell-sub">{r.contact}</span> : null}
                  </td>
                  <td data-label="Businesses">
                    {r.businesses.length === 0 ? <span className="ux-muted">Not chosen</span> : r.businesses.map((b) => (
                      <span key={b.code} className="ux-cell-sub" style={{ marginTop: 0, color: b.primary ? "var(--ux-ink)" : undefined }}>
                        {businessLabel(b.code)}{b.primary && r.businesses.length > 1 ? " (primary)" : ""}
                      </span>
                    ))}
                  </td>
                  <td data-label="Fit">
                    <StatusMark tone={FIT_TONE[r.fit] ?? "neutral"}>{FIT_BAND_LABELS[r.fit as FitBand] ?? r.fit}</StatusMark>
                    {r.overridden ? <span className="ux-cell-sub">Set by a person</span> : null}
                  </td>
                  <td data-label="Next action">
                    {r.next_action || r.next_action_on ? (
                      <>
                        <span>{r.next_action ?? "No action written"}</span>
                        {r.next_action_on ? (
                          <span className={`ux-cell-sub ${isOverdue(r) ? "ux-overdue" : ""}`}>
                            {isOverdue(r) ? "Overdue · " : ""}{fmtDate(r.next_action_on)}
                          </span>
                        ) : <span className="ux-cell-sub">No date</span>}
                      </>
                    ) : <span className="ux-muted">None set</span>}
                  </td>
                  <td data-label="Next follow-up"><FollowUp cell={r.follow_up ?? null} /></td>
                  <td data-label="Owner">{r.owner ?? <span className="ux-muted">Not assigned</span>}</td>
                  <td data-label="Status">
                    <StatusMark tone={STATUS_TONE[r.status] ?? "neutral"}>{labelOf(LEAD_STATUSES, r.status)}</StatusMark>
                    {r.status_reason ? <span className="ux-cell-sub">{reasonLabel(r.status_reason)}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function FollowUp({ cell }: { cell: FollowUpCell }) {
  if (!cell) return <span className="ux-muted">None planned</span>;
  return (
    <>
      <Link href={`/admin/activities/${cell.id}`}>{cell.subject}</Link>
      <span className={`ux-cell-sub${cell.state === "overdue" ? " ux-overdue" : ""}`}>
        {cell.state === "overdue" ? "Overdue · " : cell.state === "today" ? "Today · " : ""}{cell.due}{cell.open > 1 ? ` · ${cell.open} planned` : ""}
      </span>
    </>
  );
}
