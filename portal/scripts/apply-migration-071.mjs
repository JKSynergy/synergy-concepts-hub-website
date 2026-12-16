// Migration 071 runner (Client Acquisition Phase 7: business development reports).
// Target: DEV project ref outuocpsotiozkpyksex ONLY (same guard as every Phase 2C script).
// Settings come from the environment (node --env-file=.env.phase2c …); the ref is pinned here.
//
//   node --env-file=.env.phase2c scripts/apply-migration-071.mjs --snapshot=<dir> --apply   apply 071
//   node --env-file=.env.phase2c scripts/apply-migration-071.mjs --verify-only             checks only, nothing written
//
// Safeguards
//  1. DEV guard: allow-listed ref, DB URL must match the ref, explicit write confirmation.
//  2. Recovery point: --snapshot must name a phase2c-dev-snapshot directory for this project,
//     taken within the last 6 hours, whose files still match their sha256, and whose row
//     counts equal the live database (so nothing changed since it was taken).
//  3. Preflight: 067–070 present (Phase 6 complete); no report_* function, export function
//     or 071 index before 071 is applied.
//  4. The file must match its recorded sha256 fingerprint, so a file edited after review
//     cannot be applied by accident.
//  5. One transaction. Inside it, before COMMIT: the new objects are verified, and every
//     existing table's columns, row count and content hash are compared with the values
//     taken before. 071 creates no table and changes no row: ANY difference rolls it back.
//     Storage buckets and objects must stay unchanged.
//  6. Probes as the DEV test accounts, each inside a transaction that is ROLLED BACK: admin
//     and staff can run the reports, staff cannot run the administrator-only comparison,
//     finance, clients and signed-out callers cannot run anything, and the export audit
//     accepts only the fixed report list. Nothing is left behind.
//  7. A detailed report is written to phase2c-reports/migration-071-report[.verify].json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { assertDevTarget, assertDbUrlMatchesRef, makeRedactor, writesConfirmed, GuardError } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";
import { diffFingerprints, verifySnapshot } from "./apply-migrations-057-059.mjs";

export const DEV_REF = "outuocpsotiozkpyksex";
export const FILE = "071_reports.sql";
export const MARKER = `SELECT to_regprocedure('public.record_report_export(text,jsonb)') IS NOT NULL AS ok`;
/** sha256 of the reviewed migration file. Recomputed by tests; a mismatch stops the run. */
export const FINGERPRINTS = JSON.parse(readFileSync(new URL("./migrations-071.sha256.json", import.meta.url), "utf8"));

export const REPORT_FNS = {
  report_pipeline_now: "text", report_stage_win_rates: "text", report_forecast: "text,integer",
  report_funnel: "date,date,text,text", report_outcomes: "date,date,text", report_stage_times: "date,date,text",
  report_tenders: "date,date,text", report_proposals: "date,date,text", report_activity: "date,date,text,uuid",
  report_won_vs_invoiced: "date,date,text",
};
export const HELPER_FNS = { report_today: "", report_day_start: "date", report_wilson: "integer,integer", report_check: "date,date,text" };
export const INDEXES = {
  opportunities_actual_close_idx: /ON public\.opportunities USING btree \(actual_close_on\) WHERE \(actual_close_on IS NOT NULL\)/,
  opportunity_history_event_idx: /ON public\.opportunity_history USING btree \(event, created_at\)/,
  activities_status_occurred_idx: /ON public\.activities USING btree \(status, occurred_at\)/,
};

/**
 * sha256 of the file with line endings normalised to LF, so a Windows checkout (core.autocrlf)
 * gives the same fingerprint as the reviewed file. Any other change still fails.
 */
export function sha256Text(text) {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
}
export function sha256File(file) {
  return sha256Text(readFileSync(resolve("supabase/migrations", file), "utf8"));
}

