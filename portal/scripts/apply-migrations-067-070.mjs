// Migrations 067–070 runner (Client Acquisition Phase 6: proposals, quotations and the handover).
// Target: DEV project ref outuocpsotiozkpyksex ONLY (same guard as every Phase 2C script).
// Settings come from the environment (node --env-file=.env.phase2c …); the ref is pinned here.
//
//   node --env-file=.env.phase2c scripts/apply-migrations-067-070.mjs --snapshot=<dir> --one   apply the NEXT pending migration only
//   node --env-file=.env.phase2c scripts/apply-migrations-067-070.mjs --verify-only            checks only, nothing written
//
// There is deliberately no "apply all" mode: the approval requires one migration at a time.
//
// Safeguards
//  1. DEV guard: allow-listed ref, DB URL must match the ref, explicit write confirmation.
//  2. Recovery point: --snapshot must name a phase2c-dev-snapshot directory for this project,
//     taken within the last 6 hours, whose files still match their sha256, and whose row
//     counts equal the live database (so nothing changed since it was taken).
//  3. Preflight: 063–066 present (Phase 5 complete); 067–070 applied only as a prefix, never
//     out of order or partially; no stray proposal objects, link columns or
//     proposal-documents bucket before the migration that creates them.
//  4. Each migration's file must match its recorded sha256 fingerprint (below), so a file
//     edited after review cannot be applied by accident.
//  5. Each migration runs in its own transaction. Inside it, before COMMIT: the migration's
//     objects are verified, and every existing table's columns, row count and content hash
//     are compared with the values taken before. The only permitted differences are 069's
//     new nullable link columns on bookings, projects and service_agreements (row counts must
//     stay equal). Any other difference rolls the migration back. Other storage buckets and
//     all stored objects must stay unchanged.
//  6. After 070: permission and behaviour probes as the DEV test accounts, inside
//     transactions that are ROLLED BACK (no proposals, versions, history, projects, invoices,
//     audit rows, document numbers, profile links or relationship changes are left). No
//     storage object is written or deleted.
//  7. A detailed report is written to phase2c-reports/migration-067-070-report[.<mode>].json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { assertDevTarget, assertDbUrlMatchesRef, makeRedactor, writesConfirmed, GuardError } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";
import { diffFingerprints, verifySnapshot } from "./apply-migrations-057-059.mjs";
import { sha256MigrationFile, sha256Text } from "./migration-fingerprint.mjs";

export const DEV_REF = "outuocpsotiozkpyksex";
export const BUCKET = "proposal-documents";

export const MIGRATIONS = [
  { n: "067", file: "067_proposals.sql", marker: `SELECT to_regclass('public.proposal_history') IS NOT NULL AS ok` },
  { n: "068", file: "068_proposal_functions.sql", marker: `SELECT to_regprocedure('public.proposal_attention_count()') IS NOT NULL AS ok` },
  { n: "069", file: "069_delivery_links.sql", marker: `SELECT to_regprocedure('public.start_delivery_from_proposal(uuid,uuid,jsonb)') IS NOT NULL AS ok` },
  { n: "070", file: "070_proposal_documents.sql", marker: `SELECT to_regprocedure('public.register_proposal_signed_copy(uuid,text,text,text,bigint)') IS NOT NULL AS ok` },
];
/** sha256 of each reviewed migration file. Recomputed by tests; a mismatch stops the run. */
export const FINGERPRINTS = JSON.parse(readFileSync(new URL("./migrations-067-070.sha256.json", import.meta.url), "utf8"));

export const NEW_TABLES = ["proposals", "proposal_versions", "proposal_items", "proposal_history"];
/** 069's only permitted change to existing tables: these nullable uuid columns, appended. */
export const LINK_COLUMNS = { bookings: ["opportunity_id"], projects: ["opportunity_id", "proposal_id"], service_agreements: ["opportunity_id", "proposal_id"] };

export const PUBLIC_FNS_068 = ["create_proposal", "save_proposal", "replace_proposal_items", "copy_package_into_proposal", "submit_proposal",
  "return_proposal", "approve_proposal", "record_proposal_sent", "revise_proposal", "record_proposal_response", "withdraw_proposal",
  "assign_proposal_owner", "archive_proposal", "restore_proposal", "record_proposal_download", "proposal_attention_count"];
export const INTERNAL_FNS_068 = ["proposal_lock", "proposal_set_note", "proposal_is_editor", "proposal_assert_editor", "proposal_assert_status",
  "proposal_version_row", "proposal_compute_totals", "proposal_assert_ready", "proposal_write_items"];
export const INTERNAL_FNS_067 = ["proposal_move_allowed", "proposal_is_terminal", "guard_proposal", "reject_proposal_delete", "guard_proposal_version",
  "guard_proposal_item", "reject_proposal_history_change", "record_proposal_history", "record_proposal_version_history"];
