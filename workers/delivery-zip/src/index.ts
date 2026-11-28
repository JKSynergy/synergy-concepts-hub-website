// SCH "Download all" Worker.
//
// GET /zip/<token>/<part>
//   <token>  signed by the portal (HMAC-SHA256, 15 minutes) after the client's
//            own session proved they may see the delivery; it names the
//            selection (everything, or one album) the portal listed
//   <part>   1-based; very large deliveries are zipped 900 files per part
//
// Streams a stored ZIP of the delivery straight from the private R2 bucket.
// Nothing is buffered: each file's R2 body is piped into the response.

import { planZip, type ZipEntry } from "./zip";

export interface Env {
  DELIVERIES: R2Bucket;
  DELIVERY_ZIP_SECRET: string;
  PORTAL_ORIGIN?: string;
}

const FILES_PER_ZIP = 900; // must match DELIVERY_FILES_PER_ZIP in the portal
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTEXT = "sch-delivery-zip-v1\0";

type Manifest = {
  v: 1;
  delivery_id: string;
  project_id: string;
  zip_name: string;
  files: { key: string; name: string; size: number; crc32: number }[];
};

function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

type Claim = { p: string; d: string; m: string | null };
const SELECTION = /^(all|sel|a-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
type Verified = { ok: true; claim: Claim } | { ok: false; reason: "no_secret" | "malformed" | "signature" | "expired" };

async function verifyToken(token: string, secret: string): Promise<Verified> {
  if (!secret || secret.length < 32) return { ok: false, reason: "no_secret" };
  if (token.length > 1024) return { ok: false, reason: "malformed" };
  const [encoded, sig, extra] = token.split(".");
  if (!encoded || !sig || extra !== undefined) return { ok: false, reason: "malformed" };
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  let sigBytes: Uint8Array;
  try {
    sigBytes = b64urlToBytes(sig);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const ok = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(CONTEXT + encoded));
  if (!ok) return { ok: false, reason: "signature" };
  let p: { v?: number; p?: string; d?: string; exp?: number; m?: unknown };
  try {
    p = JSON.parse(new TextDecoder().decode(b64urlToBytes(encoded)));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (p.v !== 1 || !UUID.test(p.p ?? "") || !UUID.test(p.d ?? "") || typeof p.exp !== "number") return { ok: false, reason: "malformed" };
  if (p.m !== undefined && (typeof p.m !== "string" || !SELECTION.test(p.m))) return { ok: false, reason: "malformed" };
  if (p.exp < Date.now()) return { ok: false, reason: "expired" };
  return { ok: true, claim: { p: p.p!, d: p.d!, m: (p.m as string | undefined) ?? null } };
}

/** A short, one-way fingerprint so an admin can confirm both sides hold the same secret. */
async function fingerprint(secret: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return [...new Uint8Array(h)].slice(0, 4).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") return text(405, "Method not allowed");
    if (url.pathname === "/health") {
      const secret = env.DELIVERY_ZIP_SECRET ?? "";
      return new Response(
        JSON.stringify({ ok: true, secret_set: secret.length >= 32, secret_length: secret.length, secret_fingerprint: secret ? await fingerprint(secret) : null }),
        { headers: { "content-type": "application/json", "cache-control": "no-store" } }
      );
    }
    const m = url.pathname.match(/^\/zip\/([A-Za-z0-9_\-.]+)\/(\d{1,3})$/);
    if (!m) return text(404, "Not found");

    const v = await verifyToken(m[1], env.DELIVERY_ZIP_SECRET);
    if (!v.ok) {
      console.warn("zip link refused", v.reason);
      if (v.reason === "expired") return text(403, "This download link has expired. Go back to the portal and choose Download all again.");
      if (v.reason === "no_secret") return text(503, "Download all is not set up yet (the Worker has no DELIVERY_ZIP_SECRET).");
      if (v.reason === "signature") return text(403, "This download link was not accepted (the portal and the download service hold different secrets).");
      return text(400, "This download link is not valid.");
    }
    const claim = v.claim;

    const prefix = `d/${claim.p}/${claim.d}/`;
    // The portal writes a zip list for each selection (everything, or one album)
    // when the link is made; older links use the delivery's manifest.json.
    const manifestObj = await env.DELIVERIES.get(claim.m ? `${prefix}z/${claim.m}.json` : `${prefix}manifest.json`);
    if (!manifestObj) return text(404, "This delivery is no longer available.");
    const manifest = (await manifestObj.json()) as Manifest;
    if (manifest.v !== 1 || manifest.delivery_id !== claim.d || manifest.project_id !== claim.p) return text(404, "Not found");

    const parts = Math.max(1, Math.ceil(manifest.files.length / FILES_PER_ZIP));
    const part = Number(m[2]);
    if (part < 1 || part > parts) return text(404, "Not found");
    const files = manifest.files.slice((part - 1) * FILES_PER_ZIP, part * FILES_PER_ZIP);
    // Only keys inside this delivery's own folder are ever read.
    if (files.some((f) => !f.key.startsWith(`${prefix}f/`) || !Number.isSafeInteger(f.size) || f.size <= 0)) {
      return text(500, "Delivery manifest is invalid");
    }

    const entries: ZipEntry[] = files.map((f) => ({ name: f.name, size: f.size, crc32: f.crc32 }));
    const plan = planZip(entries, manifestObj.uploaded);
    const baseName = manifest.zip_name.replace(/\.zip$/i, "");
    const name = parts > 1 ? `${baseName} (part ${part} of ${parts}).zip` : `${baseName}.zip`;
    const headers = {
      "content-type": "application/zip",
      "content-length": String(plan.length),
      "content-disposition": contentDisposition(name),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    };
    if (req.method === "HEAD") return new Response(null, { headers });

    const { readable, writable } = new FixedLengthStream(plan.length);
    const pump = async () => {
      try {
        for (let i = 0; i < files.length; i++) {
          const w = writable.getWriter();
          await w.write(plan.headers[i]);
          w.releaseLock();
          const obj = await env.DELIVERIES.get(files[i].key);
          if (!obj || obj.size !== files[i].size) throw new Error(`missing or changed: ${files[i].key}`);
          // Native pipe: bytes move without passing through JavaScript.
          await obj.body.pipeTo(writable, { preventClose: true });
        }
        const w = writable.getWriter();
        await w.write(plan.trailer);
        await w.close();
      } catch (e) {
        console.error("zip stream failed", e instanceof Error ? e.message : e);
        await writable.abort(e).catch(() => undefined);
      }
    };
    ctx.waitUntil(pump());
    return new Response(readable, { headers });
  },
};
