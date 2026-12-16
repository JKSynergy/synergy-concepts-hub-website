// Phase 7: how long migration 071's three CREATE INDEX statements take at different table sizes.
// Local only (PGlite, in memory). It never connects to DEV or production. PGlite is single-threaded
// WebAssembly and usually slower than a managed Postgres server, so these are upper-bound estimates.
// While each index builds, its table accepts reads but blocks INSERT, UPDATE and DELETE (SHARE lock),
// and 071 holds those locks until its transaction commits.
//
//   node scripts/phase7-index-timing.mjs [rows...]      default: 10000 100000 500000
import { createDb } from "../tests/helpers/db.mjs";

const sizes = process.argv.slice(2).map(Number).filter((n) => n > 0);
const ROWS = sizes.length ? sizes : [10000, 100000, 500000];
const INDEXES = [
  ["opportunities", "CREATE INDEX t_close ON public.opportunities (actual_close_on) WHERE actual_close_on IS NOT NULL", "DROP INDEX t_close"],
  ["opportunity_history", "CREATE INDEX t_event ON public.opportunity_history (event, created_at)", "DROP INDEX t_event"],
  ["activities", "CREATE INDEX t_status ON public.activities (status, occurred_at)", "DROP INDEX t_status"],
];

const db = await createDb({ upTo: "070_proposal_documents.sql" });
await db.exec(`INSERT INTO auth.users (id, email) VALUES ('00000000-0000-0000-0000-0000000000b1', 'timing@example.test');
  INSERT INTO public.organizations (id, name) VALUES ('00000000-0000-0000-0000-00000000aaaa', 'Timing Org (test)');
`);
const results = [];
let have = 0;
for (const n of ROWS.sort((a, b) => a - b)) {
  await db.exec("SET session_replication_role = replica");
  await db.exec(`
    INSERT INTO public.sales_leads (id, reference, title, source, organization_id)
      SELECT ('00000000-0000-0000-0000-' || lpad(to_hex(g), 12, '0'))::uuid, 'LD-2026-' || lpad(g::text, 7, '0'),
        'Timing lead (test)', 'referral', '00000000-0000-0000-0000-00000000aaaa'
      FROM generate_series(${have + 1}, ${n}) g;
    INSERT INTO public.opportunities (id, reference, sales_lead_id, business, organization_id, title, stage, outcome_reason,
        value_status, confirmed_value, currency, actual_close_on, closed_at, created_at)
      SELECT gen_random_uuid(), 'OPP-2026-' || lpad(g::text, 7, '0'), ('00000000-0000-0000-0000-' || lpad(to_hex(g), 12, '0'))::uuid,
        (ARRAY['concepts_hub','capture_films','creative_hub','academy'])[1 + g % 4], '00000000-0000-0000-0000-00000000aaaa',
        'Timing opportunity (test)', CASE WHEN g % 3 = 0 THEN 'won' ELSE 'opened' END, CASE WHEN g % 3 = 0 THEN 'price' END,
        CASE WHEN g % 3 = 0 THEN 'confirmed' ELSE 'unknown' END, CASE WHEN g % 3 = 0 THEN 1000 END, CASE WHEN g % 3 = 0 THEN 'UGX' END,
        CASE WHEN g % 3 = 0 THEN DATE '2024-01-01' + (g % 900) END, CASE WHEN g % 3 = 0 THEN now() END, now()
      FROM generate_series(${have + 1}, ${n}) g;
    INSERT INTO public.opportunity_history (opportunity_id, event, to_stage, created_at)
      SELECT o.id, (ARRAY['created','stage_changed','value_changed'])[1 + (row_number() OVER ()) % 3], 'discovery', now() - (random() * interval '700 days')
      FROM (SELECT id FROM public.opportunities ORDER BY id LIMIT ${n - have} OFFSET ${have}) o;
    INSERT INTO public.activities (id, reference, kind, status, subject, owner_id, occurred_at, completed_at, outcome)
      SELECT gen_random_uuid(), 'ACT-2026-' || lpad(g::text, 7, '0'), 'note', 'completed', 'Timing activity (test)',
        '00000000-0000-0000-0000-0000000000b1', now() - (g % 700) * interval '1 day', now() - (g % 700) * interval '1 day', 'Done (test)'
      FROM generate_series(${have + 1}, ${n}) g;`);
  await db.exec("SET session_replication_role = origin; ANALYZE");
  have = n;
  for (const [table, create, drop] of INDEXES) {
    const t0 = performance.now();
    await db.exec(create);
    const ms = performance.now() - t0;
    await db.exec(drop);
    results.push({ rows: n, table, ms: Math.round(ms) });
    console.log(`${String(n).padStart(8)} rows  ${table.padEnd(20)} ${Math.round(ms)} ms`);
  }
}
await db.close?.();
