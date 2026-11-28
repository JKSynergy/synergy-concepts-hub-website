// Messages to clients about their galleries. SERVER ONLY.
//
//   galleryReady     when a gallery is published (once; staff can resend)
//   closingSoon      7 days and 1 day before it expires (daily job)
//   reviewRequest    a few days after the client's first download (daily job,
//                    only when GOOGLE_REVIEW_URL is set)
//   moreTimeRequest  to the studio, when a client asks for more time
//
// Which messages are due is decided by pure functions (tested); the daily job
// and the actions only send them and record that they were sent.

import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail, type EmailOutcome } from "@/lib/email/notify";
import { getPortalBaseUrl } from "@/lib/portal-url";
import { SCH_BRAND } from "@/lib/pdf/invoice-doc";

import { closingNoticeDue, reviewDue, whatsappNumber, type MessageRow } from "@/lib/delivery/message-rules";
export { closingNoticeDue, reviewDue, whatsappNumber, type MessageRow };

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const fmt = (d: string) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Kampala" });
const firstName = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0] || "there";

// ── Templates ────────────────────────────────────────────────────────────────

function wrap(body: string) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1d1d1f;max-width:560px">
${body}
<p style="margin-top:28px;color:#6e6e73;font-size:13px">${esc(SCH_BRAND.name)} · ${esc(SCH_BRAND.phone)} · ${esc(SCH_BRAND.website)}</p>
</div>`;
}
const button = (href: string, label: string) =>
  `<p style="margin:22px 0"><a href="${href}" style="background:#e8892b;color:#fff;text-decoration:none;padding:12px 22px;font-weight:bold;display:inline-block">${esc(label)}</a></p>`;

export function galleryReadyEmail(p: { name: string | null; title: string; url: string; expiresAt: string | null; locked: boolean }) {
  return {
    subject: `Your photos are ready: ${p.title}`,
    html: wrap(`<p>Hello ${esc(firstName(p.name))},</p>
<p>Your gallery <b>${esc(p.title)}</b> is ready to view in your client portal.</p>
${button(p.url, "Open your gallery")}
<p>${p.locked ? "You can view everything now. Downloads open once the balance on your project is paid, and you can pay from the gallery." : "You can view and download everything, one photo at a time, by album, or all at once."}
${p.expiresAt ? ` The gallery is available until <b>${fmt(p.expiresAt)}</b>, so please download your files before then.` : ""}</p>
<p>To show family and friends, use the <b>Share</b> button in the gallery.</p>`),
  };
}

export function closingSoonEmail(p: { name: string | null; title: string; url: string; expiresAt: string; which: "7" | "1"; downloaded: boolean }) {
  const when = p.which === "1" ? "tomorrow" : `on ${fmt(p.expiresAt)}`;
  return {
    subject: p.which === "1" ? `Last day to download: ${p.title}` : `Your gallery closes ${when}: ${p.title}`,
    html: wrap(`<p>Hello ${esc(firstName(p.name))},</p>
<p>Your gallery <b>${esc(p.title)}</b> closes <b>${when}</b>. After that the files are removed from the portal.</p>
<p>${p.downloaded ? "If you haven't saved everything yet, download it now." : "It looks like nothing has been downloaded yet. Please download your photos and films now."}</p>
${button(p.url, "Open your gallery")}
<p>Need more time? Open the gallery and choose <b>Ask for more time</b>, or reply to this email.</p>`),
  };
}

export function reviewRequestEmail(p: { name: string | null; title: string; reviewUrl: string }) {
  return {
    subject: `How did we do? ${p.title}`,
    html: wrap(`<p>Hello ${esc(firstName(p.name))},</p>
<p>Thank you for choosing us for <b>${esc(p.title)}</b>. We hope you love your photos and films.</p>
<p>If you have a minute, a short Google review would mean a lot to us and helps other families find us.</p>
${button(p.reviewUrl, "Leave a review")}
<p>And if anything wasn't right, just reply to this email and tell us.</p>`),
  };
}

export function moreTimeRequestEmail(p: { client: string; title: string; expiresAt: string | null; adminUrl: string }) {
  return {
    subject: `${p.client} asked for more time: ${p.title}`,
    html: wrap(`<p><b>${esc(p.client)}</b> asked for more time on the gallery <b>${esc(p.title)}</b>${p.expiresAt ? `, which closes on ${fmt(p.expiresAt)}` : ""}.</p>
${button(p.adminUrl, "Open the gallery")}
<p>Use <b>Extend 30 days</b> on the gallery to give them more time.</p>`),
  };
}

