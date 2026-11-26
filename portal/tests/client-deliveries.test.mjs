import test from "node:test";
import assert from "node:assert/strict";
import { crc32 as zlibCrc32 } from "node:zlib";
import { randomBytes } from "node:crypto";
import { createDb, asUser, asService, rejects } from "./helpers/db.mjs";
import { presignPath, authorizationHeader, uriEncode, r2Config } from "../lib/delivery/r2.ts";
import {
  attachmentDisposition,
  cleanRelativePath,
  cleanDeliveryTitle,
  deliveryFileType,
  deliveryObjectKey,
  deliveryThumbKey,
  isJunkFile,
  partCount,
  usesMultipart,
  validateDeliveryFiles,
  zipPartCount,
  DELIVERY_PART_BYTES,
} from "../lib/delivery/rules.ts";
import { createZipToken, verifyZipToken } from "../lib/delivery/zip-token.ts";
import { crc32, crc32Update } from "../lib/delivery/crc32.ts";

// ── SigV4: AWS's published examples ────────────────────────────────────────
// https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
const AWS = {
  endpoint: "https://examplebucket.s3.amazonaws.com",
  bucket: "examplebucket",
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  region: "us-east-1",
};

test("presigned URL matches the AWS SigV4 query-string example", () => {
  const url = presignPath(AWS, "GET", "/test.txt", { expiresIn: 86400, now: new Date("2013-05-24T00:00:00Z") });
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});

