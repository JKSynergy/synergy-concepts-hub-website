// A contact's details and activity timeline (Client Acquisition Phase 4, decision A12).
// Admin and staff only: requireBusinessDevelopment, route rules and RLS apply.
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PageHeader, Section, StatusMark } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { isUuid } from "@/lib/organisations/validate";
import { CHANNELS, CONSENT_BASES, CONTACT_ROLES, labelOf } from "@/lib/organisations/vocab";
import ContactForm, { type ContactValues } from "../../organisations/contact-form";
import ActivitySection from "../../activities/activity-section";
import RelatedTenders from "../../tenders/related-tenders";

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { supabase, user } = await requireBusinessDevelopment();

  const { data: c } = await supabase
    .from("organization_contacts")
    .select("id, organization_id, full_name, job_title, department, phone, email, contact_role, preferred_channel, notes, source, consent_basis, archived_at, profile_id, created_at")
    .eq("id", id)
    .single();
  if (!c) notFound();

  const [people, { data: org }, { data: leads }, { data: opps }] = await Promise.all([
    loadTeam(supabase),
    supabase.from("organizations").select("id, name, archived_at, merged_into_id").eq("id", c.organization_id).single(),
    supabase.from("sales_leads").select("id, reference, title, status").eq("contact_id", id).is("archived_at", null).order("created_at", { ascending: false }),
    supabase.from("opportunities").select("id, reference, title, stage, outcome").eq("contact_id", id).order("created_at", { ascending: false }),
  ]);
  const archived = Boolean(c.archived_at);
  const orgClosed = Boolean(org?.archived_at || org?.merged_into_id);
  const values: ContactValues = {
    id: c.id, organization_id: c.organization_id, full_name: c.full_name, job_title: c.job_title, department: c.department,
    phone: c.phone, email: c.email, contact_role: c.contact_role, preferred_channel: c.preferred_channel, notes: c.notes,
    source: c.source, consent_basis: c.consent_basis,
  };

  return (
    <div className="ux-page">
      <Link href="/admin/contacts" className="ux-back">← Contacts</Link>
      <PageHeader
        eyebrow="Contact"
        title={c.full_name}
        description={
          <span className="ux-marks">
            {c.job_title ? <span>{c.job_title}</span> : null}
            {org ? <Link href={`/admin/organisations/${org.id}`}>{org.name}</Link> : null}
            {archived ? <StatusMark tone="warning">Archived</StatusMark> : null}
          </span>
        }
        actions={!archived && !orgClosed ? <ContactForm initial={values} triggerLabel="Edit contact" triggerClass="ux-btn ux-btn--secondary ux-btn--sm" /> : undefined}
      />
      {archived ? <div className="ux-notice">This contact is archived. Its activities stay on record; new ones cannot be linked to it.</div> : null}

      <Section title="Details">
        <dl className="ux-dl">
          <Row label="Organisation" value={org ? <Link href={`/admin/organisations/${org.id}`}>{org.name}</Link> : null} />
          <Row label="Role" value={labelOf(CONTACT_ROLES, c.contact_role)} />
          <Row label="Job title" value={[c.job_title, c.department].filter(Boolean).join(" · ")} />
          <Row label="Email" value={c.email ? <a href={`mailto:${c.email}`}>{c.email}</a> : null} />
          <Row label="Phone" value={c.phone ? <a href={`tel:${c.phone}`}>{c.phone}</a> : null} />
          <Row label="Prefers" value={c.preferred_channel ? labelOf(CHANNELS, c.preferred_channel) : null} />
          <Row label="Basis for contact" value={c.consent_basis ? labelOf(CONSENT_BASES, c.consent_basis) : null} />
          <Row label="Source" value={c.source} />
          <Row label="Portal account" value={c.profile_id ? "Linked to a client account" : <span className="ux-muted">None (a record, not a portal user)</span>} />
          {c.notes ? <Row label="Notes" value={<span style={{ whiteSpace: "pre-line" }}>{c.notes}</span>} /> : null}
        </dl>
      </Section>

      {(leads ?? []).length || (opps ?? []).length ? (
        <Section title="Leads and opportunities">
          <ul className="ux-plainlist">
            {(leads ?? []).map((l) => <li key={l.id}>Lead <Link href={`/admin/qualification/${l.id}`}>{l.reference} · {l.title}</Link></li>)}
            {(opps ?? []).map((o) => <li key={o.id}>Opportunity <Link href={`/admin/pipeline/${o.id}`}>{o.reference} · {o.title}</Link>{o.outcome !== "open" ? ` (${o.outcome})` : ""}</li>)}
          </ul>
        </Section>
      ) : null}

      <RelatedTenders supabase={supabase} column="contact_id" ids={[id]} title="Tenders where this person is the contact" />

      <ActivitySection
        supabase={supabase} people={people} userId={user.id} kind="contact" id={id} organisationId={c.organization_id}
        preset={{ organization_id: c.organization_id, contacts: [id] }} canAdd={!archived && !orgClosed}
        note="Activities linked to this contact. The organisation's page shows these together with everything else about it."
      />
    </div>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value || <span className="ux-muted">Not recorded</span>}</dd>
    </div>
  );
}
