/**
 * Public, view-only gallery behind a share link (/g/<token>). No sign-in.
 * Guests never get originals. When staff allow it, they can download
 * web-size photos. A link can have a password and an end date.
 */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadSharedGallery } from "@/lib/delivery/load";
import DeliveryGallery from "@/components/delivery-gallery";
import { ShareUnlock } from "@/components/share-unlock";
import { InstallHint } from "@/components/install-hint";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  return {
    title: "Gallery · Synergy Capture Films",
    robots: { index: false, follow: false, nocache: true },
    referrer: "no-referrer",
    // Its own home-screen app that opens this gallery (not the portal's sign-in page).
    manifest: `/g/${token}/manifest.webmanifest`,
  };
}

export default async function SharedGalleryPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const shared = await loadSharedGallery(createAdminClient(), token);
  if (!shared) notFound();
  return (
    <main className="ux-guest-page">
      <header className="ux-guest-top">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/images/sch-logo-192.png" alt="" width={28} height={28} />
        <span><b>Synergy Capture Films</b> · a Synergy Concepts Hub business</span>
      </header>
      {"needsPassword" in shared ? (
        <ShareUnlock token={token} />
      ) : (
        <>
          <InstallHint />
          <DeliveryGallery delivery={shared.delivery} mode="guest" eventDate={shared.eventDate} heading={shared.projectTitle} shareToken={token} />
        </>
      )}
    </main>
  );
}
