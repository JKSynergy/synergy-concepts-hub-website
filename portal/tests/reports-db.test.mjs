// Phase 7 (migration 071): business development report functions on real Postgres (PGlite).
// Fixtures are inserted directly, with triggers switched off inside a transaction that is
// rolled back, so every timestamp is controlled and the expected answers are exact. The
// functions themselves are always called as a signed-in user (RLS applies).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDb, seed, asUser, rejects } from "./helpers/db.mjs";
import { withInvoicedTotals } from "../lib/insights/sections.ts";

const DOWN = (n) => readFileSync(new URL(`../supabase/migrations/down/${n}.down.sql`, import.meta.url), "utf8");
const UP = (n) => readFileSync(new URL(`../supabase/migrations/${n}.sql`, import.meta.url), "utf8");

let db, ids;
const FIN = "00000000-0000-0000-0000-0000000000f1";
const STAFF2 = "00000000-0000-0000-0000-0000000000b2";

before(async () => {
  db = await createDb();
  ids = await seed(db);
  await db.exec(`INSERT INTO auth.users (id, email) VALUES ('${FIN}', 'finance@example.test'), ('${STAFF2}', 'staff2@example.test');
    UPDATE public.profiles SET role = 'finance' WHERE id = '${FIN}';
    UPDATE public.profiles SET role = 'staff', full_name = 'Second Staff' WHERE id = '${STAFF2}';
    UPDATE public.profiles SET full_name = 'First Staff' WHERE id = '${ids.staff}';`);
});

// Kampala today and day arithmetic (Kampala is UTC+3 all year).
const kToday = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const at = (d, hhmm = "09:00") => `${d}T${hhmm}:00+03:00`;

/** Run fixtures (as the owner, triggers off) and then fn, all rolled back afterwards. */
async function scenario(sql, fn) {
  await db.exec("BEGIN; SET LOCAL session_replication_role = replica;");
  try {
    await db.exec(sql);
    await db.exec("SET LOCAL session_replication_role = origin;");
    await fn();
  } finally {
    await db.exec("ROLLBACK");
  }
}
const call = (who, sql, params = []) => asUser(db, who, async () => (await db.query(sql, params)).rows);
const pick = (rows, metric, f = () => true) => rows.filter((r) => r.metric === metric && f(r));
const num = (v) => (v === null || v === undefined ? null : Number(v));

const uid = (prefix, i) => `${prefix}-4000-8000-${String(i).padStart(12, "0")}`;
const ORG = (i) => uid("0a000000-0000", i);
const LEAD = (i) => uid("1b000000-0000", i);
const OPP = (i) => uid("2c000000-0000", i);

// SQL fixture builders (fictional, labelled records).
const org = (i, sector = "hospitality") =>
  `INSERT INTO public.organizations (id, name, sector) VALUES ('${ORG(i)}', 'Report Test Org ${i} (test)', ${sector ? `'${sector}'` : "NULL"});`;
const lead = (i, { org: o = 1, source = "referral", business = "concepts_hub", created, status = "new", reason = null } = {}) => `
  INSERT INTO public.sales_leads (id, reference, title, source, organization_id, status, status_reason, created_at)
    VALUES ('${LEAD(i)}', 'LD-2026-${String(9000 + i)}', 'Report test lead ${i}', '${source}', '${ORG(o)}', '${status}',
      ${reason ? `'${reason}'` : "NULL"}, '${created}');
  INSERT INTO public.sales_lead_businesses (sales_lead_id, business, is_primary) VALUES ('${LEAD(i)}', '${business}', true);`;
function opp(i, o) {
  const {
    lead: l = 1000 + i, org: g = 1, business = "concepts_hub", stage = "discovery", cur = "UGX", est = 1000, conf = null,
    close = null, closedOn = null, reason = null, created = "2026-01-05T09:00:00+03:00",
  } = o;
  const terminal = ["won", "lost", "closed"].includes(stage);
  const vs = cur === null ? "unknown" : conf !== null ? "confirmed" : "estimated";
  const reasonSql = terminal ? `'${reason ?? { won: "price", lost: "competitor", closed: "withdrawn" }[stage]}'` : "NULL";
  return `INSERT INTO public.opportunities (id, reference, sales_lead_id, business, organization_id, title, owner_id,
      next_action, next_action_on, description, stage, outcome_reason, value_status, estimated_value, confirmed_value, currency,
      expected_close_on, actual_close_on, closed_at, created_at)
    VALUES ('${OPP(i)}', 'OPP-2026-${String(5000 + i)}', '${LEAD(l)}', '${business}', '${ORG(g)}', 'Report test opportunity ${i}',
      '${ids.staff}', ${terminal ? "NULL" : "'Call the client'"}, ${terminal ? "NULL" : "'2027-01-10'"},
      'A fictional opportunity for the Phase 7 report tests.', '${stage}', ${reasonSql}, '${vs}',
      ${cur === null ? "NULL" : est}, ${cur === null ? "NULL" : conf ?? "NULL"}, ${cur === null ? "NULL" : `'${cur}'`},
      ${close ? `'${close}'` : "NULL"}, ${closedOn ? `'${closedOn}'` : "NULL"}, ${closedOn ? `'${closedOn}T12:00:00+03:00'` : "NULL"}, '${created}');`;
}
const hist = (i, event, toStage, ts) =>
  `INSERT INTO public.opportunity_history (opportunity_id, event, to_stage, created_at) VALUES ('${OPP(i)}', '${event}', '${toStage}', '${ts}');`;

