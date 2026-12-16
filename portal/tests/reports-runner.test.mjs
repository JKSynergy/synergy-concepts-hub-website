// Migration 071 runner (Phase 7): guards, fingerprint, "no table may change", and a full
// rehearsal of its object checks and rolled-back probes against PGlite.
// PGlite is a single connection: this rehearses the checks, not concurrency.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { GuardError } from "../scripts/phase2c-guard.mjs";
import { createDb, seed } from "./helpers/db.mjs";

const runner = await import("../scripts/apply-migration-071.mjs");
const DEV_REF = "outuocpsotiozkpyksex";
const keys = { NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_abcdefghijklmnop", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_abcdefghijklmnop" };
const dev = { ...keys, PHASE2C_DEV_PROJECT_REF: DEV_REF, NEXT_PUBLIC_SUPABASE_URL: `https://${DEV_REF}.supabase.co`,
  PHASE2C_DB_URL: `postgresql://postgres:pw@db.${DEV_REF}.supabase.co:5432/postgres` };

test("071 runner: DEV only, confirmation and snapshot required, only apply or verify-only", async () => {
  assert.equal(runner.DEV_REF, DEV_REF);
  await assert.rejects(runner.runMigration071({ env: { ...dev, NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co" }, mode: "verify-only" }), GuardError);
  await assert.rejects(runner.runMigration071({ env: { ...dev, PHASE2C_DB_URL: "postgresql://u:p@db.abcdefghijklmnopqrst.supabase.co:5432/postgres" }, mode: "verify-only" }), GuardError);
  await assert.rejects(runner.runMigration071({ env: { ...dev, PHASE2C_DEV_PROJECT_REF: "abcdefghijklmnopqrst",
    NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co" }, mode: "verify-only" }), GuardError);
  await assert.rejects(runner.runMigration071({ env: { ...dev, PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }, mode: "all" }), /--apply or --verify-only/);
  await assert.rejects(runner.runMigration071({ env: dev, mode: "apply" }), /PHASE2C_CONFIRM_DEV_WRITES/);
  await assert.rejects(runner.runMigration071({ env: { ...dev, PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }, mode: "apply" }), /--snapshot/);
});

test("071 runner: recorded fingerprint matches the file; one transaction; nothing destructive", () => {
  assert.deepEqual(Object.keys(runner.FINGERPRINTS), [runner.FILE]);
  const raw = readFileSync(new URL(`../supabase/migrations/${runner.FILE}`, import.meta.url));
  assert.equal(runner.sha256Text(raw.toString()), runner.FINGERPRINTS[runner.FILE]);
  assert.equal(runner.sha256Text(raw.toString().replace(/\r?\n/g, "\r\n")), runner.FINGERPRINTS[runner.FILE], "a CRLF checkout matches");
  assert.notEqual(runner.sha256Text(raw.toString() + "-- edited\n"), runner.FINGERPRINTS[runner.FILE], "any other change does not");
  const s = raw.toString();
  assert.match(s, /^\s*BEGIN;/m);
  assert.match(s, /COMMIT;\s*$/);
  assert.doesNotMatch(s, /\b(DROP|TRUNCATE|DELETE|ALTER\s+TABLE|CREATE\s+TABLE|CREATE\s+(MATERIALIZED\s+)?VIEW|INSERT\s+INTO|UPDATE\s+public\.)\b/i,
    "071 creates functions and indexes only");
  const code = s.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(code, /exchange|fx_rate|convert/i, "no currency conversion (072 is excluded)");
});

test("071 runner: any change to any table, or a new table, is refused", () => {
  const before = { opportunities: { cols: "id:uuid", n: 2, h: "a" } };
  assert.deepEqual(runner.unexpectedDiffs(before, before), []);
  assert.deepEqual(runner.unexpectedDiffs(before, { opportunities: { cols: "id:uuid", n: 3, h: "b" } }),
    ["opportunities: rows 2 -> 3"]);
  assert.deepEqual(runner.unexpectedDiffs(before, { opportunities: { cols: "id:uuid", n: 2, h: "b" } }), ["opportunities: content changed"]);
  assert.deepEqual(runner.unexpectedDiffs(before, { ...before, report_cache: { cols: "id:uuid", n: 0, h: "" } }), ["report_cache: table added"]);
});

test("071 runner: object checks and rolled-back probes pass on a PGlite rehearsal and leave nothing behind", async () => {
  const db = await createDb();
  await seed(db);
  const p2 = { admin: "00000000-0000-0000-0000-0000000002a1", staff: "00000000-0000-0000-0000-0000000002b1",
    finance: "00000000-0000-0000-0000-0000000002f1", client: "00000000-0000-0000-0000-0000000002c1" };
  await db.exec(`INSERT INTO auth.users (id, email) VALUES ('${p2.admin}', 'phase2c.admin@example.test'), ('${p2.staff}', 'phase2c.staff@example.test'),
      ('${p2.finance}', 'phase2c.finance@example.test'), ('${p2.client}', 'phase2c.clienta@example.test');
    UPDATE public.profiles SET role = 'admin' WHERE id = '${p2.admin}';
    UPDATE public.profiles SET role = 'staff' WHERE id = '${p2.staff}';
    UPDATE public.profiles SET role = 'finance' WHERE id = '${p2.finance}';`);
  const { verifyObjects, probes } = runner.__rehearsal;
  const results = [];
  const check = (name, cond, detail = "") => { results.push({ name, passed: !!cond, detail }); return !!cond; };
  for (const o of await verifyObjects(db)) check(o.name, o.passed, o.detail);
  const auditBefore = (await db.query("SELECT count(*)::int n FROM public.audit_logs")).rows[0].n;
  await probes(db, check);
  const failed = results.filter((r) => !r.passed);
  assert.deepEqual(failed, [], JSON.stringify(failed, null, 2));
  assert.ok(results.length >= 75, `${results.length} checks`);
  assert.equal((await db.query("SELECT count(*)::int n FROM public.audit_logs")).rows[0].n, auditBefore);

  // A security regression is caught: if a report function were granted to anon, the check fails.
  await db.exec("BEGIN; GRANT EXECUTE ON FUNCTION public.report_outcomes(date, date, text) TO anon;");
  const broken = (await verifyObjects(db)).filter((o) => !o.passed).map((o) => o.name);
  await db.exec("ROLLBACK");
  assert.ok(broken.some((n) => n.startsWith("report_outcomes:")), JSON.stringify(broken));
});
