// Phase 7 concurrency checks on DEV (outuocpsotiozkpyksex) with several real, simultaneous Postgres
// connections — unlike the PGlite tests, which use a single connection.
//
// Every transaction here is rolled back. A fingerprint of every public table is taken before and after
// and must match, so nothing is left on DEV (no audit rows, no index, no changed record).
//
//   A. Simultaneous exports: 12 connections, as the staff and admin test accounts, record an export at
//      the same time. All succeed, none waits on another, each sees only its own uncommitted audit row.
//   B. Reports while a record is being changed: one connection holds an uncommitted change to an
//      opportunity's value; 8 connections run reports at the same time. They are not blocked and see
//      only committed data (no dirty reads). After the change is rolled back the totals are unchanged.
//   C. What an index build does to other users (071 builds its indexes without CONCURRENTLY): while one
//      connection builds an index on activities, a write to activities waits (lock timeout), a report
//      that reads activities still runs, and once the build ends the write goes through.
//
//   node --env-file=.env.phase2c scripts/phase7-concurrency.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import { assertDevTarget, assertDbUrlMatchesRef, isMain } from "./phase2c-guard.mjs";
import { openPgConnection } from "./apply-migration-013.mjs";
import { DEV_REF, __rehearsal } from "./apply-migration-071.mjs";
import { diffFingerprints } from "./apply-migrations-057-059.mjs";

const P = ["2025-07-01", "2026-12-31"];

async function asUser(c, sub) {
  await c.query("SET LOCAL ROLE authenticated");
  await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub, role: "authenticated" })]);
  await c.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [sub]);
}
const pipelineTotals = (rows) =>
  JSON.stringify(rows.filter((r) => r.metric === "stage").map((r) => [r.dim1, r.currency, r.n, String(r.amount)]).sort());

