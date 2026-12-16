// Migrations 067–070 runner (Phase 6): guards, fingerprints, the only permitted table changes,
// and a full rehearsal of its object checks and rolled-back probes against PGlite.
// PGlite is a single connection: this rehearses the checks, not concurrency.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { GuardError } from "../scripts/phase2c-guard.mjs";
import { sha256Text } from "../scripts/migration-fingerprint.mjs";
import { createDb, asUser, seed } from "./helpers/db.mjs";

const runner = await import("../scripts/apply-migrations-067-070.mjs");
const DEV_REF = "outuocpsotiozkpyksex";
const keys = { NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_abcdefghijklmnop", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_abcdefghijklmnop" };
const dev = { ...keys, PHASE2C_DEV_PROJECT_REF: DEV_REF, NEXT_PUBLIC_SUPABASE_URL: `https://${DEV_REF}.supabase.co`,
  PHASE2C_DB_URL: `postgresql://postgres:pw@db.${DEV_REF}.supabase.co:5432/postgres` };

test("067-070 runner: DEV only, one migration at a time, confirmation and snapshot required", async () => {
  assert.equal(runner.DEV_REF, DEV_REF);
  await assert.rejects(runner.runMigrations067to070({ env: { ...dev, NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co" }, mode: "verify-only" }), GuardError);
  await assert.rejects(runner.runMigrations067to070({ env: { ...dev, PHASE2C_DB_URL: "postgresql://u:p@db.abcdefghijklmnopqrst.supabase.co:5432/postgres" }, mode: "verify-only" }), GuardError);
  await assert.rejects(runner.runMigrations067to070({ env: { ...dev, PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }, mode: "apply" }), /one migration at a time/);
  await assert.rejects(runner.runMigrations067to070({ env: dev, mode: "one" }), /PHASE2C_CONFIRM_DEV_WRITES/);
  await assert.rejects(runner.runMigrations067to070({ env: { ...dev, PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }, mode: "one" }), /--snapshot/);
});

test("067-070 runner: recorded fingerprints match the migration files; files are single transactions", () => {
  assert.deepEqual(Object.keys(runner.FINGERPRINTS).sort(), runner.MIGRATIONS.map((m) => m.file).sort());
  for (const m of runner.MIGRATIONS) {
    const raw = readFileSync(new URL(`../supabase/migrations/${m.file}`, import.meta.url));
    assert.equal(runner.sha256File(m.file), runner.FINGERPRINTS[m.file], `${m.file} fingerprint`);
    // A Windows checkout (CRLF) of the same file gives the same fingerprint; the stored bytes are LF.
    assert.equal(sha256Text(raw.toString().replace(/\r?\n/g, "\r\n")), runner.FINGERPRINTS[m.file], `${m.file} CRLF checkout`);
    assert.notEqual(sha256Text(raw.toString() + " "), runner.FINGERPRINTS[m.file], `${m.file} edited`);
    assert.match(raw.toString(), /^\s*BEGIN;/m);
    assert.match(raw.toString(), /COMMIT;\s*$/);
    assert.doesNotMatch(raw.toString(), /DELETE\s+FROM\s+storage\.|cron\.schedule|DROP\s+TABLE|DELETE\s+FROM\s+public\.(?!proposal)/i);
  }
});

test("067-070 runner: only 069's appended nullable link columns may change an existing table", () => {
  const before = { bookings: { cols: "id:uuid", n: 2, h: "a" }, projects: { cols: "id:uuid", n: 1, h: "p" }, organizations: { cols: "id:uuid", n: 1, h: "o" } };
  const linked = { ...before, bookings: { cols: "id:uuid,opportunity_id:uuid", n: 2, h: "b" },
    projects: { cols: "id:uuid,opportunity_id:uuid,proposal_id:uuid", n: 1, h: "q" } };
  assert.deepEqual(runner.unexpectedDiffs("069", before, linked), []);
  assert.equal(runner.unexpectedDiffs("068", before, linked).length, 4);
  assert.deepEqual(runner.unexpectedDiffs("069", before, { ...linked, bookings: { ...linked.bookings, n: 3 } }), ["bookings: rows 2 -> 3"]);
  assert.deepEqual(runner.unexpectedDiffs("069", before, { ...linked, projects: { cols: "id:uuid,opportunity_id:uuid", n: 1, h: "q" } }),
    ["projects: columns changed", "projects: content changed"]);
  assert.deepEqual(runner.unexpectedDiffs("069", before, { ...linked, organizations: { cols: "id:uuid,opportunity_id:uuid", n: 1, h: "x" } }),
    ["organizations: columns changed", "organizations: content changed"]);
});

test("067-070 runner: object checks and rolled-back probes pass on a PGlite rehearsal and leave nothing behind", async () => {
  const db = await createDb();
  const ids = await seed(db);
  const p2 = { admin: "00000000-0000-0000-0000-0000000002a1", staff: "00000000-0000-0000-0000-0000000002b1",
    finance: "00000000-0000-0000-0000-0000000002f1", client: "00000000-0000-0000-0000-0000000002c1" };
  await db.exec(`INSERT INTO auth.users (id, email) VALUES ('${p2.admin}', 'phase2c.admin@example.test'), ('${p2.staff}', 'phase2c.staff@example.test'),
      ('${p2.finance}', 'phase2c.finance@example.test'), ('${p2.client}', 'phase2c.clienta@example.test');
    UPDATE public.profiles SET role = 'admin' WHERE id = '${p2.admin}';
    UPDATE public.profiles SET role = 'staff' WHERE id = '${p2.staff}';
    UPDATE public.profiles SET role = 'finance' WHERE id = '${p2.finance}';`);
  // An open opportunity, as on DEV (fictional).
  await asUser(db, ids.staff, async () => {
    const org = (await db.query("SELECT public.save_organization(NULL, $1::jsonb, true) AS id", [JSON.stringify({ name: "Rehearsal Board (DEV test)" })])).rows[0].id;
    const lead = (await db.query("SELECT public.save_sales_lead(NULL, $1::jsonb, true) AS id", [JSON.stringify({
      title: "Rehearsal billing system", source: "referral", organization_id: org, owner_id: ids.staff,
      needs: "A billing system for the rehearsal.", next_action: "Call", next_action_on: "2027-01-10", decision_date: "2027-02-28",
      businesses: [{ business: "concepts_hub", services: "Systems", is_primary: true }] })])).rows[0].id;
    await db.query("SELECT public.set_sales_lead_fit($1, $2::jsonb)", [lead, JSON.stringify({ fit_need: "strong", fit_service: "strong" })]);
    await db.query("SELECT public.set_sales_lead_status($1, 'qualified', NULL, NULL)", [lead]);
    await db.query("SELECT public.create_opportunities_from_lead($1, $2::jsonb)", [lead, JSON.stringify([{ business: "concepts_hub", owner_id: ids.staff }])]);
  });
  const { verifyObjects, probes } = runner.__rehearsal;
  const results = [];
  const check = (name, cond, detail = "") => { results.push({ name, passed: !!cond, detail }); return !!cond; };
  for (const n of ["067", "068", "069", "070"]) for (const o of await verifyObjects(db, n)) check(`${n}: ${o.name}`, o.passed, o.detail);
  await probes(db, check);
  const failed = results.filter((r) => !r.passed);
  assert.deepEqual(failed, [], JSON.stringify(failed, null, 2));
  assert.ok(results.length >= 45, `${results.length} checks`);
  const left = await db.query("SELECT (SELECT count(*)::int FROM public.proposals) + (SELECT count(*)::int FROM public.projects WHERE proposal_id IS NOT NULL) AS n");
  assert.equal(left.rows[0].n, 0);

  // Once the feature is in use, verify-only reports existing proposal rows and links for information; the
  // apply-time checks stay strict. Simulated by inserting rows with triggers and references off, rolled back.
  await db.exec("BEGIN; SET LOCAL session_replication_role = replica;");
  await db.query("INSERT INTO public.proposal_history (proposal_id, event) VALUES ($1, 'created')", ["00000000-0000-0000-0000-0000000000aa"]);
  await db.query("INSERT INTO public.projects (client_id, title, proposal_id) VALUES ($1, 'Linked project (rehearsal)', $2)",
    [p2.client, "00000000-0000-0000-0000-0000000000aa"]);
  const linkedProjects = (await db.query("SELECT count(*)::int n FROM public.projects WHERE proposal_id IS NOT NULL")).rows[0].n;
  const strict = [...await verifyObjects(db, "067"), ...await verifyObjects(db, "069")].filter((o) => !o.passed).map((o) => o.name);
  const info = [...await verifyObjects(db, "067", { atApply: false }), ...await verifyObjects(db, "069", { atApply: false })];
  await db.exec("ROLLBACK");
  assert.ok(strict.includes("no proposal rows created by the migration"), JSON.stringify(strict));
  assert.equal(linkedProjects, 1, "one linked project inserted");
  assert.ok(strict.includes("no existing booking, project or agreement was linked by the migration"), JSON.stringify(strict));
  assert.deepEqual(info.filter((o) => !o.passed), []);
  assert.ok(info.some((o) => o.name.startsWith("proposal and history rows since applied") && o.detail === "1 rows"));
});
