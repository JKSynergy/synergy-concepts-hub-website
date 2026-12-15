// Migrations 057–059 runner (Client Acquisition Phase 3: sales pipeline).
// Target: DEV project ref outuocpsotiozkpyksex ONLY (same guard as every Phase 2C script).
// Settings come from the environment (node --env-file=.env.phase2c …); the ref is pinned here.
//
//   node --env-file=.env.phase2c scripts/apply-migrations-057-059.mjs --snapshot=<dir> --one   apply the NEXT pending migration only
//   node --env-file=.env.phase2c scripts/apply-migrations-057-059.mjs --snapshot=<dir>         apply all pending, one transaction each
//   node --env-file=.env.phase2c scripts/apply-migrations-057-059.mjs --verify-only            checks only, nothing written
//
// Safeguards
//  1. DEV guard: allow-listed ref, DB URL must match the ref, explicit write confirmation.
//  2. Recovery point: --snapshot must name a phase2c-dev-snapshot directory for this project,
//     taken within the last 6 hours, whose files still match their sha256, and whose row
//     counts equal the live database (so nothing changed since it was taken).
//  3. Preflight: 056 present (Phase 2 complete); dependencies present; 057–059 applied only
//     as a prefix (057, then 058, then 059), never out of order or partially.
//  4. Each migration runs in its own transaction. Inside it, before COMMIT: the migration's
//     objects are verified, and every existing table's columns, row count and content hash
//     are compared with the values taken before. Any difference rolls the migration back.
//  5. After 058: permission and behaviour probes as the DEV test accounts, inside
//     transactions that are ROLLED BACK (no opportunities, history, audit rows or
//     document numbers are left).
//  6. A detailed report is written to phase2c-reports/migration-057-059-report[.<mode>].json.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { assertDevTarget, assertDbUrlMatchesRef, makeRedactor, writesConfirmed, GuardError } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";

export const DEV_REF = "outuocpsotiozkpyksex";

const MIGRATIONS = [
  { n: "057", file: "057_opportunities.sql", marker: `SELECT to_regclass('public.opportunities') IS NOT NULL AS ok` },
  { n: "058", file: "058_opportunity_functions.sql", marker: `SELECT to_regprocedure('public.set_opportunity_stage(uuid,text,text,text,jsonb)') IS NOT NULL AS ok` },
  {
    n: "059", file: "059_lead_conversion_safeguards.sql",
    marker: `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opportunities_lead_business_fk') AS ok`,
  },
];
const NEW_TABLES = ["opportunity_stages", "opportunity_stage_transitions", "opportunities", "opportunity_collaborators", "opportunity_history"];
const SNAPSHOT_MAX_AGE_H = 6;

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

