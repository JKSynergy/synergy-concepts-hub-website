// Migration 073 runner (prospect import and outreach events).
// Target: DEV project ref outuocpsotiozkpyksex ONLY (same guard as every Phase 2C script).
//
//   node --env-file=.env.phase2c scripts/apply-migration-073.mjs --snapshot=<dir> --apply   apply 073
//   node --env-file=.env.phase2c scripts/apply-migration-073.mjs --verify-only             checks only, nothing written
//
// Safeguards (as for 071):
//  1. DEV guard: allow-listed ref, DB URL must match the ref, explicit write confirmation.
//  2. Recovery point: a phase2c-dev-snapshot for this project, under 6 hours old, hashes intact,
//     row counts equal to the live database.
//  3. Preflight: 052–071 present; no 073 column, function or index before 073.
//  4. The file must match its recorded sha256 fingerprint (line-ending independent).
//  5. One transaction. Before COMMIT: the new columns, constraints, indexes, triggers and functions
//     are verified, and every table's other columns, row count and content are compared with the
//     values taken before (073 adds nullable columns only and changes no row): ANY other difference,
//     or any value already set in a new column, rolls it back. Storage must stay unchanged.
//  6. Probes as the DEV test accounts, each in a transaction that is ROLLED BACK: staff and admin use
//     the new functions; staff cannot clear do-not-contact; finance, clients and signed-out callers
//     cannot call anything; a full sent → reply flow works. Nothing is left behind.
//  7. Report: phase2c-reports/migration-073-report[.verify].json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { assertDevTarget, assertDbUrlMatchesRef, makeRedactor, writesConfirmed, GuardError } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";
import { diffFingerprints, verifySnapshot } from "./apply-migrations-057-059.mjs";
import { sha256MigrationFile, sha256Text } from "./migration-fingerprint.mjs";

export const DEV_REF = "outuocpsotiozkpyksex";
export const FILE = "073_prospect_import.sql";
export const MARKER = `SELECT to_regprocedure('public.record_outreach_event(jsonb)') IS NOT NULL AS ok`;
export const FINGERPRINTS = JSON.parse(readFileSync(new URL("./migrations-073.sha256.json", import.meta.url), "utf8"));

/** Columns 073 adds; left out of the before/after comparison (and checked to be empty instead). */
export const NEW_COLUMNS = {
  organizations: ["external_ref", "do_not_contact_at", "do_not_contact_reason", "do_not_contact_by"],
  organization_contacts: ["do_not_contact_at", "do_not_contact_reason", "do_not_contact_by"],
  sales_leads: ["external_ref", "priority"],
  activities: ["external_ref", "external_thread"],
};
export const USER_FNS = {
  set_external_ref: "text,uuid,text,text", set_do_not_contact: "text,uuid,boolean,text",
  set_sales_lead_priority: "uuid,integer", record_outreach_event: "jsonb",
};
export const INTERNAL_FNS = {
  guard_external_ref: "", guard_activity_external_ref: "", outreach_next_working_day: "date", outreach_cancel_follow_ups: "uuid,text",
};
export const INDEXES = {
  organizations_external_ref_key: /UNIQUE INDEX .* ON public\.organizations USING btree \(external_ref\) WHERE \(external_ref IS NOT NULL\)/,
  sales_leads_external_ref_key: /UNIQUE INDEX .* ON public\.sales_leads USING btree \(external_ref\) WHERE \(external_ref IS NOT NULL\)/,
  activities_external_ref_key: /UNIQUE INDEX .* ON public\.activities USING btree \(external_ref\) WHERE \(external_ref IS NOT NULL\)/,
  activities_external_thread_idx: /ON public\.activities USING btree \(external_thread\) WHERE \(external_thread IS NOT NULL\)/,
};
const OLD_SECTORS = ["hospitality", "real_estate", "education", "healthcare", "religious", "corporate", "ngo", "government", "media", "retail", "manufacturing", "other"];

export { sha256Text };
export function sha256File(file) {
  return sha256MigrationFile(file);
}

