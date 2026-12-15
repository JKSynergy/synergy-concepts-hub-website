// Migrations 060–062 runner (Client Acquisition Phase 4: activities and follow-ups).
// Target: DEV project ref outuocpsotiozkpyksex ONLY (same guard as every Phase 2C script).
// Settings come from the environment (node --env-file=.env.phase2c …); the ref is pinned here.
//
//   node --env-file=.env.phase2c scripts/apply-migrations-060-062.mjs --snapshot=<dir> --one   apply the NEXT pending migration only
//   node --env-file=.env.phase2c scripts/apply-migrations-060-062.mjs --verify-only            checks only, nothing written
//
// There is deliberately no "apply all" mode: the approval requires one migration at a time.
// There is no migration 063 (the email digest is deferred and not authorised).
//
// Safeguards
//  1. DEV guard: allow-listed ref, DB URL must match the ref, explicit write confirmation.
//  2. Recovery point: --snapshot must name a phase2c-dev-snapshot directory for this project,
//     taken within the last 6 hours, whose files still match their sha256, and whose row
//     counts equal the live database (so nothing changed since it was taken).
//  3. Preflight: 057–059 present (Phase 3 complete); dependencies present; 060–062 applied
//     only as a prefix (060, then 061, then 062), never out of order or partially.
//  4. Each migration runs in its own transaction. Inside it, before COMMIT: the migration's
//     objects are verified, and every existing table's columns, row count and content hash
//     are compared with the values taken before. Any difference rolls the migration back.
//  5. After 062: permission and behaviour probes as the DEV test accounts, inside
//     transactions that are ROLLED BACK (no activities, links, history, notices, audit rows
//     or document numbers are left, and no lead or opportunity changes).
//  6. A detailed report is written to phase2c-reports/migration-060-062-report[.<mode>].json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { assertDevTarget, assertDbUrlMatchesRef, makeRedactor, writesConfirmed, GuardError } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";
import { diffFingerprints, verifySnapshot } from "./apply-migrations-057-059.mjs";

export const DEV_REF = "outuocpsotiozkpyksex";

const MIGRATIONS = [
  { n: "060", file: "060_activities.sql", marker: `SELECT to_regclass('public.activity_history') IS NOT NULL AS ok` },
  { n: "061", file: "061_activity_notices.sql", marker: `SELECT to_regclass('public.activity_notices') IS NOT NULL AS ok` },
  { n: "062", file: "062_activity_functions.sql", marker: `SELECT to_regprocedure('public.complete_activity(uuid,jsonb)') IS NOT NULL AS ok` },
];
const NEW_TABLES = ["activities", "activity_links", "activity_history", "activity_notices", "staff_notification_preferences"];
const PUBLIC_FNS = ["save_activity", "set_activity_links", "assign_activity", "reschedule_activity", "complete_activity", "cancel_activity",
  "reopen_activity", "archive_activity", "mark_activity_notices_read", "save_notification_preferences", "activity_ids_for", "activity_summaries"];
const INTERNAL_FNS = ["kampala_date", "activity_due_at", "activity_lock", "activity_set_note", "activity_date", "activity_time_of_day",
  "activity_moment", "activity_uuid_array", "activity_check_due", "activity_check_occurred", "activity_is_owner_or_admin",
  "activity_assert_can_edit", "activity_assert_owner_or_admin", "activity_assert_planned", "activity_notify", "activity_apply_next_action",
  "activity_create"];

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

