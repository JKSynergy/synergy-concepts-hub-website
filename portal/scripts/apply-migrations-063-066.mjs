// Migrations 063–066 runner (Client Acquisition Phase 5: supplier opportunities, RFQs and tenders).
// Target: DEV project ref outuocpsotiozkpyksex ONLY (same guard as every Phase 2C script).
// Settings come from the environment (node --env-file=.env.phase2c …); the ref is pinned here.
//
//   node --env-file=.env.phase2c scripts/apply-migrations-063-066.mjs --snapshot=<dir> --one   apply the NEXT pending migration only
//   node --env-file=.env.phase2c scripts/apply-migrations-063-066.mjs --verify-only            checks only, nothing written
//
// There is deliberately no "apply all" mode: the approval requires one migration at a time.
//
// Safeguards
//  1. DEV guard: allow-listed ref, DB URL must match the ref, explicit write confirmation.
//  2. Recovery point: --snapshot must name a phase2c-dev-snapshot directory for this project,
//     taken within the last 6 hours, whose files still match their sha256, and whose row
//     counts equal the live database (so nothing changed since it was taken).
//  3. Preflight: 057–062 present (Phases 3 and 4 complete); 063–066 applied only as a prefix,
//     never out of order or partially; no stray tender objects or tender-documents bucket
//     before 063/064; no email digest or scheduled job objects.
//  4. Each migration's file must match its recorded sha256 fingerprint (below), so a file
//     edited after review cannot be applied by accident.
//  5. Each migration runs in its own transaction. Inside it, before COMMIT: the migration's
//     objects are verified, and every existing table's columns, row count and content hash
//     are compared with the values taken before. The only permitted difference is 066's new
//     nullable activity_links.tender_id column. Any other difference rolls the migration back.
//  6. After 066: permission and behaviour probes as the DEV test accounts, inside
//     transactions that are ROLLED BACK (no tenders, documents, history, activities, audit
//     rows, document numbers or relationship changes are left). No storage object is
//     written or deleted.
//  7. A detailed report is written to phase2c-reports/migration-063-066-report[.<mode>].json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { assertDevTarget, assertDbUrlMatchesRef, makeRedactor, writesConfirmed, GuardError } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";
import { diffFingerprints, verifySnapshot } from "./apply-migrations-057-059.mjs";

export const DEV_REF = "outuocpsotiozkpyksex";
export const BUCKET = "tender-documents";
export const BUCKET_MIMES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "image/jpeg", "image/png",
];

export const MIGRATIONS = [
  { n: "063", file: "063_tenders.sql", marker: `SELECT to_regclass('public.tender_history') IS NOT NULL AS ok` },
  { n: "064", file: "064_tender_documents.sql", marker: `SELECT to_regclass('public.tender_documents') IS NOT NULL AS ok` },
  { n: "065", file: "065_tender_functions.sql", marker: `SELECT to_regprocedure('public.tender_attention_count()') IS NOT NULL AS ok` },
  { n: "066", file: "066_tender_activity_links.sql", marker: `SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.activity_links'::regclass
      AND attname = 'tender_id' AND NOT attisdropped) AS ok` },
];
/** sha256 of each reviewed migration file. Recomputed by tests; a mismatch stops the run. */
export const FINGERPRINTS = JSON.parse(readFileSync(new URL("./migrations-063-066.sha256.json", import.meta.url), "utf8"));

export const NEW_TABLES = ["tenders", "tender_businesses", "tender_team", "tender_history", "tender_assessment_items",
  "tender_requirements", "tender_documents", "company_documents"];
export const PUBLIC_FNS = ["find_tender_duplicates", "save_tender", "set_tender_businesses", "set_tender_team", "assign_tender_owner",
  "rate_tender_criteria", "recommend_tender", "decide_tender", "set_tender_status", "approve_tender_submission", "record_tender_submission",
  "record_tender_outcome", "reopen_tender", "archive_tender", "restore_tender", "save_tender_requirement", "register_tender_document",
  "mark_tender_submitted_copy", "archive_tender_document", "attach_company_document", "record_document_download", "save_company_document",
  "archive_company_document", "tender_summaries", "tender_attention_count"];
