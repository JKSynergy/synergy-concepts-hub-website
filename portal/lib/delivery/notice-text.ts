// What staff are told after publishing, depending on whether the client was emailed.
export type EmailedStatus = "sent" | "skipped" | "failed" | "no_email" | "already" | undefined;

export function publishedMessage(emailed: EmailedStatus, base = "Published"): string {
  switch (emailed) {
    case "sent":
      return `${base}. The client was emailed a link.`;
    case "skipped":
      return `${base}. Email isn't set up in the portal, so send the client the WhatsApp message from the gallery.`;
    case "failed":
      return `${base}, but the email to the client failed. Send it again from the gallery.`;
    case "no_email":
      return `${base}. The client has no email address on file.`;
    default:
      return `${base}.`;
  }
}
