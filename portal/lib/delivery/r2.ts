// Cloudflare R2 (S3-compatible) client for client deliveries. SERVER ONLY.
//
// Dependency-free AWS Signature Version 4: presigned URLs for the browser
// (uploads go straight to R2, never through the app server) and signed
// requests for the few calls the server makes itself (multipart create,
// list, complete, abort, HEAD, PUT manifest, DELETE).
//
// Configuration (environment):
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
//   R2_ENDPOINT (optional; defaults to https://<account>.r2.cloudflarestorage.com,
//                set only for local testing against an S3-compatible server)

import { createHash, createHmac } from "node:crypto";

export type R2Config = {
  endpoint: string; // origin, no trailing slash
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
};

// Listed explicitly so the variables are visible to the DEV launcher's guard test.
const R2_ENV = () => ({
  R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
  R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
  R2_BUCKET: process.env.R2_BUCKET,
  R2_ENDPOINT: process.env.R2_ENDPOINT,
});

export function r2Config(env: Record<string, string | undefined> = R2_ENV()): R2Config | null {
  const accessKeyId = env.R2_ACCESS_KEY_ID;
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY;
  const bucket = env.R2_BUCKET;
  const account = env.R2_ACCOUNT_ID;
  const endpoint = (env.R2_ENDPOINT || (account ? `https://${account}.r2.cloudflarestorage.com` : "")).replace(/\/+$/, "");
  if (!accessKeyId || !secretAccessKey || !bucket || !endpoint) return null;
  return { endpoint, bucket, accessKeyId, secretAccessKey, region: "auto" };
}

export function requireR2Config(): R2Config {
  const cfg = r2Config();
  if (!cfg) throw new Error("R2 storage is not configured");
  return cfg;
}

// ── SigV4 primitives ────────────────────────────────────────────────────────

const sha256hex = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding as S3 expects (encodeURIComponent leaves !'()* alone). */
export function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Path-style object path: /bucket/key with each key segment encoded. */
function objectPath(cfg: R2Config, key: string): string {
  if (!key) return `/${uriEncode(cfg.bucket)}`;
  return `/${uriEncode(cfg.bucket)}/${key.split("/").map(uriEncode).join("/")}`;
}

function canonicalQuery(query: Record<string, string>): string {
  return Object.keys(query)
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(query[k])}`)
    .join("&");
}

function amzDates(now: Date) {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, ""); // 20261126T101500Z
  return { amzDate: iso, day: iso.slice(0, 8) };
}

function signingKey(cfg: R2Config, day: string): Buffer {
  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, day);
  const kRegion = hmac(kDate, cfg.region);
  const kService = hmac(kRegion, "s3");
  return hmac(kService, "aws4_request");
}

function signature(cfg: R2Config, day: string, amzDate: string, canonicalRequest: string): string {
  const scope = `${day}/${cfg.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonicalRequest)].join("\n");
  return createHmac("sha256", signingKey(cfg, day)).update(toSign).digest("hex");
}

/**
 * A presigned URL the browser can use directly. Only `host` is signed unless
 * `signedHeaders` is given, in which case the browser must send exactly those
 * header values (used to pin Content-Type on uploads).
 */
export function presignUrl(
  cfg: R2Config,
  method: "GET" | "PUT",
  key: string,
  opts: { expiresIn: number; query?: Record<string, string>; signedHeaders?: Record<string, string>; now?: Date }
): string {
  return presignPath(cfg, method, objectPath(cfg, key), opts);
}

