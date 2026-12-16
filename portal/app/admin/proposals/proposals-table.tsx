"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { EmptyState, StatusMark } from "@/components/ux/primitives";
import { BUSINESS_UNITS, businessLabel } from "@/lib/business-units";
import { STATUSES, STATUS_TONE, TERMINAL, docTypeLabel, statusLabel } from "@/lib/proposals/vocab";
import { formatAmount, validityState } from "@/lib/proposals/totals";
import { currencyTotals, type ProposalRow } from "./data";

const VIEWS = [
  { value: "mine", label: "Mine" },
  { value: "drafts", label: "Drafts" },
  { value: "review", label: "Awaiting approval", admin: true },
  { value: "sent", label: "Sent" },
  { value: "expired", label: "Expired" },
  { value: "accepted", label: "Accepted" },
  { value: "all", label: "All" },
];

export default function ProposalsTable({
  rows, people, currentUserId, isAdmin, initialView, today,
}: {
  rows: ProposalRow[];
  people: { id: string; name: string }[];
  currentUserId: string;
  isAdmin: boolean;
  initialView: string;
  today: string;
}) {
  const views = VIEWS.filter((v) => isAdmin || !v.admin);
  const [view, setView] = useState(views.some((v) => v.value === initialView) ? initialView : "mine");
  const [q, setQ] = useState("");
  const [business, setBusiness] = useState("");
  const [currency, setCurrency] = useState("");
  const [status, setStatus] = useState("");
  const [owner, setOwner] = useState("");

  const expired = (r: ProposalRow) => r.status === "sent" && (validityState(r.valid_until, today)?.tone === "expired");
  const base = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (business && r.business !== business) return false;
      if (currency && r.currency !== currency) return false;
      if (status && r.status !== status) return false;
      if (owner && r.owner_id !== owner) return false;
      if (!term) return true;
      return [r.reference, r.title, r.organisation, r.opportunity_ref, r.tender_ref].some((v) => v?.toLowerCase().includes(term));
    });
  }, [rows, q, business, currency, status, owner]);

  const inView = (r: ProposalRow, v: string) => {
    switch (v) {
      case "mine": return !TERMINAL.has(r.status) && (r.owner_id === currentUserId || r.created_by === currentUserId);
      case "drafts": return r.status === "draft";
      case "review": return r.status === "in_review";
      case "sent": return r.status === "sent" || r.status === "approved";
      case "expired": return expired(r);
      case "accepted": return r.status === "accepted";
      default: return true;
    }
  };
  const counts = Object.fromEntries(views.map((v) => [v.value, base.filter((r) => inView(r, v.value)).length]));
  const filtered = base.filter((r) => inView(r, view));
  const open = currencyTotals(base.filter((r) => r.status === "sent" || r.status === "approved"));
  const won = currencyTotals(base.filter((r) => r.status === "accepted"));
  const fmtTotals = (t: { UGX: number; USD: number }) =>
    [t.UGX ? formatAmount(t.UGX, "UGX") : "", t.USD ? formatAmount(t.USD, "USD") : ""].filter(Boolean).join(" · ") || "None";
  const filtering = Boolean(q.trim() || business || currency || status || owner);

  return (
    <>
      <div className="ux-pipeline-totals" aria-label="Proposal totals">
        <div><span>Approved or sent, awaiting a reply</span><b>{fmtTotals(open)}</b><small>{open.counted} proposal(s)</small></div>
        <div><span>Accepted</span><b>{fmtTotals(won)}</b><small>{won.counted} proposal(s)</small></div>
      </div>
      <p className="ux-muted" style={{ fontSize: 12, margin: "-4px 0 14px" }}>
        Plain sums per currency of each proposal&apos;s current version, including tax. UGX and USD are never converted or combined, and nothing is weighted.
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
          <input type="search" className="ux-input ux-search" placeholder="Search reference, title, organisation"
            aria-label="Search proposals" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="ux-input ux-select" aria-label="Synergy business" value={business} onChange={(e) => setBusiness(e.target.value)}>
            <option value="">All businesses</option>
            {BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.shortName}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            <option value="">All currencies</option>
            <option value="UGX">UGX</option>
            <option value="USD">USD</option>
          </select>
          <select className="ux-input ux-select" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">All owners</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <span className="ux-muted" style={{ fontSize: 13 }}>
          {filtering || view !== "all" ? `${filtered.length} of ${rows.length}` : rows.length} {rows.length === 1 ? "proposal" : "proposals"}
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState title="No proposals yet.">Add a proposal or quotation from an opportunity or tender page.</EmptyState>
      ) : filtered.length === 0 ? (
        <EmptyState title="No matches">Nothing matches this view and these filters.</EmptyState>
      ) : (
        <ProposalList rows={filtered} today={today} />
      )}
    </>
  );
}

/** The table, also used on opportunity, tender and organisation pages. */
export function ProposalList({ rows, today, compact }: { rows: ProposalRow[]; today: string; compact?: boolean }) {
  return (
    <div className="ux-tablewrap">
      <table className="ux-table ux-table--stack ux-opptable">
        <thead>
          <tr>
            <th>Proposal</th>{compact ? null : <th>For</th>}<th>Business</th><th>Status</th><th>Valid until</th><th>Total</th>{compact ? null : <th>Owner</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const vs = r.status === "sent" || r.status === "approved" ? validityState(r.valid_until, today) : null;
            return (
              <tr key={r.id}>
                <td>
                  <Link href={`/admin/proposals/${r.id}`} className="ux-cell-main">{r.title}</Link>
                  <span className="ux-cell-sub">{r.reference} · Rev {r.current_version} · {docTypeLabel(r.doc_type)}{r.archived_at ? " · Archived" : ""}</span>
                </td>
                {compact ? null : (
                  <td data-label="For">
                    <Link href={`/admin/organisations/${r.organization_id}`}>{r.organisation ?? "Organisation"}</Link>
                    <span className="ux-cell-sub">
                      {r.opportunity_id ? <Link href={`/admin/pipeline/${r.opportunity_id}`}>{r.opportunity_ref ?? "Opportunity"}</Link> : null}
                      {r.opportunity_id && r.tender_id ? " · " : null}
                      {r.tender_id ? <Link href={`/admin/tenders/${r.tender_id}`}>{r.tender_ref ?? "Tender"}</Link> : null}
                    </span>
                  </td>
                )}
                <td data-label="Business">{businessLabel(r.business)}</td>
                <td data-label="Status"><StatusMark tone={STATUS_TONE[r.status] ?? "neutral"}>{statusLabel(r.status)}</StatusMark></td>
                <td data-label="Valid until">
                  {r.valid_until ?? <span className="ux-muted">Not set</span>}
                  {vs && vs.tone !== "ok" ? <span className={`ux-cell-sub${vs.tone === "expired" ? " ux-overdue" : ""}`}>{vs.text}</span> : null}
                </td>
                <td data-label="Total">
                  {r.total === null ? <span className="ux-muted">No lines yet</span> : formatAmount(r.total, r.currency)}
                  {r.total !== null && !r.total_frozen ? <span className="ux-cell-sub">Draft estimate</span> : null}
                </td>
                {compact ? null : <td data-label="Owner">{r.owner ?? <span className="ux-muted">Not assigned</span>}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