/** Columns, row count and content hash of every public table, leaving out 073's new columns. */
async function fingerprint(client) {
  const tables = (await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)).rows.map((r) => r.relname);
  const out = {};
  for (const t of tables) {
    const skip = NEW_COLUMNS[t] ?? [];
    out[t] = (await client.query(`SELECT
        (SELECT string_agg(a.attname::text || ':' || format_type(a.atttypid, a.atttypmod), ',' ORDER BY a.attnum)
           FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped AND NOT (a.attname = ANY($2))) AS cols,
        (SELECT count(*)::int FROM public."${t}") AS n,
        (SELECT md5(coalesce(string_agg(md5((to_jsonb(x) - $2::text[])::text), '' ORDER BY md5((to_jsonb(x) - $2::text[])::text)), ''))
           FROM public."${t}" x) AS h`, [`public.${t}`, skip])).rows[0];
  }
  return out;
}

export async function runMigration073({ env = process.env, mode = "apply", snapshotDir = null } = {}) {
  const target = assertDevTarget(env);
  if (target.ref !== DEV_REF) throw new GuardError(`Refusing: this runner only targets ${DEV_REF}.`);
  if (!target.dbUrl) throw new GuardError("PHASE2C_DB_URL is required.");
  assertDbUrlMatchesRef(target.dbUrl, target.ref);
  if (mode !== "apply" && mode !== "verify-only") throw new GuardError("Only --apply or --verify-only are allowed.");
  const verifyOnly = mode === "verify-only";
  if (!verifyOnly && !writesConfirmed(env, target.ref)) throw new GuardError(`PHASE2C_CONFIRM_DEV_WRITES=${target.ref} is required.`);

  const redact = makeRedactor(() => [target.anonKey, target.serviceKey, target.dbUrl].filter(Boolean));
  const log = (s) => console.log(`[073] ${s}`);
  log(`Target verified as DEV (${target.ref}). Mode: ${mode}.`);
  const results = [];
  const check = (name, cond, extra = "") => {
    console.log(`  ${cond ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
    results.push({ name, passed: !!cond, ...(extra ? { detail: String(extra).slice(0, 300) } : {}) });
    return !!cond;
  };
  const got = sha256File(FILE);
  if (!check("073: file matches its reviewed fingerprint", got === FINGERPRINTS[FILE], got.slice(0, 12))) {
    throw new GuardError(`${FILE} differs from its reviewed fingerprint; stopping for review.`);
  }
  const snapshot = verifyOnly ? null : verifySnapshot(snapshotDir, target.ref);
  if (snapshot) log(`Recovery point verified: ${snapshotDir} (taken ${snapshot.takenAt}, ${snapshot.files.length} files, hashes intact).`);

  const client = await openPgConnection(target.dbUrl);
  const one = async (sql, params) => (await client.query(sql, params)).rows[0];
  const applied = [];
  try {
    const deps = await one(`SELECT
        to_regprocedure('public.save_organization(uuid,jsonb,boolean)') IS NOT NULL AS has053,
        to_regprocedure('public.save_sales_lead(uuid,jsonb,boolean)') IS NOT NULL AS has055,
        to_regprocedure('public.save_activity(uuid,jsonb)') IS NOT NULL AS has062,
        to_regprocedure('public.activity_set_note(text)') IS NOT NULL AS activity_note,
        to_regprocedure('public.record_report_export(text,jsonb)') IS NOT NULL AS has071,
        to_regprocedure('public.write_audit_log(text,text,uuid,jsonb,jsonb,jsonb)') IS NOT NULL AS audit,
        EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = 'Africa/Kampala') AS kampala`);
    log(`Dependencies: ${JSON.stringify(deps)}`);
    const missing = Object.entries(deps).filter(([, v]) => !v).map(([k]) => k);
    if (missing.length) throw new Error(`Missing dependencies: ${missing.join(", ")}. Stopping.`);

    const isApplied = (await one(MARKER)).ok === true;
    log(`Applied state: 073=${isApplied ? "yes" : "no"}`);
    if (!isApplied) {
      const stray = await one(`SELECT
          (SELECT string_agg(table_name || '.' || column_name, ',') FROM information_schema.columns WHERE table_schema = 'public'
             AND ((table_name = 'organizations' AND column_name = ANY($1)) OR (table_name = 'organization_contacts' AND column_name = ANY($2))
               OR (table_name = 'sales_leads' AND column_name = ANY($3)) OR (table_name = 'activities' AND column_name = ANY($4)))) AS cols,
          (SELECT string_agg(p.proname, ',') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = 'public' AND p.proname = ANY($5)) AS fns,
          (SELECT string_agg(indexname, ',') FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($6)) AS idx`,
        [NEW_COLUMNS.organizations, NEW_COLUMNS.organization_contacts, NEW_COLUMNS.sales_leads, NEW_COLUMNS.activities,
          [...Object.keys(USER_FNS), ...Object.keys(INTERNAL_FNS)], Object.keys(INDEXES)]);
      if (stray.cols || stray.fns || stray.idx) throw new Error(`Unexpected 073 objects before 073: ${[stray.cols, stray.fns, stray.idx].filter(Boolean).join(" ")}. Stopping.`);
      const outOfList = (await one(`SELECT count(*)::int n FROM public.organizations WHERE sector IS NOT NULL AND NOT (sector = ANY($1))`, [OLD_SECTORS])).n;
      if (outOfList) throw new Error(`${outOfList} organisations have a sector outside the 052 list. Stopping.`);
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

    if (!verifyOnly && isApplied) log("Nothing pending: 073 is already applied.");
    if (!verifyOnly && !isApplied) {
      const raw = readFileSync(resolve("supabase/migrations", FILE), "utf8");
      const sha256 = sha256Text(raw);
      if (sha256 !== FINGERPRINTS[FILE]) throw new GuardError(`${FILE} changed after the fingerprint check; stopping.`);
      if (!/^\s*BEGIN;/m.test(raw) || !/COMMIT;\s*$/i.test(raw)) throw new Error(`${FILE}: expected one BEGIN … COMMIT block.`);
      const body = raw.replace(/\bCOMMIT;\s*$/i, "").replace(/^\s*BEGIN;/m, "");
      const before = await fingerprint(client);
      const storageQ = `SELECT (SELECT md5(coalesce(string_agg(md5(b::text), '' ORDER BY md5(b::text)), '')) FROM storage.buckets b) h,
        (SELECT count(*)::int FROM storage.objects) n`;
      const storageBefore = await one(storageQ);
      log(`Applying ${FILE} (sha256 ${sha256.slice(0, 12)}…)`);
      await client.query("BEGIN");
      try {
        await client.query(body);
        if ((await one(MARKER)).ok !== true) throw new Error("marker check failed after apply");
        const objects = await verifyObjects(client);
        const failedObjects = objects.filter((o) => !o.passed);
        if (failedObjects.length) throw new Error(`object checks failed: ${failedObjects.map((o) => `${o.name} (${o.detail ?? ""})`).join("; ")}`);
        const after = await fingerprint(client);
        const diffs = diffFingerprints(before, after);
        if (diffs.length) throw new Error(`existing data or structure changed: ${diffs.join("; ")}`);
        if (JSON.stringify(await one(storageQ)) !== JSON.stringify(storageBefore)) throw new Error("storage changed");
        await client.query("COMMIT");
        for (const o of objects) check(`073: ${o.name}`, o.passed, o.detail);
        check("073: every table unchanged apart from the new empty columns (columns, rows, content); no table added", true, `${Object.keys(after).length} tables`);
        check("073: storage buckets and objects unchanged", true, `${storageBefore.n} objects`);
        applied.push({ file: FILE, sha256, committedAt: new Date().toISOString(), tablesCompared: Object.keys(after).length });
        log(`Committed ${FILE}.`);
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        check("073: applied and verified", false, e.message);
        throw new Error(`${FILE} rolled back: ${e.message}`);
      }
    }

    const nowApplied = (await one(MARKER)).ok === true;
    if ((verifyOnly || !applied.length) && nowApplied) {
      for (const o of await verifyObjects(client, { atApply: false })) check(`073: ${o.name}`, o.passed, o.detail);
    }
    if (nowApplied) await probes(client, check);
    else log("Probes skipped: 073 not applied yet.");

    const failed = results.filter((r) => !r.passed);
    const report = {
      projectRef: target.ref, timestamp: new Date().toISOString(), mode, snapshot: snapshotDir,
      stateBefore: { "073": isApplied }, stateAfter: { "073": nowApplied },
      applied, status: failed.length ? "FAIL" : "PASS", checks: results,
    };
    mkdirSync("phase2c-reports", { recursive: true });
    const name = `migration-073-report${verifyOnly ? ".verify" : ""}.json`;
    writeFileSync(join("phase2c-reports", name), redact(JSON.stringify(report, null, 2)));
    log(`${report.status}: ${results.length - failed.length}/${results.length} checks; report at phase2c-reports/${name}`);
    return report;
  } finally {
    await client.end();
  }
}

// atApply: true while 073 is being applied: every new column must still be empty.
async function verifyObjects(client, { atApply = true } = {}) {
  const out = [];
  const add = (name, passed, detail = "") => out.push({ name, passed: !!passed, detail });
  for (const [table, cols] of Object.entries(NEW_COLUMNS)) {
    const found = (await client.query(`SELECT column_name, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND column_name = ANY($2)`, [table, cols])).rows;
    add(`${table}: new columns ${cols.join(", ")} exist, nullable, no default`,
      found.length === cols.length && found.every((c) => c.is_nullable === "YES" && c.column_default === null), JSON.stringify(found));
    const set = (await client.query(`SELECT count(*)::int n FROM public."${table}" WHERE ${cols.map((c) => `${c} IS NOT NULL`).join(" OR ")}`)).rows[0].n;
    if (atApply) add(`${table}: the new columns are empty`, set === 0, `${set}`);
    else add(`${table}: rows using the new columns (information)`, true, `${set}`);
  }
  const sector = (await client.query(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname = 'organizations_sector_check'
    AND conrelid = 'public.organizations'::regclass`)).rows[0]?.d ?? "";
  add("sector check: the 052 list plus finance", [...OLD_SECTORS, "finance"].every((s) => sector.includes(`'${s}'`)), sector.slice(0, 200));
  for (const con of ["organizations_do_not_contact_reason", "organization_contacts_do_not_contact_reason", "sales_leads_priority_range",
    "organizations_external_ref_format", "sales_leads_external_ref_format", "activities_external_ref_format", "activities_external_thread_format"]) {
    const c = (await client.query(`SELECT convalidated FROM pg_constraint WHERE conname = $1`, [con])).rows[0];
    add(`constraint ${con} present and validated`, c?.convalidated === true, JSON.stringify(c ?? "missing"));
  }
  const idx = Object.fromEntries((await client.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1)`,
    [Object.keys(INDEXES)])).rows.map((r) => [r.indexname, r.indexdef]));
  for (const [name, re] of Object.entries(INDEXES)) add(`index ${name} as reviewed`, re.test(idx[name] ?? ""), idx[name] ?? "missing");
  const trg = (await client.query(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN
    ('guard_organizations_external_ref', 'guard_sales_leads_external_ref', 'guard_activities_external_ref')`)).rows.length;
  add("guard triggers on organisations, leads and activities", trg === 3, `${trg}`);
  const fn = async (name, args) => (await client.query(`SELECT p.prosecdef AS definer, array_to_string(p.proconfig, ',') AS cfg,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec
    FROM pg_proc p WHERE p.oid = to_regprocedure($1)`, [`public.${name}(${args})`])).rows[0];
  for (const [name, args] of Object.entries(USER_FNS)) {
    const r = await fn(name, args);
    add(`${name}: SECURITY DEFINER, search_path=public, authenticated only (no anon, no PUBLIC)`,
      r && r.definer && /search_path=public/.test(r.cfg ?? "") && r.auth && !r.anon && !r.public_exec, JSON.stringify(r ?? "missing"));
  }
  for (const [name, args] of Object.entries(INTERNAL_FNS)) {
    const r = await fn(name, args);
    add(`${name}: internal, search_path=public, nobody may call it`, r && /search_path=public/.test(r.cfg ?? "") && !r.auth && !r.anon && !r.public_exec,
      JSON.stringify(r ?? "missing"));
  }
  const grants = (await client.query(`SELECT string_agg(table_name || ':' || privilege_type, ',') g FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND grantee IN ('authenticated', 'anon') AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE')
      AND table_name IN ('organizations', 'organization_contacts', 'sales_leads', 'activities')`)).rows[0].g;
  add("no direct insert, update or delete for signed-in or signed-out users on the four tables", !grants, grants ?? "none");
  return out;
}