export async function runConcurrency({ env = process.env } = {}) {
  const t = assertDevTarget(env);
  if (t.ref !== DEV_REF) throw new Error(`Refusing: not the DEV project (${t.ref}).`);
  assertDbUrlMatchesRef(t.dbUrl, t.ref);
  const results = [];
  const add = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`); };

  const main = await openPgConnection(t.dbUrl);
  const pool = [];
  try {
    const prof = (await main.query(`SELECT id, role FROM public.profiles WHERE email IN
      ('phase2c.admin@example.test','phase2c.staff@example.test')`)).rows;
    const ids = Object.fromEntries(prof.map((r) => [r.role, r.id]));
    if (!ids.admin || !ids.staff) throw new Error("Missing DEV test profiles");
    const before = await __rehearsal.fingerprint(main);
    const exportsBefore = (await main.query(`SELECT count(*)::int n FROM public.audit_logs WHERE action = 'report.exported'`)).rows[0].n;
    for (let i = 0; i < 12; i++) pool.push(await openPgConnection(t.dbUrl));
    const backends = new Set();
    for (const c of pool) backends.add((await c.query("SELECT pg_backend_pid() AS p")).rows[0].p);
    add("separate database sessions", backends.size === pool.length, `${backends.size} backend processes`);

    // A. Simultaneous exports.
    {
      const t0 = Date.now();
      const out = await Promise.all(pool.map(async (c, i) => {
        const sub = i % 2 ? ids.admin : ids.staff;
        await c.query("BEGIN");
        try {
          await c.query("SET LOCAL statement_timeout = '10s'");
          await asUser(c, sub);
          await c.query(`SELECT public.record_report_export($1, $2::jsonb)`, [i % 2 ? "won_vs_invoiced" : "outcomes", JSON.stringify({ from: P[0], to: P[1] })]);
          await c.query("RESET ROLE");
          const seen = (await c.query(`SELECT count(*)::int n, count(*) FILTER (WHERE actor_id = $1)::int mine FROM public.audit_logs
            WHERE action = 'report.exported' AND created_at >= now()`, [sub])).rows[0];
          return { ok: true, seen };
        } catch (e) { return { ok: false, error: `${e.code} ${e.message}` }; }
      }));
      const ms = Date.now() - t0;
      // Hold every transaction open until all have finished, then roll them all back.
      await Promise.all(pool.map((c) => c.query("ROLLBACK").catch(() => {})));
      add("A: 12 simultaneous exports all recorded", out.every((o) => o.ok), out.filter((o) => !o.ok).map((o) => o.error).join("; ") || `${ms} ms in all`);
      add("A: each sees only its own uncommitted audit row", out.every((o) => o.ok && o.seen.n === 1 && o.seen.mine === 1),
        JSON.stringify(out.map((o) => o.seen?.n)));
      const after = (await main.query(`SELECT count(*)::int n FROM public.audit_logs WHERE action = 'report.exported'`)).rows[0].n;
      add("A: rolled back, no export row left", after === exportsBefore, `${exportsBefore} -> ${after}`);
    }

    // B. Reports while an opportunity's value is being changed (uncommitted).
    {
      const target = (await main.query(`SELECT id, reference FROM public.opportunities
        WHERE value_status = 'estimated' AND stage NOT IN ('won','lost','closed') ORDER BY reference LIMIT 1`)).rows[0];
      if (!target) throw new Error("No open opportunity with an estimate on DEV");
      const read = async (c) => {
        await c.query("BEGIN");
        try {
          await c.query("SET LOCAL statement_timeout = '10s'");
          await asUser(c, ids.staff);
          const t0 = Date.now();
          const rows = (await c.query("SELECT * FROM public.report_pipeline_now(NULL)")).rows;
          await c.query("SELECT * FROM public.report_forecast(NULL, 6)");
          await c.query("SELECT * FROM public.report_activity($1, $2, NULL, NULL)", P);
          return { ok: true, totals: pipelineTotals(rows), ms: Date.now() - t0 };
        } catch (e) { return { ok: false, error: `${e.code} ${e.message}` }; } finally { await c.query("ROLLBACK").catch(() => {}); }
      };
      const baseline = await read(pool[0]);
      const writer = pool[11];
      await writer.query("BEGIN");
      await writer.query(`UPDATE public.opportunities SET estimated_value = estimated_value + 1000000000 WHERE id = $1`, [target.id]);
      const during = await Promise.all(pool.slice(0, 8).map(read));
      const writerSees = pipelineTotals((await (async () => {
        await writer.query("SAVEPOINT s"); await asUser(writer, ids.staff);
        const r = (await writer.query("SELECT * FROM public.report_pipeline_now(NULL)")).rows;
        await writer.query("ROLLBACK TO SAVEPOINT s"); return r;
      })()));
      await writer.query("ROLLBACK");
      const afterRead = await read(pool[0]);
      add("B: 8 simultaneous report readers not blocked by an uncommitted change", during.every((d) => d.ok),
        during.filter((d) => !d.ok).map((d) => d.error).join("; ") || `slowest ${Math.max(...during.map((d) => d.ms))} ms`);
      add("B: readers see only committed data (no dirty reads)", during.every((d) => d.totals === baseline.totals), target.reference);
      add("B: the writer's own session sees its change", writerSees !== baseline.totals);
      add("B: after rollback the totals are unchanged", afterRead.totals === baseline.totals);
    }

    // C. Index build versus writes and reads on the same table.
    {
      const [builder, w, r] = [pool[0], pool[1], pool[2]];
      const act = (await main.query(`SELECT id FROM public.activities ORDER BY created_at LIMIT 1`)).rows[0];
      await builder.query("BEGIN");
      await builder.query("CREATE INDEX phase7_concurrency_probe_idx ON public.activities (status, occurred_at)");
      const tryWrite = async () => {
        await w.query("BEGIN");
        try {
          await w.query("SET LOCAL lock_timeout = '1500ms'");
          await w.query("UPDATE public.activities SET subject = subject WHERE id = $1", [act.id]);
          return { ok: true };
        } catch (e) { return { ok: false, code: e.code }; } finally { await w.query("ROLLBACK").catch(() => {}); }
      };
      const blocked = await tryWrite();
      let readOk;
      await r.query("BEGIN");
      try {
        await r.query("SET LOCAL statement_timeout = '5s'");
        await asUser(r, ids.staff);
        await r.query("SELECT * FROM public.report_activity($1, $2, NULL, NULL)", P);
        readOk = { ok: true };
      } catch (e) { readOk = { ok: false, code: e.code }; } finally { await r.query("ROLLBACK").catch(() => {}); }
      await builder.query("ROLLBACK");
      const afterBuild = await tryWrite();
      add("C: a write to the table waits while its index builds", !blocked.ok && blocked.code === "55P03", blocked.code ?? "not blocked");
      add("C: reports reading that table still run during the build", readOk.ok, readOk.code ?? "");
      add("C: the write goes through once the build ends", afterBuild.ok, afterBuild.code ?? "");
      const left = (await main.query(`SELECT count(*)::int n FROM pg_indexes WHERE indexname = 'phase7_concurrency_probe_idx'`)).rows[0].n;
      add("C: the probe index was rolled back", left === 0);
    }

    const after = await __rehearsal.fingerprint(main);
    const diffs = diffFingerprints(before, after);
    add("every public table unchanged afterwards", diffs.length === 0, diffs.join("; ") || `${Object.keys(after).length} tables`);
  } finally {
    await Promise.all(pool.map((c) => c.end().catch(() => {})));
    await main.end();
  }
  const pass = results.every((r) => r.ok);
  mkdirSync("phase2c-reports", { recursive: true });
  writeFileSync("phase2c-reports/phase7-concurrency.json", JSON.stringify({ ref: t.ref, at: new Date().toISOString(), pass, results }, null, 2));
  console.log(`\n${pass ? "PASS" : "FAIL"} ${results.filter((r) => r.ok).length}/${results.length}`);
  return pass;
}

if (isMain(import.meta.url)) {
  runConcurrency().then((ok) => process.exit(ok ? 0 : 1)).catch((e) => { console.error(e.message); process.exit(1); });
}
