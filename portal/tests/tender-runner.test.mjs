// Migrations 063–066 runner (Phase 5): guards, fingerprints, the one permitted table change,
// and a full rehearsal of its object checks and rolled-back probes against PGlite.
// PGlite is a single connection: this rehearses the checks, not concurrency.
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { GuardError } from "../scripts/phase2c-guard.mjs";
import { createDb, asUser, seed } from "./helpers/db.mjs";

const runner = await import("../scripts/apply-migrations-063-066.mjs");
const DEV_REF = "outuocpsotiozkpyksex";
const keys = { NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_abcdefghijklmnop", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_abcdefghijklmnop" };
const dev = { ...keys, PHASE2C_DEV_PROJECT_REF: DEV_REF, NEXT_PUBLIC_SUPABASE_URL: `https://${DEV_REF}.supabase.co`,
  PHASE2C_DB_URL: `postgresql://postgres:pw@db.${DEV_REF}.supabase.co:5432/postgres` };

test("063-066 runner: DEV only, one migration at a time, confirmation and snapshot required", async () => {
  assert.equal(runner.DEV_REF, DEV_REF);
  await assert.rejects(runner.runMigrations063to066({ env: { ...dev, NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co" }, mode: "verify-only" }), GuardError);
  await assert.rejects(runner.runMigrations063to066({ env: { ...dev, PHASE2C_DB_URL: "postgresql://u:p@db.abcdefghijklmnopqrst.supabase.co:5432/postgres" }, mode: "verify-only" }), GuardError);
  await assert.rejects(runner.runMigrations063to066({ env: { ...dev, PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }, mode: "apply" }), /one migration at a time/);
  await assert.rejects(runner.runMigrations063to066({ env: dev, mode: "one" }), /PHASE2C_CONFIRM_DEV_WRITES/);
  await assert.rejects(runner.runMigrations063to066({ env: { ...dev, PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }, mode: "one" }), /--snapshot/);
});

test("063-066 runner: recorded fingerprints match the migration files; files are single transactions", () => {
  assert.deepEqual(Object.keys(runner.FINGERPRINTS).sort(), runner.MIGRATIONS.map((m) => m.file).sort());
  for (const m of runner.MIGRATIONS) {
    const raw = readFileSync(new URL(`../supabase/migrations/${m.file}`, import.meta.url));
    assert.equal(createHash("sha256").update(raw).digest("hex"), runner.FINGERPRINTS[m.file], `${m.file} fingerprint`);
    assert.match(raw.toString(), /^\s*BEGIN;/m);
    assert.match(raw.toString(), /COMMIT;\s*$/);
    assert.doesNotMatch(raw.toString(), /DELETE\s+FROM\s+storage\.objects|cron\.schedule|DROP\s+TABLE\s+(?!IF EXISTS public\.tender|public\.tender|public\.company_documents)/i);
  }
});

test("063-066 runner: only 066's new nullable activity_links.tender_id may change an existing table", () => {
  const before = { activity_links: { cols: "id:uuid,activity_id:uuid", n: 2, h: "a" }, organizations: { cols: "id:uuid", n: 1, h: "o" } };
  const added = { ...before, activity_links: { cols: "id:uuid,activity_id:uuid,tender_id:uuid", n: 2, h: "b" } };
  assert.deepEqual(runner.unexpectedDiffs("066", before, added), []);
  assert.deepEqual(runner.unexpectedDiffs("065", before, added), ["activity_links: columns changed", "activity_links: content changed"]);
  assert.deepEqual(runner.unexpectedDiffs("066", before, { ...added, activity_links: { ...added.activity_links, n: 3 } }),
    ["activity_links: rows 2 -> 3"]);
  assert.deepEqual(runner.unexpectedDiffs("066", before, { ...before, activity_links: { cols: "id:uuid,activity_id:uuid,other:text", n: 2, h: "b" } }),
    ["activity_links: columns changed", "activity_links: content changed"]);
  assert.deepEqual(runner.unexpectedDiffs("066", before, { ...added, organizations: { cols: "id:uuid", n: 1, h: "x" } }), ["organizations: content changed"]);
});

test("063-066 runner: object checks and rolled-back probes pass on a PGlite rehearsal and leave nothing behind", async () => {
  const db = await createDb();
  const ids = await seed(db);
  const p2 = { admin: "00000000-0000-0000-0000-0000000002a1", staff: "00000000-0000-0000-0000-0000000002b1",
    finance: "00000000-0000-0000-0000-0000000002f1", client: "00000000-0000-0000-0000-0000000002c1" };
  await db.exec(`INSERT INTO auth.users (id, email) VALUES ('${p2.admin}', 'phase2c.admin@example.test'), ('${p2.staff}', 'phase2c.staff@example.test'),
      ('${p2.finance}', 'phase2c.finance@example.test'), ('${p2.client}', 'phase2c.clienta@example.test');
    UPDATE public.profiles SET role = 'admin' WHERE id = '${p2.admin}';
    UPDATE public.profiles SET role = 'staff' WHERE id = '${p2.staff}';
    UPDATE public.profiles SET role = 'finance' WHERE id = '${p2.finance}';`);
  await asUser(db, ids.admin, () => db.query("SELECT public.save_organization(NULL, $1::jsonb, true)", [JSON.stringify({ name: "Rehearsal Issuer Ltd" })]));
  const { verifyObjects, probes } = runner.__rehearsal;
  const results = [];
  const check = (name, cond, detail = "") => { results.push({ name, passed: !!cond, detail }); return !!cond; };
  for (const n of ["063", "064", "065", "066"]) for (const o of await verifyObjects(db, n)) check(`${n}: ${o.name}`, o.passed, o.detail);
  await probes(db, check);
  const failed = results.filter((r) => !r.passed);
  assert.deepEqual(failed, [], JSON.stringify(failed, null, 2));
  assert.ok(results.length >= 45, `${results.length} checks`);
  const left = await db.query("SELECT (SELECT count(*)::int FROM public.tenders) + (SELECT count(*)::int FROM public.company_documents) AS n");
  assert.equal(left.rows[0].n, 0);
});