/** Lower-level presign for an exact request path (exported for tests). */
export function presignPath(
  cfg: R2Config,
  method: string,
  path: string,
  opts: { expiresIn: number; query?: Record<string, string>; signedHeaders?: Record<string, string>; now?: Date }
): string {
  const url = new URL(cfg.endpoint);
  const { amzDate, day } = amzDates(opts.now ?? new Date());
  const extra = Object.fromEntries(Object.entries(opts.signedHeaders ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()]));
  const headers: Record<string, string> = { host: url.host, ...extra };
  const headerNames = Object.keys(headers).sort();
  const query: Record<string, string> = {
    ...(opts.query ?? {}),
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.accessKeyId}/${day}/${cfg.region}/s3/aws4_request`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(Math.max(1, Math.min(604800, Math.floor(opts.expiresIn)))),
    "X-Amz-SignedHeaders": headerNames.join(";"),
  };
  const canonicalRequest = [
    method,
    path,
    canonicalQuery(query),
    headerNames.map((h) => `${h}:${headers[h]}\n`).join(""),
    headerNames.join(";"),
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const sig = signature(cfg, day, amzDate, canonicalRequest);
  return `${cfg.endpoint}${path}?${canonicalQuery(query)}&X-Amz-Signature=${sig}`;
}

/** Authorization header for a request (exported for tests). */
export function authorizationHeader(
  cfg: R2Config,
  method: string,
  path: string,
  query: Record<string, string>,
  headers: Record<string, string>, // must include host, x-amz-date and x-amz-content-sha256
  payloadHash: string
): string {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim()]));
  const headerNames = Object.keys(lower).sort();
  const amzDate = lower["x-amz-date"];
  const day = amzDate.slice(0, 8);
  const canonicalRequest = [
    method,
    path,
    canonicalQuery(query),
    headerNames.map((h) => `${h}:${lower[h]}\n`).join(""),
    headerNames.join(";"),
    payloadHash,
  ].join("\n");
  const sig = signature(cfg, day, amzDate, canonicalRequest);
  return (
    `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${day}/${cfg.region}/s3/aws4_request, ` +
    `SignedHeaders=${headerNames.join(";")}, Signature=${sig}`
  );
}

type SignedResponse = { status: number; headers: Headers; text: string };

/** A request signed with an Authorization header, made by the server. */
export async function signedRequest(
  cfg: R2Config,
  method: "GET" | "PUT" | "POST" | "DELETE" | "HEAD",
  key: string,
  opts: { query?: Record<string, string>; body?: string | Buffer; headers?: Record<string, string>; now?: Date } = {}
): Promise<SignedResponse> {
  const url = new URL(cfg.endpoint);
  const body = opts.body ?? "";
  const payloadHash = sha256hex(typeof body === "string" ? Buffer.from(body) : body);
  const { amzDate } = amzDates(opts.now ?? new Date());
  const headers: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    ...Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])),
  };
  const path = objectPath(cfg, key);
  const query = opts.query ?? {};
  const authorization = authorizationHeader(cfg, method, path, query, headers, payloadHash);
  const qs = canonicalQuery(query);
  const sendHeaders: Record<string, string> = { ...headers, authorization };
  delete sendHeaders.host;
  const res = await fetch(`${cfg.endpoint}${path}${qs ? `?${qs}` : ""}`, {
    method,
    headers: sendHeaders,
    body: method === "GET" || method === "HEAD" ? undefined : typeof body === "string" ? body : new Uint8Array(body),
    cache: "no-store",
  });
  const text = method === "HEAD" ? "" : await res.text();
  return { status: res.status, headers: res.headers, text };
}

// ── Small XML helpers (S3 responses are simple and flat) ───────────────────

function xmlValues(xml: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(decodeXml(m[1]));
  return out;
}
function decodeXml(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
const escXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

function fail(op: string, res: SignedResponse): never {
  const code = xmlValues(res.text, "Code")[0];
  throw new Error(`R2 ${op} failed (${res.status}${code ? ` ${code}` : ""})`);
}

// ── Operations ──────────────────────────────────────────────────────────────

export async function createMultipartUpload(cfg: R2Config, key: string, contentType: string): Promise<string> {
  const res = await signedRequest(cfg, "POST", key, { query: { uploads: "" }, headers: { "content-type": contentType } });
  if (res.status !== 200) fail("create multipart", res);
  const id = xmlValues(res.text, "UploadId")[0];
  if (!id) throw new Error("R2 create multipart returned no UploadId");
  return id;
}

export type UploadedPart = { partNumber: number; etag: string; size: number };

export async function listParts(cfg: R2Config, key: string, uploadId: string): Promise<UploadedPart[] | null> {
  const parts: UploadedPart[] = [];
  let marker = "";
  for (let page = 0; page < 20; page++) {
    const query: Record<string, string> = { uploadId, "max-parts": "1000" };
    if (marker) query["part-number-marker"] = marker;
    const res = await signedRequest(cfg, "GET", key, { query });
    if (res.status === 404) return null; // upload no longer exists
    if (res.status !== 200) fail("list parts", res);
    const blocks = res.text.match(/<Part>[\s\S]*?<\/Part>/g) ?? [];
    for (const b of blocks) {
      parts.push({
        partNumber: Number(xmlValues(b, "PartNumber")[0]),
        etag: xmlValues(b, "ETag")[0] ?? "",
        size: Number(xmlValues(b, "Size")[0]),
      });
    }
    if (xmlValues(res.text, "IsTruncated")[0] !== "true") break;
    marker = xmlValues(res.text, "NextPartNumberMarker")[0] ?? "";
    if (!marker) break;
  }
  return parts.sort((a, b) => a.partNumber - b.partNumber);
}

export async function completeMultipartUpload(cfg: R2Config, key: string, uploadId: string, parts: UploadedPart[]) {
  const body =
    "<CompleteMultipartUpload>" +
    parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escXml(p.etag)}</ETag></Part>`).join("") +
    "</CompleteMultipartUpload>";
  const res = await signedRequest(cfg, "POST", key, { query: { uploadId }, body, headers: { "content-type": "application/xml" } });
  // S3 can report an error inside a 200 response body.
  if (res.status !== 200 || /<Error>/.test(res.text)) fail("complete multipart", res);
}

