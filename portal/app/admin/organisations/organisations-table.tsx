"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { EmptyState, StatusMark } from "@/components/ux/primitives";
import { BUSINESS_UNITS, businessLabel } from "@/lib/business-units";
import {
  LIFECYCLES, LIFECYCLE_TONE, RELATIONSHIP_STATUSES, RESEARCH_STATUSES, RESEARCH_TONE, SECTORS, labelOf,
} from "@/lib/organisations/vocab";

export type OrganisationRow = {
  id: string;
  kind: string;
  name: string;
  sector: string | null;
  district: string | null;
  lifecycle: string;
  research_status: string;
  owner: string | null;
  merged: boolean;
  businesses: { code: string; status: string }[];
  contacts: number;
  updated_at: string;
};

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export default function OrganisationsTable({ rows, showArchived }: { rows: OrganisationRow[]; showArchived: boolean }) {
  const [q, setQ] = useState("");
  const [lifecycle, setLifecycle] = useState("");
  const [business, setBusiness] = useState("");
  const [sector, setSector] = useState("");

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (lifecycle && r.lifecycle !== lifecycle) return false;
      if (sector && r.sector !== sector) return false;
      if (business && !r.businesses.some((b) => b.code === business)) return false;
      if (!term) return true;
      return [r.name, r.district, r.owner, labelOf(SECTORS, r.sector)].some((v) => v?.toLowerCase().includes(term));
    });
  }, [rows, q, lifecycle, business, sector]);

  const filtering = Boolean(q.trim() || lifecycle || business || sector);

  return (
    <>
      <div className="ux-toolbar">
        <div className="ux-filters">
          <input
            type="search" className="ux-input ux-search" placeholder="Search organisations" aria-label="Search organisations"
            value={q} onChange={(e) => setQ(e.target.value)}
          />
          <select className="ux-input ux-select" aria-label="Relationship status" value={lifecycle} onChange={(e) => setLifecycle(e.target.value)}>
            <option value="">All relationships</option>
            {LIFECYCLES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Synergy business" value={business} onChange={(e) => setBusiness(e.target.value)}>
            <option value="">All businesses</option>
            {BUSINESS_UNITS.map((b) => <option key={b.code} value={b.code}>{b.shortName}</option>)}
          </select>
          <select className="ux-input ux-select" aria-label="Sector" value={sector} onChange={(e) => setSector(e.target.value)}>
            <option value="">All sectors</option>
            {SECTORS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        <span className="ux-muted" style={{ fontSize: 13 }}>
          {filtering ? `${filtered.length} of ${rows.length}` : `${rows.length}`} {showArchived ? "archived" : ""}{" "}
          {rows.length === 1 ? "organisation" : "organisations"} ·{" "}
          {showArchived ? <Link href="/admin/organisations">Show active</Link> : <Link href="/admin/organisations?archived=1">Show archived</Link>}
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState title={showArchived ? "No archived organisations." : "No organisations yet."}>
          {showArchived
            ? "Archived and merged organisations appear here."
            : "Add the prospects and clients you are working with. Each one is recorded once and shared by all four businesses."}
        </EmptyState>
      ) : filtered.length === 0 ? (
        <EmptyState title="No matches">Nothing matches these filters.</EmptyState>
      ) : (
        <div className="ux-tablewrap">
          <table className="ux-table ux-table--stack">
            <thead>
              <tr>
                <th>Organisation</th>
                <th>Relationship</th>
                <th>Synergy businesses</th>
                <th>Contacts</th>
                <th>Research</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/admin/organisations/${r.id}`} className="ux-cell-main">{r.name}</Link>
                    <span className="ux-cell-sub">
                      {[r.kind === "individual" ? "Individual" : labelOf(SECTORS, r.sector), r.district, r.owner ? `Owner: ${r.owner}` : null]
                        .filter(Boolean).join(" · ") || "No details yet"}
                    </span>
                  </td>
                  <td data-label="Relationship">
                    {r.merged ? <StatusMark>Merged</StatusMark> : (
                      <StatusMark tone={LIFECYCLE_TONE[r.lifecycle] ?? "neutral"}>{labelOf(LIFECYCLES, r.lifecycle)}</StatusMark>
                    )}
                  </td>
                  <td data-label="Businesses">
                    {r.businesses.length === 0 ? <span className="ux-muted">None yet</span> : (
                      r.businesses.map((b) => (
                        <span key={b.code} className="ux-cell-sub" style={{ marginTop: 0 }}>
                          {businessLabel(b.code)}: {labelOf(RELATIONSHIP_STATUSES, b.status).toLowerCase()}
                        </span>
                      ))
                    )}
                  </td>
                  <td data-label="Contacts">{r.contacts > 0 ? r.contacts : <span className="ux-muted">None</span>}</td>
                  <td data-label="Research">
                    <StatusMark tone={RESEARCH_TONE[r.research_status] ?? "neutral"}>{labelOf(RESEARCH_STATUSES, r.research_status)}</StatusMark>
                  </td>
                  <td data-label="Updated" className="ux-muted">{fmtDate(r.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
