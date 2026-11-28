// Which client messages a delivery is due for. Pure, no imports (tested directly).

const DAY = 24 * 60 * 60 * 1000;
export const REVIEW_AFTER_DAYS = 3;

/** A phone number as wa.me wants it (Uganda: 07… becomes 2567…). Null when it does not look like a number. */
export function whatsappNumber(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/[^0-9]/g, "");
  if (/^0\d{9}$/.test(digits)) return `256${digits.slice(1)}`;
  if (/^256\d{9}$/.test(digits)) return digits;
  if (/^[1-9]\d{8,14}$/.test(digits)) return digits;
  return null;
}

export type MessageRow = {
  id: string;
  status: string;
  is_visible_to_client: boolean;
  expires_at: string | null;
  expiry_notice_7_at: string | null;
  expiry_notice_1_at: string | null;
  client_downloaded_at: string | null;
  review_requested_at: string | null;
};

/** Which reminder a delivery is due for today, if any (the nearer one wins; none after expiry). */
export function closingNoticeDue(d: MessageRow, now: Date): "7" | "1" | null {
  if (d.status !== "ready" || !d.is_visible_to_client || !d.expires_at) return null;
  const left = new Date(d.expires_at).getTime() - now.getTime();
  if (left <= 0) return null;
  if (left <= 1 * DAY) return d.expiry_notice_1_at ? null : "1";
  if (left <= 7 * DAY) return d.expiry_notice_7_at || d.expiry_notice_1_at ? null : "7";
  return null;
}

/** Ask for a review once, a few days after the client first downloaded, while the gallery is still open. */
export function reviewDue(d: MessageRow, now: Date): boolean {
  if (d.review_requested_at || !d.client_downloaded_at || d.status !== "ready") return false;
  return now.getTime() - new Date(d.client_downloaded_at).getTime() >= REVIEW_AFTER_DAYS * DAY;
}
