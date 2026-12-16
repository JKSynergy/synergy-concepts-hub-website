import type { ReactNode } from "react";
import "../ux.css";
import { NavProgress } from "@/components/nav-progress";
import { AdminShell } from "@/components/ux/admin-shell";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

import { canUseBusinessDevelopment, isRole } from "@/lib/security/roles";
import { todayInKampala } from "@/lib/activities/dates";

const ROLE_LABEL = { admin: "Administrator", finance: "Finance", staff: "Staff", client: "Client" } as const;

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, full_name, email")
    .eq("id", user.id)
    .single();

  const role = isRole(profile?.role) ? profile.role : null;
  const userLabel = profile?.full_name || profile?.email || user.email || "Admin";

  // Follow-ups badge (decision A15): the signed-in person's planned follow-ups that are
  // overdue or due today in Kampala, computed on each load. Admin and staff only; RLS
  // returns nothing to anyone else.
  let followups = 0;
  if (canUseBusinessDevelopment(role)) {
    const { count } = await supabase
      .from("activities")
      .select("id", { count: "exact", head: true })
      .eq("owner_id", user.id)
      .eq("status", "planned")
      .is("archived_at", null)
      .lte("due_on", todayInKampala());
    followups = count ?? 0;
  }
  // Tenders badge (Phase 5): tender_attention_count() checks the role itself and returns 0
  // to anyone who is not admin or staff.
  let tenders = 0;
  if (canUseBusinessDevelopment(role)) {
    const { data } = await supabase.rpc("tender_attention_count", {});
    tenders = typeof data === "number" ? data : 0;
  }
  // Proposals badge (Phase 6): proposal_attention_count() also checks the role itself.
  let proposals = 0;
  if (canUseBusinessDevelopment(role)) {
    const { data } = await supabase.rpc("proposal_attention_count", {});
    proposals = typeof data === "number" ? data : 0;
  }

  return (
    <>
      <NavProgress />
      <AdminShell role={role} userLabel={userLabel} userRole={ROLE_LABEL[role ?? "staff"]} counts={{ followups, tenders, proposals }}>
        {children}
      </AdminShell>
    </>
  );
}
