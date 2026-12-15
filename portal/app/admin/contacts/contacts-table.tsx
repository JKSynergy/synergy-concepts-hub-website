"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { EmptyState } from "@/components/ux/primitives";
import { CHANNELS, CONTACT_ROLES, labelOf } from "@/lib/organisations/vocab";
import ContactForm, { type ContactValues } from "../organisations/contact-form";

export type ContactListRow = ContactValues & { organization_name: string; profile_id: string | null; updated_at: string };

export default function ContactsTable({ rows, hasOrganisations }: { rows: ContactListRow[]; hasOrganisations: boolean }) {
  const [q, setQ] = useState("");
  const [role, setRole] = useState("");

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (role && r.contact_role !== role) return false;
      if (!term) return true;
      return [r.full_name, r.organization_name, r.email, r.phone, r.job_title].some((v) => v?.toLowerCase().includes(term));
    });
  }, [rows, q, role]);

  return (
    <>
      <div className="ux-toolbar">
        <div className="ux-filters">
          <input
            type="search" className="ux-input ux-search" placeholder="Search contacts" aria-label="Search contacts"
            value={q} onChange={(e) => setQ(e.target.value)}
          />
          <select className="ux-input ux-select" aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">All roles</option>
            {CONTACT_ROLES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        <span className="ux-muted" style={{ fontSize: 13 }}>
          {q.trim() || role ? `${filtered.length} of ${rows.length}` : rows.length} {rows.length === 1 ? "contact" : "contacts"}
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState title="No contacts yet.">
          {hasOrganisations
            ? "Add the people you deal with at each organisation."
            : <>Add an organisation first in <Link href="/admin/organisations">Organisations</Link>, then its contacts.</>}
        </EmptyState>
      ) : filtered.length === 0 ? (
        <EmptyState title="No matches">Nothing matches these filters.</EmptyState>
      ) : (
        <div className="ux-tablewrap">
          <table className="ux-table ux-table--stack">
            <thead>
              <tr>
                <th>Name</th>
                <th>Organisation</th>
                <th>Role</th>
                <th>Contact details</th>
                <th>Prefers</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((c) => (
                <tr key={c.id}>
                  <td>
                    <span className="ux-cell-main"><Link href={`/admin/contacts/${c.id}`}>{c.full_name}</Link></span>
                    <span className="ux-cell-sub">{[c.job_title, c.department].filter(Boolean).join(" · ") || "—"}</span>
                  </td>
                  <td data-label="Organisation">
                    <Link href={`/admin/organisations/${c.organization_id}`}>{c.organization_name}</Link>
                  </td>
                  <td data-label="Role">{labelOf(CONTACT_ROLES, c.contact_role)}</td>
                  <td data-label="Contact details">
                    {c.email || c.phone ? (
                      <>
                        {c.email ? <a href={`mailto:${c.email}`}>{c.email}</a> : null}
                        {c.phone ? <span className="ux-cell-sub">{c.phone}</span> : null}
                      </>
                    ) : <span className="ux-muted">None recorded</span>}
                  </td>
                  <td data-label="Prefers" className="ux-muted">{labelOf(CHANNELS, c.preferred_channel) || "—"}</td>
                  <td>
                    <div className="ux-rowactions">
                      <ContactForm initial={c} triggerLabel="Edit" triggerClass="ux-textbtn ux-textbtn--strong" />
                    </div>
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
