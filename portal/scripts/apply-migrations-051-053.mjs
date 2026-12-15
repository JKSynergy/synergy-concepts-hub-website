// Migrations 051–053 runner (Client Acquisition Phase 0 + 1).
// Target: DEV project ref outuocpsotiozkpyksex ONLY (same guard as every Phase 2C script).
// 1. Preflight: migration 050 is present and 051–053 are not.
// 2. Applies 051, 052, 053 in order (each file is its own transaction).
// 3. Verifies catalog state: tables, RLS, grants, function security, profiles untouched.
// 4. Behaviour checks as the DEV test accounts inside transactions that are ROLLED BACK,
//    so no fixture organisations, contacts or audit rows are left behind.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { assertDevTarget, assertDbUrlMatchesRef, makeRedactor, writesConfirmed, GuardError } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";

const FILES = ["051_business_units.sql", "052_organisations_and_contacts.sql", "053_organisation_functions.sql"];

export async function runMigrations051to053({ env = process.env } = {}) {
  const target = assertDevTarget(env);
  if (!target.dbUrl) throw new GuardError("PHASE2C_DB_URL is required.");
  assertDbUrlMatchesRef(target.dbUrl, target.ref);
  if (!writesConfirmed(env, target.ref)) throw new GuardError(`PHASE2C_CONFIRM_DEV_WRITES=${target.ref} is required.`);

  const redact = makeRedactor(() => [target.anonKey, target.serviceKey, target.dbUrl].filter(Boolean));
  console.log(`[051-053] Target verified as DEV (${target.ref}).`);
  const client = await openPgConnection(target.dbUrl);
  const results = [];
  const check = (name, cond, extra = "") => {
    console.log(`  ${cond ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
    results.push({ name, passed: !!cond });
  };
  const one = async (sql, params) => (await client.query(sql, params)).rows[0];

  try {
    // ── Preflight ──────────────────────────────────────────────────────────
    const pre = await one(`SELECT
        to_regclass('public.delivery_comments') IS NOT NULL AS has050,
        to_regclass('public.business_units') IS NOT NULL AS has051,
        to_regclass('public.organizations') IS NOT NULL AS has052,
        (SELECT count(*)::int FROM public.profiles) AS profiles,
        (SELECT count(*)::int FROM public.profiles WHERE role = 'client') AS clients,
        (SELECT md5(string_agg(id::text || coalesce(company_name,'') || role::text, ',' ORDER BY id)) FROM public.profiles) AS profiles_hash`);
    console.log(`[051-053] Preflight: ${JSON.stringify({ ...pre, profiles_hash: undefined })}`);
    if (!pre.has050) throw new Error("Migration 050 is not applied on DEV; apply 042–050 first.");
    const verifyOnly = env.VERIFY_ONLY === "1";
    if (verifyOnly && !(pre.has051 && pre.has052)) throw new Error("VERIFY_ONLY: 051–053 are not applied; nothing to verify.");
    if (!verifyOnly && (pre.has051 || pre.has052)) throw new Error("051/052 objects already exist on DEV; refusing to re-apply (use VERIFY_ONLY=1 to re-run the checks).");

    // ── Apply (skipped in VERIFY_ONLY mode) ────────────────────────────────
    const applied = [];
    for (const f of verifyOnly ? [] : FILES) {
      const sql = readFileSync(resolve("supabase/migrations", f), "utf8");
      const sha256 = createHash("sha256").update(sql).digest("hex");
      try {
        await client.query(sql);
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error(`${f} failed: ${e.message}`);
      }
      applied.push({ file: f, sha256 });
      console.log(`[051-053] Applied ${f} (sha256 ${sha256.slice(0, 12)}…)`);
    }

    // ── Catalog ────────────────────────────────────────────────────────────
    const units = await client.query(`SELECT code FROM public.business_units ORDER BY position`);
    check("four business units in order", units.rows.map((r) => r.code).join(",") === "concepts_hub,capture_films,creative_hub,academy");

    for (const t of ["business_units", "organizations", "organization_businesses", "organization_contacts"]) {
      const r = await one(`SELECT c.relrowsecurity AS rls,
          has_table_privilege('authenticated', c.oid, 'SELECT') AS a_sel,
          has_table_privilege('authenticated', c.oid, 'INSERT') OR has_table_privilege('authenticated', c.oid, 'UPDATE')
            OR has_table_privilege('authenticated', c.oid, 'DELETE') AS a_write,
          has_table_privilege('anon', c.oid, 'SELECT') AS anon_sel
        FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${t}`]);
      check(`${t}: RLS on, authenticated read-only, anon none`, r.rls && r.a_sel && !r.a_write && !r.anon_sel, JSON.stringify(r));
    }

    const fns = await client.query(`SELECT p.proname, p.prosecdef, p.proconfig,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN ('save_organization','archive_organization','find_organization_duplicates',
        'set_organization_business','remove_organization_business','save_organization_contact','archive_organization_contact',
        'link_client_to_organization','unlink_client_from_organization','create_organization_from_clients',
        'client_organization_candidates','merge_organizations')`);
    check("12 organisation functions present", fns.rows.length === 12, String(fns.rows.length));
    check("all SECURITY DEFINER with search_path=public",
      fns.rows.every((f) => f.prosecdef && (f.proconfig ?? []).includes("search_path=public")));
    check("EXECUTE: authenticated yes, anon no", fns.rows.every((f) => f.auth && !f.anon),
      fns.rows.filter((f) => !f.auth || f.anon).map((f) => f.proname).join(",") || "ok");
    const helpers = await one(`SELECT bool_and(NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')) AS locked
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN ('org_assert_staff','org_assert_admin','org_assert_owner')`);
    check("internal assert helpers not callable by users", helpers.locked === true);

    const post = await one(`SELECT (SELECT count(*)::int FROM public.profiles) AS profiles,
        (SELECT count(*)::int FROM public.profiles WHERE organization_id IS NOT NULL) AS linked,
        (SELECT md5(string_agg(id::text || coalesce(company_name,'') || role::text, ',' ORDER BY id)) FROM public.profiles) AS profiles_hash,
        (SELECT count(*)::int FROM public.organizations) AS orgs`);
    check("existing profiles unchanged and none linked", post.profiles === pre.profiles && post.linked === 0 && post.profiles_hash === pre.profiles_hash);
    if (verifyOnly) console.log("[051-053] VERIFY_ONLY: nothing applied; checks run against the existing schema.");
    check("no organisations created by the migrations", post.orgs === 0);

    // ── Behaviour (rolled back) ────────────────────────────────────────────
    const prof = await client.query(`SELECT id, role FROM public.profiles WHERE email IN
      ('phase2c.admin@example.test','phase2c.staff@example.test','phase2c.finance@example.test','phase2c.clienta@example.test')`);
    const ids = Object.fromEntries(prof.rows.map((r) => [r.role, r.id]));
    if (!ids.admin || !ids.staff || !ids.finance || !ids.client) throw new Error(`Missing DEV test profiles: ${Object.keys(ids)}`);

    const probe = async (sub, sql, params = []) => {
      await client.query("BEGIN");
      try {
        await client.query("SET LOCAL ROLE authenticated");
        await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub, role: "authenticated" })]);
        await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [sub]);
        const r = await client.query(sql, params);
        return { rows: r.rows };
      } catch (e) {
        return { error: e.message, code: e.code };
      } finally {
        await client.query("ROLLBACK").catch(() => {});
      }
    };
    const save = `SELECT public.save_organization(NULL, '{"name":"Rollback Probe Organisation"}'::jsonb, false) AS id`;
    const s = await probe(ids.staff, save);
    check("staff can create an organisation (rolled back)", !s.error && s.rows?.[0]?.id, s.error ?? "");
    const fin = await probe(ids.finance, save);
    // A refusal must be the explicit permission error (SQLSTATE 42501) with the staff-only message.
    const refused = (r) => r.code === "42501" && /Only Synergy staff/.test(r.error ?? "");
    check("finance refused (42501)", refused(fin), `${fin.code ?? ""} ${fin.error ?? "no error"}`);
    const cli = await probe(ids.client, save);
    check("client refused (42501)", refused(cli), `${cli.code ?? ""} ${cli.error ?? "no error"}`);
    const finRead = await probe(ids.finance, `SELECT count(*)::int AS n FROM public.organizations`);
    check("finance reads no organisations (RLS)", finRead.rows?.[0]?.n === 0, JSON.stringify(finRead));
    const staffLink = await probe(ids.staff, `SELECT public.client_organization_candidates()`);
    check("staff cannot open the backfill list (42501)", staffLink.code === "42501" && /administrator/.test(staffLink.error ?? ""), `${staffLink.code ?? ""} ${staffLink.error ?? "no error"}`);
    const adminLink = await probe(ids.admin, `SELECT count(*)::int AS n FROM public.client_organization_candidates()`);
    check("admin backfill list = all unlinked clients", adminLink.rows?.[0]?.n === pre.clients, JSON.stringify(adminLink));
    const left = await one(`SELECT (SELECT count(*)::int FROM public.organizations) AS orgs,
        (SELECT count(*)::int FROM public.audit_logs WHERE action LIKE 'organization.%') AS audits`);
    check("probes left nothing behind", left.orgs === 0 && left.audits === 0, JSON.stringify(left));

    const failed = results.filter((r) => !r.passed);
    const report = { projectRef: target.ref, timestamp: new Date().toISOString(), mode: verifyOnly ? "verify-only" : "apply", applied, status: failed.length ? "FAIL" : "PASS", checks: results };
    mkdirSync("phase2c-reports", { recursive: true });
    writeFileSync(join("phase2c-reports", "migration-051-053-report.json"), redact(JSON.stringify(report, null, 2)));
    console.log(`[051-053] ${report.status} — ${results.length - failed.length}/${results.length} checks; report at phase2c-reports/migration-051-053-report.json`);
    return report;
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("apply-migrations-051-053.mjs");
if (isMain) {
  const env = {};
  if (existsSync(".env.phase2c")) {
    readFileSync(".env.phase2c", "utf8").split("\n").forEach((l) => {
      const m = l.match(/^\s*([^#][^=]*)=(.*)$/);
      if (m) env[m[1].trim()] = m[2].trim();
    });
  }
  env.PHASE2C_DEV_PROJECT_REF = "outuocpsotiozkpyksex";
  env.PHASE2C_CONFIRM_DEV_WRITES = "outuocpsotiozkpyksex";
  if (process.argv.includes("--verify-only")) env.VERIFY_ONLY = "1";
  runMigrations051to053({ env })
    .then((r) => { if (r.status !== "PASS") process.exit(1); })
    .catch((e) => { console.error("[051-053] ERROR:", e.message); process.exit(1); });
}