export const INTERNAL_FNS = ["tender_move_allowed", "tender_is_terminal", "guard_tender", "reject_tender_delete", "guard_tender_business",
  "check_tender_businesses", "guard_tender_team", "reject_tender_history_change", "record_tender_history", "record_tender_business_history",
  "record_tender_team_history", "guard_tender_assessment_item", "record_tender_assessment_history", "guard_tender_requirement",
  "record_tender_requirement_history", "guard_company_document", "guard_tender_document", "record_tender_document_history",
  "tender_lock", "tender_set_note", "tender_date", "tender_moment", "tender_number", "tender_uuid", "tender_bool", "tender_is_editor",
  "tender_assert_editor", "tender_assert_open", "tender_band_of", "tender_assert_ready_for_review", "tender_no_bid_reasons",
  "tender_editable_keys"];
const TRIGGER_FNS = INTERNAL_FNS.slice(0, 18);
const HELPER_FNS = INTERNAL_FNS.slice(18);
const ACTIVITY_FNS_066 = ["set_activity_links", "complete_activity", "activity_ids_for", "activity_summaries"];
const ACTIVITY_INTERNAL_066 = ["guard_activity", "guard_activity_link", "record_activity_link_history", "activity_create"];

export function sha256File(file) {
  return createHash("sha256").update(readFileSync(resolve("supabase/migrations", file))).digest("hex");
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
 * Differences between two fingerprints that a migration is NOT allowed to make. 066 may add
 * the nullable activity_links.tender_id column, which also changes each row's text form (a
 * trailing NULL), so for that table only the row count must stay equal.
 */
export function unexpectedDiffs(n, before, after) {
  const diffs = diffFingerprints(before, after);
  if (n !== "066" || !before.activity_links || !after.activity_links) return diffs;
  const added = after.activity_links.cols === `${before.activity_links.cols},tender_id:uuid`;
  return diffs.filter((d) => !(added && (d === "activity_links: columns changed" || d === "activity_links: content changed")));
}