export async function runMigrations060to062({ env = process.env, mode = "one", snapshotDir = null } = {}) {
  const target = assertDevTarget(env);
  if (target.ref !== DEV_REF) throw new GuardError(`Refusing: this runner only targets ${DEV_REF}.`);
  if (!target.dbUrl) throw new GuardError("PHASE2C_DB_URL is required.");
  assertDbUrlMatchesRef(target.dbUrl, target.ref);
  if (mode !== "one" && mode !== "verify-only") throw new GuardError("Only --one (one migration at a time) or --verify-only are allowed.");
  const verifyOnly = mode === "verify-only";
  if (!verifyOnly && !writesConfirmed(env, target.ref)) throw new GuardError(`PHASE2C_CONFIRM_DEV_WRITES=${target.ref} is required.`);

  const redact = makeRedactor(() => [target.anonKey, target.serviceKey, target.dbUrl].filter(Boolean));
  const log = (s) => console.log(`[060-062] ${s}`);
  log(`Target verified as DEV (${target.ref}). Mode: ${mode}.`);
  const results = [];
  const check = (name, cond, extra = "") => {
    console.log(`  ${cond ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
    results.push({ name, passed: !!cond, ...(extra ? { detail: String(extra).slice(0, 300) } : {}) });
    return !!cond;
  };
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
        to_regprocedure('public.save_sales_lead(uuid,jsonb,boolean)') IS NOT NULL AS save_lead,
        to_regclass('public.organization_contacts') IS NOT NULL AS contacts,
        to_regclass('public.document_counters') IS NOT NULL AS counters,
        to_regprocedure('public.next_document_number(text,text)') IS NOT NULL AS numbering,
        to_regprocedure('public.write_audit_log(text,text,uuid,jsonb,jsonb,jsonb)') IS NOT NULL AS audit,
        to_regprocedure('public.check_no_secrets_in_text(text)') IS NOT NULL AS secrets,
        to_regprocedure('public.set_updated_at()') IS NOT NULL AS updated_at,
        to_regprocedure('public.is_staff()') IS NOT NULL AS is_staff,
        to_regprocedure('public.is_admin()') IS NOT NULL AS is_admin,
        to_regprocedure('public.org_assert_staff()') IS NOT NULL AS assert_staff,
        to_regprocedure('public.org_assert_admin()') IS NOT NULL AS assert_admin,
        to_regprocedure('public.org_text(jsonb,text)') IS NOT NULL AS org_text,
        EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = 'Africa/Kampala') AS kampala,
        (SELECT count(*)::int FROM public.business_units) AS units`);
    log(`Dependencies: ${JSON.stringify(deps)}`);
    const missing = Object.entries(deps).filter(([k, v]) => (k === "units" ? v !== 4 : !v)).map(([k]) => k);
    if (missing.length) throw new Error(`Missing dependencies (Phase 3 must be complete): ${missing.join(", ")}. Stopping.`);
    const m063 = await one(`SELECT to_regclass('public.activity_digest_deliveries') IS NOT NULL OR to_regclass('public.activity_digests') IS NOT NULL AS digest`);
    check("no email digest objects exist (063 not authorised)", !m063.digest);

    const state = [];
    for (const m of MIGRATIONS) state.push((await one(m.marker)).ok === true);
    log(`Applied state: ${MIGRATIONS.map((m, i) => `${m.n}=${state[i] ? "yes" : "no"}`).join(" ")}`);
    const prefix = state.indexOf(false) === -1 ? state.length : state.indexOf(false);
    if (state.slice(prefix).some(Boolean)) throw new Error("060–062 are applied out of order; stopping for review.");
    if (!state[0]) {
      const stray = (await one(`SELECT string_agg(relname, ',') AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND (relname LIKE 'activit%' OR relname = 'staff_notification_preferences')`)).t;
      if (stray) throw new Error(`Unexpected activity objects before 060: ${stray}. Stopping for review.`);
    } else {
      log(`Existing activity rows: ${JSON.stringify(await one(`SELECT (SELECT count(*)::int FROM public.activities) a, (SELECT count(*)::int FROM public.activity_history) h`))}`);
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
      log(`Applying ${m.file} (sha256 ${sha256.slice(0, 12)}…)`);
      await client.query("BEGIN");
      try {
        await client.query(body);
        if ((await one(m.marker)).ok !== true) throw new Error("marker check failed after apply");
        const objects = await verifyObjects(client, m.n);
        const failedObjects = objects.filter((o) => !o.passed);
        if (failedObjects.length) throw new Error(`object checks failed: ${failedObjects.map((o) => `${o.name} (${o.detail ?? ""})`).join("; ")}`);
        const after = await fingerprint(client);
        const diffs = diffFingerprints(before, after);
        if (diffs.length) throw new Error(`existing data or structure changed: ${diffs.join("; ")}`);
        await client.query("COMMIT");
        for (const o of objects) check(`${m.n}: ${o.name}`, o.passed, o.detail);
        check(`${m.n}: every existing table unchanged (columns, rows, content)`, true, `${Object.keys(after).length} tables`);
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

    if (nowState[2]) await probes(client, check);
    else log("Probes skipped: 062 not applied yet.");

    const failed = results.filter((r) => !r.passed);
    const report = {
      projectRef: target.ref, timestamp: new Date().toISOString(), mode, snapshot: snapshotDir,
      stateBefore: Object.fromEntries(MIGRATIONS.map((m, i) => [m.n, state[i]])),
      stateAfter: Object.fromEntries(MIGRATIONS.map((m, i) => [m.n, nowState[i]])),
      applied, status: failed.length ? "FAIL" : "PASS", checks: results,
    };
    mkdirSync("phase2c-reports", { recursive: true });
    const name = `migration-060-062-report${verifyOnly ? ".verify" : applied.length ? `.${applied.map((a) => a.file.slice(0, 3)).join("-")}` : ""}.json`;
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
  const tableCheck = async (t, policyRe) => {
    const r = await one(`SELECT c.relrowsecurity AS rls,
        has_table_privilege('authenticated', c.oid, 'SELECT') AS a_sel,
        has_table_privilege('authenticated', c.oid, 'INSERT') OR has_table_privilege('authenticated', c.oid, 'UPDATE')
          OR has_table_privilege('authenticated', c.oid, 'DELETE') OR has_table_privilege('authenticated', c.oid, 'TRUNCATE') AS a_write,
        has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('anon', c.oid, 'INSERT') AS anon_any,
        (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = $2) AS policies,
        (SELECT string_agg(p.cmd || ':' || p.qual, ',') FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = $2) AS pol
      FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${t}`, t]);
    add(`${t}: RLS on, one read policy, authenticated read-only, anon none`,
      r.rls && r.a_sel && !r.a_write && !r.anon_any && r.policies === 1 && policyRe.test(r.pol ?? ""), JSON.stringify(r));
  };
  const triggers = async (tables) => (await client.query(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal
    AND tgrelid IN (${tables.map((t) => `'public.${t}'::regclass`).join(",")}) ORDER BY 1`)).rows.map((r) => r.tgname);
  if (n === "060") {
    for (const t of ["activities", "activity_links", "activity_history"]) await tableCheck(t, /^SELECT:(public\.)?is_staff\(\)$/);
    const trg = await triggers(["activities", "activity_links", "activity_history"]);
    const want = ["activities_guard", "activities_history", "activities_no_delete", "activities_no_truncate", "activities_has_subject",
      "activity_history_append_only", "activity_history_no_truncate", "activity_links_guard", "activity_links_history",
      "activity_links_no_delete", "activity_links_no_truncate", "activity_links_has_subject", "set_activities_updated_at"];
    add("guard, history, no-delete, append-only and organisation-or-lead triggers present", want.every((w) => trg.includes(w)),
      want.filter((w) => !trg.includes(w)).join(",") || `${trg.length} triggers`);
    const cons = await one(`SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'public.activities'::regclass AND conname IN
      ('activities_direction_kind','activities_note_not_planned','activities_planned_rules','activities_completed_rules',
       'activities_outcome_required','activities_cancelled_rules','activities_time_needs_date','activities_ends_after_start',
       'activities_archive_reason','activities_not_own_follow_up')`);
    add("lifecycle, outcome, direction and archive constraints present (10)", cons.n === 10, String(cons.n));
    const k = await one(`SELECT public.kampala_date('2026-12-15 21:00:00+00') = '2026-12-16'::date AS midnight,
      public.activity_due_at('2026-12-20', NULL) = '2026-12-20 20:59:59+00'::timestamptz AS eod`);
    add("Kampala date and due moment helpers correct at the midnight boundary", k.midnight && k.eod, JSON.stringify(k));
  }
  if (n === "061") {
    await tableCheck("activity_notices", /is_staff\(\).*recipient_id = auth\.uid\(\)/);
    await tableCheck("staff_notification_preferences", /is_staff\(\).*user_id = auth\.uid\(\).*is_admin\(\)/);
    const trg = await triggers(["activity_notices", "staff_notification_preferences"]);
    add("notice guard (read once, no delete) and preference no-delete triggers present",
      ["activity_notices_guard", "activity_notices_no_truncate", "staff_notification_preferences_no_delete"].every((w) => trg.includes(w)), trg.join(","));
    const c = await one(`SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_notices_not_self') AS not_self,
      EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'activity_notices' AND indexdef ILIKE '%UNIQUE%dedupe_key%') AS dedupe`);
    add("notices: never to the actor, de-duplicated by key", c.not_self && c.dedupe, JSON.stringify(c));
  }
  if (n === "062") {
    const fns = (await client.query(`SELECT p.proname, p.prosecdef, p.proconfig,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ANY($1)`, [[...PUBLIC_FNS, ...INTERNAL_FNS]])).rows;
    const by = Object.fromEntries(fns.map((f) => [f.proname, f]));
    add(`${PUBLIC_FNS.length} callable activity functions present`, PUBLIC_FNS.every((p) => by[p]), PUBLIC_FNS.filter((p) => !by[p]).join(",") || "ok");
    add("callable functions are SECURITY DEFINER with search_path=public",
      PUBLIC_FNS.every((p) => by[p]?.prosecdef && (by[p].proconfig ?? []).includes("search_path=public")));
    add("EXECUTE: authenticated yes, anon no", PUBLIC_FNS.every((p) => by[p]?.auth && !by[p]?.anon));
    add("internal helpers not callable by users", INTERNAL_FNS.every((p) => by[p] && !by[p].auth && !by[p].anon),
      INTERNAL_FNS.filter((p) => !by[p] || by[p].auth || by[p].anon).join(",") || "ok");
  }
  return out;
}

async function probes(client, check) {
  const prof = (await client.query(`SELECT id, role FROM public.profiles WHERE email IN
    ('phase2c.admin@example.test','phase2c.staff@example.test','phase2c.finance@example.test','phase2c.clienta@example.test')`)).rows;
  const ids = Object.fromEntries(prof.map((r) => [r.role, r.id]));
  if (!ids.admin || !ids.staff || !ids.finance || !ids.client) throw new Error(`Missing DEV test profiles: ${Object.keys(ids)}`);
  const opp = (await client.query(`SELECT o.id, o.organization_id, o.sales_lead_id FROM public.opportunities o
    JOIN public.organizations g ON g.id = o.organization_id
    WHERE o.outcome = 'open' AND g.archived_at IS NULL AND g.merged_into_id IS NULL ORDER BY o.created_at LIMIT 1`)).rows[0];
  const snapshotSql = `SELECT (SELECT count(*)::int FROM public.activities) act, (SELECT count(*)::int FROM public.activity_links) lnk,
    (SELECT count(*)::int FROM public.activity_history) his, (SELECT count(*)::int FROM public.activity_notices) ntc,
    (SELECT count(*)::int FROM public.staff_notification_preferences) prf,
    (SELECT count(*)::int FROM public.audit_logs WHERE action LIKE 'activity.%') aud,
    (SELECT coalesce(max(last_number), 0) FROM public.document_counters WHERE kind = 'activity') num,
    (SELECT count(*)::int FROM public.invoices) inv, (SELECT count(*)::int FROM public.payments) pay,
    (SELECT count(*)::int FROM public.projects) prj, (SELECT count(*)::int FROM public.service_agreements) agr,
    (SELECT count(*)::int FROM public.bookings) bkg, (SELECT count(*)::int FROM public.profiles) prof,
    (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public.opportunities x) opps,
    (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public.opportunity_history x) opph,
    (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public.sales_leads x) leads,
    (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public.organizations x) orgs`;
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
    const r = await probe(id, [[`SELECT (SELECT count(*)::int FROM public.activities) + (SELECT count(*)::int FROM public.activity_links)
      + (SELECT count(*)::int FROM public.activity_history) + (SELECT count(*)::int FROM public.activity_notices)
      + (SELECT count(*)::int FROM public.staff_notification_preferences) AS n`]]);
    check(`probe: ${who} reads no activity data (RLS)`, r.rows?.[0]?.[0]?.n === 0, JSON.stringify(r));
    for (const c of [
      [`SELECT public.save_activity(NULL, '{"status":"completed","kind":"note","subject":"Probe note"}'::jsonb)`],
      [`SELECT public.complete_activity($1, '{}'::jsonb)`, [Z]],
      [`SELECT public.archive_activity($1, 'Probe reason')`, [Z]],
      [`SELECT public.activity_ids_for('organization', $1)`, [Z]],
      [`SELECT public.mark_activity_notices_read(NULL)`],
      [`SELECT public.save_notification_preferences(NULL, '{}'::jsonb)`],
    ]) {
      const w = await probe(id, [c]);
      check(`probe: ${who} refused ${c[0].match(/public\.(\w+)/)[1]} (42501)`, refused(w), `${w.code ?? ""} ${w.error ?? "no error"}`);
    }
    const ins = await probe(id, [[`INSERT INTO public.activities (reference, kind, status, subject, owner_id) VALUES ('ACT-2026-9999', 'note', 'completed', 'x y z', $1)`, [id]]]);
    check(`probe: ${who} cannot write the activities table directly`, refused(ins), `${ins.code ?? ""} ${ins.error ?? "no error"}`);
  }

  if (!opp) {
    check("probe: an open DEV opportunity is available for the activity probes", false, "none found");
  } else {
    const plan = (extra = {}) => [`SELECT public.save_activity(NULL, $1::jsonb) AS id`, [JSON.stringify({
      status: "planned", kind: "call", subject: "Rollback probe follow-up", due_on: "2027-06-01", opportunities: [opp.id], ...extra })]];
    const probeId = `(SELECT id FROM public.activities WHERE subject = 'Rollback probe follow-up' ORDER BY created_at LIMIT 1)`;
    const oppState = [`SELECT stage, value_status, outcome, estimated_value, confirmed_value, next_action, next_action_on::text d FROM public.opportunities WHERE id = $1`, [opp.id]];

    const life = await probe(ids.staff, [
      oppState,
      plan(),
      [`SELECT organization_id, owner_id, status FROM public.activities WHERE id = ${probeId}`],
      [`SELECT public.reschedule_activity(${probeId}, '2027-06-03', '10:30', 'Probe reschedule')`],
      [`SELECT public.complete_activity(${probeId}, '{"outcome":"Probe outcome","next":{"subject":"Rollback probe next","due_on":"2027-06-10"}}'::jsonb) AS next`],
      oppState,
      [`SELECT array_agg(event ORDER BY created_at) ev FROM public.activity_history WHERE activity_id = ${probeId}`],
      [`SELECT cardinality(public.activity_ids_for('opportunity', $1)) - cardinality(ARRAY(SELECT DISTINCT unnest(public.activity_ids_for('opportunity', $1)))) AS dupes`, [opp.id]],
    ]);
    const r = life.rows;
    check("probe: staff plan, reschedule and complete with a next follow-up (rolled back)",
      !life.error && r?.[2]?.[0]?.organization_id === opp.organization_id && r?.[4]?.[0]?.next &&
      JSON.stringify(r?.[6]?.[0]?.ev) === JSON.stringify(["created", "link_added", "rescheduled", "completed"]),
      life.error ?? JSON.stringify(r?.[6]?.[0]?.ev));
    check("probe: completing never changes the opportunity's stage, value, outcome or next action",
      !life.error && JSON.stringify(r?.[0]) === JSON.stringify(r?.[5]), life.error ?? "");
    check("probe: timelines list each activity once", !life.error && r?.[7]?.[0]?.dupes === 0, JSON.stringify(r?.[7]));

    const take = await probe(ids.admin, [plan({ owner_id: ids.admin }), ["AS", ids.staff], [`SELECT public.assign_activity(${probeId}, $1, NULL)`, [ids.staff]]]);
    check("probe: staff cannot take another person's follow-up (42501)", refused(take), `${take.code ?? ""} ${take.error ?? "no error"}`);
    const done = await probe(ids.admin, [plan({ owner_id: ids.admin }), ["AS", ids.staff], [`SELECT public.complete_activity(${probeId}, '{"outcome":"x y"}'::jsonb)`]]);
    check("probe: staff cannot complete another person's follow-up (42501)", refused(done), `${done.code ?? ""} ${done.error ?? "no error"}`);
    const arch = await probe(ids.staff, [plan(), [`SELECT public.archive_activity(${probeId}, 'Probe: staff should be refused')`]]);
    check("probe: staff cannot archive (42501)", refused(arch), `${arch.code ?? ""} ${arch.error ?? "no error"}`);
    const admin = await probe(ids.staff, [plan(), ["AS", ids.admin], [`SELECT public.archive_activity(${probeId}, 'Probe: admin archive')`],
      [`SELECT archived_at IS NOT NULL a FROM public.activities WHERE id = ${probeId}`]]);
    check("probe: admin archives with a reason (rolled back)", !admin.error && admin.rows?.[3]?.[0]?.a === true, admin.error ?? "");
    const notice = await probe(ids.admin, [plan({ owner_id: ids.staff }), ["AS", ids.staff],
      [`SELECT count(*)::int n FROM public.activity_notices WHERE event = 'assigned' AND activity_id = ${probeId}`],
      ["AS", ids.admin], [`SELECT count(*)::int n FROM public.activity_notices WHERE activity_id = ${probeId}`]]);
    check("probe: assigning someone else creates one notice only they can read",
      !notice.error && notice.rows?.[2]?.[0]?.n === 1 && notice.rows?.[4]?.[0]?.n === 0, notice.error ?? JSON.stringify([notice.rows?.[2], notice.rows?.[4]]));
    const reopen = await probe(ids.staff, [plan(), [`SELECT public.cancel_activity(${probeId}, 'Probe cancel')`],
      [`SELECT public.reopen_activity(${probeId}, '2027-06-05', NULL, 'Probe: reopening with a reason')`],
      [`SELECT status FROM public.activities WHERE id = ${probeId}`]]);
    check("probe: cancel then reopen with a reason returns to planned (rolled back)", !reopen.error && reopen.rows?.[3]?.[0]?.status === "planned", reopen.error ?? "");
    const next = await probe(ids.staff, [plan({ subject: "Rollback probe follow-up", next_action_for: { opportunity_id: opp.id } }), oppState]);
    check("probe: next action changes only when explicitly asked (rolled back)",
      !next.error && next.rows?.[1]?.[0]?.next_action === "Rollback probe follow-up" && next.rows?.[1]?.[0]?.stage !== undefined, next.error ?? "");
    const del = await probe(ids.staff, [plan(), ["RESET ROLE"], [`DELETE FROM public.activities WHERE id = ${probeId}`]]);
    check("probe: activities cannot be deleted, even by the database owner", Boolean(del.error), del.error ?? "deleted");
    const past = await probe(ids.staff, [plan({ due_on: "2020-01-01" })]);
    check("probe: a follow-up cannot be due in the past (Kampala)", /past/.test(past.error ?? ""), past.error ?? "accepted");
    const kampala = (await client.query(`SELECT public.kampala_date(now())::text d`)).rows[0].d;
    const local = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Kampala" });
    check("probe: DEV's Kampala date matches the application's", kampala === local, `${kampala} / ${local}`);
  }

  const after = (await client.query(snapshotSql)).rows[0];
  check("probes left nothing behind (activities, links, history, notices, audit, numbers, opportunities, leads, organisations, finance)",
    JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));
  const usersAfter = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;
  check("no sign-in accounts created by the probes", usersAfter === usersBefore, `${usersBefore} -> ${usersAfter}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("apply-migrations-060-062.mjs");
if (isMain) {
  const verifyOnly = process.argv.includes("--verify-only");
  if (!verifyOnly && !process.argv.includes("--one")) {
    console.error("[060-062] STOPPED: pass --one (apply the next migration only) or --verify-only.");
    process.exit(1);
  }
  const env = { ...process.env, PHASE2C_DEV_PROJECT_REF: DEV_REF, ...(verifyOnly ? {} : { PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }) };
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=") ?? null;
  runMigrations060to062({ env, mode: verifyOnly ? "verify-only" : "one", snapshotDir: arg("snapshot") })
    .then((r) => { if (r.status !== "PASS") process.exit(1); })
    .catch((e) => { console.error("[060-062] STOPPED:", e.message); process.exit(1); });
}

/** For local rehearsal against PGlite only (tests); not used by the DEV run itself. */
export const __rehearsal = { verifyObjects, probes };