test("Authorization header matches the AWS SigV4 GET Object example", () => {
  const auth = authorizationHeader(
    AWS,
    "GET",
    "/test.txt",
    {},
    {
      host: "examplebucket.s3.amazonaws.com",
      range: "bytes=0-9",
      "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "x-amz-date": "20130524T000000Z",
    },
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  );
  assert.match(auth, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  assert.match(auth, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date/);
});

test("URI encoding follows RFC 3986 as S3 requires", () => {
  assert.equal(uriEncode("a b!'()*~"), "a%20b%21%27%28%29%2A~");
  assert.equal(uriEncode("attachment; filename=\"x\""), "attachment%3B%20filename%3D%22x%22");
});

test("R2 config needs all four settings and defaults the endpoint from the account", () => {
  assert.equal(r2Config({}), null);
  assert.equal(r2Config({ R2_ACCOUNT_ID: "abc", R2_ACCESS_KEY_ID: "k", R2_BUCKET: "b" }), null);
  const cfg = r2Config({ R2_ACCOUNT_ID: "abc", R2_ACCESS_KEY_ID: "k", R2_SECRET_ACCESS_KEY: "s", R2_BUCKET: "b" });
  assert.equal(cfg.endpoint, "https://abc.r2.cloudflarestorage.com");
  assert.equal(cfg.region, "auto");
});

// ── Folder rules ────────────────────────────────────────────────────────────

test("folder validation keeps subfolders, skips system files and reports problems", () => {
  const res = validateDeliveryFiles([
    { relativePath: "Julie Final Edited/_KIM2776.jpg", size: 12_000_000 },
    { relativePath: "Julie Final Edited/Ceremony/_KIM2791.JPG", size: 9_000_000 },
    { relativePath: "Julie Final Edited/film.mov", size: 2_000_000_000 },
    { relativePath: "Julie Final Edited/.DS_Store", size: 6148 },
    { relativePath: "Julie Final Edited/Thumbs.db", size: 100 },
    { relativePath: "Julie Final Edited/catalog.lrcat", size: 100 },
    { relativePath: "Julie Final Edited/empty.jpg", size: 0 },
    { relativePath: "Julie Final Edited/_KIM2776.JPG", size: 5 },
  ]);
  assert.deepEqual(res.files.map((f) => f.relativePath), [
    "Julie Final Edited/_KIM2776.jpg",
    "Julie Final Edited/Ceremony/_KIM2791.JPG",
    "Julie Final Edited/film.mov",
  ]);
  assert.equal(res.files[2].contentType, "video/quicktime");
  assert.equal(res.totalBytes, 2_021_000_000);
  assert.equal(res.problems.length, 3); // lrcat, empty, duplicate (case-insensitive)
});

test("paths cannot escape the folder and titles are cleaned", () => {
  assert.equal(cleanRelativePath("../etc/passwd"), null);
  assert.equal(cleanRelativePath("a\\b\\c.jpg"), "a/b/c.jpg");
  assert.equal(cleanRelativePath("/abs/./x.jpg"), "abs/x.jpg");
  assert.equal(cleanRelativePath("x\u0000y.jpg"), "xy.jpg");
  assert.equal(cleanDeliveryTitle("  Julie \n wedding  "), "Julie wedding");
  assert.equal(cleanDeliveryTitle(""), null);
  assert.equal(cleanDeliveryTitle("x".repeat(181)), null);
  assert.equal(isJunkFile("a/._IMG_1.jpg"), true);
  assert.equal(deliveryFileType("photo.HEIC").kind, "image");
  assert.equal(deliveryFileType("script.html"), null);
  assert.equal(deliveryFileType("image.svg"), null);
});

test("storage keys come only from ids", () => {
  const p = "10000000-0000-0000-0000-000000000001";
  const d = "20000000-0000-0000-0000-000000000001";
  const f = "30000000-0000-0000-0000-000000000001";
  assert.equal(deliveryObjectKey(p, d, f), `d/${p}/${d}/f/${f}`);
  assert.equal(deliveryThumbKey(p, d, f), `d/${p}/${d}/t/${f}.jpg`);
});

test("multipart sizing and zip parts", () => {
  assert.equal(usesMultipart(DELIVERY_PART_BYTES), false);
  assert.equal(usesMultipart(DELIVERY_PART_BYTES + 1), true);
  assert.equal(partCount(821 * 1024 * 1024), Math.ceil(821 / 16));
  assert.equal(zipPartCount(0), 1);
  assert.equal(zipPartCount(900), 1);
  assert.equal(zipPartCount(901), 2);
});

test("download names are safe in the header and keep UTF-8", () => {
  const h = attachmentDisposition('Julie/Kwanjula "ŋ".jpg');
  assert.equal(h, `attachment; filename="Kwanjula ___.jpg"; filename*=UTF-8''Kwanjula%20%22%C5%8B%22.jpg`);
  assert.match(attachmentDisposition("a.jpg", true), /^inline;/);
});

// ── Checksums and zip tokens ────────────────────────────────────────────────

test("CRC-32 matches the standard check value and zlib", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  for (const n of [0, 1, 7, 8, 9, 1000, 65537]) {
    const b = randomBytes(n);
    assert.equal(crc32(b), zlibCrc32(b), `length ${n}`);
    const half = Math.floor(n / 2);
    assert.equal(crc32Update(crc32(b.subarray(0, half)), b.subarray(half)), zlibCrc32(b), `chunked ${n}`);
  }
});

test("zip tokens verify, expire and cannot be altered", () => {
  const secret = "s".repeat(40);
  const p = "10000000-0000-0000-0000-000000000001";
  const d = "20000000-0000-0000-0000-000000000001";
  const t = createZipToken(p, d, secret, 1_000);
  assert.deepEqual(verifyZipToken(t, secret, 2_000), { v: 1, p, d, exp: 1_000 + 15 * 60 * 1000 });
  assert.equal(verifyZipToken(t, secret, 1_000 + 15 * 60 * 1000 + 1), null);
  assert.equal(verifyZipToken(t, "x".repeat(40), 2_000), null);
  const [enc, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ v: 1, p, d: "20000000-0000-0000-0000-000000000002", exp: 9e15 })).toString("base64url");
  assert.equal(verifyZipToken(`${forged}.${sig}`, secret, 2_000), null);
  assert.equal(verifyZipToken(`${enc}.${sig}.x`, secret, 2_000), null);
  assert.throws(() => createZipToken(p, d, "short"));
});

// ── Database: migration 042 ─────────────────────────────────────────────────

