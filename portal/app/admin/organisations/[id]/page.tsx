import Link from "next/link";
import { notFound } from "next/navigation";
import { EmptyState, PageHeader, Section, StatusMark } from "@/components/ux/primitives";
import { loadTeam, requireBusinessDevelopment } from "@/lib/organisations/access";
import { isUuid, SOCIAL_LABELS } from "@/lib/organisations/validate";
import {
  DUPLICATE_REASONS, LEAD_SOURCES, LIFECYCLES, LIFECYCLE_TONE, ORG_KINDS, RESEARCH_STATUSES, RESEARCH_TONE, SECTORS, labelOf,
} from "@/lib/organisations/vocab";
import OrganisationActions from "./organisation-actions";
import DoNotContactButton from "./do-not-contact";
import BusinessesSection, { type BusinessRow } from "./businesses-section";
import ContactsSection, { type ContactRow } from "./contacts-section";
import ClientAccountsSection, { type Account } from "./client-accounts-section";
import type { OrganisationValues } from "../organisation-form";
import ContactForm from "../contact-form";
import LeadsSection, { type OrgLeadRow } from "./leads-section";
import NewLeadForm from "../../qualification/new-lead-form";
import { todayInKampala } from "@/lib/sales-leads/dates";
import OpportunitiesSection from "../../pipeline/opportunities-section";
import { loadOpportunities } from "../../pipeline/data";
import ActivitySection from "../../activities/activity-section";
import RelatedTenders from "../../tenders/related-tenders";
import RelatedProposals from "../../proposals/related-proposals";

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const AUDIT_LABELS: Record<string, string> = {
  "organization.created": "Created",
  "organization.updated": "Details edited",
  "organization.archived": "Archived",
  "organization.restored": "Restored",
  "organization.business_set": "Business relationship saved",
  "organization.business_removed": "Business relationship removed",
  "organization.merged": "Another record merged into this one",
  "organization.merged_away": "Merged into another organisation",
  "external_ref.set": "Linked to the prospect list",
  "do_not_contact.set": "Marked do not contact",
  "do_not_contact.cleared": "Contact allowed again",
};