/** A ready-written WhatsApp message for staff to send themselves. */
export function galleryReadyWhatsApp(p: { phone: string | null | undefined; name: string | null; title: string; url: string }): string | null {
  const n = whatsappNumber(p.phone);
  if (!n) return null;
  const text = `Hello ${firstName(p.name)}, your gallery "${p.title}" is ready. Open it here: ${p.url}`;
  return `https://wa.me/${n}?text=${encodeURIComponent(text)}`;
}

// ── Sending ──────────────────────────────────────────────────────────────────

export type ClientContact = { email: string | null; full_name: string | null; phone: string | null };

export async function projectClient(admin: SupabaseClient, projectId: string): Promise<ClientContact & { title: string } | null> {
  const { data: p } = await admin.from("projects").select("title, client_id").eq("id", projectId).maybeSingle();
  if (!p?.client_id) return null;
  const { data: c } = await admin.from("profiles").select("email, full_name, phone").eq("id", p.client_id).maybeSingle();
  return { title: p.title, email: c?.email ?? null, full_name: c?.full_name ?? null, phone: c?.phone ?? null };
}

export const clientGalleryUrl = (projectId: string, deliveryId: string) => `${getPortalBaseUrl()}/client/projects/${projectId}/gallery/${deliveryId}`;

/** "Your gallery is ready" to the project's client. Records it when sent. */
export async function sendGalleryReady(
  admin: SupabaseClient,
  d: { id: string; project_id: string; title: string; expires_at: string | null },
  locked: boolean
): Promise<{ outcome: EmailOutcome | { status: "no_email" }; whatsapp: string | null }> {
  const client = await projectClient(admin, d.project_id);
  const url = clientGalleryUrl(d.project_id, d.id);
  const whatsapp = client ? galleryReadyWhatsApp({ phone: client.phone, name: client.full_name, title: d.title, url }) : null;
  if (!client?.email) return { outcome: { status: "no_email" }, whatsapp };
  const mail = galleryReadyEmail({ name: client.full_name, title: d.title, url, expiresAt: d.expires_at, locked });
  const outcome = await sendEmail({ to: client.email, ...mail });
  if (outcome.status === "sent") {
    await admin.from("deliveries").update({ client_notified_at: new Date().toISOString() }).eq("id", d.id);
  }
  return { outcome, whatsapp };
}

/** The daily job: closing reminders and review requests. Returns counts. */
export async function runDeliveryMessages(admin: SupabaseClient, now = new Date()) {
  const counts = { closing: 0, reviews: 0, skipped: 0, failed: 0 };
  const { data: rows, error } = await admin
    .from("deliveries")
    .select("id, project_id, title, status, is_visible_to_client, expires_at, expiry_notice_7_at, expiry_notice_1_at, client_downloaded_at, review_requested_at")
    .eq("status", "ready")
    .eq("is_visible_to_client", true)
    .limit(2000);
  if (error || !rows) return { ...counts, error: "Run migration 048 to enable client reminders" };
  const reviewUrl = process.env.GOOGLE_REVIEW_URL?.startsWith("https://") ? process.env.GOOGLE_REVIEW_URL : null;

  for (const d of rows as (MessageRow & { project_id: string; title: string })[]) {
    const which = closingNoticeDue(d, now);
    const wantsReview = !!reviewUrl && reviewDue(d, now);
    if (!which && !wantsReview) continue;
    const client = await projectClient(admin, d.project_id);
    if (!client?.email) {
      counts.skipped++;
      continue;
    }
    if (which) {
      const mail = closingSoonEmail({
        name: client.full_name,
        title: d.title,
        url: clientGalleryUrl(d.project_id, d.id),
        expiresAt: d.expires_at!,
        which,
        downloaded: !!d.client_downloaded_at,
      });
      const r = await sendEmail({ to: client.email, ...mail });
      if (r.status === "sent") {
        // The 1-day notice also stands for the 7-day one, so a late start never sends both.
        const stamp = new Date().toISOString();
        await admin.from("deliveries").update(which === "1" ? { expiry_notice_1_at: stamp, expiry_notice_7_at: d.expiry_notice_7_at ?? stamp } : { expiry_notice_7_at: stamp }).eq("id", d.id);
        counts.closing++;
      } else if (r.status === "failed") counts.failed++;
      else counts.skipped++;
    }
    if (wantsReview) {
      const r = await sendEmail({ to: client.email, ...reviewRequestEmail({ name: client.full_name, title: d.title, reviewUrl: reviewUrl! }) });
      if (r.status === "sent") {
        await admin.from("deliveries").update({ review_requested_at: new Date().toISOString() }).eq("id", d.id);
        counts.reviews++;
      } else if (r.status === "failed") counts.failed++;
      else counts.skipped++;
    }
  }
  return counts;
}
