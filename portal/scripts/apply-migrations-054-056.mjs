// Migrations 054–056 runner (Client Acquisition Phase 2: lead qualification).
// Target: DEV project ref outuocpsotiozkpyksex ONLY (same guard as every Phase 2C script).
//
//   node scripts/apply-migrations-054-056.mjs --snapshot=<dir> --one   apply the NEXT pending migration only
//   node scripts/apply-migrations-054-056.mjs --snapshot=<dir>         apply all pending, one transaction each
//   node scripts/apply-migrations-054-056.mjs --verify-only            checks only, nothing written
//
// Safeguards
//  1. DEV guard: allow-listed ref, DB URL must match the ref, explicit write confirmation.
//  2. Recovery point: --snapshot must name a phase2c-dev-snapshot directory for this project,
//     taken within the last 6 hours, whose files still match their sha256, and whose row
//     counts equal the live database (so nothing changed since it was taken).
//  3. Preflight: 053 present; dependencies present; 054–056 applied only as a prefix (054,
//     then 055, then 056), never out of order or partially.
//  4. Each migration runs in its own transaction. Inside it, before COMMIT: the migration's
//     objects are verified, and every existing table's columns, row count and content hash
//     are compared with the values taken before. Any difference rolls the migration back.
//  5. After the last migration: permission probes as the DEV test accounts, inside
//     transactions that are ROLLED BACK (no test leads, audit rows or counters are left).
//  6. A detailed report is written to phase2c-reports/migration-054-056-report[.<mode>].json.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { assertDevTarget, assertDbUrlMatchesRef, makeRedactor, writesConfirmed, GuardError } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";

const MIGRATIONS = [
  { n: "054", file: "054_sales_leads.sql", marker: `SELECT to_regclass('public.sales_leads') IS NOT NULL AS ok` },
  { n: "055", file: "055_sales_lead_functions.sql", marker: `SELECT to_regprocedure('public.save_sales_lead(uuid,jsonb,boolean)') IS NOT NULL AS ok` },
  {
    n: "056", file: "056_enquiry_safeguards.sql",
    marker: `SELECT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'leads' AND policyname = 'leads_delete_staff') AS ok`,
  },
];
const NEW_TABLES = ["sales_leads", "sales_lead_businesses", "sales_lead_history"];
const SNAPSHOT_MAX_AGE_H = 6;