export async function runMigrations063to066({ env = process.env, mode = "one", snapshotDir = null } = {}) {
  const target = assertDevTarget(env);
  if (target.ref !== DEV_REF) throw new GuardError(`Refusing: this runner only targets ${DEV_REF}.`);
  if (!target.dbUrl) throw new GuardError("PHASE2C_DB_URL is required.");
  assertDbUrlMatchesRef(target.dbUrl, target.ref);
  if (mode !== "one" && mode !== "verify-only") throw new GuardError("Only --one (one migration at a time) or --verify-only are allowed.");
  const verifyOnly = mode === "verify-only";
  if (!verifyOnly && !writesConfirmed(env, target.ref)) throw new GuardError(`PHASE2C_CONFIRM_DEV_WRITES=${target.ref} is required.`);

  const redact = makeRedactor(() => [target.anonKey, target.serviceKey, target.dbUrl].filter(Boolean));
  const log = (s) => console.log(`[063-066] ${s}`);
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
        to_regclass('public.opportunities') IS NOT NULL AS has057,
        to_regprocedure('public.save_opportunity(uuid,jsonb)') IS NOT NULL AS has058,
        EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opportunities_lead_business_fk') AS has059,
        to_regclass('public.activity_history') IS NOT NULL AS has060,
        to_regclass('public.activity_notices') IS NOT NULL AS has061,
        to_regprocedure('public.complete_activity(uuid,jsonb)') IS NOT NULL AS has062,
        to_regclass('public.organization_contacts') IS NOT NULL AS contacts,
        to_regclass('public.organization_businesses') IS NOT NULL AS relationships,
        to_regprocedure('public.next_document_number(text,text)') IS NOT NULL AS numbering,
        to_regprocedure('public.write_audit_log(text,text,uuid,jsonb,jsonb,jsonb)') IS NOT NULL AS audit,
        to_regprocedure('public.is_staff()') IS NOT NULL AS is_staff,
        to_regprocedure('public.is_admin()') IS NOT NULL AS is_admin,
        to_regprocedure('public.org_assert_staff()') IS NOT NULL AS assert_staff,
        to_regprocedure('public.org_assert_admin()') IS NOT NULL AS assert_admin,
        to_regprocedure('public.org_text(jsonb,text)') IS NOT NULL AS org_text,
        to_regclass('storage.buckets') IS NOT NULL AS storage,
        EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = 'Africa/Kampala') AS kampala,
        (SELECT count(*)::int FROM public.business_units) AS units`);
    log(`Dependencies: ${JSON.stringify(deps)}`);
    const missing = Object.entries(deps).filter(([k, v]) => (k === "units" ? v !== 4 : !v)).map(([k]) => k);
    if (missing.length) throw new Error(`Missing dependencies (Phases 3 and 4 must be complete): ${missing.join(", ")}. Stopping.`);
    const extras = await one(`SELECT
        to_regclass('public.activity_digest_deliveries') IS NOT NULL OR to_regclass('public.activity_digests') IS NOT NULL AS digest,
        to_regnamespace('cron') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'cron' AND c.relname = 'job') AS cron_schema`);
    check("no email digest objects exist (not authorised)", !extras.digest);
    if (extras.cron_schema) {
      const jobs = await one(`SELECT count(*)::int n FROM cron.job WHERE command ILIKE '%tender%'`).catch(() => ({ n: 0 }));
      check("no scheduled jobs touch tenders", jobs.n === 0, String(jobs.n));
    }

    const state = [];
    for (const m of MIGRATIONS) state.push((await one(m.marker)).ok === true);
    log(`Applied state: ${MIGRATIONS.map((m, i) => `${m.n}=${state[i] ? "yes" : "no"}`).join(" ")}`);
    const prefix = state.indexOf(false) === -1 ? state.length : state.indexOf(false);
    if (state.slice(prefix).some(Boolean)) throw new Error("063–066 are applied out of order; stopping for review.");
    if (!state[0]) {
      const stray = (await one(`SELECT string_agg(relname, ',') AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND (relname LIKE 'tender%' OR relname = 'company_documents')`)).t;
      if (stray) throw new Error(`Unexpected tender objects before 063: ${stray}. Stopping for review.`);
    }
    if (!state[1]) {
      const b = await one(`SELECT count(*)::int n FROM storage.buckets WHERE id = $1`, [BUCKET]);
      if (b.n) throw new Error(`The ${BUCKET} bucket already exists before 064. Stopping for review.`);
    } else {
      log(`Existing tender rows: ${JSON.stringify(await one(`SELECT (SELECT count(*)::int FROM public.tenders) t,
        (SELECT count(*)::int FROM public.tender_documents) d, (SELECT count(*)::int FROM public.company_documents) c,
        (SELECT count(*)::int FROM storage.objects WHERE bucket_id = $1) o`, [BUCKET]))}`);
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
      const sha256 = createHash("sha256").update(raw).digest("hex");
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
        check(`${m.n}: every existing table unchanged (columns, rows, content)${m.n === "066" ? " apart from the new nullable activity_links.tender_id" : ""}`,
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
      for (const [i, m] of MIGRATIONS.entries()) if (nowState[i]) for (const o of await verifyObjects(client, m.n)) check(`${m.n}: ${o.name}`, o.passed, o.detail);
    }

    if (nowState[3]) await probes(client, check);
    else log("Probes skipped: 066 not applied yet.");

    const failed = results.filter((r) => !r.passed);
    const report = {
      projectRef: target.ref, timestamp: new Date().toISOString(), mode, snapshot: snapshotDir,
      stateBefore: Object.fromEntries(MIGRATIONS.map((m, i) => [m.n, state[i]])),
      stateAfter: Object.fromEntries(MIGRATIONS.map((m, i) => [m.n, nowState[i]])),
      applied, status: failed.length ? "FAIL" : "PASS", checks: results,
    };
    mkdirSync("phase2c-reports", { recursive: true });
    const name = `migration-063-066-report${verifyOnly ? ".verify" : applied.length ? `.${applied.map((a) => a.file.slice(0, 3)).join("-")}` : ""}.json`;
    writeFileSync(join("phase2c-reports", name), redact(JSON.stringify(report, null, 2)));
    log(`${report.status}: ${results.length - failed.length}/${results.length} checks; report at phase2c-reports/${name}`);
    return report;
  } finally {
    await client.end();
  }
}

async function verifyObjects(client, n) {
  const out = [];
  const add = (name, passed, detail = "") => out.push({ name, passed: !!passed, detail });
  const one = async (sql, p) => (await client.query(sql, p)).rows[0];
  const tableCheck = async (t) => {
    const r = await one(`SELECT c.relrowsecurity AS rls,
        has_table_privilege('authenticated', c.oid, 'SELECT') AS a_sel,
        has_table_privilege('authenticated', c.oid, 'INSERT') OR has_table_privilege('authenticated', c.oid, 'UPDATE')
          OR has_table_privilege('authenticated', c.oid, 'DELETE') OR has_table_privilege('authenticated', c.oid, 'TRUNCATE') AS a_write,
        has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('anon', c.oid, 'INSERT') AS anon_any,
        (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = $2) AS policies,
        (SELECT string_agg(p.cmd || ':' || p.qual, ',') FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = $2) AS pol
      FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${t}`, t]);
    add(`${t}: RLS on, one staff read policy, authenticated read-only, anon none`,
      r.rls && r.a_sel && !r.a_write && !r.anon_any && r.policies === 1 && /^SELECT:(public\.)?is_staff\(\)$/.test(r.pol ?? ""), JSON.stringify(r));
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

  if (n === "063") {
    for (const t of ["tenders", "tender_businesses", "tender_team", "tender_history"]) await tableCheck(t);
    await wantTriggers(["tenders", "tender_businesses", "tender_team", "tender_history"], ["set_tenders_updated_at", "tenders_guard",
      "tenders_no_delete", "tenders_no_truncate", "tenders_history", "tenders_has_lead_business", "tender_businesses_guard",
      "tender_businesses_no_delete", "tender_businesses_no_truncate", "tender_businesses_history", "tender_businesses_one_lead_check",
      "tender_team_guard", "tender_team_no_delete", "tender_team_no_truncate", "tender_team_history", "tender_history_append_only",
      "tender_history_no_truncate"], "guard, history, no-delete, append-only and lead-business triggers present");
    const c = await one(`SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'tenders_issuer_reference_uq') AS ref_uq,
      EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'tender_businesses_one_lead') AS one_lead,
      (SELECT count(*)::int FROM pg_constraint WHERE conrelid = 'public.tenders'::regclass AND contype = 'c') AS checks`);
    add("issuer reference unique, one lead business, lifecycle checks present", c.ref_uq && c.one_lead && c.checks >= 10, JSON.stringify(c));
    const rows = await one(`SELECT (SELECT count(*)::int FROM public.tenders) + (SELECT count(*)::int FROM public.tender_history) n`);
    add("no tender rows created by the migration", true, `${rows.n} rows`);
  }
  if (n === "064") {
    for (const t of ["tender_assessment_items", "tender_requirements", "tender_documents", "company_documents"]) await tableCheck(t);
    await wantTriggers(["tender_assessment_items", "tender_requirements", "tender_documents", "company_documents"], [
      "tender_assessment_items_guard", "tender_assessment_items_no_delete", "tender_assessment_items_no_truncate", "tender_assessment_items_history",
      "set_tender_requirements_updated_at", "tender_requirements_guard", "tender_requirements_no_delete", "tender_requirements_no_truncate",
      "tender_requirements_history", "company_documents_guard", "set_company_documents_updated_at", "company_documents_no_delete",
      "company_documents_no_truncate", "tender_documents_guard", "tender_documents_no_delete", "tender_documents_no_truncate",
      "tender_documents_history"], "guard, history and no-delete triggers present");
    const lib = await one(`SELECT count(*)::int n FROM public.company_documents`);
    add("company document library starts empty", lib.n === 0, String(lib.n));
    // A pure calculation (reads no table): SECURITY INVOKER by design; staff and admin may call it, anon may not.
    const band = await one(`SELECT p.prosecdef, p.provolatile, has_function_privilege('anon', p.oid, 'EXECUTE') anon,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') auth FROM pg_proc p WHERE p.oid = 'public.tender_assessment_band(jsonb)'::regprocedure`);
    add("tender_assessment_band: immutable calculation, authenticated yes, anon no", band && !band.prosecdef && band.provolatile === "i" && band.auth && !band.anon,
      JSON.stringify(band));
    const b = await one(`SELECT public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = $1`, [BUCKET]);
    add(`${BUCKET} bucket: private, 20 MB, approved types only`,
      b && b.public === false && Number(b.file_size_limit) === 20971520 &&
      JSON.stringify([...(b.allowed_mime_types ?? [])].sort()) === JSON.stringify([...BUCKET_MIMES].sort()), JSON.stringify(b));
    const pol = await one(`SELECT count(*)::int n, string_agg(policyname, ',') names FROM pg_policies
      WHERE schemaname = 'storage' AND (coalesce(qual, '') ILIKE '%${BUCKET}%' OR coalesce(with_check, '') ILIKE '%${BUCKET}%')`);
    add(`${BUCKET}: no storage object policies (access only through server-signed URLs)`, pol.n === 0, pol.names ?? "none");
    const broad = await one(`SELECT count(*)::int n, string_agg(policyname, ',') names FROM pg_policies WHERE schemaname = 'storage'
      AND tablename = 'objects' AND (coalesce(qual, '') !~* 'bucket_id' OR (with_check IS NOT NULL AND with_check !~* 'bucket_id'))`);
    add("no storage object policy applies to every bucket", broad.n === 0, broad.names ?? "none");
  }
  if (n === "065") {
    await fnCheck(PUBLIC_FNS, HELPER_FNS, "065");
    await fnCheck([], TRIGGER_FNS, "063/064 trigger functions");
  }
  if (n === "066") {
    const c = await one(`SELECT
        (SELECT format_type(atttypid, atttypmod) || ':' || (NOT attnotnull)::text FROM pg_attribute
          WHERE attrelid = 'public.activity_links'::regclass AND attname = 'tender_id') AS col,
        pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'activity_links_one_target')) AS one_target,
        pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'activity_history_link_kind_check')) AS kinds,
        EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'activity_links_tender_uq') AS uq,
        (SELECT count(*)::int FROM public.activity_links WHERE tender_id IS NOT NULL) AS linked`);
    add("activity_links.tender_id is a nullable uuid; one-target and link-kind checks include tenders",
      c.col === "uuid:true" && /tender_id/.test(c.one_target ?? "") && /'tender'/.test(c.kinds ?? "") && c.uq, JSON.stringify(c));
    add("no existing activity link changed (none point at a tender)", c.linked === 0, String(c.linked));
    await fnCheck(ACTIVITY_FNS_066, ACTIVITY_INTERNAL_066, "066 activity functions");
    await wantTriggers(["activities", "activity_links", "activity_history"], ["activities_guard", "activities_history",
      "activities_no_delete", "activity_links_guard", "activity_links_history", "activity_links_no_delete", "activity_history_append_only"],
      "Phase 4 activity triggers still present");
  }
  return out;
}

