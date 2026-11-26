// Someone opened a gallery address that was copied from a signed-in client's
// browser bar. Without an account they cannot use that page, so send them to
// the gallery's view-only share link when the client (or staff) has made one.
// Otherwise they go to the sign-in page, as before. Nothing is created here.

import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/security/access";
import { shareSecret, shareToken } from "@/lib/delivery/share-token";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ projectId: string; deliveryId: string }> }) {
  const { projectId, deliveryId } = await params;
  const login = new URL("/login", request.url);
  if (isUuid(projectId) && isUuid(deliveryId)) {
    login.searchParams.set("next", `/client/projects/${projectId}/gallery/${deliveryId}`);
    const secret = shareSecret();
    if (secret) {
      const admin = createAdminClient();
      const { data: d } = await admin
        .from("deliveries")
        .select("id, project_id, status, is_visible_to_client, expires_at")
        .eq("id", deliveryId)
        .eq("project_id", projectId)
        .maybeSingle();
      const open = d && d.status === "ready" && d.is_visible_to_client && d.expires_at && new Date(d.expires_at) > new Date();
      if (open) {
        const { data: share } = await admin.from("delivery_shares").select("id").eq("delivery_id", deliveryId).is("revoked_at", null).maybeSingle();
        if (share?.id) {
          const res = NextResponse.redirect(new URL(`/g/${shareToken(share.id, secret)}`, request.url));
          res.headers.set("cache-control", "no-store");
          res.headers.set("referrer-policy", "no-referrer");
          return res;
        }
      }
    }
  }
  return NextResponse.redirect(login);
}
