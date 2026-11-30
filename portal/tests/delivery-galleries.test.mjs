import test from "node:test";
import assert from "node:assert/strict";
import { createDb, asUser, asService, rejects } from "./helpers/db.mjs";
import { justifiedRows, gallerySets, commonFolder } from "../lib/delivery/gallery.ts";
import { shareToken, readShareToken, shareSecret } from "../lib/delivery/share-token.ts";

// ── Pure helpers ────────────────────────────────────────────────────────────

test("sets come from the first folder under the delivery's own folder", () => {
  const paths = [
    "Julie Final Edited/_KIM1.jpg",
    "Julie Final Edited/Ceremony/_KIM2.jpg",
    "Julie Final Edited/Ceremony/_KIM3.jpg",
    "Julie Final Edited/Reception/Night/_KIM4.jpg",
  ];
  assert.equal(commonFolder(paths), "Julie Final Edited/");
  assert.deepEqual(gallerySets(paths), [
    { name: "Highlights", count: 1 },
    { name: "Ceremony", count: 2 },
    { name: "Reception", count: 1 },
  ]);
  assert.deepEqual(gallerySets(["a.jpg", "b.jpg"]), []);
  assert.equal(commonFolder(["a.jpg", "x/b.jpg"]), "");
});

test("justified rows fill the width and keep each photo's shape", () => {
  const items = [1.5, 0.667, 1.5, 1.5, 1, 1.5, 0.667].map((r, i) => ({ id: String(i), ratio: r }));
  const rows = justifiedRows(items, 1000, 260, 4);
  assert.equal(rows.flatMap((r) => r.items).length, items.length);
  for (const row of rows.slice(0, -1)) {
    const used = row.items.reduce((a, it) => a + it.width, 0) + 4 * (row.items.length - 1);
    assert.ok(Math.abs(used - 1000) <= row.items.length, `row fills width (${used})`);
    for (const it of row.items) assert.ok(Math.abs(it.width / row.height - items[Number(it.id)].ratio) < 0.02);
  }
  const last = rows.at(-1);
  assert.ok(last.height <= 260 * 1.05, "last row is not stretched");
});

// ── Database: migration 043 ─────────────────────────────────────────────────

const ADMIN = "00000000-0000-0000-0000-0000000000a1";
const STAFF = "00000000-0000-0000-0000-0000000000b1";
const FINANCE = "00000000-0000-0000-0000-0000000000f1";
const CLIENT_A = "00000000-0000-0000-0000-0000000000c1";
const CLIENT_B = "00000000-0000-0000-0000-0000000000c2";
const PROJECT_A = "10000000-0000-0000-0000-000000000001";
const PROJECT_B = "10000000-0000-0000-0000-000000000002";
const D = "20000000-0000-0000-0000-000000000001";
const D_B = "20000000-0000-0000-0000-000000000005";
const F1 = "30000000-0000-0000-0000-000000000001";
const F2 = "30000000-0000-0000-0000-000000000002";
const F_B = "30000000-0000-0000-0000-000000000009";
const pre = (p, d) => `d/${p}/${d}/`;