/** Columns, row count and content hash of every public table. */
async function fingerprint(client) {
  const tables = (await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)).rows.map((r) => r.relname);
  const out = {};
  for (const t of tables) {
    out[t] = (await client.query(`SELECT
        (SELECT string_agg(a.attname::text || ':' || format_type(a.atttypid, a.atttypmod), ',' ORDER BY a.attnum)
           FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped) AS cols,
        (SELECT count(*)::int FROM public."${t}") AS n,
        (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public."${t}" x) AS h`, [`public.${t}`])).rows[0];
  }
  return out;
}

/** 071 may not change any existing table in any way, nor add one. */
export function unexpectedDiffs(before, after) {
  return diffFingerprints(before, after);
}

export async function runMigration071({ env = process.env, mode = "apply", snapshotDir = null } = {}) {
  const target = assertDevTarget(env);
  if (target.ref !== DEV_REF) throw new GuardError(`Refusing: this runner only targets ${DEV_REF}.`);
  if (!target.dbUrl) throw new GuardError("PHASE2C_DB_URL is required.");
  assertDbUrlMatchesRef(target.dbUrl, target.ref);
  if (mode !== "apply" && mode !== "verify-only") throw new GuardError("Only --apply or --verify-only are allowed.");
  const verifyOnly = mode === "verify-only";
  if (!verifyOnly && !writesConfirmed(env, target.ref)) throw new GuardError(`PHASE2C_CONFIRM_DEV_WRITES=${target.ref} is required.`);

  const redact = makeRedactor(() => [target.anonKey, target.serviceKey, target.dbUrl].filter(Boolean));
  const log = (s) => console.log(`[071] ${s}`);
  log(`Target verified as DEV (${target.ref}). Mode: ${mode}.`);
  const results = [];
  const check = (name, cond, extra = "") => {
    console.log(`  ${cond ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
    results.push({ name, passed: !!cond, ...(extra ? { detail: String(extra).slice(0, 300) } : {}) });
    return !!cond;
  };
  const got = sha256File(FILE);
  if (!check("071: file matches its reviewed fingerprint", got === FINGERPRINTS[FILE], got.slice(0, 12))) {
    throw new GuardError(`${FILE} differs from its reviewed fingerprint; stopping for review.`);
  }
  const snapshot = verifyOnly ? null : verifySnapshot(snapshotDir, target.ref);
  if (snapshot) log(`Recovery point verified: ${snapshotDir} (taken ${snapshot.takenAt}, ${snapshot.files.length} files, hashes intact).`);

  const client = await openPgConnection(target.dbUrl);
  const one = async (sql, params) => (await client.query(sql, params)).rows[0];
  const applied = [];
  try {
    // ── Preflight ────────────────────────────────────────────────────────────
    const deps = await one(`SELECT
        to_regclass('public.opportunities') IS NOT NULL AS opportunities,
        to_regclass('public.opportunity_history') IS NOT NULL AS opportunity_history,
        to_regclass('public.sales_lead_history') IS NOT NULL AS lead_history,
        to_regclass('public.activity_links') IS NOT NULL AS activity_links,
        to_regclass('public.tender_businesses') IS NOT NULL AS tenders,
        to_regclass('public.company_documents') IS NOT NULL AS company_documents,
        to_regprocedure('public.proposal_attention_count()') IS NOT NULL AS has068,
        EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.projects'::regclass AND attname = 'opportunity_id' AND NOT attisdropped) AS has069,
        to_regprocedure('public.register_proposal_signed_copy(uuid,text,text,text,bigint)') IS NOT NULL AS has070,
        to_regprocedure('public.write_audit_log(text,text,uuid,jsonb,jsonb,jsonb)') IS NOT NULL AS audit,
        to_regprocedure('public.is_staff()') IS NOT NULL AS is_staff,
        to_regprocedure('public.is_admin()') IS NOT NULL AS is_admin,
        EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = 'Africa/Kampala') AS kampala,
        (SELECT count(*)::int FROM public.business_units) AS units`);
    log(`Dependencies: ${JSON.stringify(deps)}`);
    const missing = Object.entries(deps).filter(([k, v]) => (k === "units" ? v !== 4 : !v)).map(([k]) => k);
    if (missing.length) throw new Error(`Missing dependencies (Phase 6 must be complete): ${missing.join(", ")}. Stopping.`);

    const isApplied = (await one(MARKER)).ok === true;
    log(`Applied state: 071=${isApplied ? "yes" : "no"}`);
    if (!isApplied) {
      const stray = await one(`SELECT
          (SELECT string_agg(p.proname, ',') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND (p.proname LIKE 'report\\_%' OR p.proname = 'record_report_export')) AS fns,
          (SELECT string_agg(indexname, ',') FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1)) AS idx`,
        [Object.keys(INDEXES)]);
      if (stray.fns || stray.idx) throw new Error(`Unexpected report objects before 071: ${stray.fns ?? ""} ${stray.idx ?? ""}. Stopping for review.`);
    }

    if (snapshot) {
      const live = await client.query(`SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'`);
      const liveSet = new Set(live.rows.map((r) => r.t));
      const diffs = [];
      for (const f of snapshot.files.filter((x) => x.file.startsWith("data/") && !x.file.startsWith("data/storage."))) {
        const t = f.file.slice(5, -5);
        if (!liveSet.has(t)) { diffs.push(`${t}: missing`); continue; }
        const n = (await one(`SELECT count(*)::int AS n FROM public."${t}"`)).n;
        if (n !== f.rows) diffs.push(`${t}: snapshot ${f.rows}, live ${n}`);
      }
      const extra = [...liveSet].filter((t) => !snapshot.files.some((f) => f.file === `data/${t}.json`));
      if (!check("live row counts equal the recovery snapshot", diffs.length === 0, diffs.join("; ") || "all equal")) {
        throw new Error("DEV data changed since the snapshot; take a fresh snapshot. Stopping.");
      }
      check("every live table is in the snapshot", extra.length === 0, extra.join(",") || "all accounted for");
    }

    // ── Apply ──────────────────────────────────────────────────────────────────
    if (!verifyOnly && isApplied) log("Nothing pending: 071 is already applied.");
    if (!verifyOnly && !isApplied) {
      const raw = readFileSync(resolve("supabase/migrations", FILE), "utf8");
      const sha256 = sha256Text(raw);
      if (sha256 !== FINGERPRINTS[FILE]) throw new GuardError(`${FILE} changed after the fingerprint check; stopping.`);
      if (!/^\s*BEGIN;/m.test(raw) || !/COMMIT;\s*$/i.test(raw)) throw new Error(`${FILE}: expected one BEGIN … COMMIT block.`);
      const body = raw.replace(/\bCOMMIT;\s*$/i, "").replace(/^\s*BEGIN;/m, "");
      const before = await fingerprint(client);
      const storageBefore = await one(`SELECT (SELECT md5(coalesce(string_agg(md5(b::text), '' ORDER BY md5(b::text)), '')) FROM storage.buckets b) h,
        (SELECT count(*)::int FROM storage.objects) n`);
      log(`Applying ${FILE} (sha256 ${sha256.slice(0, 12)}…)`);
      await client.query("BEGIN");
      try {
        await client.query(body);
        if ((await one(MARKER)).ok !== true) throw new Error("marker check failed after apply");
        const objects = await verifyObjects(client);
        const failedObjects = objects.filter((o) => !o.passed);
        if (failedObjects.length) throw new Error(`object checks failed: ${failedObjects.map((o) => `${o.name} (${o.detail ?? ""})`).join("; ")}`);
        const after = await fingerprint(client);
        const diffs = unexpectedDiffs(before, after);
        if (diffs.length) throw new Error(`existing data or structure changed: ${diffs.join("; ")}`);
        const storageAfter = await one(`SELECT (SELECT md5(coalesce(string_agg(md5(b::text), '' ORDER BY md5(b::text)), '')) FROM storage.buckets b) h,
          (SELECT count(*)::int FROM storage.objects) n`);
        if (JSON.stringify(storageAfter) !== JSON.stringify(storageBefore)) throw new Error("storage changed");
        await client.query("COMMIT");
        for (const o of objects) check(`071: ${o.name}`, o.passed, o.detail);
        check("071: every existing table unchanged (columns, rows, content) and no table added", true, `${Object.keys(after).length} tables`);
        check("071: storage buckets and objects unchanged", true, `${storageAfter.n} objects`);
        applied.push({ file: FILE, sha256, committedAt: new Date().toISOString(), tablesCompared: Object.keys(after).length });
        log(`Committed ${FILE}.`);
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        check("071: applied and verified", false, e.message);
        throw new Error(`${FILE} rolled back: ${e.message}`);
      }
    }

    const nowApplied = (await one(MARKER)).ok === true;
    if (verifyOnly || !applied.length) {
      if (nowApplied) for (const o of await verifyObjects(client, { atApply: false })) check(`071: ${o.name}`, o.passed, o.detail);
    }
    if (nowApplied) await probes(client, check);
    else log("Probes skipped: 071 not applied yet.");

    const failed = results.filter((r) => !r.passed);
    const report = {
      projectRef: target.ref, timestamp: new Date().toISOString(), mode, snapshot: snapshotDir,
      stateBefore: { "071": isApplied }, stateAfter: { "071": nowApplied },
      applied, status: failed.length ? "FAIL" : "PASS", checks: results,
    };
    mkdirSync("phase2c-reports", { recursive: true });
    const name = `migration-071-report${verifyOnly ? ".verify" : ""}.json`;
    writeFileSync(join("phase2c-reports", name), redact(JSON.stringify(report, null, 2)));
    log(`${report.status}: ${results.length - failed.length}/${results.length} checks; report at phase2c-reports/${name}`);
    return report;
  } finally {
    await client.end();
  }
}