const ADMIN = "00000000-0000-0000-0000-0000000000a1";
const STAFF = "00000000-0000-0000-0000-0000000000b1";
const ARCHIVED = "00000000-0000-0000-0000-0000000000b2";
const FINANCE = "00000000-0000-0000-0000-0000000000f1";
const CLIENT_A = "00000000-0000-0000-0000-0000000000c1";
const CLIENT_B = "00000000-0000-0000-0000-0000000000c2";
const PROJECT_A = "10000000-0000-0000-0000-000000000001";
const PROJECT_B = "10000000-0000-0000-0000-000000000002";
const D_PUB = "20000000-0000-0000-0000-000000000001"; // ready, published, current
const D_HIDDEN = "20000000-0000-0000-0000-000000000002"; // ready, hidden
const D_UPLOADING = "20000000-0000-0000-0000-000000000003";
const D_EXPIRED = "20000000-0000-0000-0000-000000000004"; // published but past expiry
const D_B = "20000000-0000-0000-0000-000000000005"; // client B's
const F_PUB = "30000000-0000-0000-0000-000000000001";
const F_PUB_PENDING = "30000000-0000-0000-0000-000000000002";
const F_HIDDEN = "30000000-0000-0000-0000-000000000003";

const prefix = (p, d) => `d/${p}/${d}/`;

