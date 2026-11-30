import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { NavLink as Link } from "@/components/nav-link";
import DeliveryGallery from "@/components/delivery-gallery";
import { loadDeliveryGallery } from "@/lib/delivery/load";
import { isUuid } from "@/lib/security/access";
import { InstallHint } from "@/components/install-hint";
import type { Metadata } from "next";

export async function generateMetadata({ params }: { params: Promise<{ id: string; deliveryId: string }> }): Promise<Metadata> {
  const { id, deliveryId } = await params;
  // Its own home-screen app that opens this gallery.
  return isUuid(id) && isUuid(deliveryId) ? { manifest: `/g/open/${id}/${deliveryId}/manifest.webmanifest` } : {};
}

export default async function ClientGalleryPage({ params }: { params: Promise<{ id: string; deliveryId: string }> }) {
  const { id, deliveryId } = await params;
  if (!isUuid(id) || !isUuid(deliveryId)) notFound();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // RLS: only the client's own project, and only published, unexpired deliveries.
  const { data: project } = await supabase.from("projects").select("id, title, start_date").eq("id", id).maybeSingle();
  if (!project) notFound();
  const delivery = await loadDeliveryGallery(supabase, id, deliveryId, { isStaff: false, userId: user.id });
  if (!delivery || delivery.status !== "ready") notFound();

  return (
    <div className="ux-page ux-page--wide">
      <Link href={`/client/projects/${id}`} className="ux-back">← {project.title}</Link>
      <InstallHint />
      <DeliveryGallery
        delivery={delivery}
        mode="client"
        eventDate={project.start_date}
        payHref={delivery.lock.payInvoiceId ? `/client/invoices/${delivery.lock.payInvoiceId}` : null}
      />
    </div>
  );
}