async function setup() {
  const db = await createDb();
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES
      ('${ADMIN}', 'admin@example.test'), ('${STAFF}', 'staff@example.test'), ('${FINANCE}', 'fin@example.test'),
      ('${CLIENT_A}', 'a@example.test'), ('${CLIENT_B}', 'b@example.test');
    INSERT INTO public.profiles (id, email, role) VALUES
      ('${ADMIN}', 'admin@example.test', 'admin'), ('${STAFF}', 'staff@example.test', 'staff'),
      ('${FINANCE}', 'fin@example.test', 'finance'),
      ('${CLIENT_A}', 'a@example.test', 'client'), ('${CLIENT_B}', 'b@example.test', 'client')
    ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role;
    INSERT INTO public.projects (id, client_id, title) VALUES
      ('${PROJECT_A}', '${CLIENT_A}', 'A wedding'), ('${PROJECT_B}', '${CLIENT_B}', 'B wedding');
    INSERT INTO public.deliveries (id, project_id, title, status, is_visible_to_client, storage_prefix, expires_at, file_count, total_bytes) VALUES
      ('${D}', '${PROJECT_A}', 'Edited', 'ready', true, '${pre(PROJECT_A, D)}', now() + interval '10 days', 2, 200),
      ('${D_B}', '${PROJECT_B}', 'B', 'ready', true, '${pre(PROJECT_B, D_B)}', now() + interval '10 days', 1, 100);
    INSERT INTO public.delivery_files (id, delivery_id, project_id, relative_path, size_bytes, content_type, kind, object_key, status, crc32) VALUES
      ('${F1}', '${D}', '${PROJECT_A}', 'E/1.jpg', 100, 'image/jpeg', 'image', '${pre(PROJECT_A, D)}f/${F1}', 'ready', 1),
      ('${F2}', '${D}', '${PROJECT_A}', 'E/2.mov', 100, 'video/quicktime', 'video', '${pre(PROJECT_A, D)}f/${F2}', 'ready', 2),
      ('${F_B}', '${D_B}', '${PROJECT_B}', 'B/1.jpg', 100, 'image/jpeg', 'image', '${pre(PROJECT_B, D_B)}f/${F_B}', 'ready', 3);
  `);
  return db;
}

async function invoice(db, project, client, amounts, status = "sent") {
  const id = (await db.query(`INSERT INTO public.invoices (client_id, project_id, status, tax_rate) VALUES ('${client}', '${project}', 'draft', 0) RETURNING id`)).rows[0].id;
  for (const a of amounts) await db.exec(`INSERT INTO public.invoice_line_items (invoice_id, description, quantity, unit_price) VALUES ('${id}', 'x', 1, ${a})`);
  if (status !== "draft") await db.exec(`UPDATE public.invoices SET status = '${status}' WHERE id = '${id}'`);
  return id;
}
const pay = (db, id, amt) => db.exec(`INSERT INTO public.payments (invoice_id, amount, method, paid_at) VALUES ('${id}', ${amt}, 'cash', now())`);
const allowed = (db, user, d = D) => asUser(db, user, async () => (await db.query(`SELECT public.delivery_downloads_allowed('${d}'::uuid) AS ok`)).rows[0].ok);

test("downloads open only when every issued invoice on the project is paid in full", async () => {
  const db = await setup();
  assert.equal(await allowed(db, CLIENT_A), false, "no invoice yet: locked");
  const draft = await invoice(db, PROJECT_A, CLIENT_A, [100000], "draft");
  assert.equal(await allowed(db, CLIENT_A), false, "a draft does not count");
  const inv = await invoice(db, PROJECT_A, CLIENT_A, [300000, 200000]);
  assert.equal(await allowed(db, CLIENT_A), false, "issued, unpaid");
  await pay(db, inv, 200000);
  assert.equal(await allowed(db, CLIENT_A), false, "part paid");
  await pay(db, inv, 300000);
  assert.equal(await allowed(db, CLIENT_A), true, "paid in full (the draft is ignored)");
  // An unpaid invoice on ANOTHER project of the same client does not lock this one.
  const projectC = "10000000-0000-0000-0000-000000000003";
  await db.exec(`INSERT INTO public.projects (id, client_id, title) VALUES ('${projectC}', '${CLIENT_A}', 'Other')`);
  await invoice(db, projectC, CLIENT_A, [999]);
  assert.equal(await allowed(db, CLIENT_A), true, "other projects do not count");
  // A second, unpaid invoice on this project locks it again.
  await invoice(db, PROJECT_A, CLIENT_A, [50000]);
  assert.equal(await allowed(db, CLIENT_A), false, "new balance on the project");
  void draft;
});

test("cancelled invoices are ignored; staff always may; other clients never", async () => {
  const db = await setup();
  const inv = await invoice(db, PROJECT_A, CLIENT_A, [100000]);
  assert.equal(await allowed(db, STAFF), true);
  assert.equal(await allowed(db, ADMIN), true);
  assert.equal(await allowed(db, FINANCE), false, "finance is not delivery staff");
  assert.equal(await allowed(db, CLIENT_B), false, "not their delivery");
  await db.exec(`UPDATE public.invoices SET status = 'cancelled' WHERE id = '${inv}'`);
  assert.equal(await allowed(db, CLIENT_A), false, "only cancelled invoices: nothing issued, still locked");
  const paid = await invoice(db, PROJECT_A, CLIENT_A, [1000]);
  await pay(db, paid, 1000);
  assert.equal(await allowed(db, CLIENT_A), true);
  // Hidden or expired deliveries are never downloadable for the client.
  await asService(db, () => db.exec(`UPDATE public.deliveries SET expires_at = now() - interval '1 day' WHERE id = '${D}'`));
  assert.equal(await allowed(db, CLIENT_A), false);
});

test("staff can unlock early (audited); clients and finance cannot; the internal check is not callable", async () => {
  const db = await setup();
  const unlock = (user, v = true) =>
    asUser(db, user, async () => (await db.query(`SELECT public.set_delivery_downloads('${D}'::uuid, '${PROJECT_A}'::uuid, ${v}) AS r`)).rows[0].r);
  await rejects(unlock(CLIENT_A), "client unlock");
  await rejects(unlock(FINANCE), "finance unlock");
  assert.equal((await unlock(STAFF)).changed, true);
  assert.equal(await allowed(db, CLIENT_A), true);
  assert.equal((await unlock(STAFF, false)).changed, true);
  assert.equal(await allowed(db, CLIENT_A), false);
  const audit = (await db.query(`SELECT action FROM public.audit_logs WHERE table_name = 'deliveries' ORDER BY created_at`)).rows.map((r) => r.action);
  assert.deepEqual(audit, ["delivery.downloads_unlocked", "delivery.downloads_locked"]);
  await rejects(asUser(db, CLIENT_A, () => db.query(`SELECT public.project_invoices_cleared_internal('${PROJECT_A}'::uuid)`)), "internal");
  await rejects(asUser(db, CLIENT_A, () => db.query(`SELECT public.delivery_unlocked_for_display('${D}'::uuid)`)), "display helper");
});

test("cover must be a ready photo of the same delivery and is staff-only", async () => {
  const db = await setup();
  const cover = (user, f, d = D, p = PROJECT_A) =>
    asUser(db, user, async () => (await db.query(`SELECT public.set_delivery_cover('${d}'::uuid, '${p}'::uuid, '${f}'::uuid) AS r`)).rows[0].r);
  await rejects(cover(CLIENT_A, F1));
  assert.equal((await cover(STAFF, F2)).reason, "not_found", "a video cannot be the cover");
  assert.equal((await cover(STAFF, F_B)).reason, "not_found", "another delivery's photo");
  assert.equal((await cover(STAFF, F1)).changed, true);
  await rejects(asService(db, () => db.exec(`UPDATE public.deliveries SET cover_file_id = '${F_B}' WHERE id = '${D}'`)), "trigger");
});

test("clients keep their own favourites on deliveries they can see", async () => {
  const db = await setup();
  const fav = (user, f, d = D) => asUser(db, user, () => db.exec(`INSERT INTO public.delivery_favourites (user_id, file_id, delivery_id) VALUES ('${user}', '${f}', '${d}')`));
  await fav(CLIENT_A, F1);
  await rejects(fav(CLIENT_B, F1), "other client's delivery");
  await rejects(asUser(db, CLIENT_A, () => db.exec(`INSERT INTO public.delivery_favourites (user_id, file_id, delivery_id) VALUES ('${CLIENT_B}', '${F1}', '${D}')`)), "on behalf of someone else");
  await rejects(fav(CLIENT_A, F_B, D), "file from another delivery");
  const count = (user) => asUser(db, user, async () => (await db.query(`SELECT count(*)::int c FROM public.delivery_favourites`)).rows[0].c);
  assert.equal(await count(CLIENT_A), 1);
  assert.equal(await count(CLIENT_B), 0);
  assert.equal(await count(STAFF), 1, "staff see favourites for album selection");
  await asUser(db, CLIENT_A, () => db.exec(`DELETE FROM public.delivery_favourites WHERE file_id = '${F1}'`));
  assert.equal(await count(CLIENT_A), 0);
});

test("share links: readable by the owner and staff, written only by the server, one active per delivery", async () => {
  const db = await setup();
  await rejects(asUser(db, CLIENT_A, () => db.exec(`INSERT INTO public.delivery_shares (delivery_id) VALUES ('${D}')`)), "client insert");
  await asService(db, () => db.exec(`INSERT INTO public.delivery_shares (delivery_id) VALUES ('${D}')`));
  await rejects(asService(db, () => db.exec(`INSERT INTO public.delivery_shares (delivery_id) VALUES ('${D}')`)), "second active link");
  await asService(db, () => db.exec(`UPDATE public.delivery_shares SET revoked_at = now() WHERE delivery_id = '${D}'`));
  await asService(db, () => db.exec(`INSERT INTO public.delivery_shares (delivery_id) VALUES ('${D}')`));
  const n = (user) => asUser(db, user, async () => (await db.query(`SELECT count(*)::int c FROM public.delivery_shares`)).rows[0].c);
  assert.equal(await n(CLIENT_A), 2);
  assert.equal(await n(CLIENT_B), 0);
  assert.equal(await n(STAFF), 2);
});

test("share tokens: no database secret, cannot be forged or altered", () => {
  const secret = "s".repeat(40);
  const id = "40f846d2-b1ec-4ae0-8d34-e2696c8100df";
  const t = shareToken(id, secret);
  assert.match(t, /^[A-Za-z0-9_-]{44}$/);
  assert.equal(readShareToken(t, secret), id);
  assert.equal(readShareToken(t, "x".repeat(40)), null, "another secret");
  const other = shareToken("40f846d2-b1ec-4ae0-8d34-e2696c8100de", secret);
  assert.equal(readShareToken(t.slice(0, 22) + other.slice(22), secret), null, "swapped signature");
  assert.equal(readShareToken(t.slice(0, 43) + (t[43] === "A" ? "B" : "A"), secret), null, "altered");
  assert.equal(readShareToken("short", secret), null);
  assert.equal(shareSecret({ DELIVERY_ZIP_SECRET: "short" }), null);
});

test("preview keys must sit in the delivery's own folder", async () => {
  const db = await setup();
  await asService(db, () => db.exec(`UPDATE public.delivery_files SET preview_key = '${pre(PROJECT_A, D)}p/${F1}.jpg', preview_wm_key = '${pre(PROJECT_A, D)}w/${F1}.jpg', width = 6000, height = 4000 WHERE id = '${F1}'`));
  await rejects(asService(db, () => db.exec(`UPDATE public.delivery_files SET preview_key = '${pre(PROJECT_B, D_B)}p/${F1}.jpg' WHERE id = '${F1}'`)));
  await rejects(asService(db, () => db.exec(`UPDATE public.delivery_files SET preview_wm_key = '${pre(PROJECT_A, D)}p/${F1}.jpg' WHERE id = '${F1}'`)));
});

test("albums: one delivery only, read by the owner and staff, written only by the server", async () => {
  const db = await setup();
  const A1 = "50000000-0000-0000-0000-000000000001";
  const AB = "50000000-0000-0000-0000-000000000009";
  await rejects(asUser(db, STAFF, () => db.exec(`INSERT INTO public.delivery_albums (id, delivery_id, name) VALUES ('${A1}', '${D}', 'Ceremony')`)), "staff writes go through the server");
  await asService(db, () => db.exec(`
    INSERT INTO public.delivery_albums (id, delivery_id, name, position) VALUES ('${A1}', '${D}', 'Ceremony', 0), ('${AB}', '${D_B}', 'B album', 0);
    UPDATE public.delivery_files SET album_id = '${A1}' WHERE id = '${F1}';`));
  await rejects(asService(db, () => db.exec(`UPDATE public.delivery_files SET album_id = '${AB}' WHERE id = '${F1}'`)), "album of another delivery");
  await rejects(asService(db, () => db.exec(`INSERT INTO public.delivery_albums (delivery_id, name) VALUES ('${D}', 'Ceremony')`)), "duplicate name");
  const names = (user) => asUser(db, user, async () => (await db.query(`SELECT name FROM public.delivery_albums ORDER BY name`)).rows.map((r) => r.name));
  assert.deepEqual(await names(CLIENT_A), ["Ceremony"]);
  assert.deepEqual(await names(CLIENT_B), ["B album"]);
  assert.deepEqual(await names(STAFF), ["B album", "Ceremony"]);
  // Deleting an album keeps its photos.
  await asService(db, () => db.exec(`DELETE FROM public.delivery_albums WHERE id = '${A1}'`));
  const f = (await db.query(`SELECT album_id, status FROM public.delivery_files WHERE id = '${F1}'`)).rows[0];
  assert.deepEqual(f, { album_id: null, status: "ready" });
});

// ── Migration 045: Photos and Films; adding files to a published gallery ────

test("albums belong to Photos (default) or Films, nothing else", async () => {
  const db = await setup();
  await asService(db, () => db.exec(`
    INSERT INTO public.delivery_albums (delivery_id, name) VALUES ('${D}', 'Ceremony');
    INSERT INTO public.delivery_albums (delivery_id, name, section) VALUES ('${D}', 'Highlights', 'films');`));
  const rows = (await db.query(`SELECT name, section FROM public.delivery_albums WHERE delivery_id = '${D}' ORDER BY name`)).rows;
  assert.deepEqual(rows, [{ name: "Ceremony", section: "photos" }, { name: "Highlights", section: "films" }]);
  await rejects(asService(db, () => db.exec(`INSERT INTO public.delivery_albums (delivery_id, name, section) VALUES ('${D}', 'Odd', 'music')`)));
  const seen = await asUser(db, CLIENT_A, async () => (await db.query(`SELECT section FROM public.delivery_albums ORDER BY name`)).rows.map((r) => r.section));
  assert.deepEqual(seen, ["photos", "films"]);
});

test("files still uploading into a published gallery stay hidden from the client", async () => {
  const db = await setup();
  const NEW = "60000000-0000-0000-0000-000000000001";
  await asService(db, () => db.exec(`
    INSERT INTO public.delivery_files (id, delivery_id, project_id, relative_path, size_bytes, content_type, kind, object_key)
    VALUES ('${NEW}', '${D}', '${PROJECT_A}', 'Reception/new.jpg', 10, 'image/jpeg', 'image', '${pre(PROJECT_A, D)}f/${NEW}');`));
  const ids = (user) => asUser(db, user, async () => (await db.query(`SELECT id FROM public.delivery_files WHERE delivery_id = '${D}'`)).rows.map((r) => r.id));
  assert.ok(!(await ids(CLIENT_A)).includes(NEW), "pending file hidden from the client");
  assert.ok((await ids(STAFF)).includes(NEW), "staff see it");
});

test("album covers must be a finished file of the same delivery", async () => {
  const db = await setup();
  const A1 = "50000000-0000-0000-0000-000000000011";
  const PENDING = "60000000-0000-0000-0000-000000000011";
  await asService(db, () => db.exec(`
    INSERT INTO public.delivery_albums (id, delivery_id, name) VALUES ('${A1}', '${D}', 'Makeover');
    INSERT INTO public.delivery_files (id, delivery_id, project_id, relative_path, size_bytes, content_type, kind, object_key)
    VALUES ('${PENDING}', '${D}', '${PROJECT_A}', 'Makeover/p.jpg', 10, 'image/jpeg', 'image', '${pre(PROJECT_A, D)}f/${PENDING}');
    UPDATE public.delivery_albums SET cover_file_id = '${F1}' WHERE id = '${A1}';`));
  const cover = (await db.query(`SELECT cover_file_id FROM public.delivery_albums WHERE id = '${A1}'`)).rows[0].cover_file_id;
  assert.equal(cover, F1);
  await rejects(asService(db, () => db.exec(`UPDATE public.delivery_albums SET cover_file_id = '${PENDING}' WHERE id = '${A1}'`)), "not finished");
  const otherFile = (await db.query(`SELECT id FROM public.delivery_files WHERE delivery_id = '${D_B}' LIMIT 1`)).rows[0]?.id;
  if (otherFile) await rejects(asService(db, () => db.exec(`UPDATE public.delivery_albums SET cover_file_id = '${otherFile}' WHERE id = '${A1}'`)), "other delivery");
  await rejects(asUser(db, STAFF, () => db.exec(`UPDATE public.delivery_albums SET cover_file_id = NULL WHERE id = '${A1}'`)), "server only");
});

// ── Migration 047: album selection, view counts ─────────────────────────────

test("an album selection caps the client's hearts and freezes them once submitted", async () => {
  const db = await setup();
  const fav = (f) => asUser(db, CLIENT_A, () => db.exec(`INSERT INTO public.delivery_favourites (user_id, file_id, delivery_id) VALUES ('${CLIENT_A}', '${f}', '${D}')`));
  const mine = () => asUser(db, CLIENT_A, async () => (await db.query(`SELECT file_id FROM public.delivery_favourites WHERE user_id = '${CLIENT_A}'`)).rows.map((r) => r.file_id));
  await asService(db, () => db.exec(`UPDATE public.deliveries SET selection_limit = 1, selection_label = 'printed album' WHERE id = '${D}'`));
  await fav(F1);
  await rejects(fav(F2), "over the limit");
  await asService(db, () => db.exec(`UPDATE public.deliveries SET selection_submitted_at = now() WHERE id = '${D}'`));
  await asUser(db, CLIENT_A, () => db.exec(`DELETE FROM public.delivery_favourites WHERE file_id = '${F1}'`));
  assert.deepEqual(await mine(), [F1], "submitted selection cannot be removed");
  // Staff reopen: changes are allowed again.
  await asService(db, () => db.exec(`UPDATE public.deliveries SET selection_submitted_at = NULL WHERE id = '${D}'`));
  await asUser(db, CLIENT_A, () => db.exec(`DELETE FROM public.delivery_favourites WHERE file_id = '${F1}'`));
  await fav(F2);
  assert.deepEqual(await mine(), [F2]);
  await rejects(asService(db, () => db.exec(`UPDATE public.deliveries SET selection_limit = 0 WHERE id = '${D}'`)), "limit at least 1");
});

test("view counts are written by the server only and read by staff only", async () => {
  const db = await setup();
  await asService(db, () => db.exec(`SELECT public.record_delivery_view('${D}', 'guest'); SELECT public.record_delivery_view('${D}', 'guest'); SELECT public.record_delivery_view('${D}', 'client'); SELECT public.record_delivery_view('${D}', 'client');`));
  const rows = await asUser(db, STAFF, async () => (await db.query(`SELECT audience, views FROM public.delivery_view_counts ORDER BY audience`)).rows);
  assert.deepEqual(rows, [{ audience: "client", views: 1 }, { audience: "guest", views: 2 }], "client reloads within 10 minutes are one visit");
  assert.equal(await asUser(db, CLIENT_A, async () => (await db.query(`SELECT count(*)::int c FROM public.delivery_view_counts`)).rows[0].c), 0);
  await rejects(asUser(db, CLIENT_A, () => db.exec(`SELECT public.record_delivery_view('${D}', 'guest')`)), "clients cannot inflate counts");
  await rejects(asService(db, () => db.exec(`SELECT public.record_delivery_view('${D}', 'robot')`)));
});

// ── Migration 049: order, hidden photos, deleting photos ────────────────────

test("hidden photos disappear for the client but not for staff", async () => {
  const db = await setup();
  await asService(db, () => db.exec(`UPDATE public.delivery_files SET hidden = true WHERE id = '${F1}'`));
  const ids = (user) => asUser(db, user, async () => (await db.query(`SELECT id FROM public.delivery_files WHERE delivery_id = '${D}'`)).rows.map((r) => r.id));
  assert.ok(!(await ids(CLIENT_A)).includes(F1), "client cannot see it");
  assert.ok((await ids(STAFF)).includes(F1), "staff can");
  await rejects(asService(db, () => db.exec(`UPDATE public.delivery_files SET position = -1 WHERE id = '${F1}'`)));
});

test("only administrators delete photos; it is audited and the counts follow", async () => {
  const db = await setup();
  const del = (user) => asUser(db, user, async () => (await db.query(`SELECT public.delete_delivery_files('${D}', ARRAY['${F1}']::uuid[]) r`)).rows[0].r);
  await rejects(del(STAFF), "staff cannot");
  await rejects(del(CLIENT_A), "clients cannot");
  const before = (await db.query(`SELECT file_count FROM public.deliveries WHERE id = '${D}'`)).rows[0].file_count;
  await asService(db, () => db.exec(`INSERT INTO public.delivery_favourites (user_id, file_id, delivery_id) VALUES ('${CLIENT_A}', '${F1}', '${D}')`));
  const r = await del(ADMIN);
  assert.equal(r.changed, true);
  assert.equal(r.deleted, 1);
  assert.ok(r.keys.length >= 1 && r.keys.every((k) => k.startsWith(pre(PROJECT_A, D))), "returns only this delivery's keys");
  assert.equal((await db.query(`SELECT count(*)::int c FROM public.delivery_files WHERE id = '${F1}'`)).rows[0].c, 0);
  assert.equal((await db.query(`SELECT count(*)::int c FROM public.delivery_favourites WHERE file_id = '${F1}'`)).rows[0].c, 0, "favourites go too");
  assert.equal((await db.query(`SELECT file_count FROM public.deliveries WHERE id = '${D}'`)).rows[0].file_count, before - 1);
  assert.equal((await db.query(`SELECT count(*)::int c FROM public.audit_logs WHERE action = 'delivery.files_deleted'`)).rows[0].c, 1);
  // A file of another delivery is never touched.
  const other = await asUser(db, ADMIN, async () => (await db.query(`SELECT public.delete_delivery_files('${D}', ARRAY['${F_B}']::uuid[]) r`)).rows[0].r);
  assert.equal(other.changed, false);
  assert.equal((await db.query(`SELECT count(*)::int c FROM public.delivery_files WHERE id = '${F_B}'`)).rows[0].c, 1);
});

// ── Migration 050: comments, guest downloads, cover style, share options ────

test("clients comment on their own gallery's photos; staff read all; only the server marks them done", async () => {
  const db = await setup();
  const add = (user, file = F1, delivery = D) =>
    asUser(db, user, () => db.exec(`INSERT INTO public.delivery_comments (delivery_id, file_id, user_id, body) VALUES ('${delivery}', '${file}', '${user}', 'Please brighten this one')`));
  await add(CLIENT_A);
  await rejects(add(CLIENT_B), "another client's gallery");
  await rejects(add(CLIENT_A, F_B, D), "a photo of another gallery");
  await rejects(asUser(db, CLIENT_A, () => db.exec(`INSERT INTO public.delivery_comments (delivery_id, file_id, user_id, body) VALUES ('${D}', '${F1}', '${CLIENT_A}', '   ')`)), "empty");
  const count = (user) => asUser(db, user, async () => (await db.query(`SELECT count(*)::int c FROM public.delivery_comments`)).rows[0].c);
  assert.equal(await count(CLIENT_A), 1);
  assert.equal(await count(CLIENT_B), 0);
  assert.equal(await count(STAFF), 1);
  await rejects(asUser(db, STAFF, () => db.exec(`UPDATE public.delivery_comments SET resolved_at = now()`)), "staff resolve through the server");
  await rejects(asService(db, () => db.exec(`UPDATE public.deliveries SET cover_style = 'wild' WHERE id = '${D}'`)));
  await rejects(asService(db, () => db.exec(`INSERT INTO public.delivery_shares (delivery_id, created_by, passcode_hash) VALUES ('${D}', '${STAFF}', 'plaintext')`)), "passwords are only stored hashed");
});