// ---------------------------------------------------------------------------------------------
test("071: functions, security modes, grants and indexes", async () => {
  const fns = (await db.query(`SELECT p.proname, p.prosecdef, p.provolatile,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
      array_to_string(p.proconfig, ',') AS cfg
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND (p.proname LIKE 'report\\_%' OR p.proname = 'record_report_export')`)).rows;
  const by = Object.fromEntries(fns.map((f) => [f.proname, f]));
  const reports = ["report_pipeline_now", "report_stage_win_rates", "report_forecast", "report_funnel", "report_outcomes",
    "report_stage_times", "report_tenders", "report_proposals", "report_activity", "report_won_vs_invoiced"];
  for (const r of reports) {
    assert.ok(by[r], `${r} exists`);
    assert.equal(by[r].prosecdef, false, `${r} is SECURITY INVOKER`);
    assert.equal(by[r].provolatile, "s", `${r} is STABLE`);
    assert.equal(by[r].anon, false, `${r}: anon cannot execute`);
    assert.equal(by[r].auth, true, `${r}: authenticated can execute`);
    assert.match(by[r].cfg, /search_path=public/);
  }
  assert.equal(by.record_report_export.prosecdef, true, "the export audit is the only definer");
  assert.equal(by.record_report_export.anon, false);
  assert.equal(fns.filter((f) => f.prosecdef).length, 1);
  const idx = (await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN
    ('opportunities_actual_close_idx', 'opportunity_history_event_idx', 'activities_status_occurred_idx')`)).rows;
  assert.equal(idx.length, 3);
  // No table was created by 071.
  const tables = (await db.query(`SELECT count(*)::int n FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'report%'`)).rows[0].n;
  assert.equal(tables, 0);
});

test("071: roles — finance and clients refused everywhere; staff refused the admin-only comparison", async () => {
  const P = ["2026-01-01", "2026-12-31"];
  const calls = [
    ["SELECT * FROM public.report_pipeline_now(NULL)", []],
    ["SELECT * FROM public.report_stage_win_rates(NULL)", []],
    ["SELECT * FROM public.report_forecast(NULL, 6)", []],
    ["SELECT * FROM public.report_funnel($1, $2, NULL, 'source')", P],
    ["SELECT * FROM public.report_outcomes($1, $2, NULL)", P],
    ["SELECT * FROM public.report_stage_times($1, $2, NULL)", P],
    ["SELECT * FROM public.report_tenders($1, $2, NULL)", P],
    ["SELECT * FROM public.report_proposals($1, $2, NULL)", P],
    ["SELECT * FROM public.report_activity($1, $2, NULL, NULL)", P],
    ["SELECT * FROM public.report_won_vs_invoiced($1, $2, NULL)", P],
    ["SELECT public.record_report_export('pipeline', '{}'::jsonb)", []],
  ];
  for (const who of [FIN, ids.c1]) {
    for (const [sql, p] of calls) {
      const e = await rejects(call(who, sql, p), sql);
      assert.equal(e.code, "42501", `${who} ${sql}`);
    }
  }
  for (const [sql, p] of calls) {
    if (sql.includes("won_vs_invoiced")) assert.equal((await rejects(call(ids.staff, sql, p))).code, "42501");
    else await call(ids.staff, sql, p);
    await call(ids.admin, sql, p);
  }
  // Signed out (anon role): no EXECUTE at all.
  await db.exec("SET ROLE anon");
  try {
    const e = await rejects(db.query("SELECT * FROM public.report_pipeline_now(NULL)"));
    assert.equal(e.code, "42501");
  } finally {
    await db.exec("RESET ROLE");
  }
});

test("071: input checks — bad periods, unknown business and unknown dimension are refused", async () => {
  const bad = [
    ["SELECT * FROM public.report_outcomes('2026-02-01', '2026-01-01', NULL)", "22023"],
    ["SELECT * FROM public.report_outcomes('2010-01-01', '2026-01-01', NULL)", "22023"],
    ["SELECT * FROM public.report_outcomes(NULL, NULL, NULL)", "22023"],
    ["SELECT * FROM public.report_pipeline_now('no_such_business')", "22023"],
    ["SELECT * FROM public.report_funnel('2026-01-01', '2026-02-01', NULL, 'owner_id; DROP TABLE x')", "22023"],
    ["SELECT * FROM public.report_forecast(NULL, 0)", "22023"],
    ["SELECT * FROM public.report_forecast(NULL, 25)", "22023"],
  ];
  for (const [sql, code] of bad) assert.equal((await rejects(call(ids.staff, sql))).code, code, sql);
});

test("071: export audit — fixed report list, known filter keys only, admin-only comparison, one audit row", async () => {
  {
    const before = (await db.query("SELECT count(*)::int n FROM public.audit_logs WHERE action = 'report.exported'")).rows[0].n;
    await call(ids.staff, "SELECT public.record_report_export('outcomes', $1::jsonb)",
      [JSON.stringify({ from: "2026-07-01", to: "2026-12-16", business: "concepts_hub" })]);
    const rows = (await db.query("SELECT actor_id, details FROM public.audit_logs WHERE action = 'report.exported' ORDER BY created_at DESC LIMIT 1")).rows;
    assert.equal((await db.query("SELECT count(*)::int n FROM public.audit_logs WHERE action = 'report.exported'")).rows[0].n, before + 1);
    assert.equal(rows[0].actor_id, ids.staff);
    assert.equal(rows[0].details.report, "outcomes");
    assert.equal(rows[0].details.filters.business, "concepts_hub");
    for (const [rep, f, code] of [
      ["users", "{}", "22023"], ["pipeline; drop", "{}", "22023"], ["pipeline", '{"email":"x"}', "22023"],
      ["pipeline", "[]", "22023"], ["pipeline", JSON.stringify({ from: "x".repeat(600) }), "22023"],
      ["won_vs_invoiced", "{}", "42501"],
    ]) {
      assert.equal((await rejects(call(ids.staff, "SELECT public.record_report_export($1, $2::jsonb)", [rep, f]))).code, code, rep);
    }
    await call(ids.admin, "SELECT public.record_report_export('won_vs_invoiced', '{}'::jsonb)");
  }
});

test("071: pipeline now — per currency, current value rule, late stage, no value; nothing mixed", async () => {
  await scenario(`${org(1)} ${lead(1, { created: at("2026-01-02") })}
    ${opp(1, { stage: "discovery", cur: "UGX", est: 1000000 })}
    ${opp(2, { stage: "proposal_submitted", cur: "UGX", est: 500000, conf: 600000, close: "2027-02-01" })}
    ${opp(3, { stage: "negotiation", cur: "USD", est: 2500, close: "2027-03-01" })}
    ${opp(4, { stage: "opened", cur: null })}
    ${opp(5, { stage: "won", cur: "UGX", est: 9e6, conf: 9e6, closedOn: "2026-06-01" })}
    ${opp(6, { business: "capture_films", stage: "discovery", cur: "UGX", est: 700000 })}`, async () => {
    const r = await call(ids.staff, "SELECT * FROM public.report_pipeline_now(NULL)");
    const ugx = pick(r, "stage", (x) => x.currency === "UGX").reduce((s, x) => s + num(x.amount), 0);
    assert.equal(ugx, 1000000 + 600000 + 700000, "confirmed value used when present; won excluded");
    assert.equal(num(pick(r, "stage", (x) => x.currency === "USD")[0].amount), 2500);
    assert.deepEqual(pick(r, "late_stage").map((x) => [x.currency, num(x.amount)]).sort(), [["UGX", 600000], ["USD", 2500]]);
    assert.equal(pick(r, "without_value")[0].n, 1);
    assert.ok(r.every((x) => x.currency === null || ["UGX", "USD"].includes(x.currency)));
    const cf = await call(ids.staff, "SELECT * FROM public.report_pipeline_now('capture_films')");
    assert.equal(pick(cf, "stage").length, 1);
    assert.equal(num(pick(cf, "stage")[0].amount), 700000);
  });
});

test("071: outcomes — reasons per currency; win rate excludes closed-without-decision; largest lists", async () => {
  await scenario(`${org(1)} ${lead(1, { created: at("2026-01-02") })}
    ${opp(1, { stage: "won", cur: "UGX", est: 1e6, conf: 1.2e6, closedOn: "2026-07-10", reason: "quality" })}
    ${opp(2, { stage: "won", cur: "USD", est: 3000, conf: 3000, closedOn: "2026-08-10" })}
    ${opp(3, { stage: "lost", cur: "UGX", est: 4e6, closedOn: "2026-09-01", reason: "competitor" })}
    ${opp(4, { stage: "closed", cur: "UGX", est: 2e6, closedOn: "2026-09-02", reason: "withdrawn" })}
    ${opp(5, { stage: "won", cur: "UGX", est: 5e6, conf: 5e6, closedOn: "2026-06-30" })}`, async () => {
    const r = await call(ids.staff, "SELECT * FROM public.report_outcomes('2026-07-01', '2026-12-31', NULL)");
    const wr = pick(r, "win_rate")[0];
    assert.deepEqual([wr.num, wr.den], [2, 3], "won 2 of won + lost 3; closed is not in the denominator");
    assert.equal(num(pick(r, "outcome", (x) => x.dim1 === "won" && x.currency === "UGX")[0].amount), 1200000);
    assert.equal(num(pick(r, "outcome", (x) => x.dim1 === "won" && x.currency === "USD")[0].amount), 3000);
    assert.equal(pick(r, "outcome", (x) => x.dim1 === "closed")[0].dim2, "withdrawn");
    assert.equal(pick(r, "largest_lost")[0].dim1, "OPP-2026-5003");
    assert.equal(pick(r, "largest_lost")[0].ref_id, OPP(3));
    assert.ok(!r.some((x) => x.dim1 === "OPP-2026-5005"), "closed before the period is left out");
  });
});

test("071: funnel — Kampala day boundaries, ever-qualified, still in progress is never a loss", async () => {
  // 21:30 UTC on 30 June is 00:30 on 1 July in Kampala: inside a period starting 1 July.
  await scenario(`${org(1, "hospitality")} ${org(2, null)}
    ${lead(1, { org: 1, source: "referral", created: "2026-06-30T21:30:00Z" })}
    ${lead(2, { org: 1, source: "referral", created: "2026-06-30T20:30:00Z" })}
    ${lead(3, { org: 2, source: "event", created: at("2026-07-05"), status: "disqualified", reason: "no_budget" })}
    ${lead(4, { org: 1, source: "referral", created: at("2026-07-06") })}
    ${lead(5, { org: 1, source: "event", created: at("2026-07-07") })}
    ${lead(6, { org: 1, source: "event", created: at("2026-07-08"), status: "on_hold", reason: "timing" })}
    INSERT INTO public.sales_lead_history (sales_lead_id, event, to_status, created_at) VALUES ('${LEAD(5)}', 'status_changed', 'qualified', '${at("2026-07-08")}');
    ${opp(1, { lead: 4, stage: "won", cur: "UGX", est: 1e6, conf: 1e6, closedOn: "2026-08-01" })}
    ${opp(2, { lead: 5, stage: "lost", cur: "UGX", est: 1e6, closedOn: "2026-08-02" })}
    ${opp(3, { lead: 1, stage: "discovery" })}`, async () => {
    const r = await call(ids.staff, "SELECT * FROM public.report_funnel('2026-07-01', '2026-07-31', NULL, 'source')");
    const v = (m, g) => pick(r, m, (x) => x.dim1 === g).reduce((s, x) => s + x.n, 0);
    assert.equal(v("created", "referral"), 2, "lead 1 (00:30 Kampala on 1 July) in; lead 2 (23:30 on 30 June) out");
    assert.equal(v("created", "event"), 3);
    assert.equal(v("qualified", "event"), 1, "ever qualified (history) counts, though the lead is not qualified now");
    assert.equal(v("opportunity", "referral"), 2);
    assert.equal(v("won", "referral"), 1);
    assert.equal(v("in_progress", "referral"), 1, "lead 1 has an open opportunity: in progress");
    assert.equal(v("in_progress", "event"), 1, "lead 6 is on hold: in progress, not lost");
    assert.equal(v("ended", "event"), 2, "lead 3 disqualified; lead 5's opportunity was lost");
    assert.equal(pick(r, "disqualified_reason")[0].dim2, "no_budget");
    const bySector = await call(ids.staff, "SELECT * FROM public.report_funnel('2026-07-01', '2026-07-31', NULL, 'sector')");
    assert.equal(pick(bySector, "created", (x) => x.dim1 === "unknown")[0].n, 1, "a lead whose organisation has no sector");
  });
});

test("071: stage-to-win evidence — per-stage threshold at its edges, distinct entries, no pooling; weighted forecast only where eligible", async () => {
  const today = kToday();
  const closed = addDays(today, -30);
  const old = addDays(today, -800);
  let sql = `${org(1)} ${lead(1, { created: at("2026-01-02") })}`;
  let i = 0;
  // concepts_hub: 40 decided (20 won, 20 lost) that went opened → proposal_submitted. Half entered
  // proposal_submitted twice: they must still count once. Width at 20/40 is 29.6 points: eligible.
  for (let k = 0; k < 40; k++) {
    i++; const st = k < 20 ? "won" : "lost";
    sql += opp(i, { stage: st, cur: "UGX", est: 1000, conf: st === "won" ? 1000 : null, closedOn: closed })
      + hist(i, "created", "opened", at(addDays(closed, -60)))
      + hist(i, "stage_changed", "proposal_submitted", at(addDays(closed, -30)))
      + (k % 2 ? hist(i, "stage_changed", "proposal_submitted", at(addDays(closed, -20))) : "")
      + hist(i, "stage_changed", st, at(closed));
  }
  // Not in the denominator: 5 closed without decision, 1 decided outside the 24-month look-back.
  for (let k = 0; k < 5; k++) {
    i++; sql += opp(i, { stage: "closed", cur: "UGX", closedOn: closed }) + hist(i, "created", "opened", at(addDays(closed, -9)))
      + hist(i, "stage_changed", "proposal_submitted", at(addDays(closed, -5)));
  }
  i++; sql += opp(i, { stage: "won", cur: "UGX", conf: 1000, closedOn: old }) + hist(i, "created", "opened", at(addDays(old, -9)))
    + hist(i, "stage_changed", "proposal_submitted", at(addDays(old, -5)));
  // creative_hub: 38 decided (19/19) at "opened": 38 ≥ 20 but the interval is 30.7 points wide.
  for (let k = 0; k < 38; k++) {
    i++; const st = k < 19 ? "won" : "lost";
    sql += opp(i, { business: "creative_hub", stage: st, cur: "UGX", conf: st === "won" ? 1000 : null, closedOn: closed })
      + hist(i, "created", "opened", at(addDays(closed, -9)));
  }
  // capture_films: 19 won (narrow interval, but below 20). academy: 20 won (eligible, rate 1).
  for (let k = 0; k < 19; k++) { i++; sql += opp(i, { business: "capture_films", stage: "won", cur: "UGX", conf: 1000, closedOn: closed }) + hist(i, "created", "opened", at(addDays(closed, -9))); }
  for (let k = 0; k < 20; k++) { i++; sql += opp(i, { business: "academy", stage: "won", cur: "UGX", conf: 1000, closedOn: closed }) + hist(i, "created", "opened", at(addDays(closed, -9))); }
  // Open opportunities for the forecast.
  const nextMonth = addDays(today, 35);
  const o1 = ++i; sql += opp(o1, { stage: "proposal_submitted", cur: "UGX", est: 1000000, close: nextMonth })
    + hist(o1, "created", "opened", at(addDays(today, -20))) + hist(o1, "stage_changed", "proposal_submitted", at(addDays(today, -10)));
  const o2 = ++i; sql += opp(o2, { stage: "discovery", cur: "USD", est: 1000, close: nextMonth })
    + hist(o2, "created", "opened", at(addDays(today, -20))) + hist(o2, "stage_changed", "discovery", at(addDays(today, -10)));
  const o3 = ++i; sql += opp(o3, { business: "creative_hub", stage: "opened", cur: "UGX", est: 2000000, close: nextMonth })
    + hist(o3, "created", "opened", at(addDays(today, -5)));

  await scenario(sql, async () => {
    const r = await call(ids.staff, "SELECT * FROM public.report_stage_win_rates(NULL)");
    const s = (b, st) => r.find((x) => x.business === b && x.stage === st);
    const ps = s("concepts_hub", "proposal_submitted");
    assert.deepEqual([ps.won, ps.lost, ps.decided, ps.closed_without_decision, ps.still_open], [20, 20, 40, 5, 1]);
    assert.equal(ps.eligible, true);
    assert.equal(num(ps.rate), 0.5);
    assert.ok(num(ps.ci_upper) - num(ps.ci_lower) <= 0.30);
    const disc = s("concepts_hub", "discovery");
    assert.equal(disc.eligible, false);
    assert.equal(disc.rate, null);
    assert.match(disc.reason, /Not enough history: 0 decided \(20 needed\)/);
    const ch = s("creative_hub", "opened");
    assert.deepEqual([ch.decided, ch.eligible, ch.rate], [38, false, null]);
    assert.match(ch.reason, /Too uncertain: 95% range \d+%–\d+% is wider than 30 points/);
    const cf = s("capture_films", "opened");
    assert.deepEqual([cf.decided, cf.eligible], [19, false], "19 all-won: narrow interval but below the floor");
    assert.match(cf.reason, /19 decided \(20 needed\)/);
    const ac = s("academy", "opened");
    assert.deepEqual([ac.decided, ac.eligible, num(ac.rate)], [20, true, 1]);
    // No pooling: the concepts_hub rate never appears for creative_hub, nor across stages.
    assert.equal(s("creative_hub", "proposal_submitted").decided, 0);

    const f = await call(ids.staff, "SELECT * FROM public.report_forecast(NULL, 6)");
    assert.ok(pick(f, "month").length >= 2, "the unweighted forecast is always there");
    assert.deepEqual(pick(f, "weighted_total").map((x) => [x.currency, num(x.amount)]), [["UGX", 500000]]);
    const nw = pick(f, "not_weighted").map((x) => [x.currency, x.n, num(x.amount)]).sort();
    assert.deepEqual(nw, [["UGX", 1, 2000000], ["USD", 1, 1000]], "ineligible stages are left unweighted, not estimated");
    const cov = pick(f, "coverage")[0];
    assert.deepEqual([cov.num, cov.den], [1, 3]);
    // With only creative_hub (no eligible stage) there is no weighted figure at all.
    const fc = await call(ids.staff, "SELECT * FROM public.report_forecast('creative_hub', 6)");
    assert.equal(pick(fc, "weighted_total").length, 0);
    assert.equal(pick(fc, "month").length, 1);
  });
});

test("071: Wilson interval values", async () => {
  const w = async (k, n) => (await db.query("SELECT * FROM public.report_wilson($1, $2)", [k, n])).rows[0];
  const a = await w(10, 20);
  assert.ok(Math.abs(num(a.lower) - 0.2993) < 0.001 && Math.abs(num(a.upper) - 0.7007) < 0.001);
  const b = await w(20, 40);
  assert.ok(num(b.upper) - num(b.lower) <= 0.30 && num(b.upper) - num(b.lower) > 0.29);
  const c = await w(19, 38);
  assert.ok(num(c.upper) - num(c.lower) > 0.30);
  const d = await w(20, 20);
  assert.equal(num(d.upper), 1);
  assert.equal((await w(0, 0)).lower, null);
});

test("071: stage times and stalls from history", async () => {
  const today = kToday();
  await scenario(`${org(1)} ${lead(1, { created: at("2026-01-02") })}
    ${opp(1, { stage: "won", cur: "UGX", conf: 1000, closedOn: "2026-08-20" })}
    ${hist(1, "created", "opened", at("2026-08-01"))} ${hist(1, "stage_changed", "discovery", at("2026-08-05"))}
    ${hist(1, "stage_changed", "won", at("2026-08-20"))}
    ${opp(2, { stage: "discovery" })} ${hist(2, "created", "opened", at(addDays(today, -100)))}
    ${hist(2, "stage_changed", "discovery", at(addDays(today, -65)))}
    ${opp(3, { stage: "discovery" })} ${hist(3, "created", "discovery", at(addDays(today, -2)))}`, async () => {
    const r = await call(ids.staff, "SELECT * FROM public.report_stage_times('2026-08-01', '2026-08-31', NULL)");
    assert.equal(num(pick(r, "stage_time", (x) => x.dim1 === "opened")[0].median_days), 4);
    assert.equal(num(pick(r, "stage_time", (x) => x.dim1 === "discovery")[0].median_days), 15);
    assert.ok(!pick(r, "stage_time").some((x) => x.dim1 === "won"), "terminal stages have no duration");
    const stalled = Object.fromEntries(pick(r, "stalled").map((x) => [x.dim1, [x.n, x.den]]));
    assert.deepEqual(stalled, { 30: [1, 2], 60: [1, 2], 90: [0, 2] });
    assert.deepEqual([pick(r, "no_recent_activity")[0].n, pick(r, "no_recent_activity")[0].den], [2, 2]);
  });
});

test("071: tenders — rates, reasons, values per own currency, linked pair counted once", async () => {
  const T = (i) => uid("3d000000-0000", i);
  const tender = (i, cols) => {
    const base = { id: `'${T(i)}'`, reference: `'TND-2026-${7000 + i}'`, tender_type: "'rfq'", title: `'Report test tender ${i}'`,
      organization_id: `'${ORG(1)}'`, source: "'email_invitation'", created_at: `'${at("2026-07-02")}'`, ...cols };
    return `INSERT INTO public.tenders (${Object.keys(base).join(", ")}) VALUES (${Object.values(base).join(", ")});
      INSERT INTO public.tender_businesses (tender_id, business) VALUES ('${T(i)}', 'concepts_hub');`;
  };
  const decided = (d) => ({ owner_id: `'${ids.staff}'`, submission_deadline_at: `'${at(d, "17:00")}'`, decision: "'bid'",
    decided_by: `'${ids.admin}'`, decided_at: `'${at(addDays(d, -10))}'`, decided_by_owner: "false", decision_note: "'Bid on it (test)'" });
  const submittedCols = (d, bidCur, bid) => ({ ...decided(d), bid_value: bid, bid_currency: `'${bidCur}'`,
    submission_approved_by: `'${ids.admin}'`, submission_approved_at: `'${at(addDays(d, -2))}'`, approved_by_owner: "false",
    submitted_at: `'${at(d, "15:00")}'`, submitted_by: `'${ids.staff}'`, submission_method: "'email'" });
  await scenario(`${org(1, "education")} ${lead(1, { created: at("2026-01-02") })}
    ${opp(1, { stage: "discovery", cur: "UGX", est: 9000000 })}
    ${tender(1, { estimated_value: 5000000, estimated_currency: "'UGX'", value_basis: "'issuer_budget'", related_opportunity_id: `'${OPP(1)}'` })}
    ${tender(2, { estimated_value: 800, estimated_currency: "'USD'", value_basis: "'our_estimate'" })}
    ${tender(3, { ...decided("2026-07-20"), status: "'no_bid'", decision: "'no_bid'", status_reason: "'value_too_low'" })}
    ${tender(4, { ...submittedCols("2026-07-25", "USD", 3000), status: "'awarded'", outcome_on: "'2026-08-10'",
      awarded_value: 2800, awarded_currency: "'USD'", win_factors: "ARRAY['price','quality']" })}
    ${tender(5, { ...submittedCols("2026-07-26", "UGX", 4000000), status: "'not_awarded'", outcome_on: "'2026-08-12'",
      status_reason: "'price'" })}`, async () => {
    const r = await call(ids.staff, "SELECT * FROM public.report_tenders('2026-07-01', '2026-08-31', NULL)");
    const one = (m) => pick(r, m)[0];
    assert.deepEqual([one("bid_rate").num, one("bid_rate").den], [2, 3]);
    assert.deepEqual([one("win_rate").num, one("win_rate").den], [1, 2]);
    assert.equal(one("no_bid_reason").dim1, "value_too_low");
    assert.equal(one("not_awarded_reason").dim1, "price");
    assert.deepEqual(pick(r, "win_factor").map((x) => x.dim1).sort(), ["price", "quality"]);
    assert.deepEqual([one("late_submission").num, one("late_submission").den], [2, 2], "both submitted 2 hours before the deadline");
    assert.deepEqual(pick(r, "value_estimated").map((x) => [x.currency, num(x.amount)]).sort(), [["UGX", 5000000], ["USD", 800]]);
    assert.deepEqual(pick(r, "value_awarded").map((x) => [x.currency, num(x.amount)]), [["USD", 2800]]);
    assert.equal(pick(r, "by_sector")[0].dim1, "education");
    // Linked pair: 1 open opportunity + 2 open tenders, one of them linked to it = 2 pursuits.
    assert.deepEqual([one("linked_to_opportunity").n, one("linked_to_opportunity").den], [1, 2]);
    assert.equal(one("open_pursuits").n, 2);
    // Tender values are never added to opportunity values: no tender row carries the opportunity's 9,000,000.
    assert.ok(!r.some((x) => num(x.amount) === 9000000 || num(x.amount) === 14000000));
  });
});

test("071: proposals — acceptance rate, accepted value from the accepted version, durations", async () => {
  const P = (i) => uid("4e000000-0000", i);
  const prop = (i, status, { cur = "UGX", total = 1000, accepted = null, created = at("2026-07-03") } = {}) => `
    INSERT INTO public.proposals (id, reference, organization_id, opportunity_id, business, title, doc_type, status, currency,
        current_version, accepted_version, accepted_at, accepted_by_name, declined_reason, created_at)
      VALUES ('${P(i)}', 'PRO-2026-${8000 + i}', '${ORG(1)}', '${OPP(1)}', 'concepts_hub', 'Report test proposal ${i}', 'quotation',
        '${status}', '${cur}', 1, ${accepted ?? "NULL"}, ${accepted ? `'${created}'` : "NULL"}, ${accepted ? "'Client (test)'" : "NULL"},
        ${status === "declined" ? "'price'" : "NULL"}, '${created}');
    INSERT INTO public.proposal_versions (proposal_id, version, subtotal, discount_total, tax_amount, total, valid_until, approved_at,
        approved_by, approved_by_owner)
      VALUES ('${P(i)}', 1, ${total}, 0, 0, ${total}, '2026-07-30', '${created}', '${ids.admin}', false);`;
  const ph = (i, ev, ts) => `INSERT INTO public.proposal_history (proposal_id, event, created_at) VALUES ('${P(i)}', '${ev}', '${ts}');`;
  await scenario(`${org(1)}
    ${prop(1, "accepted", { total: 2500000, accepted: 1 })} ${ph(1, "submitted", at("2026-07-03"))} ${ph(1, "approved", at("2026-07-05"))}
    ${ph(1, "sent", at("2026-07-06"))} ${ph(1, "accepted", at("2026-07-16"))}
    ${prop(2, "declined")} ${prop(3, "sent")} ${prop(4, "accepted", { cur: "USD", total: 900, accepted: 1 })}`, async () => {
    const r = await call(ids.staff, "SELECT * FROM public.report_proposals('2026-07-01', '2026-07-31', NULL)");
    const a = pick(r, "acceptance_rate")[0];
    assert.deepEqual([a.num, a.den], [2, 3]);
    assert.deepEqual(pick(r, "accepted_value").map((x) => [x.currency, num(x.amount)]).sort(), [["UGX", 2500000], ["USD", 900]]);
    assert.equal(num(pick(r, "time_to_approval")[0].median_days), 2);
    assert.equal(num(pick(r, "time_to_response")[0].median_days), 10);
    if (kToday() > "2026-07-30") assert.equal(pick(r, "expired_unanswered")[0].n, 1);
  });
});

test("071: activity — per owner only for administrators; staff owner filter ignored; more than 1,000 rows aggregated", async () => {
  const A = (i) => uid("5f000000-0000", i);
  await scenario(`INSERT INTO public.activities (id, reference, kind, status, subject, owner_id, business, occurred_at, completed_at, outcome)
      SELECT ('5f000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'ACT-2026-' || lpad((20000 + g)::text, 5, '0'),
        CASE WHEN g % 2 = 0 THEN 'call' ELSE 'meeting' END, 'completed', 'Report test activity (test)',
        CASE WHEN g <= 1000 THEN '${ids.staff}'::uuid ELSE '${STAFF2}'::uuid END, 'concepts_hub',
        '2026-07-15T09:00:00+03:00', '2026-07-15T09:00:00+03:00', 'Done (test)'
      FROM generate_series(1, 1200) g;
    INSERT INTO public.activities (id, reference, kind, status, subject, owner_id, business, due_on, due_at)
      VALUES ('${A(9999)}', 'ACT-2026-99999', 'task', 'planned', 'Overdue test task', '${ids.staff}', 'concepts_hub', '2026-01-02', '2026-01-02T09:00:00+03:00');
    UPDATE public.activities SET archived_at = now(), archive_reason = 'Logged in error (test)' WHERE id = '5f000000-0000-4000-8000-000000000001';
    INSERT INTO public.activities (id, reference, kind, status, subject, owner_id, business, occurred_at, completed_at, outcome)
      VALUES ('${A(9998)}', 'ACT-2026-99998', 'call', 'completed', 'Extra call (test)', '${ids.staff}', 'concepts_hub',
        '2026-07-20T09:00:00+03:00', '2026-07-20T09:00:00+03:00', 'Done (test)');`,
  async () => {
    const s = await call(ids.staff, "SELECT * FROM public.report_activity('2026-07-01', '2026-07-31', NULL, $1)", [STAFF2]);
    assert.equal(pick(s, "completed").reduce((t, x) => t + x.n, 0), 1200, "1,200 counted (one archived left out, one added): aggregated in the database");
    assert.equal(pick(s, "by_owner").length, 0, "staff get no per-person figures");
    assert.equal(pick(s, "note")[0].dim1, "owner_filter_ignored");
    assert.equal(pick(s, "overdue")[0].n, 1);
    const a = await call(ids.admin, "SELECT * FROM public.report_activity('2026-07-01', '2026-07-31', NULL, NULL)");
    assert.deepEqual(pick(a, "by_owner").map((x) => [x.dim1, x.n]).sort(), [["First Staff", 1000], ["Second Staff", 200]]);
    const a2 = await call(ids.admin, "SELECT * FROM public.report_activity('2026-07-01', '2026-07-31', NULL, $1)", [STAFF2]);
    assert.equal(pick(a2, "completed").reduce((t, x) => t + x.n, 0), 200, "administrators may filter by owner");
  });
});

test("071: won versus invoiced — issued and draft invoices apart, currencies never added", async () => {
  const PJ = uid("6a000000-0000", 1);
  await scenario(`${org(1)} ${lead(1, { created: at("2026-01-02") })}
    ${opp(1, { stage: "won", cur: "UGX", est: 1e6, conf: 1e6, closedOn: "2026-07-10" })}
    ${opp(2, { stage: "won", cur: "USD", est: 500, conf: 500, closedOn: "2026-07-11" })}
    UPDATE public.opportunities SET business = 'concepts_hub' WHERE id = '${OPP(2)}';
    INSERT INTO public.projects (id, client_id, title, opportunity_id) VALUES ('${PJ}', '${ids.c1}', 'Report test project', '${OPP(1)}');
    INSERT INTO public.invoices (client_id, invoice_number, status, total, currency, project_id) VALUES
      ('${ids.c1}', 'SCH-T-1', 'sent', 400000, 'UGX', '${PJ}'),
      ('${ids.c1}', 'SCH-T-2', 'paid', 100000, 'UGX', '${PJ}'),
      ('${ids.c1}', 'SCH-T-3', 'draft', 500000, 'UGX', '${PJ}'),
      ('${ids.c1}', 'SCH-T-4', 'cancelled', 999, 'UGX', '${PJ}'),
      ('${ids.c1}', 'SCH-T-5', 'sent', 50, 'USD', '${PJ}');`, async () => {
    const r = await call(ids.admin, "SELECT * FROM public.report_won_vs_invoiced('2026-07-01', '2026-07-31', NULL)");
    assert.equal(pick(r, "won").length, 2);
    assert.equal(pick(r, "won", (x) => x.ref_id === OPP(1))[0].n, 1, "one linked project");
    const inv = pick(r, "invoiced", (x) => x.ref_id === OPP(1)).map((x) => [x.currency, x.n, num(x.amount)]).sort();
    assert.deepEqual(inv, [["UGX", 2, 500000], ["USD", 1, 50]], "issued only; the USD invoice is kept apart");
    assert.deepEqual(pick(r, "draft_invoices").map((x) => [x.currency, num(x.amount)]), [["UGX", 500000]]);
    assert.equal(pick(r, "invoiced", (x) => x.ref_id === OPP(2)).length, 0, "not handed over: nothing invoiced");
    // The approved definition (plan §6.1): invoiced = every non-cancelled invoice = issued + draft, per currency.
    const totals = withInvoicedTotals(r).filter((x) => x.metric === "invoiced_total" && x.ref_id === OPP(1)).map((x) => [x.currency, x.n, num(x.amount)]);
    assert.deepEqual(totals.sort(), [["UGX", 3, 1000000], ["USD", 1, 50]], "sent + paid + draft; the cancelled 999 is not counted");
  });
});

test("071: archive rule — a record is left out only by its own archive flag, never by its parent's", async () => {
  // Leads, activities, tenders, proposals and library documents have their own archive flag and are left out when
  // archived (as on their list pages). Opportunities have none, so they are always counted, even when their lead or
  // organisation is archived (the pipeline list shows them too).
  const T = uid("3d000000-0000", 90);
  const P = uid("4e000000-0000", 90);
  await scenario(`${org(1)} ${org(2)}
    ${lead(1, { org: 1, created: at("2026-07-03") })} ${lead(2, { org: 2, created: at("2026-07-04") })}
    ${opp(1, { lead: 1, stage: "won", cur: "UGX", conf: 1000, closedOn: "2026-07-10" })}
    ${opp(2, { lead: 2, org: 2, stage: "discovery", cur: "UGX", est: 5000 })}
    UPDATE public.sales_leads SET archived_at = now() WHERE id = '${LEAD(1)}';
    UPDATE public.organizations SET archived_at = now() WHERE id = '${ORG(2)}';
    INSERT INTO public.tenders (id, reference, tender_type, title, organization_id, source, created_at, archived_at, archive_reason)
      VALUES ('${T}', 'TND-2026-7090', 'rfq', 'Archived tender (test)', '${ORG(1)}', 'email_invitation', '${at("2026-07-05")}', now(), 'Entered twice (test)');
    INSERT INTO public.tender_businesses (tender_id, business) VALUES ('${T}', 'concepts_hub');
    INSERT INTO public.proposals (id, reference, organization_id, opportunity_id, business, title, doc_type, status, currency, current_version,
        created_at, archived_at, archive_reason)
      VALUES ('${P}', 'PRO-2026-8090', '${ORG(1)}', '${OPP(1)}', 'concepts_hub', 'Archived proposal (test)', 'quotation', 'draft', 'UGX', 1,
        '${at("2026-07-06")}', now(), 'Entered twice (test)');`, async () => {
    const P2 = ["2026-07-01", "2026-07-31"];
    const fun = await call(ids.staff, "SELECT * FROM public.report_funnel($1, $2, NULL, 'business')", P2);
    assert.equal(pick(fun, "created").reduce((t, x) => t + x.n, 0), 1, "the archived lead is left out of the cohort");
    const out = await call(ids.staff, "SELECT * FROM public.report_outcomes($1, $2, NULL)", P2);
    assert.equal(pick(out, "outcome", (x) => x.dim1 === "won")[0].n, 1, "its won opportunity still counts (no archive of its own)");
    const pipe = await call(ids.staff, "SELECT * FROM public.report_pipeline_now(NULL)");
    assert.equal(pick(pipe, "stage").reduce((t, x) => t + x.n, 0), 1, "an archived organisation's open opportunity still counts");
    const ten = await call(ids.staff, "SELECT * FROM public.report_tenders($1, $2, NULL)", P2);
    assert.equal(pick(ten, "by_status").length, 0, "the archived tender is left out");
    const pro = await call(ids.staff, "SELECT * FROM public.report_proposals($1, $2, NULL)", P2);
    assert.equal(pick(pro, "by_status").length, 0, "the archived proposal is left out");
  });
});

test("071: every report function leaves every table unchanged", async () => {
  const fingerprint = async () => (await db.query(`SELECT string_agg(t.tablename || ':' || (xpath('/row/n/text()',
      query_to_xml(format('SELECT count(*) AS n FROM public.%I', t.tablename), false, true, '')))[1]::text, ',' ORDER BY t.tablename) AS f
    FROM pg_tables t WHERE t.schemaname = 'public'`)).rows[0].f;
  const before = await fingerprint();
  for (const who of [ids.admin, ids.staff]) {
    await call(who, "SELECT * FROM public.report_pipeline_now(NULL)");
    await call(who, "SELECT * FROM public.report_stage_win_rates(NULL)");
    await call(who, "SELECT * FROM public.report_forecast(NULL, 12)");
    for (const fn of ["report_outcomes", "report_stage_times", "report_tenders", "report_proposals"]) {
      await call(who, `SELECT * FROM public.${fn}('2026-01-01', '2026-12-31', NULL)`);
    }
    await call(who, "SELECT * FROM public.report_funnel('2026-01-01', '2026-12-31', NULL, 'business')");
    await call(who, "SELECT * FROM public.report_activity('2026-01-01', '2026-12-31', NULL, NULL)");
  }
  await call(ids.admin, "SELECT * FROM public.report_won_vs_invoiced('2026-01-01', '2026-12-31', NULL)");
  assert.equal(await fingerprint(), before);
});

test("071: rollback removes the functions and indexes, keeps data, and the migration re-applies", async () => {
  await db.exec("BEGIN");
  try {
    await db.exec(DOWN("071_reports"));
    const left = (await db.query(`SELECT count(*)::int n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND (p.proname LIKE 'report\\_%' OR p.proname = 'record_report_export')`)).rows[0].n;
    assert.equal(left, 0);
    assert.equal((await db.query(`SELECT count(*)::int n FROM pg_indexes WHERE indexname IN
      ('opportunities_actual_close_idx', 'opportunity_history_event_idx', 'activities_status_occurred_idx')`)).rows[0].n, 0);
    // The file is one BEGIN … COMMIT block; run its body inside this test's transaction.
    await db.exec(UP("071_reports").replace(/^\s*BEGIN;/m, "").replace(/\bCOMMIT;\s*$/i, ""));
    await call(ids.staff, "SELECT * FROM public.report_pipeline_now(NULL)");
  } finally {
    await db.exec("ROLLBACK");
  }
});