async function probes(client, check) {
  const prof = (await client.query(`SELECT id, role FROM public.profiles WHERE email IN
    ('phase2c.admin@example.test','phase2c.staff@example.test','phase2c.finance@example.test','phase2c.clienta@example.test')`)).rows;
  const ids = Object.fromEntries(prof.map((r) => [r.role, r.id]));
  if (!ids.admin || !ids.staff || !ids.finance || !ids.client) throw new Error(`Missing DEV test profiles: ${Object.keys(ids)}`);
  const all = await fingerprintAll(client);
  const audit = async () => (await client.query(`SELECT count(*)::int n FROM public.audit_logs`)).rows[0].n;
  const auditBefore = await audit();
  const usersBefore = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;

  const as = async (sub) => {
    if (sub === "anon") return client.query("SET LOCAL ROLE anon");
    await client.query("SET LOCAL ROLE authenticated");
    await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub, role: "authenticated" })]);
    await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [sub]);
  };
  // One rolled-back transaction per scenario; steps run as the named accounts in order.
  const scenario = async (fn) => {
    await client.query("BEGIN");
    try {
      return await fn(async (sub, sql, params = []) => {
        await as(sub);
        try {
          await client.query("SAVEPOINT s");
          const rows = (await client.query(sql, params)).rows;
          await client.query("RELEASE SAVEPOINT s");
          return { rows };
        } catch (e) {
          await client.query("ROLLBACK TO SAVEPOINT s");
          return { error: e.message, code: e.code };
        } finally {
          await client.query("RESET ROLE");
        }
      });
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  };

  await scenario(async (q) => {
    const org = await q(ids.staff, `SELECT public.save_organization(NULL, $1::jsonb, true) AS id`,
      [JSON.stringify({ name: "Probe SACCO (DEV test, rolled back)", sector: "finance", owner_id: ids.admin, website: "https://probe-sacco.example.test" })]);
    check("probe: staff can save a finance-sector organisation", !org.error, org.error ?? "ok");
    if (org.error) return;
    const id = org.rows[0].id;
    const ref = await q(ids.staff, `SELECT public.set_external_ref('organization', $1, 'sheet:SCH-PRB-001')`, [id]);
    check("probe: staff can set an outside reference", !ref.error, ref.error ?? "ok");
    const change = await q(ids.staff, `SELECT public.set_external_ref('organization', $1, 'sheet:SCH-PRB-002')`, [id]);
    check("probe: a set reference cannot change", change.code === "23514", change.code ?? "allowed");
    const biz = await q(ids.staff, `SELECT public.set_organization_business($1, 'capture_films', 'prospect', $2, NULL)`, [id, ids.admin]);
    check("probe: staff can add the brand as a prospect", !biz.error, biz.error ?? "ok");
    for (const [who, sub] of [["finance", ids.finance], ["client", ids.client], ["signed-out (anon)", "anon"]]) {
      const r = await q(sub, `SELECT public.record_outreach_event($1::jsonb)`, [JSON.stringify({ event: "sent", message_id: "probe-m0", thread_id: "probe-t0", prospect_ref: "SCH-PRB-001" })]);
      check(`probe: ${who} cannot record outreach`, Boolean(r.error) && (sub === "anon" || r.code === "42501"), r.code ?? "allowed");
      const d = await q(sub, `SELECT public.set_do_not_contact('organization', $1, true, 'Probe reason (test)')`, [id]);
      check(`probe: ${who} cannot set do not contact`, Boolean(d.error) && (sub === "anon" || d.code === "42501"), d.code ?? "allowed");
    }
    const sent = await q(ids.staff, `SELECT public.record_outreach_event($1::jsonb) AS r`, [JSON.stringify({
      event: "sent", message_id: "probe-m1", thread_id: "probe-t1", prospect_ref: "SCH-PRB-001", business: "capture_films",
      occurred_at: new Date(Date.now() - 86400e3).toISOString(), subject: "Probe outreach (DEV test)", priority: 4 })]);
    const s = sent.rows?.[0]?.r;
    check("probe: staff record a sent email: lead opened for the administrator, email logged, follow-up planned",
      s?.status === "created" && s?.lead_created === true && /^ACT-/.test(s?.task_reference ?? ""), sent.error ?? JSON.stringify(s));
    const lead = s?.lead_id ? (await q(ids.staff, `SELECT owner_id, status, priority, source, info_origin, external_ref FROM public.sales_leads WHERE id = $1`, [s.lead_id])).rows?.[0] : null;
    check("probe: the lead is owned by the administrator, assessing, priority 4, direct outreach, unverified",
      lead?.owner_id === ids.admin && lead?.status === "assessing" && lead?.priority === 4 && lead?.source === "direct_outreach"
        && lead?.info_origin === "ai_suggested" && lead?.external_ref === "sheet:SCH-PRB-001", JSON.stringify(lead));
    const dup = await q(ids.staff, `SELECT public.record_outreach_event($1::jsonb) AS r`, [JSON.stringify({ event: "sent", message_id: "probe-m1", thread_id: "probe-t1" })]);
    check("probe: the same message again is a duplicate", dup.rows?.[0]?.r?.status === "duplicate", dup.error ?? JSON.stringify(dup.rows?.[0]?.r));
    const reply = await q(ids.staff, `SELECT public.record_outreach_event($1::jsonb) AS r`, [JSON.stringify({
      event: "replied", message_id: "probe-m2", thread_id: "probe-t1", counterpart_email: "manager@probe-sacco.example.test", from_name: "Probe Manager" })]);
    const rr = reply.rows?.[0]?.r;
    check("probe: a reply is matched by thread, adds the contact, cancels the follow-up and plans an answer",
      rr?.status === "created" && rr?.lead_id === s?.lead_id && rr?.follow_ups_cancelled === 1 && Boolean(rr?.contact_id), reply.error ?? JSON.stringify(rr));
    const prio = await q(ids.staff, `SELECT public.set_sales_lead_priority($1, 6)`, [s?.lead_id]);
    check("probe: priority outside 1–5 is refused", prio.code === "23514", prio.code ?? "allowed");
    const dnc = await q(ids.staff, `SELECT public.set_do_not_contact('organization', $1, true, 'Probe: asked not to be contacted')`, [id]);
    check("probe: staff can mark do not contact", !dnc.error, dnc.error ?? "ok");
    const clear = await q(ids.staff, `SELECT public.set_do_not_contact('organization', $1, false, 'Probe: staff tries to clear')`, [id]);
    check("probe: staff cannot clear do not contact", clear.code === "42501", clear.code ?? "allowed");
    const adminClear = await q(ids.admin, `SELECT public.set_do_not_contact('organization', $1, false, 'Probe: administrator clears')`, [id]);
    check("probe: an administrator can clear do not contact", !adminClear.error, adminClear.error ?? "ok");
    const direct = await q(ids.staff, `UPDATE public.organizations SET external_ref = 'sheet:X' WHERE id = $1`, [id]);
    check("probe: direct table writes stay refused", direct.code === "42501", direct.code ?? "allowed");
    const opps = (await q(ids.admin, `SELECT count(*)::int n FROM public.opportunities WHERE organization_id = $1`, [id])).rows?.[0]?.n;
    check("probe: no opportunity created", opps === 0, `${opps}`);
  });
  const unmatched = await scenario(async (q) => (await q(ids.staff, `SELECT public.record_outreach_event($1::jsonb) AS r`,
    [JSON.stringify({ event: "replied", message_id: "probe-m9", thread_id: "probe-unknown", counterpart_email: "x@nowhere.example.test" })])).rows?.[0]?.r);
  check("probe: an unmatched reply records nothing", unmatched?.status === "unmatched", JSON.stringify(unmatched));

  const after = await fingerprintAll(client);
  const diffs = diffFingerprints(all, after);
  check("probes left nothing behind (every table: columns, rows, content)", diffs.length === 0, diffs.join("; ") || `${Object.keys(after).length} tables`);
  check("no audit rows left by the probes", (await audit()) === auditBefore, `${auditBefore}`);
  const usersAfter = (await client.query(`SELECT count(*)::int AS n FROM auth.users`)).rows[0].n;
  check("no sign-in accounts created by the probes", usersAfter === usersBefore, `${usersBefore} -> ${usersAfter}`);
}