export default async function OrganisationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { supabase, isAdmin, user } = await requireBusinessDevelopment();

  const { data: org } = await supabase.from("organizations").select("*").eq("id", id).single();
  if (!org) notFound();
  const archived = Boolean(org.archived_at);
  const merged = Boolean(org.merged_into_id);

  const [
    { data: businesses }, { data: contacts }, { data: linkedProfiles }, people, { data: mergedFrom }, { data: mergedInto },
    duplicates, unlinkedProfiles, targets, history, salesLeads,
  ] = await Promise.all([
    supabase.from("organization_businesses").select("business_code, relationship_status, account_owner_id, notes").eq("organization_id", id),
    supabase
      .from("organization_contacts")
      .select("id, organization_id, full_name, job_title, department, phone, email, contact_role, preferred_channel, notes, source, consent_basis, archived_at, profile_id, do_not_contact_at")
      .eq("organization_id", id)
      .order("full_name"),
    supabase.from("profiles").select("id, full_name, company_name, email, archived_at").eq("organization_id", id).eq("role", "client"),
    loadTeam(supabase),
    supabase.from("organizations").select("id, name").eq("merged_into_id", id),
    org.merged_into_id
      ? supabase.from("organizations").select("id, name").eq("id", org.merged_into_id).single()
      : Promise.resolve({ data: null }),
    archived
      ? Promise.resolve([])
      : supabase
          .rpc("find_organization_duplicates", {
            p_name: org.name, p_website: org.website, p_phone: org.public_phone, p_email: org.public_email, p_exclude: id,
          })
          .then((r) => (r.data ?? []) as { id: string; name: string; district: string | null; reasons: string[] }[]),
    isAdmin && !archived
      ? supabase.from("profiles").select("id, full_name, company_name, email, archived_at").eq("role", "client").is("organization_id", null)
          .order("company_name").then((r) => r.data ?? [])
      : Promise.resolve([]),
    isAdmin && !archived
      ? supabase.from("organizations").select("id, name, district").is("archived_at", null).neq("id", id).order("name").limit(2000)
          .then((r) => r.data ?? [])
      : Promise.resolve([]),
    isAdmin
      ? supabase.from("audit_logs").select("id, action, actor_id, created_at, details").eq("record_id", id).order("created_at", { ascending: false }).limit(25)
          .then((r) => r.data ?? [])
      : Promise.resolve([]),
    supabase
      .from("sales_leads")
      .select("id, reference, title, status, status_reason, next_action, next_action_on, owner_id, sales_lead_businesses(business, is_primary)")
      .eq("organization_id", id)
      .is("archived_at", null)
      .order("created_at", { ascending: false })
      .then((r) => r.data ?? []),
  ]);

  const opportunities = await loadOpportunities(supabase, people, { organisation: id });
  const peopleName = new Map(people.map((p) => [p.id, p.name]));
  const account = (p: { id: string; full_name: string | null; company_name: string | null; email: string; archived_at: string | null }): Account => ({
    id: p.id,
    label: p.company_name && p.full_name ? `${p.full_name}, ${p.company_name}` : p.full_name || p.company_name || p.email,
    email: p.email,
    archived: Boolean(p.archived_at),
  });

  const values: OrganisationValues = {
    id: org.id, kind: org.kind, name: org.name, sector: org.sector, sub_sector: org.sub_sector, org_type: org.org_type,
    district: org.district, address: org.address, latitude: org.latitude, longitude: org.longitude, website: org.website,
    social_links: org.social_links, public_phone: org.public_phone, public_email: org.public_email, description: org.description,
    potential_needs: org.potential_needs, lead_source: org.lead_source, research_status: org.research_status,
    lifecycle: org.lifecycle, owner_id: org.owner_id,
  };
  const bizRows: BusinessRow[] = (businesses ?? []).map((b) => ({
    code: b.business_code, status: b.relationship_status, owner_id: b.account_owner_id, notes: b.notes,
  }));
  const leadRows: OrgLeadRow[] = salesLeads.map((l) => ({
    id: l.id, reference: l.reference, title: l.title, status: l.status, status_reason: l.status_reason,
    next_action: l.next_action, next_action_on: l.next_action_on,
    owner: l.owner_id ? peopleName.get(l.owner_id) ?? "Former team member" : null,
    businesses: ((l.sales_lead_businesses ?? []) as { business: string; is_primary: boolean }[])
      .sort((a, b) => Number(b.is_primary) - Number(a.is_primary)).map((b) => b.business),
  }));
  const social = Object.entries((org.social_links ?? {}) as Record<string, string>);
  const canEdit = !archived;

  return (
    <div className="ux-page">
      <Link href="/admin/organisations" className="ux-back">← Organisations</Link>
      <PageHeader
        eyebrow={org.kind === "individual" ? "Individual" : "Organisation"}
        title={org.name}
        description={
          <>
            {merged ? <StatusMark>Merged</StatusMark> : <StatusMark tone={LIFECYCLE_TONE[org.lifecycle] ?? "neutral"}>{labelOf(LIFECYCLES, org.lifecycle)}</StatusMark>}
            {" "}
            <StatusMark tone={RESEARCH_TONE[org.research_status] ?? "neutral"}>{labelOf(RESEARCH_STATUSES, org.research_status)}</StatusMark>
            {archived && !merged ? <> <StatusMark tone="warning">Archived</StatusMark></> : null}
            {org.do_not_contact_at ? <> <StatusMark tone="danger">Do not contact</StatusMark></> : null}
          </>
        }
        actions={
          <>
            <OrganisationActions
              org={values} people={people} isAdmin={isAdmin} archived={archived} merged={merged}
              targets={targets as { id: string; name: string; district: string | null }[]}
            />
            {canEdit && !org.do_not_contact_at ? (
              <DoNotContactButton kind="organization" id={id} name={org.name} marked={false} isAdmin={isAdmin} />
            ) : null}
          </>
        }
      />

      {merged && mergedInto ? (
        <div className="ux-notice">
          This record was merged into <Link href={`/admin/organisations/${mergedInto.id}`}>{mergedInto.name}</Link>. It is kept for history only.
        </div>
      ) : null}
      {org.do_not_contact_at ? (
        <div className="ux-notice ux-notice--error" role="status" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span>
            <b>Do not contact.</b> {org.do_not_contact_reason} · marked {fmtDate(org.do_not_contact_at)}
            {org.do_not_contact_by ? ` by ${peopleName.get(org.do_not_contact_by) ?? "a former team member"}` : ""}.
          </span>
          {canEdit ? <DoNotContactButton kind="organization" id={id} name={org.name} marked isAdmin={isAdmin} small /> : null}
        </div>
      ) : null}
      {duplicates.length > 0 ? (
        <div className="ux-notice" role="status">
          <b>Possible duplicates.</b> These active organisations look similar:{" "}
          {duplicates.map((d, i) => (
            <span key={d.id}>
              {i > 0 ? "; " : ""}
              <Link href={`/admin/organisations/${d.id}`}>{d.name}</Link> ({d.reasons.map((r) => DUPLICATE_REASONS[r] ?? r).join(", ").toLowerCase()})
            </span>
          ))}
          .{isAdmin ? " If one is the same organisation, use Merge into." : " Ask an administrator to merge them if they are the same."}
        </div>
      ) : null}

      <Section title="Overview">
        <dl className="ux-dl">
          <Row label="Type" value={labelOf(ORG_KINDS, org.kind)} />
          <Row label="Sector" value={[labelOf(SECTORS, org.sector), org.sub_sector].filter(Boolean).join(" · ")} />
          <Row label="Organisation type" value={org.org_type} />
          <Row label="Location" value={[org.address, org.district].filter(Boolean).join(", ")} />
          {org.latitude != null && org.longitude != null ? (
            <Row label="Map position" value={`${org.latitude}, ${org.longitude}`} />
          ) : null}
          <Row
            label="Website"
            value={org.website ? <a href={org.website} rel="noopener noreferrer">{org.website.replace(/^https?:\/\//, "")}</a> : null}
          />
          <Row label="Public phone" value={org.public_phone} />
          <Row label="Public email" value={org.public_email ? <a href={`mailto:${org.public_email}`}>{org.public_email}</a> : null} />
          {social.length > 0 ? (
            <Row
              label="Social media"
              value={social.map(([k, url], i) => (
                <span key={k}>{i > 0 ? " · " : ""}<a href={url} rel="noopener noreferrer">{SOCIAL_LABELS[k as keyof typeof SOCIAL_LABELS] ?? k}</a></span>
              ))}
            />
          ) : null}
          <Row label="Lead source" value={labelOf(LEAD_SOURCES, org.lead_source)} />
          <Row label="Owner at Synergy" value={org.owner_id ? peopleName.get(org.owner_id) ?? "Former team member" : null} />
          <Row label="Description" value={org.description ? <span style={{ whiteSpace: "pre-line" }}>{org.description}</span> : null} />
          <Row label="Potential needs" value={org.potential_needs ? <span style={{ whiteSpace: "pre-line" }}>{org.potential_needs}</span> : null} />
          {org.external_ref ? <Row label="Imported from" value={<code>{org.external_ref}</code>} /> : null}
          <Row label="Added" value={fmtDate(org.created_at)} />
        </dl>
      </Section>

      <Section title="Synergy businesses">
        <BusinessesSection orgId={id} rows={bizRows} people={people} canEdit={canEdit} isAdmin={isAdmin} />
      </Section>

      <Section title="Contacts" aside={canEdit && (contacts ?? []).some((c) => !c.archived_at) ? (
          <ContactForm orgId={id} triggerLabel="+ Add a contact" triggerClass="ux-textbtn ux-textbtn--strong" />
        ) : undefined}>
        <ContactsSection orgId={id} contacts={(contacts ?? []) as ContactRow[]} canEdit={canEdit} />
      </Section>

      <Section title="Leads" aside={canEdit ? (
          <NewLeadForm people={people} fixedOrg={{ id, name: org.name }} currentUserId={user.id} triggerLabel="+ New lead" triggerClass="ux-textbtn ux-textbtn--strong" />
        ) : undefined}>
        <LeadsSection rows={leadRows} today={todayInKampala()} />
      </Section>

      <OpportunitiesSection
        rows={opportunities}
        empty="Opportunities are created from this organisation's qualified leads."
      />

      <RelatedTenders supabase={supabase} column="organization_id" ids={[id, ...(mergedFrom ?? []).map((m) => m.id)]}
        empty="No tenders from this organisation. Add one under Tenders and RFQs." />

      <RelatedProposals supabase={supabase} by={{ organisation: id }} />

      <ActivitySection
        supabase={supabase} people={people} userId={user.id} kind="organization" id={id} organisationId={id}
        preset={{ organization_id: id }} canAdd={!archived && !merged}
        note={mergedFrom?.length
          ? "Includes the activities of its contacts, leads and opportunities, and of the organisations merged into it."
          : "Includes the activities of its contacts, leads and opportunities."}
      />

      <Section title="Client accounts">
        <ClientAccountsSection
          orgId={id} orgName={org.name} isAdmin={isAdmin} canLink={!archived}
          linked={(linkedProfiles ?? []).map(account)}
          unlinked={unlinkedProfiles.map(account)}
        />
      </Section>

      {(mergedFrom ?? []).length > 0 ? (
        <Section title="Merged records">
          <div>
            {(mergedFrom ?? []).map((m) => (
              <Link key={m.id} href={`/admin/organisations/${m.id}`} className="ux-row ux-row--plain">
                <span className="ux-row-main">{m.name}<small>Merged into this organisation</small></span>
              </Link>
            ))}
          </div>
        </Section>
      ) : null}

      {isAdmin ? (
        <Section title="History">
          {history.length === 0 ? (
            <EmptyState title="No history yet" />
          ) : (
            <div>
              {history.map((h) => (
                <div key={h.id} className="ux-row ux-row--plain">
                  <span className="ux-row-main">
                    {AUDIT_LABELS[h.action] ?? h.action}
                    <small>
                      {h.actor_id ? peopleName.get(h.actor_id) ?? "A former team member" : "System"}
                      {h.action === "organization.merged" && h.details?.reason ? ` · ${h.details.reason}` : ""}
                    </small>
                  </span>
                  <span className="ux-row-end ux-muted">{fmtDate(h.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </Section>
      ) : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value || <span className="ux-muted">Not recorded</span>}</dd>
    </div>
  );
}
