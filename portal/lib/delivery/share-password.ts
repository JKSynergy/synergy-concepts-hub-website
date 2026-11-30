// Passwords on share links. SERVER ONLY.
//
// Stored as scrypt hashes ("scrypt$<salt>$<hash>"). After a guest types the
// right password they get a cookie for that link only: an HMAC of the link id
// and its current password hash, so changing or removing the password ends
// every earlier unlock. Nothing here is reversible to the password.

import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const KEYLEN = 32;
export const SHARE_PASSWORD_MIN = 4;
export const SHARE_PASSWORD_MAX = 64;
export const unlockCookieName = (shareId: string) => `g_${shareId.replace(/-/g, "").slice(0, 16)}`;

export function hashSharePassword(password: string): string {
  const salt = randomBytes(16).toString("base64url");
  const hash = scryptSync(password.normalize("NFKC"), salt, KEYLEN).toString("base64url");
  return `scrypt$${salt}$${hash}`;
}

export function verifySharePassword(password: string, stored: string | null | undefined): boolean {
  if (typeof password !== "string" || !stored) return false;
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  const got = scryptSync(password.normalize("NFKC"), salt, KEYLEN);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The cookie value proving this browser unlocked this link (tied to the current password). */
export function unlockToken(shareId: string, passwordHash: string, secret: string): string {
  return createHmac("sha256", secret).update(`unlock|${shareId}|${passwordHash}`).digest("base64url");
}

export function unlockValid(cookie: string | undefined, shareId: string, passwordHash: string, secret: string): boolean {
  if (!cookie) return false;
  const want = Buffer.from(unlockToken(shareId, passwordHash, secret));
  const got = Buffer.from(cookie);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Whether a share link has passed its own end date. */
export function shareExpired(expiresAt: string | null | undefined, now = new Date()): boolean {
  return !!expiresAt && new Date(expiresAt).getTime() <= now.getTime();
}
