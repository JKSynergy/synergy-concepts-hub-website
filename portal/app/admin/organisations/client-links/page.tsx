import Link from "next/link";
import { PageHeader } from "@/components/ux/primitives";
import { requireBusinessDevelopment } from "@/lib/organisations/access";
import ClientLinksManager, { type CandidateGroup } from "./client-links-manager";

// Backfill review: existing client accounts that are not linked to an organisation.
// Suggestions are shown only; an administrator confirms every link or new organisation.
export default async function ClientLinksPage() {
  const { supabase } = await requireBusinessDevelopment({ adminOnly: true });

  const [{ data: candidates, error }, { data: orgs }] = await Promise.all([
    supabase.rpc("client_organization_candidates"),
    supabase.from("organizations").select("id, name, district").is("archived_at", null).order("name").limit(5000),
  ]);

  const groups = new Map<string, CandidateGroup>();
  for (const c of (candidates ?? []) as {
    profile_id: string; email: string; full_name: string | null; company_name: string | null; phone: string | null;
    archived: boolean; group_key: string; suggested_org_id: string | null; suggested_org_name: string | null; suggestion_reason: string | null;
  }[]) {
    const g = groups.get(c.group_key) ?? {
      key: c.group_key,
      company: c.company_name,
      suggestion: null,
      accounts: [],
    };
    if (!g.company && c.company_name) g.company = c.company_name;
    if (!g.suggestion && c.suggested_org_id) {
      g.suggestion = { id: c.suggested_org_id, name: c.suggested_org_name ?? "", reason: c.suggestion_reason ?? "" };
    }
    g.accounts.push({ id: c.profile_id, email: c.email, name: c.full_name, phone: c.phone, archived: c.archived });
    groups.set(c.group_key, g);
  }
  const list = [...groups.values()].sort((a, b) =>
    Number(Boolean(b.suggestion)) - Number(Boolean(a.suggestion)) || (a.company ?? "~").localeCompare(b.company ?? "~"));

  return (
    <div className="ux-page ux-page--wide">
      <Link href="/admin/organisations" className="ux-back">← Organisations</Link>
      <PageHeader
        eyebrow="Administrator review"
        title="Link client accounts to organisations"
        description="Existing client accounts not yet linked to an organisation, grouped by company name. Nothing is linked until you confirm it. Projects, agreements and invoices are not changed."
      />
      {error ? <div className="ux-notice ux-notice--error">The review list could not be loaded.</div> : null}
      <ClientLinksManager groups={list} organisations={(orgs ?? []) as { id: string; name: string; district: string | null }[]} />
    </div>
  );
}