/** Columns, row count and content hash of every existing public table (new tables excluded). */
async function fingerprint(client) {
  const tables = (await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> ALL($1) ORDER BY 1`, [NEW_TABLES])).rows.map((r) => r.relname);
  const out = {};
  for (const t of tables) {
    const r = (await client.query(`SELECT
        (SELECT string_agg(a.attname::text || ':' || format_type(a.atttypid, a.atttypmod), ',' ORDER BY a.attnum)
           FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped) AS cols,
        (SELECT count(*)::int FROM public."${t}") AS n,
        (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public."${t}" x) AS h`, [`public.${t}`])).rows[0];
    out[t] = r;
  }
  return out;
}

function diffFingerprints(a, b) {
  const diffs = [];
  for (const t of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!a[t] || !b[t]) diffs.push(`${t}: table ${a[t] ? "removed" : "added"}`);
    else {
      if (a[t].cols !== b[t].cols) diffs.push(`${t}: columns changed`);
      if (a[t].n !== b[t].n) diffs.push(`${t}: rows ${a[t].n} -> ${b[t].n}`);
      else if (a[t].h !== b[t].h) diffs.push(`${t}: content changed`);
    }
  }
  return diffs;
}

function verifySnapshot(dir, ref) {
  if (!dir) throw new GuardError("--snapshot=<phase2c-reports/dev-snapshot-…> is required before applying (recovery point).");
  const mpath = join(dir, "manifest.json");
  if (!existsSync(mpath)) throw new GuardError(`No manifest.json in ${dir}.`);
  const m = JSON.parse(readFileSync(mpath, "utf8"));
  if (m.projectRef !== ref) throw new GuardError(`Snapshot is for ${m.projectRef}, not ${ref}.`);
  const ageH = (Date.now() - Date.parse(m.takenAt)) / 3_600_000;
  if (!(ageH >= 0 && ageH <= SNAPSHOT_MAX_AGE_H)) throw new GuardError(`Snapshot is ${ageH.toFixed(1)} h old; take a fresh one (max ${SNAPSHOT_MAX_AGE_H} h).`);
  for (const f of m.files) {
    const p = join(dir, f.file);
    if (!existsSync(p)) throw new GuardError(`Snapshot file missing: ${f.file}`);
    const sha = createHash("sha256").update(readFileSync(p, "utf8")).digest("hex");
    if (sha !== f.sha256) throw new GuardError(`Snapshot file changed since it was taken: ${f.file}`);
  }
  return m;
}

export async function runMigrations054to056({ env = process.env, mode = "apply", snapshotDir = null } = {}) {
  const target = assertDevTarget(env);
  if (!target.dbUrl) throw new GuardError("PHASE2C_DB_URL is required.");
  assertDbUrlMatchesRef(target.dbUrl, target.ref);
  const verifyOnly = mode === "verify-only";
  if (!verifyOnly && !writesConfirmed(env, target.ref)) throw new GuardError(`PHASE2C_CONFIRM_DEV_WRITES=${target.ref} is required.`);

  const redact = makeRedactor(() => [target.anonKey, target.serviceKey, target.dbUrl].filter(Boolean));
  const log = (s) => console.log(`[054-056] ${s}`);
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
        to_regprocedure('public.merge_organizations(uuid,uuid,text)') IS NOT NULL AS has053,
        to_regclass('public.leads') IS NOT NULL AS leads,
        to_regclass('public.organization_contacts') IS NOT NULL AS contacts,
        to_regclass('public.document_counters') IS NOT NULL AS counters,
        to_regprocedure('public.next_document_number(text,text)') IS NOT NULL AS numbering,
        to_regprocedure('public.write_audit_log(text,text,uuid,jsonb,jsonb,jsonb)') IS NOT NULL AS audit,
        to_regprocedure('public.check_no_secrets_in_text(text)') IS NOT NULL AS secrets,
        to_regprocedure('public.set_updated_at()') IS NOT NULL AS updated_at,
        to_regprocedure('public.is_staff()') IS NOT NULL AS is_staff,
        to_regprocedure('public.is_admin()') IS NOT NULL AS is_admin,
        to_regprocedure('public.org_assert_staff()') IS NOT NULL AS assert_staff,
        (SELECT count(*)::int FROM public.business_units) AS units`);
    log(`Dependencies: ${JSON.stringify(deps)}`);
    const missing = Object.entries(deps).filter(([k, v]) => (k === "units" ? v !== 4 : !v)).map(([k]) => k);
    if (missing.length) throw new Error(`Missing dependencies: ${missing.join(", ")}. Stopping.`);

    const state = [];
    for (const m of MIGRATIONS) state.push((await one(m.marker)).ok === true);
    log(`Applied state: ${MIGRATIONS.map((m, i) => `${m.n}=${state[i] ? "yes" : "no"}`).join(" ")}`);
    const prefix = state.indexOf(false) === -1 ? state.length : state.indexOf(false);
    if (state.slice(prefix).some(Boolean)) throw new Error("054–056 are applied out of order; stopping for review.");
    if (state[0]) {
      const fresh = await one(`SELECT (SELECT count(*)::int FROM public.sales_leads) l, (SELECT count(*)::int FROM public.sales_lead_history) h`);
      log(`Existing sales lead rows: ${JSON.stringify(fresh)}`);
    }

    // Snapshot rows must equal the live database for every table it contains.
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
      if (!check("live row counts equal the recovery snapshot", diffs.length === 0, diffs.join("; ") || "all equal")) {
        throw new Error("DEV data changed since the snapshot; take a fresh snapshot. Stopping.");
      }
    }

    // ── Apply ────────────────────────────────────────────────────────────────
    const pending = MIGRATIONS.filter((_, i) => !state[i]);
    const toApply = verifyOnly ? [] : mode === "one" ? pending.slice(0, 1) : pending;
    if (!verifyOnly && toApply.length === 0) log("Nothing pending.");
    for (const m of toApply) {
      const raw = readFileSync(resolve("supabase/migrations", m.file), "utf8");
      const sha256 = createHash("sha256").update(raw).digest("hex");
      const body = raw.replace(/\bCOMMIT;\s*$/i, "").replace(/^\s*BEGIN;/m, "");
      if (!/^\s*BEGIN;/m.test(raw) || !/COMMIT;\s*$/i.test(raw)) throw new Error(`${m.file}: expected one BEGIN … COMMIT block.`);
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
        applied.push({ file: m.file, sha256, committedAt: new Date().toISOString() });
        log(`Committed ${m.file}.`);
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        check(`${m.n}: applied and verified`, false, e.message);
        throw new Error(`${m.file} rolled back: ${e.message}`);
      }
    }

    // ── Verify everything applied so far ─────────────────────────────────────────
    const nowState = [];
    for (const m of MIGRATIONS) nowState.push((await one(m.marker)).ok === true);
    if (verifyOnly || toApply.length === 0) {
      for (const [i, m] of MIGRATIONS.entries()) if (nowState[i]) for (const o of await verifyObjects(client, m.n)) check(`${m.n}: ${o.name}`, o.passed, o.detail);
    }

    // ── Permission probes (rolled back) once 055 is in place ─────────────────────
    if (nowState[1]) await probes(client, check, nowState[2]);
    else log("Probes skipped: 055 not applied yet.");

    const failed = results.filter((r) => !r.passed);
    const report = {
      projectRef: target.ref, timestamp: new Date().toISOString(), mode, snapshot: snapshotDir,
      stateBefore: Object.fromEntries(MIGRATIONS.map((m, i) => [m.n, state[i]])),
      stateAfter: Object.fromEntries(MIGRATIONS.map((m, i) => [m.n, nowState[i]])),
      applied, status: failed.length ? "FAIL" : "PASS", checks: results,
    };
    mkdirSync("phase2c-reports", { recursive: true });
    const name = `migration-054-056-report${verifyOnly ? ".verify" : applied.length ? `.${applied.map((a) => a.file.slice(0, 3)).join("-")}` : ""}.json`;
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
  if (n === "054") {
    for (const t of NEW_TABLES) {
      const r = await one(`SELECT c.relrowsecurity AS rls,
          has_table_privilege('authenticated', c.oid, 'SELECT') AS a_sel,
          has_table_privilege('authenticated', c.oid, 'INSERT') OR has_table_privilege('authenticated', c.oid, 'UPDATE')
            OR has_table_privilege('authenticated', c.oid, 'DELETE') OR has_table_privilege('authenticated', c.oid, 'TRUNCATE') AS a_write,
          has_table_privilege('anon', c.oid, 'SELECT') AS anon_sel,
          (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = $2) AS policies,
          (SELECT string_agg(p.cmd || ':' || p.qual, ',') FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = $2) AS pol
        FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${t}`, t]);
      add(`${t}: RLS on, one staff-only read policy, authenticated read-only, anon none`,
        r.rls && r.a_sel && !r.a_write && !r.anon_sel && r.policies === 1 && /is_staff\(\)/.test(r.pol ?? ""), JSON.stringify(r));
    }
    const trg = await client.query(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN
      ('public.sales_leads'::regclass, 'public.sales_lead_businesses'::regclass, 'public.sales_lead_history'::regclass) ORDER BY 1`);
    const names = trg.rows.map((r) => r.tgname);
    const want = ["sales_lead_businesses_check", "sales_lead_history_append_only", "sales_lead_history_no_truncate",
      "sales_leads_businesses_check", "sales_leads_guard_links", "sales_leads_history", "set_sales_leads_updated_at"];
    add("integrity, history and append-only triggers present", want.every((w) => names.includes(w)), names.join(","));
    const cons = await one(`SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'public.sales_leads'::regclass
      AND conname IN ('sales_leads_qualified_gate','sales_leads_reason_matches_status','sales_leads_awaiting_info_has_next_action',
        'sales_leads_budget_amounts','sales_leads_override_has_reason','sales_leads_contact_needs_org','sales_leads_enquiry_is_website')`);
    add("qualification gate and status constraints present", cons.n === 7, String(cons.n));
    const uq = await one(`SELECT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
      WHERE i.indrelid = 'public.sales_leads'::regclass AND i.indisunique AND a.attname = 'enquiry_id') AS ok`);
    add("one sales lead per enquiry (unique enquiry_id)", uq.ok);
    const band = await one(`SELECT public.sales_lead_fit_band('strong','strong','strong','strong','unknown','unknown') a,
      public.sales_lead_fit_band('weak','strong','strong','strong','strong','strong') b,
      public.sales_lead_fit_band('unknown','unknown','unknown','unknown','unknown','unknown') c,
      public.sales_lead_fit_band('partial','partial','partial','unknown','unknown','unknown') d`);
    add("fit band rules", band.a === "strong" && band.b === "weak" && band.c === "insufficient" && band.d === "possible", JSON.stringify(band));
  }
  if (n === "055") {
    const pub = ["sales_lead_qualification_gaps", "find_open_sales_leads", "start_sales_lead_from_enquiry", "save_sales_lead",
      "link_sales_lead_organization", "set_sales_lead_businesses", "set_sales_lead_status", "set_sales_lead_fit",
      "verify_sales_lead_info", "archive_sales_lead"];
    const internal = ["sales_lead_lock", "sales_lead_replace_businesses", "sales_lead_gaps_for"];
    const fns = (await client.query(`SELECT p.proname, p.prosecdef, p.proconfig,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ANY($1)`, [[...pub, ...internal]])).rows;
    const by = Object.fromEntries(fns.map((f) => [f.proname, f]));
    add("10 callable sales lead functions present", pub.every((p) => by[p]), pub.filter((p) => !by[p]).join(",") || "ok");
    add("all SECURITY DEFINER with search_path=public", fns.every((f) => f.prosecdef && (f.proconfig ?? []).includes("search_path=public")));
    add("EXECUTE: authenticated yes, anon no", pub.every((p) => by[p]?.auth && !by[p]?.anon));
    add("internal helpers not callable by users", internal.every((p) => by[p] && !by[p].auth && !by[p].anon));
  }
  if (n === "056") {
    const r = await one(`SELECT
        (SELECT string_agg(policyname, ',' ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'leads') AS policies,
        has_table_privilege('authenticated', 'public.leads', 'DELETE') AS a_del,
        has_table_privilege('authenticated', 'public.leads', 'SELECT') AS a_sel,
        has_table_privilege('authenticated', 'public.leads', 'UPDATE') AS a_upd`);
    add("leads: delete policy removed; select and update policies kept", r.policies === "leads_select_staff,leads_update_staff", r.policies);
    add("leads: authenticated keeps SELECT/UPDATE, loses DELETE", r.a_sel && r.a_upd && !r.a_del, JSON.stringify(r));
  }
  return out;
}

async function probes(client, check, has056) {
  const prof = (await client.query(`SELECT id, role FROM public.profiles WHERE email IN
    ('phase2c.admin@example.test','phase2c.staff@example.test','phase2c.finance@example.test','phase2c.clienta@example.test')`)).rows;
  const ids = Object.fromEntries(prof.map((r) => [r.role, r.id]));
  if (!ids.admin || !ids.staff || !ids.finance || !ids.client) throw new Error(`Missing DEV test profiles: ${Object.keys(ids)}`);
  const enquiry = (await client.query(`SELECT id FROM public.leads ORDER BY created_at LIMIT 1`)).rows[0]?.id ?? null;
  const usersBefore = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;
  const before = (await client.query(`SELECT (SELECT count(*)::int FROM public.sales_leads) l,
    (SELECT count(*)::int FROM public.audit_logs WHERE action LIKE 'sales_lead.%') a,
    (SELECT coalesce(max(last_number), 0) FROM public.document_counters WHERE kind = 'sales_lead') c,
    (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public.leads x) e`)).rows[0];

  // One rolled-back transaction per probe, as the given user.
  const probe = async (sub, steps) => {
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL ROLE authenticated");
      await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub, role: "authenticated" })]);
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [sub]);
      const out = [];
      for (const [sql, params] of steps) out.push((await client.query(sql, params ?? [])).rows);
      return { rows: out };
    } catch (e) {
      return { error: e.message, code: e.code };
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  };
  const refused = (r, re) => r.code === "42501" && re.test(r.error ?? "");
  const create = [`SELECT public.save_sales_lead(NULL, '{"title":"Rollback probe lead","source":"other"}'::jsonb, false) AS id`];

  const s = await probe(ids.staff, [create]);
  check("probe: staff can record a lead (rolled back)", !s.error && s.rows?.[0]?.[0]?.id, s.error ?? "");
  for (const [who, id] of [["finance", ids.finance], ["client", ids.client]]) {
    const w = await probe(id, [create]);
    check(`probe: ${who} refused to record a lead (42501)`, refused(w, /Only Synergy staff/), `${w.code ?? ""} ${w.error ?? "no error"}`);
    const r = await probe(id, [[`SELECT (SELECT count(*)::int FROM public.sales_leads) + (SELECT count(*)::int FROM public.sales_lead_history) AS n`]]);
    check(`probe: ${who} reads no sales leads (RLS)`, r.rows?.[0]?.[0]?.n === 0, JSON.stringify(r));
    if (enquiry) {
      const q = await probe(id, [[`SELECT public.start_sales_lead_from_enquiry($1)`, [enquiry]]]);
      check(`probe: ${who} cannot qualify an enquiry (42501)`, refused(q, /Only Synergy staff/), `${q.code ?? ""}`);
    }
  }
  if (enquiry) {
    const twice = await probe(ids.staff, [
      [`SELECT public.start_sales_lead_from_enquiry($1) AS id`, [enquiry]],
      [`SELECT public.start_sales_lead_from_enquiry($1) AS id`, [enquiry]],
      [`SELECT count(*)::int AS n FROM public.sales_leads WHERE enquiry_id = $1`, [enquiry]],
    ]);
    const [a, b, c] = twice.rows ?? [];
    check("probe: Qualify on the same enquiry twice gives one lead (rolled back)", !twice.error && a?.[0]?.id && a[0].id === b?.[0]?.id && c?.[0]?.n === 1, twice.error ?? "");
  }
  const arch = await probe(ids.staff, [create, [`SELECT public.archive_sales_lead((SELECT id FROM public.sales_leads WHERE title = 'Rollback probe lead'), true)`]]);
  check("probe: staff cannot archive a lead (42501)", refused(arch, /administrator/), `${arch.code ?? ""} ${arch.error ?? "no error"}`);
  const adm = await probe(ids.admin, [create, [`SELECT public.archive_sales_lead((SELECT id FROM public.sales_leads WHERE title = 'Rollback probe lead'), true)`]]);
  check("probe: admin can archive a lead (rolled back)", !adm.error, adm.error ?? "");
  const gate = await probe(ids.staff, [create, [`SELECT public.set_sales_lead_status((SELECT id FROM public.sales_leads WHERE title = 'Rollback probe lead'), 'qualified')`]]);
  check("probe: qualification gate refuses an incomplete lead", gate.error === "not_ready_to_qualify", gate.error ?? "accepted");
  if (has056 && enquiry) {
    const del = await probe(ids.staff, [[`WITH d AS (DELETE FROM public.leads WHERE id = $1 RETURNING 1) SELECT count(*)::int AS n FROM d`, [enquiry]]]);
    check("probe: staff cannot delete an enquiry", del.code === "42501" || del.rows?.[0]?.[0]?.n === 0, del.error ?? JSON.stringify(del.rows));
    const adminDel = await probe(ids.admin, [[`WITH d AS (DELETE FROM public.leads WHERE id = $1 RETURNING 1) SELECT count(*)::int AS n FROM d`, [enquiry]]]);
    check("probe: admin cannot delete an enquiry", adminDel.code === "42501" || adminDel.rows?.[0]?.[0]?.n === 0, adminDel.error ?? JSON.stringify(adminDel.rows));
  }
  const after = (await client.query(`SELECT (SELECT count(*)::int FROM public.sales_leads) l,
    (SELECT count(*)::int FROM public.audit_logs WHERE action LIKE 'sales_lead.%') a,
    (SELECT coalesce(max(last_number), 0) FROM public.document_counters WHERE kind = 'sales_lead') c,
    (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public.leads x) e`)).rows[0];
  check("probes left nothing behind (leads, audit, counters, enquiries)", JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));
  const usersAfter = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;
  check("no sign-in accounts created by the probes", usersAfter === usersBefore, `${usersBefore} -> ${usersAfter}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("apply-migrations-054-056.mjs");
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
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=") ?? null;
  const mode = process.argv.includes("--verify-only") ? "verify-only" : process.argv.includes("--one") ? "one" : "apply";
  runMigrations054to056({ env, mode, snapshotDir: arg("snapshot") })
    .then((r) => { if (r.status !== "PASS") process.exit(1); })
    .catch((e) => { console.error("[054-056] STOPPED:", e.message); process.exit(1); });
}