async function setup(db) {
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${ADMIN}', 'admin@example.test'), ('${STAFF}', 'staff@example.test'),
      ('${ARCHIVED}', 'archived@example.test'), ('${FINANCE}', 'finance@example.test'),
      ('${CLIENT_A}', 'a@example.test'), ('${CLIENT_B}', 'b@example.test');
    INSERT INTO public.profiles (id, email, role, archived_at) VALUES
      ('${ADMIN}', 'admin@example.test', 'admin', NULL),
      ('${STAFF}', 'staff@example.test', 'staff', NULL),
      ('${ARCHIVED}', 'archived@example.test', 'staff', now()),
      ('${FINANCE}', 'finance@example.test', 'finance', NULL),
      ('${CLIENT_A}', 'a@example.test', 'client', NULL),
      ('${CLIENT_B}', 'b@example.test', 'client', NULL)
    ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, archived_at = EXCLUDED.archived_at;
    INSERT INTO public.projects (id, client_id, title) VALUES
      ('${PROJECT_A}', '${CLIENT_A}', 'Client A wedding'),
      ('${PROJECT_B}', '${CLIENT_B}', 'Client B wedding');
    INSERT INTO public.deliveries (id, project_id, title, status, is_visible_to_client, storage_prefix, expires_at, file_count, total_bytes) VALUES
      ('${D_PUB}', '${PROJECT_A}', 'Edited photos', 'ready', true, '${prefix(PROJECT_A, D_PUB)}', now() + interval '10 days', 1, 100),
      ('${D_HIDDEN}', '${PROJECT_A}', 'Raw selects', 'ready', false, '${prefix(PROJECT_A, D_HIDDEN)}', NULL, 1, 100),
      ('${D_UPLOADING}', '${PROJECT_A}', 'Film', 'uploading', false, '${prefix(PROJECT_A, D_UPLOADING)}', NULL, 0, 0),
      ('${D_EXPIRED}', '${PROJECT_A}', 'Old', 'ready', true, '${prefix(PROJECT_A, D_EXPIRED)}', now() - interval '1 day', 1, 100),
      ('${D_B}', '${PROJECT_B}', 'B photos', 'ready', true, '${prefix(PROJECT_B, D_B)}', now() + interval '10 days', 1, 100);
    INSERT INTO public.delivery_files (id, delivery_id, project_id, relative_path, size_bytes, content_type, kind, object_key, status, crc32) VALUES
      ('${F_PUB}', '${D_PUB}', '${PROJECT_A}', 'Edited/1.jpg', 100, 'image/jpeg', 'image', '${prefix(PROJECT_A, D_PUB)}f/${F_PUB}', 'ready', 1),
      ('${F_PUB_PENDING}', '${D_PUB}', '${PROJECT_A}', 'Edited/2.jpg', 100, 'image/jpeg', 'image', '${prefix(PROJECT_A, D_PUB)}f/${F_PUB_PENDING}', 'pending', NULL),
      ('${F_HIDDEN}', '${D_HIDDEN}', '${PROJECT_A}', 'Raw/1.jpg', 100, 'image/jpeg', 'image', '${prefix(PROJECT_A, D_HIDDEN)}f/${F_HIDDEN}', 'ready', 2);
  `);
}

const ids = async (db, user, table) =>
  asUser(db, user, async () => (await db.query(`SELECT id FROM public.${table} ORDER BY id`)).rows.map((r) => r.id));

const rpc = (db, user, sql) => asUser(db, user, async () => (await db.query(`SELECT ${sql} AS r`)).rows[0].r);

test("clients see only their own finished, published, unexpired deliveries", async () => {
  const db = await createDb();
  await setup(db);
  assert.deepEqual(await ids(db, CLIENT_A, "deliveries"), [D_PUB]);
  assert.deepEqual(await ids(db, CLIENT_A, "delivery_files"), [F_PUB]); // not the pending file, not hidden ones
  assert.deepEqual(await ids(db, CLIENT_B, "deliveries"), [D_B]);
  assert.deepEqual(await ids(db, CLIENT_B, "delivery_files"), []);
  assert.equal((await ids(db, STAFF, "deliveries")).length, 5);
  assert.equal((await ids(db, ADMIN, "delivery_files")).length, 3);
  // Finance and archived staff are not operational staff (same as deliverables).
  assert.deepEqual(await ids(db, FINANCE, "deliveries"), []);
  assert.deepEqual(await ids(db, ARCHIVED, "deliveries"), []);
});

test("signed-in users cannot write delivery tables directly", async () => {
  const db = await createDb();
  await setup(db);
  for (const user of [STAFF, ADMIN, CLIENT_A]) {
    await rejects(asUser(db, user, () => db.query(`UPDATE public.deliveries SET is_visible_to_client = true WHERE id = '${D_HIDDEN}'`)), `update as ${user}`);
    await rejects(asUser(db, user, () => db.query(`UPDATE public.delivery_files SET status = 'ready', crc32 = 1 WHERE id = '${F_PUB_PENDING}'`)), `file update as ${user}`);
    await rejects(asUser(db, user, () => db.query(`DELETE FROM public.deliveries WHERE id = '${D_PUB}'`)), `delete as ${user}`);
    await rejects(
      asUser(db, user, () =>
        db.query(`INSERT INTO public.deliveries (project_id, title, storage_prefix) VALUES ('${PROJECT_A}', 'x', 'x')`)
      ),
      `insert as ${user}`
    );
  }
});

test("storage keys, project and checksum are enforced by the database", async () => {
  const db = await createDb();
  await setup(db);
  const id = "30000000-0000-0000-0000-0000000000ff";
  await asService(db, async () => {
    // key outside the delivery's folder
    await rejects(db.query(`INSERT INTO public.delivery_files (id, delivery_id, project_id, relative_path, size_bytes, content_type, kind, object_key)
      VALUES ('${id}', '${D_PUB}', '${PROJECT_A}', 'x.jpg', 1, 'image/jpeg', 'image', '${prefix(PROJECT_B, D_B)}f/${id}')`));
    // file claims another project than its delivery
    await rejects(db.query(`INSERT INTO public.delivery_files (id, delivery_id, project_id, relative_path, size_bytes, content_type, kind, object_key)
      VALUES ('${id}', '${D_PUB}', '${PROJECT_B}', 'x.jpg', 1, 'image/jpeg', 'image', 'd/${PROJECT_B}/${D_PUB}/f/${id}')`));
    // ready without a checksum
    await rejects(db.query(`UPDATE public.delivery_files SET status = 'ready' WHERE id = '${F_PUB_PENDING}'`));
    // delivery prefix must match its ids
    await rejects(db.query(`INSERT INTO public.deliveries (project_id, title, storage_prefix) VALUES ('${PROJECT_A}', 'x', 'd/other/')`));
    // only finished deliveries can be visible
    await rejects(db.query(`UPDATE public.deliveries SET is_visible_to_client = true WHERE id = '${D_UPLOADING}'`));
  });
});

test("publishing is staff-only, needs a finished delivery and opens a 30-day window", async () => {
  const db = await createDb();
  await setup(db);
  const publish = (user, d, v = true) => rpc(db, user, `public.set_delivery_visibility('${d}'::uuid, '${PROJECT_A}'::uuid, ${v})`);

  for (const user of [CLIENT_A, FINANCE, ARCHIVED]) await rejects(publish(user, D_HIDDEN), `publish as ${user}`);
  assert.equal((await publish(STAFF, D_UPLOADING)).reason, "not_ready");
  assert.equal((await rpc(db, STAFF, `public.set_delivery_visibility('${D_B}'::uuid, '${PROJECT_A}'::uuid, true)`)).reason, "not_found");

  const res = await publish(STAFF, D_HIDDEN);
  assert.equal(res.changed, true);
  const row = (await db.query(`SELECT is_visible_to_client, published_at IS NOT NULL AS stamped,
      expires_at BETWEEN now() + interval '29 days 23 hours' AND now() + interval '30 days 1 hour' AS thirty
    FROM public.deliveries WHERE id = '${D_HIDDEN}'`)).rows[0];
  assert.deepEqual(row, { is_visible_to_client: true, stamped: true, thirty: true });
  assert.deepEqual(await ids(db, CLIENT_A, "delivery_files"), [F_PUB, F_HIDDEN].sort());

  // Re-publishing an expired delivery starts a new window; unpublishing keeps the date.
  assert.equal((await publish(ADMIN, D_EXPIRED, false)).changed, true);
  assert.equal((await publish(ADMIN, D_EXPIRED, true)).changed, true);
  const exp = (await db.query(`SELECT expires_at > now() + interval '29 days' AS fresh FROM public.deliveries WHERE id = '${D_EXPIRED}'`)).rows[0];
  assert.equal(exp.fresh, true);

  const audit = (await db.query(`SELECT action FROM public.audit_logs WHERE table_name = 'deliveries' ORDER BY created_at`)).rows.map((r) => r.action);
  assert.deepEqual(audit, ["delivery.published", "delivery.unpublished", "delivery.published"]);
});

test("extending is staff-only and bounded; deleting is admin-only", async () => {
  const db = await createDb();
  await setup(db);
  const extend = (user, days) => rpc(db, user, `public.extend_delivery('${D_PUB}'::uuid, '${PROJECT_A}'::uuid, ${days})`);
  await rejects(extend(CLIENT_A, 30));
  await rejects(extend(STAFF, 0));
  await rejects(extend(STAFF, 91));
  const before = (await db.query(`SELECT expires_at FROM public.deliveries WHERE id = '${D_PUB}'`)).rows[0].expires_at;
  assert.equal((await extend(STAFF, 30)).changed, true);
  const after = (await db.query(`SELECT expires_at FROM public.deliveries WHERE id = '${D_PUB}'`)).rows[0].expires_at;
  assert.equal(Math.round((after - before) / 86400000), 30);

  const del = (user) => rpc(db, user, `public.mark_delivery_deleted('${D_PUB}'::uuid, '${PROJECT_A}'::uuid)`);
  await rejects(del(STAFF));
  await rejects(del(CLIENT_A));
  assert.equal((await del(ADMIN)).changed, true);
  assert.deepEqual(await ids(db, CLIENT_A, "deliveries"), []);
  const row = (await db.query(`SELECT status, is_visible_to_client FROM public.deliveries WHERE id = '${D_PUB}'`)).rows[0];
  assert.deepEqual(row, { status: "deleted", is_visible_to_client: false });
});

test("zip tokens can name one album or everything, and nothing else", () => {
  const secret = "s".repeat(40);
  const p = "10000000-0000-0000-0000-000000000001";
  const d = "20000000-0000-0000-0000-000000000002";
  const a = "50000000-0000-0000-0000-000000000003";
  const t = createZipToken(p, d, secret, 1_000, `a-${a}`);
  assert.equal(verifyZipToken(t, secret, 2_000)?.m, `a-${a}`);
  assert.equal(verifyZipToken(createZipToken(p, d, secret, 1_000, "all"), secret, 2_000)?.m, "all");
  assert.equal(verifyZipToken(createZipToken(p, d, secret, 1_000), secret, 2_000)?.m, undefined);
  assert.throws(() => createZipToken(p, d, secret, 1_000, "../manifest"));
  assert.throws(() => createZipToken(p, d, secret, 1_000, "a-not-a-uuid"));
});
