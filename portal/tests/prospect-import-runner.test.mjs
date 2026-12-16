// Migration 073 runner: guards, fingerprint, and a rehearsal of its object checks and rolled-back
// probes against PGlite. PGlite is a single connection: this rehearses the checks, not concurrency.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { GuardError } from "../scripts/phase2c-guard.mjs";
import { diffFingerprints } from "../scripts/apply-migrations-057-059.mjs";
import { createDb, seed } from "./helpers/db.mjs";

const runner = await import("../scripts/apply-migration-073.mjs");
const DEV_REF = "outuocpsotiozkpyksex";
const keys = { NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_abcdefghijklmnop", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_abcdefghijklmnop" };
const dev = { ...keys, PHASE2C_DEV_PROJECT_REF: DEV_REF, NEXT_PUBLIC_SUPABASE_URL: `https://${DEV_REF}.supabase.co`,
  PHASE2C_DB_URL: `postgresql://postgres:pw@db.${DEV_REF}.supabase.co:5432/postgres` };

test("073 runner: DEV only, confirmation and snapshot required, only apply or verify-only", async () => {
  assert.equal(runner.DEV_REF, DEV_REF);
  await assert.rejects(runner.runMigration073({ env: { ...dev, NEXT_PUBLIC_SUPABASE_URL: "https://unnwuiruhgmorwhkiugu.supabase.co" }, mode: "verify-only" }), GuardError);
  await assert.rejects(runner.runMigration073({ env: { ...dev, PHASE2C_DB_URL: "postgresql://u:p@db.abcdefghijklmnopqrst.supabase.co:5432/postgres" }, mode: "verify-only" }), GuardError);
  await assert.rejects(runner.runMigration073({ env: { ...dev, PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }, mode: "all" }), /--apply or --verify-only/);
  await assert.rejects(runner.runMigration073({ env: dev, mode: "apply" }), /PHASE2C_CONFIRM_DEV_WRITES/);
  await assert.rejects(runner.runMigration073({ env: { ...dev, PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }, mode: "apply" }), /--snapshot/);
});

test("073 runner: recorded fingerprint matches the file (any line endings); one transaction; additive only", () => {
  assert.deepEqual(Object.keys(runner.FINGERPRINTS), [runner.FILE]);
  const s = readFileSync(new URL(`../supabase/migrations/${runner.FILE}`, import.meta.url), "utf8");
  assert.equal(runner.sha256Text(s), runner.FINGERPRINTS[runner.FILE]);
  assert.equal(runner.sha256Text(s.replace(/\r?\n/g, "\r\n")), runner.FINGERPRINTS[runner.FILE]);
  assert.notEqual(runner.sha256Text(s + "-- edited\n"), runner.FINGERPRINTS[runner.FILE]);
  assert.match(s, /^\s*BEGIN;/m);
  assert.match(s, /COMMIT;\s*$/);
  const code = s.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(code, /\b(TRUNCATE|DELETE\s+FROM|DROP\s+TABLE|DROP\s+COLUMN|CREATE\s+TABLE|INSERT\s+INTO)\b/i, "no table created or emptied, no row inserted");
  // The only DROPs: the sector check it replaces, its own triggers/constraints (re-run safety).
  const drops = [...code.matchAll(/DROP\s+(CONSTRAINT|TRIGGER)\s+IF\s+EXISTS\s+(\w+)/gi)].map((m) => m[2]);
  assert.deepEqual([...new Set(drops)].sort(), ["guard_activities_external_ref", "guard_organizations_external_ref", "guard_sales_leads_external_ref",
    "organization_contacts_do_not_contact_reason", "organizations_do_not_contact_reason", "organizations_sector_check"]);
  assert.doesNotMatch(code, /service_role/i);
  assert.doesNotMatch(code, /exchange|fx_rate/i, "072 (exchange rates) is not part of 073");
  assert.doesNotMatch(code, /merge_organizations/, "the documented merge limitation is untouched");
  assert.doesNotMatch(code, /DISABLE ROW LEVEL SECURITY|NO FORCE ROW LEVEL|CREATE POLICY|DROP POLICY/i, "RLS untouched");
});

test("073 runner: new columns are left out of the comparison, anything else is a difference", () => {
  const a = { organizations: { cols: "id:uuid,name:text", n: 2, h: "x" } };
  assert.deepEqual(diffFingerprints(a, a), []);
  assert.deepEqual(diffFingerprints(a, { organizations: { cols: "id:uuid,name:text,extra:text", n: 2, h: "x" } }), ["organizations: columns changed"]);
  assert.deepEqual(runner.NEW_COLUMNS.sales_leads, ["external_ref", "priority"]);
});

test("073 runner: object checks and rolled-back probes pass on a PGlite rehearsal and leave nothing behind", async () => {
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
  assert.ok(results.length >= 45, `${results.length} checks`);
  assert.equal((await db.query("SELECT count(*)::int n FROM public.audit_logs")).rows[0].n, auditBefore);

  await db.exec("BEGIN; GRANT EXECUTE ON FUNCTION public.outreach_cancel_follow_ups(uuid, text) TO authenticated;");
  const broken = (await verifyObjects(db)).filter((o) => !o.passed).map((o) => o.name);
  await db.exec("ROLLBACK");
  assert.ok(broken.some((n) => n.startsWith("outreach_cancel_follow_ups:")), JSON.stringify(broken));
});
