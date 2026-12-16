-- Phase 7, before approving migration 071 for production: how big are the three tables it indexes?
-- For the owner to run in the production SQL editor. Read only: it changes nothing and is rolled back.
-- Tables that do not exist yet (Phases 4–6 not applied) show as "not present".
BEGIN READ ONLY;
SELECT t.name,
  CASE WHEN to_regclass('public.' || t.name) IS NULL THEN 'not present'
       ELSE (SELECT c.reltuples::bigint::text FROM pg_class c WHERE c.oid = to_regclass('public.' || t.name)) END AS estimated_rows,
  CASE WHEN to_regclass('public.' || t.name) IS NULL THEN NULL
       ELSE pg_size_pretty(pg_total_relation_size(to_regclass('public.' || t.name))) END AS total_size
FROM (VALUES ('opportunities'), ('opportunity_history'), ('activities')) AS t(name)
ORDER BY 1;
ROLLBACK;
-- Reading the result (see docs/CLIENT-ACQUISITION-PHASE-7.md, "Index build and write blocking"):
-- local timings were about 0.2 s (opportunities) and 1.3 s (history, activities) at 500,000 rows each.
-- Below about 500,000 rows per table, writes to these tables would pause for a second or two at most
-- while 071 runs. Far above that, ask for 071's indexes to be built CONCURRENTLY in a separate step.
