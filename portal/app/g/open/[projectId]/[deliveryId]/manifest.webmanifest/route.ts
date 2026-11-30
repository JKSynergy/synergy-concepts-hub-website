// A home-screen app for a client's own gallery page. Public (the browser
// fetches manifests without the sign-in cookie), so it returns only the
// gallery's title, and only for a published gallery of that project.
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/security/access";
import { galleryManifest } from "@/lib/delivery/gallery-manifest";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ projectId: string; deliveryId: string }> }) {
  const { projectId, deliveryId } = await params;
  if (!isUuid(projectId) || !isUuid(deliveryId)) return new NextResponse("Not found", { status: 404 });
  const { data: d } = await createAdminClient()
    .from("deliveries")
    .select("title, status, is_visible_to_client")
    .eq("id", deliveryId)
    .eq("project_id", projectId)
    .maybeSingle();
  if (!d || d.status !== "ready" || !d.is_visible_to_client) return new NextResponse("Not found", { status: 404 });
  return NextResponse.json(galleryManifest({ path: `/client/projects/${projectId}/gallery/${deliveryId}`, title: d.title }), {
    headers: { "content-type": "application/manifest+json", "cache-control": "private, no-store" },
  });
}
