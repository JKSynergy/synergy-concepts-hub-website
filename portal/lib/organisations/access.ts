// Server-side access for the organisation and contact screens. Pages call this
// first; middleware and RLS apply the same rule (admin and staff only).
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canAdministerBusinessDevelopment, canUseBusinessDevelopment, landingFor } from "@/lib/security/roles";

export async function requireBusinessDevelopment(opts: { adminOnly?: boolean } = {}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await supabase.from("profiles").select("role, archived_at").eq("id", user.id).single();
  const role = profile && !profile.archived_at ? (profile.role as string) : null;
  if (!canUseBusinessDevelopment(role)) redirect(landingFor(role));
  const isAdmin = canAdministerBusinessDevelopment(role);
  if (opts.adminOnly && !isAdmin) redirect("/admin/organisations");
  return { supabase, user, role: role as "admin" | "staff", isAdmin };
}

/** Active admin and staff members, for owner pickers. */
export async function loadTeam(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data } = await supabase
    .from("profiles")
    .select("id, full_name, email")
    .in("role", ["admin", "staff"])
    .is("archived_at", null)
    .order("full_name", { ascending: true });
  return (data ?? []).map((p) => ({ id: p.id as string, name: (p.full_name as string | null) || (p.email as string) }));
}
