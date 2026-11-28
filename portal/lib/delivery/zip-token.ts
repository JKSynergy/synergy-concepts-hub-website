// Short-lived signed token for the "Download all" zip Worker.
// The portal signs only after the caller's own session has proved they may see
// the delivery (row-level security). The Worker verifies the same HMAC with the
// shared DELIVERY_ZIP_SECRET and streams the zip from the delivery's manifest.

import { createHmac, timingSafeEqual } from "node:crypto";
import { isUuid } from "../security/access.ts";

export const ZIP_TOKEN_TTL_MS = 15 * 60 * 1000;
const CONTEXT = "sch-delivery-zip-v1\0";

/** m: which zip list to use ("all", "sel" for the client's selection, or "a-<album id>"); absent means the delivery's manifest.json. */
export type ZipToken = { v: 1; p: string; d: string; exp: number; m?: string };

export const ZIP_SELECTION = /^(all|sel|a-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

const sign = (encoded: string, secret: string) =>
  createHmac("sha256", secret).update(CONTEXT).update(encoded).digest();

export function createZipToken(projectId: string, deliveryId: string, secret: string, now = Date.now(), selection?: string): string {
  if (!isUuid(projectId) || !isUuid(deliveryId)) throw new Error("Invalid delivery");
  if (!secret || secret.length < 32) throw new Error("Zip signing secret must be at least 32 characters");
  if (selection !== undefined && !ZIP_SELECTION.test(selection)) throw new Error("Invalid zip selection");
  const payload: ZipToken = { v: 1, p: projectId, d: deliveryId, exp: now + ZIP_TOKEN_TTL_MS, ...(selection ? { m: selection } : {}) };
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
  if (p.m !== undefined && (typeof p.m !== "string" || !ZIP_SELECTION.test(p.m))) return null;
  return p;
}
