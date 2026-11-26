/**
 * Public, view-only gallery behind a share link (/g/<token>). No sign-in.
 * Guests never download: originals are never signed here, and previews stay
 * watermarked until the project's invoices are cleared.
 */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadSharedGallery } from "@/lib/delivery/load";
import DeliveryGallery from "@/components/delivery-gallery";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Gallery · Synergy Capture Films",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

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
      <DeliveryGallery delivery={shared.delivery} mode="guest" eventDate={shared.eventDate} heading={shared.projectTitle} />
      <footer className="ux-guest-foot">
        Photographed by Synergy Capture Films, Kampala · <a href="https://synergyconceptshub.com/capture-films/">synergyconceptshub.com</a>
      </footer>
    </main>
  );
}