export const PUBLIC_FNS_069 = ["set_booking_opportunity", "revoke_proposal_acceptance", "start_delivery_from_proposal"];
export const INTERNAL_FNS_069 = ["guard_delivery_links", "guard_booking_opportunity", "guard_opportunity_delivery"];
export const PUBLIC_FNS_070 = ["register_proposal_signed_copy", "record_proposal_signed_copy_download"];

/** Line-ending independent (see migration-fingerprint.mjs); the recorded values are unchanged. */
export function sha256File(file) {
  return sha256MigrationFile(file);
}

/** Columns, row count and content hash of every existing public table (new tables excluded). */
async function fingerprint(client) {
  const tables = (await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> ALL($1) ORDER BY 1`, [NEW_TABLES])).rows.map((r) => r.relname);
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

/**
 * Differences between two fingerprints that a migration is NOT allowed to make. 069 may append
 * the nullable link columns in LINK_COLUMNS, which also changes each row's text form (trailing
 * NULLs), so for those tables only the row count must stay equal.
 */
export function unexpectedDiffs(n, before, after) {
  const diffs = diffFingerprints(before, after);
  if (n !== "069") return diffs;
  return diffs.filter((d) => {
    const [t, what] = d.split(": ");
    const cols = LINK_COLUMNS[t];
    if (!cols || !before[t] || !after[t]) return true;
    const added = after[t].cols === `${before[t].cols},${cols.map((c) => `${c}:uuid`).join(",")}`;
    return !(added && (what === "columns changed" || what === "content changed"));
  });
}

export async function runMigrations067to070({ env = process.env, mode = "one", snapshotDir = null } = {}) {
  const target = assertDevTarget(env);
  if (target.ref !== DEV_REF) throw new GuardError(`Refusing: this runner only targets ${DEV_REF}.`);
  if (!target.dbUrl) throw new GuardError("PHASE2C_DB_URL is required.");
  assertDbUrlMatchesRef(target.dbUrl, target.ref);
  if (mode !== "one" && mode !== "verify-only") throw new GuardError("Only --one (one migration at a time) or --verify-only are allowed.");
  const verifyOnly = mode === "verify-only";
  if (!verifyOnly && !writesConfirmed(env, target.ref)) throw new GuardError(`PHASE2C_CONFIRM_DEV_WRITES=${target.ref} is required.`);

  const redact = makeRedactor(() => [target.anonKey, target.serviceKey, target.dbUrl].filter(Boolean));
  const log = (s) => console.log(`[067-070] ${s}`);
  log(`Target verified as DEV (${target.ref}). Mode: ${mode}.`);
  const results = [];
  const check = (name, cond, extra = "") => {
    console.log(`  ${cond ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
    results.push({ name, passed: !!cond, ...(extra ? { detail: String(extra).slice(0, 300) } : {}) });
    return !!cond;
  };
  for (const m of MIGRATIONS) {
    const got = sha256File(m.file);
    if (!check(`${m.n}: file matches its reviewed fingerprint`, got === FINGERPRINTS[m.file], got.slice(0, 12))) {
      throw new GuardError(`${m.file} differs from its reviewed fingerprint; stopping for review.`);
    }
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
        to_regprocedure('public.set_opportunity_stage(uuid,text,text,text,jsonb)') IS NOT NULL AS stages,
        to_regprocedure('public.tender_attention_count()') IS NOT NULL AS has065,
        EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.activity_links'::regclass AND attname = 'tender_id' AND NOT attisdropped) AS has066,
        to_regclass('public.service_packages') IS NOT NULL AS packages,
        to_regclass('public.service_package_items') IS NOT NULL AS package_items,
        to_regclass('public.bookings') IS NOT NULL AS bookings,
        to_regclass('public.projects') IS NOT NULL AS projects,
        to_regclass('public.service_agreements') IS NOT NULL AS agreements,
        to_regclass('public.invoices') IS NOT NULL AS invoices,
        to_regclass('public.invoice_line_items') IS NOT NULL AS invoice_lines,
        to_regprocedure('public.next_document_number(text,text)') IS NOT NULL AS numbering,
        to_regprocedure('public.write_audit_log(text,text,uuid,jsonb,jsonb,jsonb)') IS NOT NULL AS audit,
        to_regprocedure('public.is_staff()') IS NOT NULL AS is_staff,
        to_regprocedure('public.is_admin()') IS NOT NULL AS is_admin,
        to_regprocedure('public.is_finance()') IS NOT NULL AS is_finance,
        to_regprocedure('public.org_assert_staff()') IS NOT NULL AS assert_staff,
        to_regprocedure('public.tender_uuid(jsonb,text)') IS NOT NULL AS tender_helpers,
        to_regclass('storage.buckets') IS NOT NULL AS storage,
        EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = 'Africa/Kampala') AS kampala,
        (SELECT count(*)::int FROM public.business_units) AS units`);
    log(`Dependencies: ${JSON.stringify(deps)}`);
    const missing = Object.entries(deps).filter(([k, v]) => (k === "units" ? v !== 4 : !v)).map(([k]) => k);
    if (missing.length) throw new Error(`Missing dependencies (Phase 5 and the billing tables must be present): ${missing.join(", ")}. Stopping.`);
    const extras = await one(`SELECT to_regnamespace('cron') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'cron' AND c.relname = 'job') AS cron_schema`);
    if (extras.cron_schema) {
      const jobs = await one(`SELECT count(*)::int n FROM cron.job WHERE command ILIKE '%proposal%'`).catch(() => ({ n: 0 }));
      check("no scheduled jobs touch proposals", jobs.n === 0, String(jobs.n));
    }

    const state = [];
    for (const m of MIGRATIONS) state.push((await one(m.marker)).ok === true);
    log(`Applied state: ${MIGRATIONS.map((m, i) => `${m.n}=${state[i] ? "yes" : "no"}`).join(" ")}`);
    const prefix = state.indexOf(false) === -1 ? state.length : state.indexOf(false);
    if (state.slice(prefix).some(Boolean)) throw new Error("067–070 are applied out of order; stopping for review.");
    if (!state[0]) {
      const stray = (await one(`SELECT string_agg(relname, ',') AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND relname LIKE 'proposal%'`)).t;
      if (stray) throw new Error(`Unexpected proposal objects before 067: ${stray}. Stopping for review.`);
    }
    if (!state[2]) {
      const cols = (await one(`SELECT string_agg(c.relname || '.' || a.attname, ',') AS c FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT a.attisdropped
        AND c.relname IN ('bookings','projects','service_agreements') AND a.attname IN ('opportunity_id','proposal_id')`)).c;
      if (cols) throw new Error(`Link columns already exist before 069: ${cols}. Stopping for review.`);
    }
    if (!state[3]) {
      const b = await one(`SELECT count(*)::int n FROM storage.buckets WHERE id = $1`, [BUCKET]);
      if (b.n) throw new Error(`The ${BUCKET} bucket already exists before 070. Stopping for review.`);
    }
    if (state[0]) {
      log(`Existing proposal rows: ${JSON.stringify(await one(`SELECT (SELECT count(*)::int FROM public.proposals) p,
        (SELECT count(*)::int FROM public.proposal_versions) v, (SELECT count(*)::int FROM public.proposal_history) h`))}`);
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
      check("every live table is in the snapshot (or new in this batch)", extra.every((t) => NEW_TABLES.includes(t)), extra.join(",") || "all accounted for");
    }

    // ── Apply (one migration) ──────────────────────────────────────────────────────
    const pending = MIGRATIONS.filter((_, i) => !state[i]);
    const toApply = verifyOnly ? [] : pending.slice(0, 1);
    if (!verifyOnly && toApply.length === 0) log("Nothing pending.");
    for (const m of toApply) {
      const raw = readFileSync(resolve("supabase/migrations", m.file), "utf8");
      const sha256 = sha256Text(raw);
      if (sha256 !== FINGERPRINTS[m.file]) throw new GuardError(`${m.file} changed after the fingerprint check; stopping.`);
      if (!/^\s*BEGIN;/m.test(raw) || !/COMMIT;\s*$/i.test(raw)) throw new Error(`${m.file}: expected one BEGIN … COMMIT block.`);
      const body = raw.replace(/\bCOMMIT;\s*$/i, "").replace(/^\s*BEGIN;/m, "");
      const before = await fingerprint(client);
      const bucketsBefore = await one(`SELECT md5(coalesce(string_agg(md5(b::text), '' ORDER BY md5(b::text)), '')) h, count(*)::int n
        FROM storage.buckets b WHERE id <> $1`, [BUCKET]);
      const objectsBefore = await one(`SELECT count(*)::int n FROM storage.objects`);
      log(`Applying ${m.file} (sha256 ${sha256.slice(0, 12)}…)`);
      await client.query("BEGIN");
      try {
        await client.query(body);
        if ((await one(m.marker)).ok !== true) throw new Error("marker check failed after apply");
        const objects = await verifyObjects(client, m.n);
        const failedObjects = objects.filter((o) => !o.passed);
        if (failedObjects.length) throw new Error(`object checks failed: ${failedObjects.map((o) => `${o.name} (${o.detail ?? ""})`).join("; ")}`);
        const after = await fingerprint(client);
        const diffs = unexpectedDiffs(m.n, before, after);
        if (diffs.length) throw new Error(`existing data or structure changed: ${diffs.join("; ")}`);
        const bucketsAfter = await one(`SELECT md5(coalesce(string_agg(md5(b::text), '' ORDER BY md5(b::text)), '')) h, count(*)::int n
          FROM storage.buckets b WHERE id <> $1`, [BUCKET]);
        if (JSON.stringify(bucketsAfter) !== JSON.stringify(bucketsBefore)) throw new Error("another storage bucket changed");
        const objectsAfter = await one(`SELECT count(*)::int n FROM storage.objects`);
        if (objectsAfter.n !== objectsBefore.n) throw new Error("storage objects changed");
        await client.query("COMMIT");
        for (const o of objects) check(`${m.n}: ${o.name}`, o.passed, o.detail);
        check(`${m.n}: every existing table unchanged (columns, rows, content)${m.n === "069" ? " apart from the new nullable link columns" : ""}`,
          true, `${Object.keys(after).length} tables`);
        check(`${m.n}: other storage buckets and all stored objects unchanged`, true, `${bucketsAfter.n} other buckets, ${objectsAfter.n} objects`);
        applied.push({ file: m.file, sha256, committedAt: new Date().toISOString(), tablesCompared: Object.keys(after).length });
        log(`Committed ${m.file}.`);
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        check(`${m.n}: applied and verified`, false, e.message);
        throw new Error(`${m.file} rolled back: ${e.message}`);
      }
    }

    const nowState = [];
    for (const m of MIGRATIONS) nowState.push((await one(m.marker)).ok === true);
    if (verifyOnly || toApply.length === 0) {
      for (const [i, m] of MIGRATIONS.entries()) if (nowState[i]) for (const o of await verifyObjects(client, m.n, { atApply: false })) check(`${m.n}: ${o.name}`, o.passed, o.detail);
    }

    if (nowState[3]) await probes(client, check);
    else log("Probes skipped: 070 not applied yet.");

    const failed = results.filter((r) => !r.passed);
    const report = {
      projectRef: target.ref, timestamp: new Date().toISOString(), mode, snapshot: snapshotDir,
      stateBefore: Object.fromEntries(MIGRATIONS.map((m, i) => [m.n, state[i]])),
      stateAfter: Object.fromEntries(MIGRATIONS.map((m, i) => [m.n, nowState[i]])),
      applied, status: failed.length ? "FAIL" : "PASS", checks: results,
    };
    mkdirSync("phase2c-reports", { recursive: true });
    const name = `migration-067-070-report${verifyOnly ? ".verify" : applied.length ? `.${applied.map((a) => a.file.slice(0, 3)).join("-")}` : ""}.json`;
    writeFileSync(join("phase2c-reports", name), redact(JSON.stringify(report, null, 2)));
    log(`${report.status}: ${results.length - failed.length}/${results.length} checks; report at phase2c-reports/${name}`);
    return report;
  } finally {
    await client.end();
  }
}

// atApply: true while a migration is being applied (and in the PGlite rehearsal). Two checks only make sense
// then: that the migration itself created no proposal rows (067) and linked no existing record (069). Once
// applied, people use the feature, so verify-only reports those counts for information instead of failing.
async function verifyObjects(client, n, { atApply = true } = {}) {
  const out = [];
  const add = (name, passed, detail = "") => out.push({ name, passed: !!passed, detail });
  const one = async (sql, p) => (await client.query(sql, p)).rows[0];
  const tableCheck = async (t, qual) => {
    const r = await one(`SELECT c.relrowsecurity AS rls,
        has_table_privilege('authenticated', c.oid, 'SELECT') AS a_sel,
        has_table_privilege('authenticated', c.oid, 'INSERT') OR has_table_privilege('authenticated', c.oid, 'UPDATE')
          OR has_table_privilege('authenticated', c.oid, 'DELETE') OR has_table_privilege('authenticated', c.oid, 'TRUNCATE') AS a_write,
        has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('anon', c.oid, 'INSERT') AS anon_any,
        (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = $2) AS policies,
        (SELECT string_agg(p.cmd || ':' || p.qual, ',') FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = $2) AS pol
      FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${t}`, t]);
    add(`${t}: RLS on, one read policy (staff${t === "proposal_history" ? " only" : ", or finance for accepted proposals"}), authenticated read-only, anon none`,
      r.rls && r.a_sel && !r.a_write && !r.anon_any && r.policies === 1 && (r.pol ?? "").startsWith("SELECT:") && qual.test(r.pol ?? ""),
      JSON.stringify(r));
  };
  const triggers = async (tables) => (await client.query(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal
    AND tgrelid IN (${tables.map((t) => `'public.${t}'::regclass`).join(",")}) ORDER BY 1`)).rows.map((r) => r.tgname);
  const wantTriggers = async (tables, want, label) => {
    const trg = await triggers(tables);
    add(label, want.every((w) => trg.includes(w)), want.filter((w) => !trg.includes(w)).join(",") || `${trg.length} triggers`);
  };
  const fnCheck = async (callable, internal, label) => {
    const fns = (await client.query(`SELECT p.proname, p.prosecdef, p.proconfig,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ANY($1)`, [[...callable, ...internal]])).rows;
    const by = {};
    for (const f of fns) (by[f.proname] ??= []).push(f);
    const all = (p, pred) => (by[p] ?? []).length > 0 && by[p].every(pred);
    if (callable.length) {
      add(`${label}: ${callable.length} callable functions present`, callable.every((p) => by[p]), callable.filter((p) => !by[p]).join(",") || "ok");
      add(`${label}: callable functions are SECURITY DEFINER with search_path=public`,
        callable.every((p) => all(p, (f) => f.prosecdef && (f.proconfig ?? []).includes("search_path=public"))),
        callable.filter((p) => !all(p, (f) => f.prosecdef && (f.proconfig ?? []).includes("search_path=public"))).join(",") || "ok");
      add(`${label}: EXECUTE authenticated yes, anon no`, callable.every((p) => all(p, (f) => f.auth && !f.anon)),
        callable.filter((p) => !all(p, (f) => f.auth && !f.anon)).join(",") || "ok");
    }
    if (internal.length) {
      add(`${label}: internal helpers present and not callable by users`, internal.every((p) => all(p, (f) => !f.auth && !f.anon)),
        internal.filter((p) => !all(p, (f) => !f.auth && !f.anon)).join(",") || "ok");
    }
  };

  if (n === "067") {
    await tableCheck("proposals", /is_staff\(\).*is_finance\(\).*'accepted'/);
    await tableCheck("proposal_versions", /is_staff\(\).*proposal_version_visible_to_finance\(id\)/);
    await tableCheck("proposal_items", /is_staff\(\).*proposal_version_visible_to_finance\(version_id\)/);
    await tableCheck("proposal_history", /^SELECT:(public\.)?is_staff\(\)$/);
    await wantTriggers(NEW_TABLES, ["set_proposals_updated_at", "proposals_guard", "proposals_history", "proposals_no_delete", "proposals_no_truncate",
      "proposal_versions_guard", "proposal_versions_history", "proposal_versions_no_delete", "proposal_versions_no_truncate",
      "proposal_items_guard", "proposal_items_no_truncate", "proposal_history_append_only", "proposal_history_no_truncate"],
      "guard, history, no-delete and append-only triggers present");
    await fnCheck([], INTERNAL_FNS_067, "067 trigger and matrix functions");
    const vis = await one(`SELECT p.prosecdef, has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth
      FROM pg_proc p WHERE p.oid = 'public.proposal_version_visible_to_finance(uuid)'::regprocedure`);
    add("proposal_version_visible_to_finance: definer, authenticated yes (used by the read policies), anon no", vis?.prosecdef && vis.auth && !vis.anon, JSON.stringify(vis));
    const rows = await one(`SELECT (SELECT count(*)::int FROM public.proposals) + (SELECT count(*)::int FROM public.proposal_history) n`);
    if (atApply) add("no proposal rows created by the migration", rows.n === 0, `${rows.n} rows`);
    else add("proposal and history rows since applied (information; checked only when the migration is applied)", true, `${rows.n} rows`);
  }
  if (n === "068") {
    await fnCheck(PUBLIC_FNS_068, INTERNAL_FNS_068, "068");
    const today = await one(`SELECT has_function_privilege('authenticated', 'public.proposal_today()'::regprocedure, 'EXECUTE') auth,
      has_function_privilege('anon', 'public.proposal_today()'::regprocedure, 'EXECUTE') anon`);
    add("proposal_today: authenticated yes, anon no", today.auth && !today.anon, JSON.stringify(today));
  }
  if (n === "069") {
    const c = (await client.query(`SELECT c.relname || '.' || a.attname AS col, format_type(a.atttypid, a.atttypmod) AS t, a.attnotnull AS nn,
        (SELECT count(*)::int FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'f' AND a.attnum = ANY(k.conkey) AND k.confdeltype = 'r') AS fk
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND NOT a.attisdropped AND c.relname IN ('bookings','projects','service_agreements')
        AND a.attname IN ('opportunity_id','proposal_id') ORDER BY 1`)).rows;
    add("link columns: five nullable uuids with ON DELETE RESTRICT references",
      c.length === 5 && c.every((x) => x.t === "uuid" && !x.nn && x.fk === 1), JSON.stringify(c));
    const set = await one(`SELECT (SELECT count(*)::int FROM public.bookings WHERE opportunity_id IS NOT NULL)
      + (SELECT count(*)::int FROM public.projects WHERE opportunity_id IS NOT NULL OR proposal_id IS NOT NULL)
      + (SELECT count(*)::int FROM public.service_agreements WHERE opportunity_id IS NOT NULL OR proposal_id IS NOT NULL) AS n`);
    if (atApply) add("no existing booking, project or agreement was linked by the migration", set.n === 0, String(set.n));
    else add("linked bookings, projects and agreements since applied (information; checked only when the migration is applied)", true, String(set.n));
    await wantTriggers(["bookings", "projects", "service_agreements", "opportunities"], ["bookings_guard_opportunity", "projects_guard_delivery_links",
      "service_agreements_guard_delivery_links", "opportunities_guard_delivery"], "link guards and the reopen guard present");
    await fnCheck(PUBLIC_FNS_069, INTERNAL_FNS_069, "069");
  }
  if (n === "070") {
    await fnCheck(PUBLIC_FNS_070, [], "070");
    const b = await one(`SELECT public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = $1`, [BUCKET]);
    add(`${BUCKET} bucket: private, 10 MB, PDF only`, b && b.public === false && Number(b.file_size_limit) === 10485760 &&
      JSON.stringify(b.allowed_mime_types) === JSON.stringify(["application/pdf"]), JSON.stringify(b));
    const pol = await one(`SELECT count(*)::int n, string_agg(policyname, ',') names FROM pg_policies
      WHERE schemaname = 'storage' AND (coalesce(qual, '') ILIKE '%${BUCKET}%' OR coalesce(with_check, '') ILIKE '%${BUCKET}%')`);
    add(`${BUCKET}: no storage object policies (access only through server-signed URLs)`, pol.n === 0, pol.names ?? "none");
    const broad = await one(`SELECT count(*)::int n, string_agg(policyname, ',') names FROM pg_policies WHERE schemaname = 'storage'
      AND tablename = 'objects' AND (coalesce(qual, '') !~* 'bucket_id' OR (with_check IS NOT NULL AND with_check !~* 'bucket_id'))`);
    add("no storage object policy applies to every bucket", broad.n === 0, broad.names ?? "none");
    const objs = await one(`SELECT count(*)::int n FROM storage.objects WHERE bucket_id = $1`, [BUCKET]);
    add(`${BUCKET} starts empty`, objs.n === 0, String(objs.n));
  }
  return out;
}