export function diffFingerprints(a, b) {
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

export function verifySnapshot(dir, ref, now = Date.now()) {
  if (!dir) throw new GuardError("--snapshot=<phase2c-reports/dev-snapshot-…> is required before applying (recovery point).");
  const mpath = join(dir, "manifest.json");
  if (!existsSync(mpath)) throw new GuardError(`No manifest.json in ${dir}.`);
  const m = JSON.parse(readFileSync(mpath, "utf8"));
  if (m.projectRef !== ref) throw new GuardError(`Snapshot is for ${m.projectRef}, not ${ref}.`);
  const ageH = (now - Date.parse(m.takenAt)) / 3_600_000;
  if (!(ageH >= 0 && ageH <= SNAPSHOT_MAX_AGE_H)) throw new GuardError(`Snapshot is ${ageH.toFixed(1)} h old; take a fresh one (max ${SNAPSHOT_MAX_AGE_H} h).`);
  for (const f of m.files) {
    const p = join(dir, f.file);
    if (!existsSync(p)) throw new GuardError(`Snapshot file missing: ${f.file}`);
    const sha = createHash("sha256").update(readFileSync(p, "utf8")).digest("hex");
    if (sha !== f.sha256) throw new GuardError(`Snapshot file changed since it was taken: ${f.file}`);
  }
  return m;
}

export async function runMigrations057to059({ env = process.env, mode = "apply", snapshotDir = null } = {}) {
  const target = assertDevTarget(env);
  if (target.ref !== DEV_REF) throw new GuardError(`Refusing: this runner only targets ${DEV_REF}.`);
  if (!target.dbUrl) throw new GuardError("PHASE2C_DB_URL is required.");
  assertDbUrlMatchesRef(target.dbUrl, target.ref);
  const verifyOnly = mode === "verify-only";
  if (!verifyOnly && !writesConfirmed(env, target.ref)) throw new GuardError(`PHASE2C_CONFIRM_DEV_WRITES=${target.ref} is required.`);

  const redact = makeRedactor(() => [target.anonKey, target.serviceKey, target.dbUrl].filter(Boolean));
  const log = (s) => console.log(`[057-059] ${s}`);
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
        to_regclass('public.sales_leads') IS NOT NULL AS has054,
        to_regprocedure('public.save_sales_lead(uuid,jsonb,boolean)') IS NOT NULL AS has055,
        NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'leads' AND policyname = 'leads_delete_staff') AS has056,
        to_regprocedure('public.sales_lead_lock(uuid,boolean)') IS NOT NULL AS lead_lock,
        to_regprocedure('public.set_organization_business(uuid,text,text,uuid,text)') IS NOT NULL AS org_business,
        to_regclass('public.document_counters') IS NOT NULL AS counters,
        to_regprocedure('public.next_document_number(text,text)') IS NOT NULL AS numbering,
        to_regprocedure('public.write_audit_log(text,text,uuid,jsonb,jsonb,jsonb)') IS NOT NULL AS audit,
        to_regprocedure('public.check_no_secrets_in_text(text)') IS NOT NULL AS secrets,
        to_regprocedure('public.set_updated_at()') IS NOT NULL AS updated_at,
        to_regprocedure('public.is_staff()') IS NOT NULL AS is_staff,
        to_regprocedure('public.is_admin()') IS NOT NULL AS is_admin,
        to_regprocedure('public.org_assert_staff()') IS NOT NULL AS assert_staff,
        to_regprocedure('public.org_assert_admin()') IS NOT NULL AS assert_admin,
        to_regprocedure('public.org_assert_owner(uuid)') IS NOT NULL AS assert_owner,
        to_regprocedure('public.org_text(jsonb,text)') IS NOT NULL AS org_text,
        (SELECT count(*)::int FROM public.business_units) AS units`);
    log(`Dependencies: ${JSON.stringify(deps)}`);
    const missing = Object.entries(deps).filter(([k, v]) => (k === "units" ? v !== 4 : !v)).map(([k]) => k);
    if (missing.length) throw new Error(`Missing dependencies (Phase 2 must be complete): ${missing.join(", ")}. Stopping.`);

    const state = [];
    for (const m of MIGRATIONS) state.push((await one(m.marker)).ok === true);
    log(`Applied state: ${MIGRATIONS.map((m, i) => `${m.n}=${state[i] ? "yes" : "no"}`).join(" ")}`);
    const prefix = state.indexOf(false) === -1 ? state.length : state.indexOf(false);
    if (state.slice(prefix).some(Boolean)) throw new Error("057–059 are applied out of order; stopping for review.");
    if (!state[0]) {
      const stray = (await client.query(`SELECT string_agg(relname, ',') AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND relname LIKE 'opportunit%'`)).rows[0].t;
      if (stray) throw new Error(`Unexpected opportunity objects before 057: ${stray}. Stopping for review.`);
    } else {
      log(`Existing opportunity rows: ${JSON.stringify(await one(`SELECT (SELECT count(*)::int FROM public.opportunities) o, (SELECT count(*)::int FROM public.opportunity_history) h`))}`);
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
      const extra = [...liveSet].filter((t) => !snapshot.files.some((f) => f.file === `data/${t}.json`));
      if (!check("live row counts equal the recovery snapshot", diffs.length === 0, diffs.join("; ") || "all equal")) {
        throw new Error("DEV data changed since the snapshot; take a fresh snapshot. Stopping.");
      }
      check("every live table is in the snapshot (or new in this batch)", extra.every((t) => NEW_TABLES.includes(t)), extra.join(",") || "all accounted for");
    }

    // ── Apply ────────────────────────────────────────────────────────────────
    const pending = MIGRATIONS.filter((_, i) => !state[i]);
    const toApply = verifyOnly ? [] : mode === "one" ? pending.slice(0, 1) : pending;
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

    // ── Probes (rolled back) once 058 is in place ─────────────────────────────────
    if (nowState[1]) await probes(client, check, nowState[2]);
    else log("Probes skipped: 058 not applied yet.");

    const failed = results.filter((r) => !r.passed);
    const report = {
      projectRef: target.ref, timestamp: new Date().toISOString(), mode, snapshot: snapshotDir,
      stateBefore: Object.fromEntries(MIGRATIONS.map((m, i) => [m.n, state[i]])),
      stateAfter: Object.fromEntries(MIGRATIONS.map((m, i) => [m.n, nowState[i]])),
      applied, status: failed.length ? "FAIL" : "PASS", checks: results,
    };
    mkdirSync("phase2c-reports", { recursive: true });
    const name = `migration-057-059-report${verifyOnly ? ".verify" : applied.length ? `.${applied.map((a) => a.file.slice(0, 3)).join("-")}` : ""}.json`;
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
  if (n === "057") {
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
    const st = await one(`SELECT string_agg(code, ',' ORDER BY position) AS codes, count(*) FILTER (WHERE outcome = 'open')::int AS open FROM public.opportunity_stages`);
    add("12 fixed stages in order, nine open", st.codes === "opened,discovery,needs_confirmed,solution,proposal_preparation,proposal_submitted,follow_up,negotiation,decision_pending,won,lost,closed" && st.open === 9, st.codes);
    const tr = await one(`SELECT count(*)::int n, count(*) FILTER (WHERE allowed)::int a, count(*) FILTER (WHERE adjustable)::int j,
      count(*) FILTER (WHERE to_stage = 'opened')::int o FROM public.opportunity_stage_transitions`);
    add("transition matrix seeded (91 moves, 86 allowed, 72 adjustable, none into Opened)", tr.n === 91 && tr.a === 86 && tr.j === 72 && tr.o === 0, JSON.stringify(tr));
    const trg = (await client.query(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (${NEW_TABLES.map((t) => `'public.${t}'::regclass`).join(",")}) ORDER BY 1`)).rows.map((r) => r.tgname);
    const want = ["opportunities_guard_links", "opportunities_history", "opportunity_collaborators_guard", "opportunity_collaborators_history",
      "opportunity_history_append_only", "opportunity_history_no_truncate", "opportunity_stages_fixed", "opportunity_stages_no_truncate",
      "opportunity_transitions_guard", "opportunity_transitions_no_truncate", "set_opportunities_updated_at"];
    add("integrity, history, append-only and fixed-stage triggers present", want.every((w) => trg.includes(w)), trg.join(","));
    const cons = await one(`SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'public.opportunities'::regclass AND conname IN
      ('opportunities_one_per_lead_business','opportunities_value_rules','opportunities_outcome_reason','opportunities_other_needs_note',
       'opportunities_close_dates','opportunities_worked_stage','opportunities_needs_described','opportunities_proposal_valued','opportunities_won_confirmed')`);
    add("unique lead/business and every entry-criteria constraint present", cons.n === 9, String(cons.n));
  }
  if (n === "058") {
    const pub = ["preview_opportunities_from_lead", "create_opportunities_from_lead", "save_opportunity", "set_opportunity_value",
      "opportunity_stage_gaps", "set_opportunity_stage", "reopen_opportunity", "assign_opportunity_owner", "set_opportunity_collaborators",
      "set_opportunity_transition"];
    const internal = ["opportunity_lock", "opportunity_set_note", "opportunity_amount", "opportunity_date", "opportunity_gaps_for", "opportunity_reason_valid"];
    const fns = (await client.query(`SELECT p.proname, p.prosecdef, p.proconfig,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ANY($1)`, [[...pub, ...internal]])).rows;
    const by = Object.fromEntries(fns.map((f) => [f.proname, f]));
    add("10 callable opportunity functions present", pub.every((p) => by[p]), pub.filter((p) => !by[p]).join(",") || "ok");
    add("callable functions are SECURITY DEFINER with search_path=public",
      pub.every((p) => by[p]?.prosecdef && (by[p].proconfig ?? []).includes("search_path=public")));
    add("EXECUTE: authenticated yes, anon no", pub.every((p) => by[p]?.auth && !by[p]?.anon));
    add("internal helpers not callable by users", internal.every((p) => by[p] && !by[p].auth && !by[p].anon),
      internal.filter((p) => !by[p] || by[p].auth || by[p].anon).join(",") || "ok");
  }
  if (n === "059") {
    const r = await one(`SELECT
        (SELECT condeferrable AND condeferred FROM pg_constraint WHERE conname = 'opportunities_lead_business_fk') AS fk_deferred,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'sales_leads_guard_converted' AND tgrelid = 'public.sales_leads'::regclass) AS trg,
        has_function_privilege('authenticated', 'public.guard_converted_sales_lead()', 'EXECUTE') AS callable`);
    add("converted businesses protected by a deferred foreign key", r.fk_deferred, JSON.stringify(r));
    add("converted leads stay qualified and keep their organisation (trigger)", r.trg && !r.callable, JSON.stringify(r));
  }
  return out;
}