/** Full fingerprint (new columns included), for the probes' leave-nothing-behind check. */
async function fingerprintAll(client) {
  const tables = (await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)).rows.map((r) => r.relname);
  const out = {};
  for (const t of tables) {
    out[t] = (await client.query(`SELECT '' AS cols, (SELECT count(*)::int FROM public."${t}") AS n,
      (SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) FROM public."${t}" x) AS h`)).rows[0];
  }
  return out;
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("apply-migration-073.mjs");
if (isMain) {
  const verifyOnly = process.argv.includes("--verify-only");
  if (!verifyOnly && !process.argv.includes("--apply")) {
    console.error("[073] STOPPED: pass --apply (with --snapshot=<dir>) or --verify-only.");
    process.exit(1);
  }
  const env = { ...process.env, PHASE2C_DEV_PROJECT_REF: DEV_REF, ...(verifyOnly ? {} : { PHASE2C_CONFIRM_DEV_WRITES: DEV_REF }) };
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=") ?? null;
  runMigration073({ env, mode: verifyOnly ? "verify-only" : "apply", snapshotDir: arg("snapshot") })
    .then((r) => { if (r.status !== "PASS") process.exit(1); })
    .catch((e) => { console.error("[073] STOPPED:", e.message); process.exit(1); });
}

/** For local rehearsal against PGlite only (tests). */
export const __rehearsal = { verifyObjects, probes, fingerprint, fingerprintAll };
