// Phase 7 DEV seed rehearsal: the exact RPC calls the DEV seed makes run on PGlite as a staff
// member, the reports then show the fictional data in the expected places, and every record
// is labelled. PGlite is a single connection: this rehearses the calls, not concurrency.
import assert from "node:assert/strict";
import test from "node:test";
import { createDb, seed, asUser } from "./helpers/db.mjs";
import { seedPhase7 } from "../scripts/phase7-dev-seed.mjs";

test("the Phase 7 seed runs through the portal's RPCs as staff and fills every report section", async () => {
  const db = await createDb();
  const ids = await seed(db);
  const rpc = async (fn, args) => {
    const names = Object.keys(args);
    const sql = `SELECT public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")}) AS r`;
    const vals = names.map((n) => (args[n] !== null && typeof args[n] === "object" ? JSON.stringify(args[n]) : args[n]));
    try {
      return (await db.query(sql, vals)).rows[0].r;
    } catch (e) {
      throw new Error(`${fn}(${JSON.stringify(args).slice(0, 120)}): ${e.message}${e.detail ? ` (${e.detail})` : ""}`);
    }
  };
  const made = await asUser(db, ids.staff, () => seedPhase7({ rpc, staffId: ids.staff }));
  assert.deepEqual(Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.length])),
    { organizations: 3, leads: 7, opportunities: 5, activities: 4, tenders: 1 });
  for (const o of made.organizations) assert.match(o.name, /^P7 .*\(DEV test\)$/);
  const labelled = (await db.query(`SELECT
      (SELECT count(*)::int FROM public.sales_leads WHERE title NOT LIKE '%(DEV test)') l,
      (SELECT count(*)::int FROM public.opportunities WHERE title NOT LIKE '%(DEV test)') o,
      (SELECT count(*)::int FROM public.activities WHERE subject NOT LIKE '%(DEV test)') a,
      (SELECT count(*)::int FROM public.tenders WHERE title NOT LIKE '%(DEV test)') t`)).rows[0];
  assert.deepEqual(labelled, { l: 0, o: 0, a: 0, t: 0 }, "every record is labelled");
  assert.equal((await db.query("SELECT count(*)::int n FROM auth.users")).rows[0].n, 4, "no sign-in account created");

  const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  const run = (sql, p = []) => asUser(db, ids.staff, async () => (await db.query(sql, p)).rows);
  const pipe = await run("SELECT * FROM public.report_pipeline_now(NULL)");
  const open = pipe.filter((r) => r.metric === "stage");
  assert.deepEqual(open.map((r) => [r.currency, Number(r.amount)]).sort(), [["UGX", 18000000], ["USD", 4500]]);
  const out = await run("SELECT * FROM public.report_outcomes($1, $1, NULL)", [today]);
  const wr = out.find((r) => r.metric === "win_rate");
  assert.deepEqual([wr.num, wr.den], [1, 2], "won 1 of won + lost 2; the closed one is apart");
  assert.equal(Number(out.find((r) => r.metric === "outcome" && r.dim1 === "won").amount), 6500000);
  const fun = await run("SELECT * FROM public.report_funnel($1, $1, NULL, 'business')", [today]);
  const sum = (m) => fun.filter((r) => r.metric === m).reduce((s, r) => s + r.n, 0);
  assert.deepEqual([sum("created"), sum("qualified"), sum("opportunity"), sum("won"), sum("in_progress"), sum("ended")], [7, 5, 5, 1, 3, 3]);
  const ten = await run("SELECT * FROM public.report_tenders($1, $1, NULL)", [today]);
  assert.equal(Number(ten.find((r) => r.metric === "value_estimated").amount), 2500000);
  const act = await run("SELECT * FROM public.report_activity($1, $1, NULL, NULL)", [today]);
  assert.equal(act.filter((r) => r.metric === "completed").reduce((s, r) => s + r.n, 0), 3);
  const rates = await run("SELECT * FROM public.report_stage_win_rates(NULL)");
  assert.ok(rates.every((r) => !r.eligible), "too little history: no stage is used for weighting");
  const fc = await run("SELECT * FROM public.report_forecast(NULL, 6)");
  assert.equal(fc.filter((r) => r.metric === "weighted_total").length, 0, "no weighted figure without evidence");
  assert.ok(fc.some((r) => r.metric === "month"), "the unweighted forecast is there");
});