export async function abortMultipartUpload(cfg: R2Config, key: string, uploadId: string) {
  const res = await signedRequest(cfg, "DELETE", key, { query: { uploadId } });
  if (res.status !== 204 && res.status !== 200 && res.status !== 404) fail("abort multipart", res);
}

export async function headObject(cfg: R2Config, key: string): Promise<{ size: number; contentType: string } | null> {
  const res = await signedRequest(cfg, "HEAD", key);
  if (res.status === 404) return null;
  if (res.status !== 200) fail("head", res);
  return {
    size: Number(res.headers.get("content-length") ?? "-1"),
    contentType: (res.headers.get("content-type") ?? "").toLowerCase().split(";", 1)[0].trim(),
  };
}

export async function putObject(cfg: R2Config, key: string, body: string | Buffer, contentType: string) {
  const res = await signedRequest(cfg, "PUT", key, { body, headers: { "content-type": contentType } });
  if (res.status !== 200) fail("put", res);
}

export async function deleteObject(cfg: R2Config, key: string) {
  const res = await signedRequest(cfg, "DELETE", key);
  if (res.status !== 204 && res.status !== 200 && res.status !== 404) fail("delete", res);
}

/** Every key under a prefix (ListObjectsV2, paginated). */
export async function listKeys(cfg: R2Config, prefix: string, limit = 20000): Promise<string[]> {
  const keys: string[] = [];
  let token = "";
  while (keys.length < limit) {
    const query: Record<string, string> = { "list-type": "2", prefix, "max-keys": "1000" };
    if (token) query["continuation-token"] = token;
    const res = await signedRequest(cfg, "GET", "", { query });
    if (res.status !== 200) fail("list", res);
    const blocks = res.text.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? [];
    for (const b of blocks) keys.push(xmlValues(b, "Key")[0]);
    if (xmlValues(res.text, "IsTruncated")[0] !== "true") break;
    token = xmlValues(res.text, "NextContinuationToken")[0] ?? "";
    if (!token) break;
  }
  return keys;
}

/** Delete up to 1000 keys per request. Returns the number of keys removed. */
export async function deleteKeys(cfg: R2Config, keys: string[]): Promise<number> {
  let removed = 0;
  for (let i = 0; i < keys.length; i += 1000) {
    const batch = keys.slice(i, i + 1000);
    const body =
      "<Delete><Quiet>true</Quiet>" + batch.map((k) => `<Object><Key>${escXml(k)}</Key></Object>`).join("") + "</Delete>";
    const md5 = createHash("md5").update(body).digest("base64");
    const res = await signedRequest(cfg, "POST", "", {
      query: { delete: "" },
      body,
      headers: { "content-type": "application/xml", "content-md5": md5 },
    });
    if (res.status !== 200) fail("delete objects", res);
    const errors = (res.text.match(/<Error>/g) ?? []).length;
    removed += batch.length - errors;
    if (errors) throw new Error(`R2 delete objects: ${errors} keys could not be deleted`);
  }
  return removed;
}
