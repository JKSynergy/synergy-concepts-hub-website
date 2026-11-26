import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { NavLink as Link } from "@/components/nav-link";
import DeliveryGallery from "@/components/delivery-gallery";
import { loadDeliveryGallery } from "@/lib/delivery/load";
import { isUuid } from "@/lib/security/access";
import { isOperationalStaff } from "@/lib/security/roles";

export default async function AdminGalleryPage({ params }: { params: Promise<{ id: string; deliveryId: string }> }) {
  const { id, deliveryId } = await params;
  if (!isUuid(id) || !isUuid(deliveryId)) notFound();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await supabase.from("profiles").select("role, archived_at").eq("id", user.id).single();
  if (!profile || profile.archived_at || !isOperationalStaff(profile.role)) redirect("/admin");

  const { data: project } = await supabase.from("projects").select("id, title, start_date").eq("id", id).maybeSingle();
  if (!project) notFound();
  const delivery = await loadDeliveryGallery(supabase, id, deliveryId, { isStaff: true, userId: user.id });
  if (!delivery) notFound();

  return (
    <div className="ux-page ux-page--wide">
      <Link href={`/admin/projects/${id}`} className="ux-back">← {project.title}</Link>
      <DeliveryGallery delivery={delivery} mode="staff" eventDate={project.start_date} heading="Staff preview" />
    </div>
  );
}
