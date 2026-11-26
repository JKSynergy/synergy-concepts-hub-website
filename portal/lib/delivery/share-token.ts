// View-only share links (/g/<token>) without storing a token in the database.
// The token is the share row's id plus an HMAC of it, so the server can show
// the same link again at any time, a leaked database row is not a working
// link, and "make a new link" simply revokes the row and creates another.

import { createHmac, timingSafeEqual } from "node:crypto";
import { isUuid } from "../security/access.ts";

const CONTEXT = "sch-delivery-share-v1\0";
const MAC_CHARS = 22; // 132 bits

function mac(id: string, secret: string): string {
  return createHmac("sha256", secret).update(CONTEXT).update(id).digest("base64url").slice(0, MAC_CHARS);
}

function uuidToB64(id: string): string {
  return Buffer.from(id.replace(/-/g, ""), "hex").toString("base64url");
}

function b64ToUuid(s: string): string | null {
  const hex = Buffer.from(s, "base64url").toString("hex");
  if (hex.length !== 32) return null;
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return isUuid(id) ? id : null;
}

export function shareSecret(env: Record<string, string | undefined> = { DELIVERY_ZIP_SECRET: process.env.DELIVERY_ZIP_SECRET }): string | null {
  const s = env.DELIVERY_ZIP_SECRET ?? "";
  return s.length >= 32 ? s : null;
}

export function shareToken(shareId: string, secret: string): string {
  if (!isUuid(shareId)) throw new Error("Invalid share");
  return uuidToB64(shareId) + mac(shareId, secret);
}

/** The share row id inside a token, or null if the token was not made by us. */
export function readShareToken(token: string, secret: string): string | null {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{44}$/.test(token)) return null;
  const id = b64ToUuid(token.slice(0, 22));
  if (!id) return null;
  const expected = Buffer.from(mac(id, secret));
  const actual = Buffer.from(token.slice(22));
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? id : null;
}
