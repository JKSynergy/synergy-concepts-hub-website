"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useFeedback } from "@/components/ux/feedback";
import { EmptyState } from "@/components/ux/primitives";
import { setContactArchived } from "@/lib/actions/organisations";
import { CHANNELS, CONTACT_ROLES, labelOf } from "@/lib/organisations/vocab";
import ContactForm, { type ContactValues } from "../contact-form";

export type ContactRow = ContactValues & { archived_at: string | null; profile_id: string | null; do_not_contact_at?: string | null };

export default function ContactsSection({ orgId, contacts, canEdit }: { orgId: string; contacts: ContactRow[]; canEdit: boolean }) {
  const router = useRouter();
  const { toast, confirm: askConfirm } = useFeedback();
  const [showArchived, setShowArchived] = useState(false);
  const [, startUpdate] = useTransition();
  const active = contacts.filter((c) => !c.archived_at);
  const archived = contacts.filter((c) => c.archived_at);

  async function toggle(c: ContactRow) {
    const archiving = !c.archived_at;
    if (archiving) {
      const ok = await askConfirm({
        title: `Archive ${c.full_name}?`,
        body: "Use this when the person has left or should no longer be contacted. The record is kept and can be restored.",
        confirmLabel: "Archive",
        destructive: true,
      });
      if (!ok) return;
    }
    startUpdate(async () => {
      const res = await setContactArchived(c.id, orgId, archiving);
      if (res.error) toast(res.error, "error");
      else {
        toast(archiving ? "Contact archived." : "Contact restored.");
        router.refresh();
      }
    });
  }

  const table = (rows: ContactRow[], isArchived: boolean) => (
    <div className="ux-tablewrap">
      <table className="ux-table ux-table--stack">
        <thead>
          <tr>
            <th>Name</th>
            <th>Role</th>
            <th>Contact details</th>
            <th>Prefers</th>
            {canEdit ? <th aria-label="Actions" /> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id}>
              <td>
                <span className="ux-cell-main"><Link href={`/admin/contacts/${c.id}`}>{c.full_name}</Link></span>
                <span className="ux-cell-sub">
                  {[c.do_not_contact_at ? "Do not contact" : null, c.job_title, c.department, c.profile_id ? "Has a client account" : null].filter(Boolean).join(" · ") || "—"}
                </span>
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
              {canEdit ? (
                <td>
                  <div className="ux-rowactions">
                    {!isArchived ? <ContactForm initial={c} triggerLabel="Edit" triggerClass="ux-textbtn ux-textbtn--strong" /> : null}
                    <button type="button" className={isArchived ? "ux-textbtn ux-textbtn--strong" : "ux-textbtn"} onClick={() => toggle(c)}>
                      {isArchived ? "Restore" : "Archive"}
                    </button>
                  </div>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <>
      {active.length === 0 ? (
        <EmptyState title="No contacts yet" action={canEdit ? <ContactForm orgId={orgId} triggerLabel="Add a contact" /> : undefined}>
          Add the people you deal with: decision-makers, marketing, procurement.
        </EmptyState>
      ) : table(active, false)}
      {archived.length > 0 ? (
        <div style={{ marginTop: 12 }}>
          <button type="button" className="ux-textbtn" onClick={() => setShowArchived((s) => !s)} aria-expanded={showArchived}>
            {showArchived ? "Hide" : "Show"} {archived.length} archived {archived.length === 1 ? "contact" : "contacts"}
          </button>
          {showArchived ? <div style={{ marginTop: 12 }}>{table(archived, true)}</div> : null}
        </div>
      ) : null}
    </>
  );
}
