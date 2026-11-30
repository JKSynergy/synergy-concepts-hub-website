// A home-screen app for one shared gallery: it opens this gallery, not the
// portal's sign-in page. The name is the gallery's title, except behind a
// password (then it stays generic until unlocked).
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadSharedGallery } from "@/lib/delivery/load";
import { galleryManifest } from "@/lib/delivery/gallery-manifest";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const shared = token.length < 200 ? await loadSharedGallery(createAdminClient(), token, { countView: false }).catch(() => null) : null;
  if (!shared) return new NextResponse("Not found", { status: 404 });
  const title = "needsPassword" in shared ? "Private gallery" : shared.delivery.title;
  return NextResponse.json(galleryManifest({ path: `/g/${token}`, title }), {
    headers: { "content-type": "application/manifest+json", "cache-control": "private, no-store" },
  });
}