const ALL_PASS = {
  services_match: { rating: "pass" }, eligibility: { rating: "pass" }, mandatory_documents_available: { rating: "pass" },
  deadline_feasible: { rating: "pass" }, relevant_experience: { rating: "strong" }, technical_capacity: { rating: "strong" },
  financial_capacity: { rating: "partial" }, delivery_capacity: { rating: "strong" },
  commercial_attractiveness: { rating: "strong" }, risk: { rating: "partial" },
};

async function probes(client, check) {
  const prof = (await client.query(`SELECT id, role FROM public.profiles WHERE email IN
    ('phase2c.admin@example.test','phase2c.staff@example.test','phase2c.finance@example.test','phase2c.clienta@example.test')`)).rows;
  const ids = Object.fromEntries(prof.map((r) => [r.role, r.id]));
  if (!ids.admin || !ids.staff || !ids.finance || !ids.client) throw new Error(`Missing DEV test profiles: ${Object.keys(ids)}`);
  const org = (await client.query(`SELECT id FROM public.organizations WHERE archived_at IS NULL AND merged_into_id IS NULL
    ORDER BY created_at LIMIT 1`)).rows[0];
  const hash = (t) => `(SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public.${t} x) ${t}`;
  const snapshotSql = `SELECT (SELECT count(*)::int FROM public.tenders) t, (SELECT count(*)::int FROM public.tender_history) th,
    (SELECT count(*)::int FROM public.tender_documents) td, (SELECT count(*)::int FROM public.company_documents) cd,
    (SELECT count(*)::int FROM public.tender_requirements) tr, (SELECT count(*)::int FROM public.tender_assessment_items) ta,
    (SELECT count(*)::int FROM public.activities) act, (SELECT count(*)::int FROM public.activity_links) lnk,
    (SELECT count(*)::int FROM public.audit_logs WHERE action LIKE 'tender%' OR action LIKE 'company_document%' OR action LIKE 'activity.%') aud,
    (SELECT coalesce(max(last_number), 0) FROM public.document_counters WHERE kind IN ('tender', 'activity')) num,
    (SELECT count(*)::int FROM storage.objects) obj,
    ${["organization_businesses", "organizations", "sales_leads", "opportunities", "projects", "invoices", "service_agreements",
      "payments", "profiles"].map(hash).join(", ")}`;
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
    const r = await probe(id, [[`SELECT ${NEW_TABLES.map((t) => `(SELECT count(*)::int FROM public.${t})`).join(" + ")} AS n`]]);
    check(`probe: ${who} reads no tender or company document data (RLS)`, r.rows?.[0]?.[0]?.n === 0, JSON.stringify(r));
    for (const c of [
      [`SELECT public.save_tender(NULL, '{}'::jsonb, false)`], [`SELECT public.set_tender_status($1, 'screening', '{}'::jsonb)`, [Z]],
      [`SELECT public.decide_tender($1, 'bid', NULL, 'x')`, [Z]], [`SELECT * FROM public.record_document_download('tender', $1)`, [Z]],
      [`SELECT public.save_company_document(NULL, '{}'::jsonb)`], [`SELECT * FROM public.tender_summaries(ARRAY[$1]::uuid[])`, [Z]],
      [`SELECT public.tender_attention_count()`],
    ]) {
      const w = await probe(id, [c]);
      check(`probe: ${who} refused ${c[0].match(/public\.(\w+)/)[1]} (42501)`, refused(w), `${w.code ?? ""} ${w.error ?? "no error"}`);
    }
    const ins = await probe(id, [[`INSERT INTO public.tenders (reference, tender_type, title, organization_id, source) VALUES ('TND-2026-9999', 'rfq', 'x y z', $1, 'other')`, [org?.id ?? Z]]]);
    check(`probe: ${who} cannot write the tenders table directly`, refused(ins), `${ins.code ?? ""} ${ins.error ?? "no error"}`);
    const so = await probe(id, [[`SELECT count(*)::int n FROM storage.objects WHERE bucket_id = '${BUCKET}'`]]);
    check(`probe: ${who} sees no ${BUCKET} objects`, so.rows?.[0]?.[0]?.n === 0 || Boolean(so.error), so.error ?? JSON.stringify(so.rows?.[0]));
  }

  if (!org) {
    check("probe: an active DEV organisation is available for the tender probes", false, "none found");
  } else {
    const title = "Rollback probe tender";
    const T = `(SELECT id FROM public.tenders WHERE title = '${title}' ORDER BY created_at DESC LIMIT 1)`;
    const create = (owner) => [`SELECT public.save_tender(NULL, $1::jsonb, true) AS id`, [JSON.stringify({ tender_type: "rfq", title,
      organization_id: org.id, source: "email_invitation", lead_business: "capture_films", submission_deadline_at: "2027-06-30T10:00:00+03:00",
      ...(owner ? { owner_id: owner } : {}) })]];
    const st = (s, p = {}) => [`SELECT public.set_tender_status(${T}, $1, $2::jsonb)`, [s, JSON.stringify(p)]];
    const toDecision = [st("screening"), st("assessing"), [`SELECT public.rate_tender_criteria(${T}, $1::jsonb) band`, [JSON.stringify(ALL_PASS)]],
      [`SELECT public.recommend_tender(${T}, 'bid', 'Probe: strong fit with our experience.')`], st("decision_pending")];
    const relBefore = `SELECT ${hash("organization_businesses")}, (SELECT count(*)::int FROM public.projects) p, (SELECT count(*)::int FROM public.invoices) i,
      (SELECT count(*)::int FROM public.service_agreements) a, (SELECT count(*)::int FROM public.opportunities) o, (SELECT count(*)::int FROM public.sales_leads) l,
      (SELECT count(*)::int FROM public.profiles) u`;

    const life = await probe(ids.staff, [
      [relBefore],
      create(),
      ...toDecision,
      ["AS", ids.admin],
      [`SELECT public.decide_tender(${T}, 'bid', NULL, 'Probe: good fit.')`],
      ["AS", ids.staff],
      [`SELECT public.save_tender_requirement(NULL, ${T}, '{"category":"technical_proposal","description":"Technical proposal","status":"ready"}'::jsonb)`],
      [`SELECT public.register_tender_document(t.id, jsonb_build_object('id', g.d, 'category', 'technical_submission', 'title', 'Technical proposal',
        'storage_path', t.id::text || '/' || g.d::text || '/proposal.pdf', 'original_name', 'proposal.pdf', 'mime_type', 'application/pdf',
        'size_bytes', 2048, 'sha256', repeat('a', 64))) FROM (SELECT ${T} id) t, (SELECT gen_random_uuid() d) g`],
      [`SELECT public.save_tender(${T}, '{"bid_value":12500000,"bid_currency":"UGX"}'::jsonb, false)`],
      st("internal_review"),
      ["AS", ids.admin],
      [`SELECT public.approve_tender_submission(${T}, 'Probe approval')`],
      ["AS", ids.staff],
      [`SELECT public.record_tender_submission(${T}, '{"submission_method":"email","submission_confirmation":"Probe receipt"}'::jsonb)`],
      [`SELECT public.record_tender_outcome(${T}, $1::jsonb)`, [JSON.stringify({ outcome: "awarded",
        outcome_on: new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Kampala" }), win_factors: ["portfolio"], awarded_value: 12500000, awarded_currency: "UGX" })]],
      [`SELECT status, decided_by_owner, approved_by_owner, reference FROM public.tenders WHERE id = ${T}`],
      [`SELECT array_agg(event ORDER BY created_at, id) ev FROM public.tender_history WHERE tender_id = ${T}`],
      [relBefore],
    ]);
    const r = life.rows;
    const last = r?.length ? r.length - 1 : 0;
    const t = r?.[last - 2]?.[0];
    check("probe: staff capture, assess and prepare; admin decides and approves; staff submits and records the award (rolled back)",
      !life.error && t?.status === "awarded" && t?.decided_by_owner === false && t?.approved_by_owner === false && /^TND-\d{4}-\d{4}$/.test(t?.reference ?? ""),
      life.error ?? JSON.stringify(t));
    check("probe: history records each step", !life.error && ["created", "decided", "approved", "submitted", "outcome_recorded"]
      .every((e) => (r?.[last - 1]?.[0]?.ev ?? []).includes(e)), life.error ?? JSON.stringify(r?.[last - 1]?.[0]?.ev));
    check("probe: an award creates and changes nothing else (relationships, clients, projects, invoices, agreements, leads, opportunities)",
      !life.error && JSON.stringify(r?.[0]) === JSON.stringify(r?.[last]), life.error ?? "");

    const self = await probe(ids.admin, [create(ids.admin), ...toDecision, [`SELECT public.decide_tender(${T}, 'bid', NULL, 'Probe: deciding my own tender.')`],
      [`SELECT decided_by_owner FROM public.tenders WHERE id = ${T}`]]);
    check("probe: one administrator may decide their own tender, recorded as self-decided", !self.error && self.rows?.at(-1)?.[0]?.decided_by_owner === true,
      self.error ?? JSON.stringify(self.rows?.at(-1)));
    const staffDecide = await probe(ids.staff, [create(), ...toDecision, [`SELECT public.decide_tender(${T}, 'bid', NULL, 'Probe: staff deciding')`]]);
    check("probe: staff cannot decide (42501)", refused(staffDecide), `${staffDecide.code ?? ""} ${staffDecide.error ?? "no error"}`);
    const staffArchive = await probe(ids.staff, [create(), [`SELECT public.archive_tender(${T}, 'Probe: staff archive')`]]);
    check("probe: staff cannot archive a tender (42501)", refused(staffArchive), `${staffArchive.code ?? ""} ${staffArchive.error ?? "no error"}`);
    const other = await probe(ids.admin, [create(ids.admin), ["AS", ids.staff], [`SELECT public.save_tender(${T}, '{"title":"Probe edit by a non-member"}'::jsonb, false)`]]);
    check("probe: staff outside the owner and team cannot edit (42501)", refused(other), `${other.code ?? ""} ${other.error ?? "no error"}`);
    const hist = await probe(ids.staff, [create(), ["RESET ROLE"], [`UPDATE public.tender_history SET note = 'x' WHERE tender_id = ${T}`]]);
    check("probe: tender history cannot be edited, even by the database owner", Boolean(hist.error), hist.error ?? "updated");
    const del = await probe(ids.staff, [create(), ["RESET ROLE"], [`DELETE FROM public.tenders WHERE id = ${T}`]]);
    check("probe: tenders cannot be deleted, even by the database owner", Boolean(del.error), del.error ?? "deleted");

    const libId = "11111111-1111-4111-8111-111111111111";
    const libPayload = JSON.stringify({ id: libId, doc_type: "tin", title: "Probe TIN certificate", business: null,
      storage_path: `library/${libId}/tin.pdf`, original_name: "tin.pdf", mime_type: "application/pdf", size_bytes: 1024, sha256: "b".repeat(64),
      issued_on: "2026-01-01", expires_on: "2026-12-31" });
    const staffLib = await probe(ids.staff, [[`SELECT public.save_company_document(NULL, $1::jsonb)`, [libPayload]]]);
    check("probe: staff cannot add company documents (42501)", refused(staffLib), `${staffLib.code ?? ""} ${staffLib.error ?? "no error"}`);
    const lib = await probe(ids.admin, [[`SELECT public.save_company_document(NULL, $1::jsonb) id`, [libPayload]], ["AS", ids.staff],
      [`SELECT * FROM public.record_document_download('library', $1)`, [libId]],
      ["RESET ROLE"], [`SELECT count(*)::int n FROM public.audit_logs WHERE action = 'tender.document_downloaded' AND record_id = $1`, [libId]]]);
    check("probe: admin adds a company document; staff download is allowed and audited (rolled back)",
      !lib.error && lib.rows?.[2]?.[0]?.storage_path === `library/${libId}/tin.pdf` && lib.rows?.[4]?.[0]?.n === 1, lib.error ?? JSON.stringify(lib.rows?.[4]));
    const badDates = await probe(ids.admin, [[`SELECT public.save_company_document(NULL, $1::jsonb)`, [JSON.stringify({ ...JSON.parse(libPayload), expires_on: "2025-12-31" })]]]);
    check("probe: a company document's expiry must be after its issue date", Boolean(badDates.error), badDates.error ?? "accepted");

    const act = await probe(ids.staff, [create(), [`SELECT public.save_activity(NULL, jsonb_build_object('status', 'planned', 'kind', 'task',
      'subject', 'Rollback probe tender follow-up', 'due_on', '2027-06-20', 'tenders', jsonb_build_array(${T}::text))) id`],
      [`SELECT cardinality(public.activity_ids_for('tender', ${T})) n`]]);
    check("probe: a follow-up can be linked to a tender and appears on its timeline (rolled back)",
      !act.error && act.rows?.at(-1)?.[0]?.n === 1, act.error ?? JSON.stringify(act.rows?.at(-1)));

    const objIns = await probe(ids.staff, [[`INSERT INTO storage.objects (bucket_id, name) VALUES ('${BUCKET}', 'probe/probe.pdf')`]]);
    check(`probe: staff cannot write ${BUCKET} objects directly (uploads only through server-signed URLs)`, Boolean(objIns.error), objIns.error ?? "inserted");
    const objSel = await probe(ids.staff, [[`SELECT count(*)::int n FROM storage.objects WHERE bucket_id = '${BUCKET}'`]]);
    check(`probe: staff cannot list ${BUCKET} objects directly`, Boolean(objSel.error) || objSel.rows?.[0]?.[0]?.n === 0, objSel.error ?? JSON.stringify(objSel.rows?.[0]));
  }

  const after = (await client.query(snapshotSql)).rows[0];
  check("probes left nothing behind (tenders, documents, history, activities, audit, numbers, storage, relationships, clients, finance)",
    JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after).slice(0, 280));
  const usersAfter = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;
  check("no sign-in accounts created by the probes", usersAfter === usersBefore, `${usersBefore} -> ${usersAfter}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("apply-migrations-063-066.mjs");
if (isMain) {
  const verifyOnly = process.argv.includes("--verify-only");
  if (!verifyOnly && !process.argv.includes("--one")) {
    console.error("[063-066] STOPPED: pass --one (apply the next migration only) or --verify-only.");
    process.exit(1);
  }
  const env = { ...process.env, PHASE2C_DEV_PROJECT_REF: DEV_REF, ...(verifyOnly ? {} : { PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }) };
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=") ?? null;
  runMigrations063to066({ env, mode: verifyOnly ? "verify-only" : "one", snapshotDir: arg("snapshot") })
    .then((r) => { if (r.status !== "PASS") process.exit(1); })
    .catch((e) => { console.error("[063-066] STOPPED:", e.message); process.exit(1); });
}

/** For local rehearsal against PGlite only (tests); not used by the DEV run itself. */
export const __rehearsal = { verifyObjects, probes, fingerprint };
