import test from "node:test";
import assert from "node:assert/strict";
import { hashSharePassword, verifySharePassword, unlockToken, unlockValid, shareExpired, unlockCookieName } from "../lib/delivery/share-password.ts";

test("share passwords are hashed with a salt and verified exactly", () => {
  const h1 = hashSharePassword("Juliet2026");
  const h2 = hashSharePassword("Juliet2026");
  assert.match(h1, /^scrypt\$/);
  assert.notEqual(h1, h2, "salted");
  assert.ok(!h1.includes("Juliet2026"));
  assert.equal(verifySharePassword("Juliet2026", h1), true);
  assert.equal(verifySharePassword("juliet2026", h1), false);
  assert.equal(verifySharePassword("", h1), false);
  assert.equal(verifySharePassword("Juliet2026", null), false);
  assert.equal(verifySharePassword("Juliet2026", "plaintext"), false);
});

test("an unlock is tied to the link and its current password", () => {
  const secret = "s".repeat(40);
  const id = "11111111-2222-3333-4444-555555555555";
  const h = hashSharePassword("abcd");
  const t = unlockToken(id, h, secret);
  assert.equal(unlockValid(t, id, h, secret), true);
  assert.equal(unlockValid(t, id, hashSharePassword("abcd"), secret), false, "new password ends old unlocks");
  assert.equal(unlockValid(t, "11111111-2222-3333-4444-555555555556", h, secret), false, "another link");
  assert.equal(unlockValid(t, id, h, "t".repeat(40)), false, "another secret");
  assert.equal(unlockValid(undefined, id, h, secret), false);
  assert.equal(unlockValid("x", id, h, secret), false);
  assert.match(unlockCookieName(id), /^g_[0-9a-f]{16}$/);
});

test("share link end dates", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  assert.equal(shareExpired(null, now), false);
  assert.equal(shareExpired("2026-12-02T00:00:00Z", now), false);
  assert.equal(shareExpired("2026-11-30T23:59:59Z", now), true);
});