async function probes(client, check) {
  const prof = (await client.query(`SELECT id, role FROM public.profiles WHERE email IN
    ('phase2c.admin@example.test','phase2c.staff@example.test','phase2c.finance@example.test','phase2c.clienta@example.test')`)).rows;
  const ids = Object.fromEntries(prof.map((r) => [r.role, r.id]));
  if (!ids.admin || !ids.staff || !ids.finance || !ids.client) throw new Error(`Missing DEV test profiles: ${Object.keys(ids)}`);
  const opp = (await client.query(`SELECT o.id FROM public.opportunities o JOIN public.organizations g ON g.id = o.organization_id
    WHERE o.outcome = 'open' AND g.archived_at IS NULL AND g.merged_into_id IS NULL ORDER BY o.created_at LIMIT 1`)).rows[0];
  const hash = (t) => `(SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public.${t} x) ${t}`;
  const snapshotSql = `SELECT (SELECT count(*)::int FROM public.proposals) p, (SELECT count(*)::int FROM public.proposal_versions) pv,
    (SELECT count(*)::int FROM public.proposal_items) pi, (SELECT count(*)::int FROM public.proposal_history) ph,
    (SELECT count(*)::int FROM public.audit_logs) aud,
    (SELECT coalesce(sum(last_number), 0)::int FROM public.document_counters) num,
    (SELECT count(*)::int FROM storage.objects) obj,
    ${["organization_businesses", "organizations", "opportunities", "sales_leads", "projects", "invoices", "invoice_line_items",
      "service_agreements", "bookings", "payments", "profiles", "tenders"].map(hash).join(", ")}`;
  const usersBefore = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;
  const before = (await client.query(snapshotSql)).rows[0];

  // One rolled-back transaction per probe. A step ["AS", uuid] switches the signed-in user.
  const probe = async (sub, steps) => {
    await client.query("BEGIN");
    try {
      const as = async (who) => {
        await client.query("SET LOCAL ROLE authenticated");
        await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: who, role: "authenticated" })]);
        await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [who]);
      };
      await as(sub);
      const out = [];
      for (const [sql, params] of steps) {
        if (sql === "AS") { await as(params); out.push([]); continue; }
        out.push((await client.query(sql, params ?? [])).rows);
      }
      return { rows: out };
    } catch (e) {
      return { error: e.message, code: e.code };
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  };
  const refused = (r) => r.code === "42501";
  const Z = "00000000-0000-0000-0000-000000000000";

  for (const [who, id] of [["finance", ids.finance], ["client", ids.client]]) {
    const r = await probe(id, [[`SELECT (SELECT count(*)::int FROM public.proposal_history) h,
      (SELECT count(*)::int FROM public.proposals WHERE status <> 'accepted' OR archived_at IS NOT NULL) other`]]);
    check(`probe: ${who} reads no proposal history and no proposal other than accepted ones (RLS)`,
      r.rows?.[0]?.[0]?.h === 0 && r.rows?.[0]?.[0]?.other === 0, JSON.stringify(r));
    for (const c of [
      [`SELECT public.create_proposal($1::jsonb)`, [JSON.stringify({ opportunity_id: opp?.id ?? Z })]],
      [`SELECT public.save_proposal($1, '{}'::jsonb)`, [Z]], [`SELECT public.submit_proposal($1, NULL)`, [Z]],
      [`SELECT public.approve_proposal($1, NULL)`, [Z]], [`SELECT public.start_delivery_from_proposal($1, $2, '{"project":{}}'::jsonb)`, [Z, Z]],
      [`SELECT public.revoke_proposal_acceptance($1, 'probe reason')`, [Z]], [`SELECT public.set_booking_opportunity($1, $2)`, [Z, Z]],
      [`SELECT public.register_proposal_signed_copy($1, 'x/y.pdf', 'y.pdf', $2, 10)`, [Z, "a".repeat(64)]],
    ]) {
      const w = await probe(id, [c]);
      check(`probe: ${who} refused ${c[0].match(/public\.(\w+)/)[1]} (42501)`, refused(w), `${w.code ?? ""} ${w.error ?? "no error"}`);
    }
    const ins = await probe(id, [[`INSERT INTO public.proposals (reference, organization_id) VALUES ('PRO-2026-9999', (SELECT id FROM public.organizations LIMIT 1))`]]);
    check(`probe: ${who} cannot write the proposals table directly`, refused(ins), `${ins.code ?? ""} ${ins.error ?? "no error"}`);
  }

  if (!opp) {
    check("probe: an open DEV opportunity is available for the proposal probes", false, "none found");
  } else {
    const valid = new Date(Date.now() + 30 * 86400000).toLocaleDateString("en-CA", { timeZone: "Africa/Kampala" });
    const P = `(SELECT id FROM public.proposals WHERE title = 'Rollback probe proposal' ORDER BY created_at DESC LIMIT 1)`;
    const create = [`SELECT public.create_proposal($1::jsonb) AS id`, [JSON.stringify({ opportunity_id: opp.id, doc_type: "quotation",
      title: "Rollback probe proposal", valid_until: valid, summary: "Rollback probe (DEV test, never committed)." })]];
    const lines = [`SELECT public.replace_proposal_items(${P}, $1::jsonb)`, [JSON.stringify([
      { section: "Build", description: "Probe build", quantity: 1, unit: "project", unit_price: 1000000 },
      { section: "Build", description: "Probe training", quantity: 2, unit: "sessions", unit_price: 250000.5 },
      { description: "Probe discount", quantity: 1, unit_price: -100000, kind: "discount" }])]];
    const tax = [`SELECT public.save_proposal(${P}, '{"tax_label":"VAT 18%","tax_rate":18}'::jsonb)`];
    const ready = [create, lines, tax, [`SELECT public.submit_proposal(${P}, 'Probe')`]];
    const relSql = `SELECT ${hash("organization_businesses")}, (SELECT count(*)::int FROM public.profiles) u`;

    const life = await probe(ids.staff, [
      [relSql],
      ...ready,
      ["AS", ids.admin],
      [`SELECT public.approve_proposal(${P}, 'Probe approval')`],
      ["AS", ids.staff],
      [`SELECT public.record_proposal_sent(${P}, '{"channel":"email","sent_to":"probe@example.test"}'::jsonb)`],
      [`SELECT public.record_proposal_response(${P}, '{"outcome":"accepted","accepted_by_name":"Probe Client","note":"Probe acceptance"}'::jsonb)`],
      ["AS", ids.admin],
      [`SELECT public.start_delivery_from_proposal(${P}, $1, '{"link_organization":true,"project":{},"invoice":{}}'::jsonb) r`, [ids.client]],
      ["RESET ROLE"],
      [`SELECT p.status, p.reference, v.total::text total, v.approved_by_owner, pr.status project_status, pr.opportunity_id = p.opportunity_id same_opp,
          i.status invoice_status, i.total::text invoice_total, i.invoice_number
        FROM public.proposals p JOIN public.proposal_versions v ON v.proposal_id = p.id AND v.version = p.accepted_version
        JOIN public.projects pr ON pr.proposal_id = p.id JOIN public.invoices i ON i.project_id = pr.id WHERE p.id = ${P}`],
      [`SELECT array_agg(event ORDER BY created_at, id) ev FROM public.proposal_history WHERE proposal_id = ${P}`],
      [relSql],
    ]);
    const r = life.rows;
    const last = r?.length ? r.length - 1 : 0;
    const t = r?.[last - 2]?.[0];
    // 1,000,000 + 500,001.00 - 100,000 = 1,400,001.00; VAT 18% = 252,000.18; total 1,652,001.18
    check("probe: staff draft and submit; admin approves; staff record sent and accepted; admin hands over to a draft project and invoice (rolled back)",
      !life.error && t?.status === "accepted" && t?.total === "1652001.18" && t?.approved_by_owner === false && /^PRO-\d{4}-\d{4}$/.test(t?.reference ?? "")
        && t?.project_status === "quoted" && t?.same_opp === true && t?.invoice_status === "draft" && t?.invoice_total === t?.total,
      life.error ?? JSON.stringify(t));
    check("probe: history records each step", !life.error && ["created", "submitted", "approved", "sent", "accepted", "handover", "delivery_record_created"]
      .every((e) => (r?.[last - 1]?.[0]?.ev ?? []).includes(e)), life.error ?? JSON.stringify(r?.[last - 1]?.[0]?.ev));
    check("probe: the handover creates no sign-in account and does not change organisation relationships",
      !life.error && JSON.stringify(r?.[0]) === JSON.stringify(r?.[last]), life.error ?? "");

    const staffApprove = await probe(ids.staff, [...ready, [`SELECT public.approve_proposal(${P}, NULL)`]]);
    check("probe: staff cannot approve (42501)", refused(staffApprove), `${staffApprove.code ?? ""} ${staffApprove.error ?? "no error"}`);
    const self = await probe(ids.admin, [...ready, [`SELECT public.approve_proposal(${P}, 'Probe: approving my own')`],
      [`SELECT v.approved_by_owner FROM public.proposal_versions v JOIN public.proposals p ON p.id = v.proposal_id WHERE p.id = ${P}`]]);
    check("probe: one administrator may approve their own proposal, recorded as self-approved", !self.error && self.rows?.at(-1)?.[0]?.approved_by_owner === true,
      self.error ?? JSON.stringify(self.rows?.at(-1)));
    const staffArchive = await probe(ids.staff, [create, [`SELECT public.archive_proposal(${P}, 'Probe: staff archive')`]]);
    check("probe: staff cannot archive a proposal (42501)", refused(staffArchive), `${staffArchive.code ?? ""} ${staffArchive.error ?? "no error"}`);
    const hist = await probe(ids.staff, [create, ["RESET ROLE"], [`UPDATE public.proposal_history SET note = 'x' WHERE proposal_id = ${P}`]]);
    check("probe: proposal history cannot be edited, even by the database owner", Boolean(hist.error), hist.error ?? "updated");
    const del = await probe(ids.staff, [create, ["RESET ROLE"], [`DELETE FROM public.proposals WHERE id = ${P}`]]);
    check("probe: proposals cannot be deleted, even by the database owner", Boolean(del.error), del.error ?? "deleted");
    const frozen = await probe(ids.staff, [...ready, ["AS", ids.admin], [`SELECT public.approve_proposal(${P}, NULL)`], ["RESET ROLE"],
      [`UPDATE public.proposal_versions SET total = 1 WHERE proposal_id = ${P}`]]);
    check("probe: an approved version's totals cannot be changed, even by the database owner", Boolean(frozen.error), frozen.error ?? "updated");

    const objIns = await probe(ids.staff, [[`INSERT INTO storage.objects (bucket_id, name) VALUES ('${BUCKET}', 'probe/probe.pdf')`]]);
    check(`probe: staff cannot write ${BUCKET} objects directly (uploads only through server-signed URLs)`, Boolean(objIns.error), objIns.error ?? "inserted");
    const objSel = await probe(ids.staff, [[`SELECT count(*)::int n FROM storage.objects WHERE bucket_id = '${BUCKET}'`]]);
    check(`probe: staff cannot list ${BUCKET} objects directly`, Boolean(objSel.error) || objSel.rows?.[0]?.[0]?.n === 0, objSel.error ?? JSON.stringify(objSel.rows?.[0]));
  }

  const after = (await client.query(snapshotSql)).rows[0];
  check("probes left nothing behind (proposals, history, audit, numbers, storage, projects, invoices, agreements, bookings, relationships, profiles)",
    JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after).slice(0, 280));
  const usersAfter = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;
  check("no sign-in accounts created by the probes", usersAfter === usersBefore, `${usersBefore} -> ${usersAfter}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("apply-migrations-067-070.mjs");
if (isMain) {
  const verifyOnly = process.argv.includes("--verify-only");
  if (!verifyOnly && !process.argv.includes("--one")) {
    console.error("[067-070] STOPPED: pass --one (apply the next migration only) or --verify-only.");
    process.exit(1);
  }
  const env = { ...process.env, PHASE2C_DEV_PROJECT_REF: DEV_REF, ...(verifyOnly ? {} : { PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }) };
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=") ?? null;
  runMigrations067to070({ env, mode: verifyOnly ? "verify-only" : "one", snapshotDir: arg("snapshot") })
    .then((r) => { if (r.status !== "PASS") process.exit(1); })
    .catch((e) => { console.error("[067-070] STOPPED:", e.message); process.exit(1); });
}

/** For local rehearsal against PGlite only (tests); not used by the DEV run itself. */
export const __rehearsal = { verifyObjects, probes, fingerprint };
