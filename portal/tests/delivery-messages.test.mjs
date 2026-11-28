import test from "node:test";
import assert from "node:assert/strict";
import { closingNoticeDue, reviewDue, whatsappNumber } from "../lib/delivery/message-rules.ts";

const DAY = 86_400_000;
const now = new Date("2026-12-01T09:00:00Z");
const row = (over = {}) => ({
  id: "d", status: "ready", is_visible_to_client: true,
  expires_at: new Date(now.getTime() + 10 * DAY).toISOString(),
  expiry_notice_7_at: null, expiry_notice_1_at: null, client_downloaded_at: null, review_requested_at: null,
  ...over,
});
const inDays = (n) => new Date(now.getTime() + n * DAY).toISOString();

test("closing reminders: 7 days, then 1 day, each once, never after expiry", () => {
  assert.equal(closingNoticeDue(row(), now), null, "10 days left");
  assert.equal(closingNoticeDue(row({ expires_at: inDays(6.5) }), now), "7");
  assert.equal(closingNoticeDue(row({ expires_at: inDays(6.5), expiry_notice_7_at: inDays(-1) }), now), null, "already sent");
  assert.equal(closingNoticeDue(row({ expires_at: inDays(0.5), expiry_notice_7_at: inDays(-6) }), now), "1");
  assert.equal(closingNoticeDue(row({ expires_at: inDays(0.5), expiry_notice_1_at: inDays(0) }), now), null);
  assert.equal(closingNoticeDue(row({ expires_at: inDays(0.5) }), now), "1", "late start sends only the last-day notice");
  assert.equal(closingNoticeDue(row({ expires_at: inDays(5), expiry_notice_1_at: inDays(-1) }), now), null, "no 7-day after a 1-day");
  assert.equal(closingNoticeDue(row({ expires_at: inDays(-0.1) }), now), null, "expired");
  assert.equal(closingNoticeDue(row({ expires_at: inDays(3), is_visible_to_client: false }), now), null, "hidden");
  assert.equal(closingNoticeDue(row({ expires_at: inDays(3), status: "expired" }), now), null);
});

test("review request: once, 3 days after the first download", () => {
  assert.equal(reviewDue(row(), now), false, "never downloaded");
  assert.equal(reviewDue(row({ client_downloaded_at: inDays(-2) }), now), false, "too soon");
  assert.equal(reviewDue(row({ client_downloaded_at: inDays(-3) }), now), true);
  assert.equal(reviewDue(row({ client_downloaded_at: inDays(-5), review_requested_at: inDays(-1) }), now), false, "already asked");
});

test("WhatsApp numbers: Ugandan local numbers become international", () => {
  assert.equal(whatsappNumber("0772 123 456"), "256772123456");
  assert.equal(whatsappNumber("+256 772 123456"), "256772123456");
  assert.equal(whatsappNumber("256772123456"), "256772123456");
  assert.equal(whatsappNumber("+44 7700 900123"), "447700900123");
  assert.equal(whatsappNumber("12345"), null);
  assert.equal(whatsappNumber(""), null);
  assert.equal(whatsappNumber(null), null);
});