// atApply: true while 071 is being applied (and in the PGlite rehearsal): no export has been
// recorded yet. Once applied, people export, so verify-only reports that count for information.
async function verifyObjects(client, { atApply = true } = {}) {
  const out = [];
  const add = (name, passed, detail = "") => out.push({ name, passed: !!passed, detail });
  const fn = async (name, args) => (await client.query(`SELECT p.prosecdef AS definer, p.provolatile AS vol,
      array_to_string(p.proconfig, ',') AS cfg,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec
    FROM pg_proc p WHERE p.oid = to_regprocedure($1)`, [`public.${name}(${args})`])).rows[0];
  for (const [name, args] of Object.entries(REPORT_FNS)) {
    const r = await fn(name, args);
    add(`${name}: SECURITY INVOKER, STABLE, search_path=public, authenticated only (no anon, no PUBLIC)`,
      r && !r.definer && r.vol === "s" && /search_path=public/.test(r.cfg ?? "") && r.auth && !r.anon && !r.public_exec, JSON.stringify(r ?? "missing"));
  }
  for (const [name, args] of Object.entries(HELPER_FNS)) {
    const r = await fn(name, args);
    add(`${name}: invoker helper, no anon or PUBLIC execute`, r && !r.definer && /search_path=public/.test(r.cfg ?? "") && !r.anon && !r.public_exec,
      JSON.stringify(r ?? "missing"));
  }
  const ex = await fn("record_report_export", "text,jsonb");
  add("record_report_export: SECURITY DEFINER (audit only), search_path=public, authenticated only",
    ex && ex.definer && /search_path=public/.test(ex.cfg ?? "") && ex.auth && !ex.anon && !ex.public_exec, JSON.stringify(ex ?? "missing"));
  const definers = (await client.query(`SELECT string_agg(p.proname, ',') AS d FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname LIKE 'report\\_%' AND p.prosecdef`)).rows[0].d;
  add("no report_* function is SECURITY DEFINER", !definers, definers ?? "none");
  const idx = Object.fromEntries((await client.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1)`,
    [Object.keys(INDEXES)])).rows.map((r) => [r.indexname, r.indexdef]));
  for (const [name, re] of Object.entries(INDEXES)) add(`index ${name} as reviewed`, re.test(idx[name] ?? ""), idx[name] ?? "missing");
  const tables = (await client.query(`SELECT count(*)::int n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'm', 'v') AND c.relname LIKE 'report%'`)).rows[0].n;
  add("no reporting table, view or materialised view", tables === 0, `${tables}`);
  const exports = (await client.query(`SELECT count(*)::int n FROM public.audit_logs WHERE action = 'report.exported'`)).rows[0].n;
  if (atApply) add("no export recorded by the migration", exports === 0, `${exports}`);
  else add("exports recorded since applied (information)", true, `${exports} rows`);
  return out;
}

async function probes(client, check) {
  const prof = (await client.query(`SELECT id, role FROM public.profiles WHERE email IN
    ('phase2c.admin@example.test','phase2c.staff@example.test','phase2c.finance@example.test','phase2c.clienta@example.test')`)).rows;
  const ids = Object.fromEntries(prof.map((r) => [r.role, r.id]));
  if (!ids.admin || !ids.staff || !ids.finance || !ids.client) throw new Error(`Missing DEV test profiles: ${Object.keys(ids)}`);
  const all = await fingerprint(client);
  const audit = async () => (await client.query(`SELECT count(*)::int n FROM public.audit_logs`)).rows[0].n;
  const auditBefore = await audit();
  const usersBefore = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;

  // One rolled-back transaction per probe.
  const probe = async (sub, sql, params = []) => {
    await client.query("BEGIN");
    try {
      if (sub === "anon") {
        await client.query("SET LOCAL ROLE anon");
      } else {
        await client.query("SET LOCAL ROLE authenticated");
        await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub, role: "authenticated" })]);
        await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [sub]);
      }
      const rows = (await client.query(sql, params)).rows;
      let auditRows = null;
      if (/record_report_export/.test(sql)) {
        await client.query("RESET ROLE");
        auditRows = (await client.query(`SELECT action, details FROM public.audit_logs WHERE action = 'report.exported'
          ORDER BY created_at DESC LIMIT 1`)).rows;
      }
      return { rows, auditRows };
    } catch (e) {
      return { error: e.message, code: e.code };
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  };
  const P = ["2025-07-01", "2026-12-31"];
  const calls = [
    ["report_pipeline_now", "SELECT * FROM public.report_pipeline_now(NULL)", []],
    ["report_stage_win_rates", "SELECT * FROM public.report_stage_win_rates(NULL)", []],
    ["report_forecast", "SELECT * FROM public.report_forecast(NULL, 6)", []],
    ["report_funnel", "SELECT * FROM public.report_funnel($1, $2, NULL, 'business')", P],
    ["report_outcomes", "SELECT * FROM public.report_outcomes($1, $2, NULL)", P],
    ["report_stage_times", "SELECT * FROM public.report_stage_times($1, $2, NULL)", P],
    ["report_tenders", "SELECT * FROM public.report_tenders($1, $2, NULL)", P],
    ["report_proposals", "SELECT * FROM public.report_proposals($1, $2, NULL)", P],
    ["report_activity", "SELECT * FROM public.report_activity($1, $2, NULL, NULL)", P],
    ["report_won_vs_invoiced", "SELECT * FROM public.report_won_vs_invoiced($1, $2, NULL)", P],
  ];
  for (const [name, sql, params] of calls) {
    const a = await probe(ids.admin, sql, params);
    check(`probe: admin can run ${name}`, !a.error, a.error ?? `${a.rows.length} rows`);
    const s = await probe(ids.staff, sql, params);
    if (name === "report_won_vs_invoiced") check(`probe: staff cannot run ${name} (administrators only)`, s.code === "42501", s.code ?? "allowed");
    else check(`probe: staff can run ${name}`, !s.error, s.error ?? `${s.rows.length} rows`);
    for (const [who, id] of [["finance", ids.finance], ["client", ids.client]]) {
      const r = await probe(id, sql, params);
      check(`probe: ${who} cannot run ${name}`, r.code === "42501", r.code ?? "allowed");
    }
    const anon = await probe("anon", sql, params);
    check(`probe: signed-out (anon) cannot run ${name}`, Boolean(anon.error), anon.code ?? "allowed");
  }
  const own = await probe(ids.admin, "SELECT * FROM public.report_activity($1, $2, NULL, $3)", [...P, ids.staff]);
  check("probe: administrators get per-person activity rows only when asked for", !own.error, own.error ?? `${own.rows.length} rows`);
  const staffOwner = await probe(ids.staff, "SELECT * FROM public.report_activity($1, $2, NULL, $3)", [...P, ids.admin]);
  check("probe: staff get no per-person activity rows, and the owner filter is ignored",
    !staffOwner.error && !staffOwner.rows.some((r) => r.metric === "by_owner") && staffOwner.rows.some((r) => r.metric === "note"),
    staffOwner.error ?? `${staffOwner.rows.length} rows`);

  const ok = await probe(ids.staff, "SELECT public.record_report_export('outcomes', $1::jsonb)", [JSON.stringify({ from: P[0], to: P[1] })]);
  check("probe: staff export is recorded in the audit log (rolled back)",
    !ok.error && ok.auditRows?.[0]?.details?.report === "outcomes", ok.error ?? JSON.stringify(ok.auditRows?.[0]?.details ?? null));
  for (const [label, who, report, filters, code] of [
    ["an unknown report", ids.staff, "users", "{}", "22023"],
    ["an unknown filter key", ids.staff, "pipeline", JSON.stringify({ email: "x@example.test" }), "22023"],
    ["the administrator-only comparison by staff", ids.staff, "won_vs_invoiced", "{}", "42501"],
    ["any export by finance", ids.finance, "pipeline", "{}", "42501"],
    ["any export by a client", ids.client, "pipeline", "{}", "42501"],
  ]) {
    const r = await probe(who, "SELECT public.record_report_export($1, $2::jsonb)", [report, filters]);
    check(`probe: export audit refuses ${label}`, r.code === code, r.code ?? "allowed");
  }
  const anonEx = await probe("anon", "SELECT public.record_report_export('pipeline', '{}'::jsonb)");
  check("probe: signed-out (anon) cannot record an export", Boolean(anonEx.error), anonEx.code ?? "allowed");

  const after = await fingerprint(client);
  const diffs = unexpectedDiffs(all, after);
  check("probes left nothing behind (every table: columns, rows, content)", diffs.length === 0, diffs.join("; ") || `${Object.keys(after).length} tables`);
  check("no audit rows left by the probes", (await audit()) === auditBefore, `${auditBefore}`);
  const usersAfter = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;
  check("no sign-in accounts created by the probes", usersAfter === usersBefore, `${usersBefore} -> ${usersAfter}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("apply-migration-071.mjs");
if (isMain) {
  const verifyOnly = process.argv.includes("--verify-only");
  if (!verifyOnly && !process.argv.includes("--apply")) {
    console.error("[071] STOPPED: pass --apply (with --snapshot=<dir>) or --verify-only.");
    process.exit(1);
  }
  const env = { ...process.env, PHASE2C_DEV_PROJECT_REF: DEV_REF, ...(verifyOnly ? {} : { PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }) };
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=") ?? null;
  runMigration071({ env, mode: verifyOnly ? "verify-only" : "apply", snapshotDir: arg("snapshot") })
    .then((r) => { if (r.status !== "PASS") process.exit(1); })
    .catch((e) => { console.error("[071] STOPPED:", e.message); process.exit(1); });
}

/** For local rehearsal against PGlite only (tests); not used by the DEV run itself. */
export const __rehearsal = { verifyObjects, probes, fingerprint };
