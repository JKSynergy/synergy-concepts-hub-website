import { PageHeader } from "@/components/ux/primitives";
import { requireBusinessDevelopment } from "@/lib/organisations/access";
import ContactForm from "../organisations/contact-form";
import ContactsTable, { type ContactListRow } from "./contacts-table";

export default async function ContactsPage() {
  const { supabase } = await requireBusinessDevelopment();

  const [{ data: contacts }, { data: orgs }] = await Promise.all([
    supabase
      .from("organization_contacts")
      .select("id, organization_id, full_name, job_title, department, phone, email, contact_role, preferred_channel, notes, source, consent_basis, profile_id, updated_at")
      .is("archived_at", null)
      .order("full_name")
      .limit(5000),
    supabase.from("organizations").select("id, name, archived_at").order("name").limit(5000),
  ]);

  const orgName = new Map((orgs ?? []).map((o) => [o.id, o.name]));
  const activeOrgs = (orgs ?? []).filter((o) => !o.archived_at).map((o) => ({ id: o.id, name: o.name }));
  // Contacts of archived organisations stay on that organisation's page, not in the working list.
  const activeIds = new Set(activeOrgs.map((o) => o.id));
  const rows: ContactListRow[] = (contacts ?? [])
    .filter((c) => activeIds.has(c.organization_id))
    .map((c) => ({ ...c, organization_name: orgName.get(c.organization_id) ?? "Unknown" }));

  return (
    <div className="ux-page ux-page--wide">
      <PageHeader
        eyebrow="Customers and contacts"
        title="Contacts"
        description="People at prospect and client organisations. Contacts are records, not portal users."
        actions={activeOrgs.length > 0 ? <ContactForm organisations={activeOrgs} triggerLabel="Add contact" triggerClass="ux-btn ux-btn--primary" /> : undefined}
      />
      <ContactsTable rows={rows} hasOrganisations={activeOrgs.length > 0} />
    </div>
  );
}
