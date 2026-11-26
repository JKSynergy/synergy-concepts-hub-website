// Short-lived signed token for the "Download all" zip Worker.
// The portal signs only after the caller's own session has proved they may see
// the delivery (row-level security). The Worker verifies the same HMAC with the
// shared DELIVERY_ZIP_SECRET and streams the zip from the delivery's manifest.

import { createHmac, timingSafeEqual } from "node:crypto";
import { isUuid } from "../security/access.ts";

export const ZIP_TOKEN_TTL_MS = 15 * 60 * 1000;
const CONTEXT = "sch-delivery-zip-v1\0";

export type ZipToken = { v: 1; p: string; d: string; exp: number };

const sign = (encoded: string, secret: string) =>
  createHmac("sha256", secret).update(CONTEXT).update(encoded).digest();

export function createZipToken(projectId: string, deliveryId: string, secret: string, now = Date.now()): string {
  if (!isUuid(projectId) || !isUuid(deliveryId)) throw new Error("Invalid delivery");
  if (!secret || secret.length < 32) throw new Error("Zip signing secret must be at least 32 characters");
  const payload: ZipToken = { v: 1, p: projectId, d: deliveryId, exp: now + ZIP_TOKEN_TTL_MS };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${sign(encoded, secret).toString("base64url")}`;
}

export function verifyZipToken(token: string, secret: string, now = Date.now()): ZipToken | null {
  if (typeof token !== "string" || token.length > 1024) return null;
  const [encoded, sig, extra] = token.split(".");
  if (!encoded || !sig || extra !== undefined) return null;
  const expected = sign(encoded, secret);
  const actual = Buffer.from(sig, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  let p: ZipToken;
  try {
    p = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (p.v !== 1 || !isUuid(p.p) || !isUuid(p.d) || !Number.isSafeInteger(p.exp) || p.exp < now) return null;
  return p;
}
