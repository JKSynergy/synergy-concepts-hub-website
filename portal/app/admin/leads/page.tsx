import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import LeadsTable, { type SalesLeadLink } from "./leads-table";
import { PageHeader } from "@/components/ux/primitives";
import type { Lead } from "@/lib/types";
import { isOperationalStaff } from "@/lib/security/roles";

export default async function AdminLeadsPage() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (!profile || !isOperationalStaff(profile.role)) {
    redirect("/client");
  }

  const [{ data: leads }, { data: salesLeads }] = await Promise.all([
    supabase.from("leads").select("*").order("created_at", { ascending: false }),
    // The sales lead opened for each enquiry, if qualification has started.
    supabase.from("sales_leads").select("id, reference, status, enquiry_id").not("enquiry_id", "is", null),
  ]);

  const typedLeads = (leads ?? []) as Lead[];
  const byEnquiry: Record<string, SalesLeadLink> = {};
  for (const s of salesLeads ?? []) byEnquiry[s.enquiry_id as string] = { id: s.id, reference: s.reference, status: s.status };

  return (
    <div className="ux-page ux-page--wide">
      <PageHeader
        title="Website enquiries"
        description="The inbox for the forms on the Synergy website, kept as received. Press Qualify to assess an enquiry as a sales lead, or archive it. Portal accounts are created only for real clients, from Client accounts."
      />
      <LeadsTable rows={typedLeads} salesLeads={byEnquiry} />
    </div>
  );
}