async function probes(client, check, has059) {
  const prof = (await client.query(`SELECT id, role FROM public.profiles WHERE email IN
    ('phase2c.admin@example.test','phase2c.staff@example.test','phase2c.finance@example.test','phase2c.clienta@example.test')`)).rows;
  const ids = Object.fromEntries(prof.map((r) => [r.role, r.id]));
  if (!ids.admin || !ids.staff || !ids.finance || !ids.client) throw new Error(`Missing DEV test profiles: ${Object.keys(ids)}`);
  const lead = (await client.query(`SELECT l.id, (SELECT business FROM public.sales_lead_businesses b WHERE b.sales_lead_id = l.id ORDER BY is_primary DESC LIMIT 1) AS business
    FROM public.sales_leads l WHERE l.status = 'qualified' AND l.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.opportunities o WHERE o.sales_lead_id = l.id) ORDER BY l.created_at LIMIT 1`)).rows[0];
  const snapshotSql = `SELECT (SELECT count(*)::int FROM public.opportunities) o, (SELECT count(*)::int FROM public.opportunity_history) h,
    (SELECT count(*)::int FROM public.opportunity_collaborators) c,
    (SELECT count(*)::int FROM public.audit_logs WHERE action LIKE 'opportunity.%' OR action = 'sales_lead.converted') a,
    (SELECT coalesce(max(last_number), 0) FROM public.document_counters WHERE kind = 'opportunity') n,
    (SELECT count(*)::int FROM public.invoices) inv, (SELECT count(*)::int FROM public.payments) pay,
    (SELECT count(*)::int FROM public.projects) prj, (SELECT count(*)::int FROM public.service_agreements) agr,
    (SELECT count(*)::int FROM public.bookings) bkg, (SELECT count(*)::int FROM public.profiles) prof,
    (SELECT count(*)::int FROM public.organization_businesses) rel,
    (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public.sales_leads x) leads,
    (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public.opportunity_stage_transitions x) moves`;
  const usersBefore = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;
  const before = (await client.query(snapshotSql)).rows[0];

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
  const refused = (r) => r.code === "42501";

  for (const [who, id] of [["finance", ids.finance], ["client", ids.client]]) {
    const r = await probe(id, [[`SELECT (SELECT count(*)::int FROM public.opportunities) + (SELECT count(*)::int FROM public.opportunity_history)
      + (SELECT count(*)::int FROM public.opportunity_stages) + (SELECT count(*)::int FROM public.opportunity_stage_transitions) AS n`]]);
    check(`probe: ${who} reads no pipeline data (RLS)`, r.rows?.[0]?.[0]?.n === 0, JSON.stringify(r));
    const calls = [
      [`SELECT public.preview_opportunities_from_lead($1)`, [lead?.id ?? "00000000-0000-0000-0000-000000000000"]],
      [`SELECT public.set_opportunity_transition('solution', 'won', true, false)`],
      [`SELECT public.reopen_opportunity('00000000-0000-0000-0000-000000000000', NULL, 'A long enough reason')`],
    ];
    for (const c of calls) {
      const w = await probe(id, [c]);
      check(`probe: ${who} refused ${c[0].match(/public\.(\w+)/)[1]} (42501)`, refused(w), `${w.code ?? ""} ${w.error ?? "no error"}`);
    }
  }

  const st = await probe(ids.staff, [[`SELECT public.set_opportunity_transition('solution', 'won', true, false)`]]);
  check("probe: staff cannot change permitted moves (42501)", refused(st), `${st.code ?? ""} ${st.error ?? "no error"}`);

  if (!lead) {
    check("probe: a qualified DEV lead without opportunities is available for the conversion probes", false, "none found");
  } else {
    const rows = JSON.stringify([{ business: lead.business, title: "Rollback probe opportunity", next_action: "Probe call", next_action_on: "2027-01-15",
      description: "Rollback probe: a description long enough for Needs confirmed." }]);
    const conv = `SELECT (public.create_opportunities_from_lead($1, $2::jsonb)->0->>'id')::uuid AS id`;
    const probeId = `(SELECT id FROM public.opportunities WHERE title = 'Rollback probe opportunity')`;
    const s = await probe(ids.staff, [
      [`SELECT public.preview_opportunities_from_lead($1)->>'eligible' AS e`, [lead.id]],
      [conv, [lead.id, rows]],
      [`SELECT public.assign_opportunity_owner(${probeId}, $1)`, [ids.staff]],
      [`SELECT public.set_opportunity_stage(${probeId}, 'discovery')`],
      [`SELECT count(*)::int AS n FROM public.opportunity_history WHERE opportunity_id = ${probeId}`],
    ]);
    check("probe: staff convert a qualified lead, claim and move it (rolled back)",
      !s.error && s.rows?.[0]?.[0]?.e === "true" && s.rows?.[1]?.[0]?.id && s.rows?.[4]?.[0]?.n >= 3, s.error ?? JSON.stringify(s.rows?.[4]));
    const dup = await probe(ids.staff, [[conv, [lead.id, rows]], [conv, [lead.id, rows]]]);
    check("probe: a second conversion of the same business is refused (opportunity_exists)", dup.error === "opportunity_exists", dup.error ?? "accepted");
    const bad = await probe(ids.staff, [[conv, [lead.id, rows]], [`SELECT public.set_opportunity_stage(${probeId}, 'won', 'price', NULL, '{"confirmed_value":"1","currency":"UGX"}'::jsonb)`]]);
    check("probe: a move that is not permitted is refused (Opened → Won)", bad.error === "transition_not_allowed", bad.error ?? "accepted");
    const gaps = await probe(ids.staff, [[`SELECT public.create_opportunities_from_lead($1, $2::jsonb)`, [lead.id, JSON.stringify([{ business: lead.business, title: "Rollback probe opportunity" }])]],
      [`SELECT public.set_opportunity_stage(${probeId}, 'discovery')`]]);
    check("probe: entry criteria refuse a move without owner and next action", gaps.error === "not_ready_for_stage", gaps.error ?? "accepted");
    const reassign = await probe(ids.staff, [[conv, [lead.id, rows]], [`SELECT public.assign_opportunity_owner(${probeId}, $1)`, [ids.staff]],
      [`SELECT public.assign_opportunity_owner(${probeId}, $1)`, [ids.admin]]]);
    check("probe: staff cannot reassign an owned opportunity (42501)", refused(reassign), `${reassign.code ?? ""} ${reassign.error ?? "no error"}`);
    const win = await probe(ids.staff, [
      [conv, [lead.id, rows]],
      [`SELECT public.assign_opportunity_owner(${probeId}, $1)`, [ids.staff]],
      [`SELECT public.set_opportunity_value(${probeId}, 'estimated', 1000, NULL, 'UGX', NULL)`],
      [`SELECT public.save_opportunity(${probeId}, '{"expected_close_on":"2027-02-01"}'::jsonb)`],
      [`SELECT public.set_opportunity_stage(${probeId}, 'proposal_submitted')`],
      [`SELECT public.set_opportunity_stage(${probeId}, 'won', 'relationship', NULL, '{"confirmed_value":"1000","currency":"UGX"}'::jsonb)`],
      [`SELECT (SELECT count(*)::int FROM public.invoices) inv, (SELECT count(*)::int FROM public.projects) prj,
         (SELECT count(*)::int FROM public.service_agreements) agr, (SELECT count(*)::int FROM public.bookings) bkg,
         (SELECT count(*)::int FROM public.profiles) prof, (SELECT count(*)::int FROM public.organization_businesses) rel`],
      [`SELECT public.reopen_opportunity(${probeId}, NULL, 'Probe: staff should be refused')`],
    ]);
    check("probe: staff cannot reopen a won opportunity (42501)", refused(win), `${win.code ?? ""} ${win.error ?? "no error"}`);
    const winOnly = await probe(ids.staff, [
      [conv, [lead.id, rows]],
      [`SELECT public.assign_opportunity_owner(${probeId}, $1)`, [ids.staff]],
      [`SELECT public.set_opportunity_value(${probeId}, 'estimated', 1000, NULL, 'UGX', NULL)`],
      [`SELECT public.save_opportunity(${probeId}, '{"expected_close_on":"2027-02-01"}'::jsonb)`],
      [`SELECT public.set_opportunity_stage(${probeId}, 'proposal_submitted')`],
      [`SELECT public.set_opportunity_stage(${probeId}, 'won', 'relationship', NULL, '{"confirmed_value":"1000","currency":"UGX"}'::jsonb)`],
      // Count as the connection's own role (not the staff user), so RLS does not hide rows from the count.
      [`RESET ROLE`],
      [`SELECT (SELECT count(*)::int FROM public.invoices) inv, (SELECT count(*)::int FROM public.projects) prj,
         (SELECT count(*)::int FROM public.service_agreements) agr, (SELECT count(*)::int FROM public.bookings) bkg,
         (SELECT count(*)::int FROM public.profiles) prof, (SELECT count(*)::int FROM public.organization_businesses) rel`],
    ]);
    const c = winOnly.rows?.[7]?.[0];
    check("probe: winning creates no invoice, project, agreement, booking, profile or relationship (rolled back)",
      !winOnly.error && c && c.inv === before.inv && c.prj === before.prj && c.agr === before.agr && c.bkg === before.bkg && c.prof === before.prof && c.rel === before.rel,
      winOnly.error ?? JSON.stringify(c));
    // Reopening checks the entry criteria of the stage reopened into, so the probe gives it an owner first.
    const adm = await probe(ids.admin, [[conv, [lead.id, rows]], [`SELECT public.assign_opportunity_owner(${probeId}, $1)`, [ids.staff]],
      [`SELECT public.set_opportunity_stage(${probeId}, 'lost', 'timing')`],
      [`SELECT public.reopen_opportunity(${probeId}, 'discovery', 'Probe: admin reopening')`]]);
    check("probe: admin can reopen with a reason (rolled back)", !adm.error, adm.error ?? "");
    const admGate = await probe(ids.admin, [[conv, [lead.id, rows]], [`SELECT public.set_opportunity_stage(${probeId}, 'lost', 'timing')`],
      [`SELECT public.reopen_opportunity(${probeId}, 'discovery', 'Probe: admin reopening')`]]);
    check("probe: reopening still applies the stage's entry criteria (no owner → refused)", admGate.error === "not_ready_for_stage", admGate.error ?? "accepted");
    if (has059) {
      const keep = await probe(ids.staff, [[conv, [lead.id, rows]], [`SELECT public.set_sales_lead_status($1, 'on_hold', 'timing', NULL)`, [lead.id]]]);
      check("probe: a lead with opportunities stays qualified", /must stay qualified/.test(keep.error ?? ""), keep.error ?? "accepted");
    }
  }

  const after = (await client.query(snapshotSql)).rows[0];
  check("probes left nothing behind (opportunities, history, audit, numbers, leads, moves, finance, projects)",
    JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));
  const usersAfter = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;
  check("no sign-in accounts created by the probes", usersAfter === usersBefore, `${usersBefore} -> ${usersAfter}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("apply-migrations-057-059.mjs");
if (isMain) {
  const verifyOnly = process.argv.includes("--verify-only");
  // The ref is pinned; write confirmation is given only when applying.
  const env = { ...process.env, PHASE2C_DEV_PROJECT_REF: DEV_REF, ...(verifyOnly ? {} : { PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }) };
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=") ?? null;
  const mode = verifyOnly ? "verify-only" : process.argv.includes("--one") ? "one" : "apply";
  runMigrations057to059({ env, mode, snapshotDir: arg("snapshot") })
    .then((r) => { if (r.status !== "PASS") process.exit(1); })
    .catch((e) => { console.error("[057-059] STOPPED:", e.message); process.exit(1); });
}
