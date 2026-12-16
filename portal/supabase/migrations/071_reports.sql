-- ============================================================================
-- Migration 071: Business development reports (Client Acquisition, Phase 7)
-- SCH Portal / Synergy Concepts Hub
--
-- Read-only report functions for /admin/insights, an audited export record and
-- three supporting indexes. No table is created or changed (plan §5, R2).
--
-- Every report function is SECURITY INVOKER: it runs as the caller, so the
-- existing read policies (is_staff() on every business development table;
-- can_access_finance() on invoices) decide what is counted. Each also refuses
-- anyone who is not admin or staff with 42501, so finance and clients get a
-- clear refusal instead of empty figures (plan §6.1, R3, Q7).
--
-- Rules kept from earlier phases:
--   * Amounts are always grouped by currency; nothing is converted (R4, Q1).
--   * Pipeline, forecast, won, tender and proposal values are estimates, not
--     revenue (Phase 3 §7). Revenue stays in the finance reports.
--   * Tender values are never added to opportunity values (Phase 5 §15, R5).
--   * Every rate is returned with its numerator and denominator (R7).
--   * Period boundaries are Kampala days (Africa/Kampala).
--
-- Most functions return the same small row shape:
--   metric      what the row measures (fixed names, listed per function)
--   dim1, dim2  labels (a stage, a reason, a month, a reference, ...)
--   currency    'UGX' or 'USD' for amounts; NULL when there is no amount
--   n           a count
--   amount      a sum of money in that currency (or a single value)
--   num, den    numerator and denominator of a rate
--   median_days, avg_days  durations in days
--   ref_id      the record a row points at, for links (opportunity, owner)
--
--   report_pipeline_now(p_business)
--   report_stage_win_rates(p_business)              evidence per stage (§8.2.1)
--   report_forecast(p_business, p_months)           unweighted, plus weighted
--                                                   only for eligible stages
--   report_funnel(p_from, p_to, p_business, p_dimension)
--   report_outcomes(p_from, p_to, p_business)
--   report_stage_times(p_from, p_to, p_business)
--   report_tenders(p_from, p_to, p_business)
--   report_proposals(p_from, p_to, p_business)
--   report_activity(p_from, p_to, p_business, p_owner)  per owner: admin only
--   report_won_vs_invoiced(p_from, p_to, p_business)    admin only
--   record_report_export(p_report, p_filters)       SECURITY DEFINER: audit only
-- ============================================================================

BEGIN;

-- 1. Indexes (plan §6.2; none of these exists yet) ------------------------------------------
CREATE INDEX IF NOT EXISTS opportunities_actual_close_idx ON public.opportunities (actual_close_on)
  WHERE actual_close_on IS NOT NULL;
CREATE INDEX IF NOT EXISTS opportunity_history_event_idx ON public.opportunity_history (event, created_at);
CREATE INDEX IF NOT EXISTS activities_status_occurred_idx ON public.activities (status, occurred_at);

-- 2. Shared helpers (pure; callable because invoker functions run as the caller) -------------

-- Kampala "today".
CREATE OR REPLACE FUNCTION public.report_today()
RETURNS DATE
LANGUAGE sql STABLE
SET search_path = public
AS $$ SELECT (now() AT TIME ZONE 'Africa/Kampala')::date $$;

-- The instant a Kampala day starts.
CREATE OR REPLACE FUNCTION public.report_day_start(p_day DATE)
RETURNS TIMESTAMPTZ
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$ SELECT (p_day::timestamp AT TIME ZONE 'Africa/Kampala') $$;

-- 95% Wilson score interval for k successes in n trials (plan §8.2.1).
CREATE OR REPLACE FUNCTION public.report_wilson(p_k INTEGER, p_n INTEGER, OUT lower NUMERIC, OUT upper NUMERIC)
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
DECLARE
  z CONSTANT NUMERIC := 1.959964;
  p NUMERIC; d NUMERIC; c NUMERIC; h NUMERIC;
BEGIN
  IF p_n IS NULL OR p_n <= 0 THEN lower := NULL; upper := NULL; RETURN; END IF;
  p := p_k::numeric / p_n;
  d := 1 + z * z / p_n;
  c := (p + z * z / (2 * p_n)) / d;
  h := z * sqrt(p * (1 - p) / p_n + z * z / (4.0 * p_n * p_n)) / d;
  lower := greatest(0, c - h);
  upper := least(1, c + h);
END;
$$;

-- Checks shared by the dated reports. Refusals: 42501 for the role, 22023 for bad input.
CREATE OR REPLACE FUNCTION public.report_check(p_from DATE, p_to DATE, p_business TEXT)
RETURNS void
LANGUAGE plpgsql STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Only Synergy staff can see business development reports' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_from IS NOT NULL OR p_to IS NOT NULL THEN
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'The period needs a start on or before its end' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_to - p_from > 366 * 5 THEN
      RAISE EXCEPTION 'The period can be at most five years' USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;
  IF p_business IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.business_units WHERE code = p_business) THEN
    RAISE EXCEPTION 'Unknown business' USING ERRCODE = 'invalid_parameter_value';
  END IF;
END;
$$;

-- 3. Pipeline now (plan §8.1) ----------------------------------------------------------------
-- metrics: stage (dim1 stage, dim2 business, per currency; currency NULL = no value),
--          late_stage (per currency), without_value (n)
CREATE OR REPLACE FUNCTION public.report_pipeline_now(p_business TEXT DEFAULT NULL)
RETURNS TABLE (metric TEXT, dim1 TEXT, dim2 TEXT, currency TEXT, n INTEGER, amount NUMERIC,
  num INTEGER, den INTEGER, median_days NUMERIC, avg_days NUMERIC, ref_id UUID)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  PERFORM public.report_check(NULL, NULL, p_business);
  RETURN QUERY
  WITH o AS (
    SELECT op.stage, op.business,
      CASE WHEN op.value_status = 'unknown' THEN NULL ELSE op.currency END AS cur,
      CASE WHEN op.value_status = 'unknown' THEN NULL ELSE coalesce(op.confirmed_value, op.estimated_value) END AS val
    FROM public.opportunities op
    WHERE op.outcome = 'open' AND (p_business IS NULL OR op.business = p_business)
  )
  SELECT 'stage'::text, o.stage, o.business, o.cur, count(*)::int, sum(o.val), NULL::int, NULL::int, NULL::numeric, NULL::numeric, NULL::uuid
    FROM o GROUP BY o.stage, o.business, o.cur
  UNION ALL
  SELECT 'late_stage', NULL, NULL, o.cur, count(*)::int, sum(o.val), NULL, NULL, NULL, NULL, NULL
    FROM o WHERE o.cur IS NOT NULL
      AND o.stage IN ('proposal_submitted', 'follow_up', 'negotiation', 'decision_pending')
    GROUP BY o.cur
  UNION ALL
  SELECT 'without_value', NULL, NULL, NULL, count(*)::int, NULL, NULL, NULL, NULL, NULL, NULL
    FROM o WHERE o.cur IS NULL;
END;
$$;

-- 4. Historical stage-to-win evidence (plan §8.2.1, R6 as refined, Q4) ----------------------
-- For each business and open stage: of the opportunities that reached the stage
-- and were decided (won or lost) within the last 24 months, the share won.
-- Eligible only with at least 20 decided AND a 95% Wilson interval no wider than
-- 30 points. No rate is returned for an ineligible stage.
CREATE OR REPLACE FUNCTION public.report_stage_win_rates(p_business TEXT DEFAULT NULL)
RETURNS TABLE (business TEXT, stage TEXT, stage_position INTEGER, won INTEGER, lost INTEGER,
  closed_without_decision INTEGER, still_open INTEGER, decided INTEGER, rate NUMERIC,
  ci_lower NUMERIC, ci_upper NUMERIC, eligible BOOLEAN, reason TEXT)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_since DATE := (public.report_today() - INTERVAL '24 months')::date;
BEGIN
  PERFORM public.report_check(NULL, NULL, p_business);
  RETURN QUERY
  WITH reached AS (
    -- An opportunity counts at most once per stage it entered.
    SELECT DISTINCT h.opportunity_id, h.to_stage AS stage
    FROM public.opportunity_history h
    WHERE h.event IN ('created', 'stage_changed', 'reopened') AND h.to_stage IS NOT NULL
  ),
  ev AS (
    SELECT op.business AS b, r.stage AS s,
      count(*) FILTER (WHERE op.outcome = 'won' AND op.actual_close_on >= v_since)::int AS w,
      count(*) FILTER (WHERE op.outcome = 'lost' AND op.actual_close_on >= v_since)::int AS l,
      count(*) FILTER (WHERE op.outcome = 'closed' AND op.actual_close_on >= v_since)::int AS c,
      count(*) FILTER (WHERE op.outcome = 'open')::int AS o
    FROM reached r JOIN public.opportunities op ON op.id = r.opportunity_id
    WHERE p_business IS NULL OR op.business = p_business
    GROUP BY op.business, r.stage
  ),
  grid AS (
    SELECT bu.code AS b, st.code AS s, st.position::int AS pos
    FROM public.business_units bu CROSS JOIN public.opportunity_stages st
    WHERE st.outcome = 'open' AND (p_business IS NULL OR bu.code = p_business)
      AND (p_business IS NOT NULL OR EXISTS (SELECT 1 FROM public.opportunities x WHERE x.business = bu.code))
  ),
  calc AS (
    SELECT g.b, g.s, g.pos, coalesce(e.w, 0) AS w, coalesce(e.l, 0) AS l, coalesce(e.c, 0) AS c,
      coalesce(e.o, 0) AS o, coalesce(e.w, 0) + coalesce(e.l, 0) AS d
    FROM grid g LEFT JOIN ev e ON e.b = g.b AND e.s = g.s
  )
  SELECT calc.b, calc.s, calc.pos, calc.w, calc.l, calc.c, calc.o, calc.d,
    CASE WHEN calc.d >= 20 AND (wi.upper - wi.lower) <= 0.30 THEN round(calc.w::numeric / calc.d, 4) END,
    round(wi.lower, 4), round(wi.upper, 4),
    (calc.d >= 20 AND (wi.upper - wi.lower) <= 0.30),
    CASE
      WHEN calc.d < 20 THEN format('Not enough history: %s decided (20 needed)', calc.d)
      WHEN (wi.upper - wi.lower) > 0.30 THEN format('Too uncertain: 95%% range %s%%–%s%% is wider than 30 points',
        round(wi.lower * 100), round(wi.upper * 100))
    END
  FROM calc LEFT JOIN LATERAL public.report_wilson(calc.w, calc.d) wi ON true
  ORDER BY calc.b, calc.pos;
END;
$$;

-- 5. Forecast (plan §8.2) ----------------------------------------------------------------------
-- metrics: month (dim1 'YYYY-MM', per currency), later, close_date_passed, no_close_date,
--          weighted_month / weighted_total (eligible stages only, per currency),
--          not_weighted (per currency: open value in ineligible stages), coverage (num/den)
CREATE OR REPLACE FUNCTION public.report_forecast(p_business TEXT DEFAULT NULL, p_months INTEGER DEFAULT 6)
RETURNS TABLE (metric TEXT, dim1 TEXT, dim2 TEXT, currency TEXT, n INTEGER, amount NUMERIC,
  num INTEGER, den INTEGER, median_days NUMERIC, avg_days NUMERIC, ref_id UUID)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_today DATE;
  v_first DATE;
  v_end DATE;
BEGIN
  PERFORM public.report_check(NULL, NULL, p_business);
  IF p_months IS NULL OR p_months < 1 OR p_months > 24 THEN
    RAISE EXCEPTION 'The forecast covers 1 to 24 months' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_today := public.report_today();
  v_first := date_trunc('month', v_today)::date;
  v_end := (v_first + make_interval(months => p_months))::date;
  RETURN QUERY
  WITH o AS (
    SELECT op.business, op.stage, op.expected_close_on AS d,
      CASE WHEN op.value_status = 'unknown' THEN NULL ELSE op.currency END AS cur,
      CASE WHEN op.value_status = 'unknown' THEN NULL ELSE coalesce(op.confirmed_value, op.estimated_value) END AS val
    FROM public.opportunities op
    WHERE op.outcome = 'open' AND (p_business IS NULL OR op.business = p_business)
  ),
  rates AS (SELECT r.business, r.stage, r.rate FROM public.report_stage_win_rates(p_business) r WHERE r.eligible),
  w AS (
    SELECT o.*, r.rate FROM o LEFT JOIN rates r ON r.business = o.business AND r.stage = o.stage
    WHERE o.cur IS NOT NULL
  )
  SELECT 'month'::text, to_char(o.d, 'YYYY-MM'), NULL::text, o.cur, count(*)::int, sum(o.val),
      NULL::int, NULL::int, NULL::numeric, NULL::numeric, NULL::uuid
    FROM o WHERE o.d >= v_today AND o.d < v_end GROUP BY to_char(o.d, 'YYYY-MM'), o.cur
  UNION ALL
  SELECT 'later', NULL, NULL, o.cur, count(*)::int, sum(o.val), NULL, NULL, NULL, NULL, NULL
    FROM o WHERE o.d >= v_end GROUP BY o.cur
  UNION ALL
  SELECT 'close_date_passed', NULL, NULL, o.cur, count(*)::int, sum(o.val), NULL, NULL, NULL, NULL, NULL
    FROM o WHERE o.d < v_today GROUP BY o.cur
  UNION ALL
  SELECT 'no_close_date', NULL, NULL, o.cur, count(*)::int, sum(o.val), NULL, NULL, NULL, NULL, NULL
    FROM o WHERE o.d IS NULL GROUP BY o.cur
  UNION ALL
  SELECT 'weighted_month', to_char(w.d, 'YYYY-MM'), NULL, w.cur, count(*)::int, round(sum(w.val * w.rate), 2),
      NULL, NULL, NULL, NULL, NULL
    FROM w WHERE w.rate IS NOT NULL AND w.d >= v_today AND w.d < v_end GROUP BY to_char(w.d, 'YYYY-MM'), w.cur
  UNION ALL
  SELECT 'weighted_total', NULL, NULL, w.cur, count(*)::int, round(sum(w.val * w.rate), 2), NULL, NULL, NULL, NULL, NULL
    FROM w WHERE w.rate IS NOT NULL GROUP BY w.cur
  UNION ALL
  SELECT 'not_weighted', NULL, NULL, w.cur, count(*)::int, sum(w.val), NULL, NULL, NULL, NULL, NULL
    FROM w WHERE w.rate IS NULL GROUP BY w.cur
  UNION ALL
  SELECT 'coverage', NULL, NULL, NULL, NULL, NULL,
      (SELECT count(*) FROM w WHERE w.rate IS NOT NULL)::int, (SELECT count(*) FROM w)::int, NULL, NULL, NULL;
END;
$$;

-- 6. Conversion funnel (plan §8.3) ------------------------------------------------------------
-- Leads created in the period (archived leads left out), grouped by the lead's primary business, its organisation's
-- sector, or its source. metrics: created, qualified (ever), opportunity, won, in_progress,
-- ended (no win and nothing still open), disqualified_reason (dim2 = reason).
CREATE OR REPLACE FUNCTION public.report_funnel(p_from DATE, p_to DATE, p_business TEXT DEFAULT NULL,
  p_dimension TEXT DEFAULT 'business')
RETURNS TABLE (metric TEXT, dim1 TEXT, dim2 TEXT, currency TEXT, n INTEGER, amount NUMERIC,
  num INTEGER, den INTEGER, median_days NUMERIC, avg_days NUMERIC, ref_id UUID)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  PERFORM public.report_check(p_from, p_to, p_business);
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'The funnel needs a period' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_dimension IS NULL OR p_dimension NOT IN ('business', 'sector', 'source') THEN
    RAISE EXCEPTION 'Group by business, sector or source' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  WITH l AS (
    SELECT sl.id, sl.status, sl.status_reason,
      CASE p_dimension
        WHEN 'business' THEN coalesce((SELECT lb.business FROM public.sales_lead_businesses lb
          WHERE lb.sales_lead_id = sl.id AND lb.is_primary LIMIT 1), 'unknown')
        WHEN 'sector' THEN coalesce((SELECT org.sector FROM public.organizations org WHERE org.id = sl.organization_id), 'unknown')
        ELSE sl.source
      END AS g,
      (EXISTS (SELECT 1 FROM public.sales_lead_history h WHERE h.sales_lead_id = sl.id AND h.to_status = 'qualified')
        OR EXISTS (SELECT 1 FROM public.opportunities op WHERE op.sales_lead_id = sl.id)) AS q,
      EXISTS (SELECT 1 FROM public.opportunities op WHERE op.sales_lead_id = sl.id) AS has_opp,
      EXISTS (SELECT 1 FROM public.opportunities op WHERE op.sales_lead_id = sl.id AND op.outcome = 'won') AS won,
      EXISTS (SELECT 1 FROM public.opportunities op WHERE op.sales_lead_id = sl.id AND op.outcome = 'open') AS open_opp
    FROM public.sales_leads sl
    WHERE sl.archived_at IS NULL
      AND sl.created_at >= public.report_day_start(p_from) AND sl.created_at < public.report_day_start(p_to + 1)
      AND (p_business IS NULL OR EXISTS (SELECT 1 FROM public.sales_lead_businesses lb
        WHERE lb.sales_lead_id = sl.id AND lb.is_primary AND lb.business = p_business))
  ),
  c AS (
    SELECT l.*,
      -- Still in progress: no win yet, and either an open opportunity or a lead that is
      -- still being worked (never counted as a loss).
      (NOT l.won AND (l.open_opp OR (NOT l.has_opp AND l.status IN ('new', 'assessing', 'awaiting_info', 'qualified', 'on_hold')))) AS prog
    FROM l
  )
  SELECT m.metric, c.g, NULL::text, NULL::text, count(*)::int, NULL::numeric, NULL::int, NULL::int, NULL::numeric, NULL::numeric, NULL::uuid
  FROM c CROSS JOIN LATERAL (VALUES ('created', true), ('qualified', c.q), ('opportunity', c.has_opp), ('won', c.won),
    ('in_progress', c.prog), ('ended', NOT c.won AND NOT c.prog)) AS m(metric, hit)
  WHERE m.hit
  GROUP BY m.metric, c.g
  UNION ALL
  SELECT 'disqualified_reason', c.g, c.status_reason, NULL, count(*)::int, NULL, NULL, NULL, NULL, NULL, NULL
  FROM c WHERE c.status = 'disqualified' GROUP BY c.g, c.status_reason;
END;
$$;

-- 7. Outcomes (plan §8.4) -------------------------------------------------------------------
-- Opportunities closed in the period (actual_close_on). metrics: outcome (dim1 outcome,
-- dim2 reason, per currency), win_rate (num won, den won + lost; closed-without-decision
-- is not in the denominator), largest_won / largest_lost (top 5 per currency).
CREATE OR REPLACE FUNCTION public.report_outcomes(p_from DATE, p_to DATE, p_business TEXT DEFAULT NULL)
RETURNS TABLE (metric TEXT, dim1 TEXT, dim2 TEXT, currency TEXT, n INTEGER, amount NUMERIC,
  num INTEGER, den INTEGER, median_days NUMERIC, avg_days NUMERIC, ref_id UUID)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  PERFORM public.report_check(p_from, p_to, p_business);
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'Outcomes need a period' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  WITH o AS (
    SELECT op.id, op.reference, op.outcome, op.outcome_reason,
      (SELECT org.name FROM public.organizations org WHERE org.id = op.organization_id) AS org_name,
      CASE WHEN op.value_status = 'unknown' THEN NULL ELSE op.currency END AS cur,
      CASE WHEN op.value_status = 'unknown' THEN NULL ELSE coalesce(op.confirmed_value, op.estimated_value) END AS val
    FROM public.opportunities op
    WHERE op.outcome <> 'open' AND op.actual_close_on BETWEEN p_from AND p_to
      AND (p_business IS NULL OR op.business = p_business)
  ),
  ranked AS (
    SELECT o.*, row_number() OVER (PARTITION BY o.outcome, o.cur ORDER BY o.val DESC, o.reference) AS rk
    FROM o WHERE o.outcome IN ('won', 'lost') AND o.val IS NOT NULL
  )
  SELECT 'outcome'::text, o.outcome, o.outcome_reason, o.cur, count(*)::int, sum(o.val),
      NULL::int, NULL::int, NULL::numeric, NULL::numeric, NULL::uuid
    FROM o GROUP BY o.outcome, o.outcome_reason, o.cur
  UNION ALL
  SELECT 'win_rate', NULL, NULL, NULL, NULL, NULL,
      (SELECT count(*) FROM o WHERE o.outcome = 'won')::int,
      (SELECT count(*) FROM o WHERE o.outcome IN ('won', 'lost'))::int, NULL, NULL, NULL
  UNION ALL
  SELECT 'largest_' || r.outcome, r.reference, r.org_name, r.cur, 1, r.val, NULL, NULL, NULL, NULL, r.id
    FROM ranked r WHERE r.rk <= 5;
END;
$$;

-- 8. Time in stage and stalls (plan §8.5) ----------------------------------------------------
-- metrics: stage_time (dim1 stage; n intervals, median and average days) for opportunities
-- closed in the period; stalled (dim1 '30' / '60' / '90': open with no stage change for at
-- least that many days); no_recent_activity (open, no completed activity in 30 days).
CREATE OR REPLACE FUNCTION public.report_stage_times(p_from DATE, p_to DATE, p_business TEXT DEFAULT NULL)
RETURNS TABLE (metric TEXT, dim1 TEXT, dim2 TEXT, currency TEXT, n INTEGER, amount NUMERIC,
  num INTEGER, den INTEGER, median_days NUMERIC, avg_days NUMERIC, ref_id UUID)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  PERFORM public.report_check(p_from, p_to, p_business);
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'Stage times need a period' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  WITH moves AS (
    SELECT h.opportunity_id, h.to_stage AS stage, h.created_at AS t,
      lead(h.created_at) OVER (PARTITION BY h.opportunity_id ORDER BY h.created_at, h.id) AS t_next
    FROM public.opportunity_history h
    WHERE h.event IN ('created', 'stage_changed', 'reopened')
  ),
  closed_ops AS (
    SELECT op.id FROM public.opportunities op
    WHERE op.outcome <> 'open' AND op.actual_close_on BETWEEN p_from AND p_to
      AND (p_business IS NULL OR op.business = p_business)
  ),
  spans AS (
    SELECT m.stage, extract(epoch FROM (m.t_next - m.t)) / 86400.0 AS days
    FROM moves m JOIN closed_ops c ON c.id = m.opportunity_id
    JOIN public.opportunity_stages st ON st.code = m.stage AND st.outcome = 'open'
    WHERE m.t_next IS NOT NULL
  ),
  open_ops AS (
    SELECT op.id, (SELECT max(m.t) FROM moves m WHERE m.opportunity_id = op.id) AS entered
    FROM public.opportunities op
    WHERE op.outcome = 'open' AND (p_business IS NULL OR op.business = p_business)
  )
  SELECT 'stage_time'::text, s.stage, NULL::text, NULL::text, count(*)::int, NULL::numeric, NULL::int, NULL::int,
      round((percentile_cont(0.5) WITHIN GROUP (ORDER BY s.days))::numeric, 1), round(avg(s.days)::numeric, 1), NULL::uuid
    FROM spans s GROUP BY s.stage
  UNION ALL
  SELECT 'stalled', d.days::text, NULL, NULL,
      (SELECT count(*) FROM open_ops o WHERE o.entered <= now() - make_interval(days => d.days))::int,
      NULL, NULL, (SELECT count(*) FROM open_ops)::int, NULL, NULL, NULL
    FROM (VALUES (30), (60), (90)) AS d(days)
  UNION ALL
  SELECT 'no_recent_activity', NULL, NULL, NULL,
      (SELECT count(*) FROM open_ops o WHERE NOT EXISTS (
        SELECT 1 FROM public.activity_links al JOIN public.activities a ON a.id = al.activity_id
        WHERE al.opportunity_id = o.id AND a.status = 'completed' AND a.archived_at IS NULL
          AND a.occurred_at >= now() - INTERVAL '30 days'))::int,
      NULL, NULL, (SELECT count(*) FROM open_ops)::int, NULL, NULL, NULL;
END;
$$;

-- 9. Tenders (plan §8.6, Phase 5 §15) ---------------------------------------------------------
-- Tenders identified in the period unless stated. metrics:
--   by_status, by_type, by_sector (issuer's sector), by_business, by_source, by_month (dim1)
--   bid_rate (decided in the period: num bid, den decided)
--   win_rate (outcome in the period: num awarded, den awarded + not awarded)
--   no_bid_reason, not_awarded_reason (dim1 reason), win_factor (dim1 factor)
--   time_to_decision, time_to_submission (median and average days; decided / submitted in the period)
--   late_submission (num submitted within 24 hours of the deadline, den submitted in the period)
--   lapsed (deadline in the period)
--   documents_expiring (dim1 '30' / '60': current library documents expiring within that many days)
--   registration (dim1 issuer, dim2 'valid' / 'expired': awarded supplier registrations)
--   value_estimated (open, per estimated currency), value_bid (submitted in the period),
--   value_awarded (awarded in the period), each in its own currency
--   linked_to_opportunity (open tenders whose related opportunity is in the sales pipeline;
--   counted once in open_pursuits: num open opportunities + open tenders without an open
--   linked opportunity). Tender values are never added to opportunity values.
CREATE OR REPLACE FUNCTION public.report_tenders(p_from DATE, p_to DATE, p_business TEXT DEFAULT NULL)
RETURNS TABLE (metric TEXT, dim1 TEXT, dim2 TEXT, currency TEXT, n INTEGER, amount NUMERIC,
  num INTEGER, den INTEGER, median_days NUMERIC, avg_days NUMERIC, ref_id UUID)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_today DATE;
  v_s TIMESTAMPTZ;
  v_e TIMESTAMPTZ;
BEGIN
  PERFORM public.report_check(p_from, p_to, p_business);
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'Tender reports need a period' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_today := public.report_today();
  v_s := public.report_day_start(p_from);
  v_e := public.report_day_start(p_to + 1);
  RETURN QUERY
  WITH t AS (
    SELECT td.*,
      td.status NOT IN ('awarded', 'not_awarded', 'no_bid', 'dismissed', 'withdrawn', 'cancelled_by_issuer', 'lapsed') AS is_open,
      (SELECT org.sector FROM public.organizations org WHERE org.id = td.organization_id) AS sector,
      (SELECT org.name FROM public.organizations org WHERE org.id = td.organization_id) AS issuer
    FROM public.tenders td
    WHERE td.archived_at IS NULL
      AND (p_business IS NULL OR EXISTS (SELECT 1 FROM public.tender_businesses tb
        WHERE tb.tender_id = td.id AND tb.business = p_business AND tb.removed_at IS NULL))
  ),
  ident AS (SELECT * FROM t WHERE t.created_at >= v_s AND t.created_at < v_e),
  decided AS (SELECT * FROM t WHERE t.decided_at >= v_s AND t.decided_at < v_e),
  submitted AS (SELECT * FROM t WHERE t.submitted_at >= v_s AND t.submitted_at < v_e),
  resolved AS (SELECT * FROM t WHERE t.outcome_on BETWEEN p_from AND p_to AND t.status IN ('awarded', 'not_awarded')),
  open_opps AS (
    SELECT op.id FROM public.opportunities op
    WHERE op.outcome = 'open' AND (p_business IS NULL OR op.business = p_business)
  )
  SELECT 'by_status'::text, i.status, NULL::text, NULL::text, count(*)::int, NULL::numeric, NULL::int, NULL::int,
      NULL::numeric, NULL::numeric, NULL::uuid FROM ident i GROUP BY i.status
  UNION ALL SELECT 'by_type', i.tender_type, NULL, NULL, count(*)::int, NULL, NULL, NULL, NULL, NULL, NULL
    FROM ident i GROUP BY i.tender_type
  UNION ALL SELECT 'by_sector', coalesce(i.sector, 'unknown'), NULL, NULL, count(*)::int, NULL, NULL, NULL, NULL, NULL, NULL
    FROM ident i GROUP BY coalesce(i.sector, 'unknown')
  UNION ALL SELECT 'by_business', tb.business, NULL, NULL, count(DISTINCT i.id)::int, NULL, NULL, NULL, NULL, NULL, NULL
    FROM ident i JOIN public.tender_businesses tb ON tb.tender_id = i.id AND tb.removed_at IS NULL GROUP BY tb.business
  UNION ALL SELECT 'by_source', i.source, NULL, NULL, count(*)::int, NULL, NULL, NULL, NULL, NULL, NULL
    FROM ident i GROUP BY i.source
  UNION ALL SELECT 'by_month', to_char(i.created_at AT TIME ZONE 'Africa/Kampala', 'YYYY-MM'), NULL, NULL, count(*)::int,
      NULL, NULL, NULL, NULL, NULL, NULL
    FROM ident i GROUP BY to_char(i.created_at AT TIME ZONE 'Africa/Kampala', 'YYYY-MM')
  UNION ALL SELECT 'bid_rate', NULL, NULL, NULL, NULL, NULL,
      (SELECT count(*) FROM decided d WHERE d.decision = 'bid')::int, (SELECT count(*) FROM decided)::int, NULL, NULL, NULL
  UNION ALL SELECT 'win_rate', NULL, NULL, NULL, NULL, NULL,
      (SELECT count(*) FROM resolved r WHERE r.status = 'awarded')::int, (SELECT count(*) FROM resolved)::int, NULL, NULL, NULL
  UNION ALL SELECT 'no_bid_reason', coalesce(d.status_reason, 'not recorded'), NULL, NULL, count(*)::int, NULL, NULL, NULL, NULL, NULL, NULL
    FROM decided d WHERE d.decision = 'no_bid' GROUP BY coalesce(d.status_reason, 'not recorded')
  UNION ALL SELECT 'not_awarded_reason', coalesce(r.status_reason, 'not recorded'), NULL, NULL, count(*)::int, NULL, NULL, NULL, NULL, NULL, NULL
    FROM resolved r WHERE r.status = 'not_awarded' GROUP BY coalesce(r.status_reason, 'not recorded')
  UNION ALL SELECT 'win_factor', f.factor, NULL, NULL, count(*)::int, NULL, NULL, NULL, NULL, NULL, NULL
    FROM resolved r CROSS JOIN LATERAL unnest(r.win_factors) AS f(factor) WHERE r.status = 'awarded' GROUP BY f.factor
  UNION ALL SELECT 'time_to_decision', NULL, NULL, NULL, count(*)::int, NULL, NULL, NULL,
      round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (d.decided_at - d.created_at)) / 86400.0))::numeric, 1),
      round(avg(extract(epoch FROM (d.decided_at - d.created_at)) / 86400.0)::numeric, 1), NULL
    FROM decided d HAVING count(*) > 0
  UNION ALL SELECT 'time_to_submission', NULL, NULL, NULL, count(*)::int, NULL, NULL, NULL,
      round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (s.submitted_at - s.decided_at)) / 86400.0))::numeric, 1),
      round(avg(extract(epoch FROM (s.submitted_at - s.decided_at)) / 86400.0)::numeric, 1), NULL
    FROM submitted s WHERE s.decided_at IS NOT NULL HAVING count(*) > 0
  UNION ALL SELECT 'late_submission', NULL, NULL, NULL, NULL, NULL,
      (SELECT count(*) FROM submitted s WHERE s.submission_deadline_at IS NOT NULL
        AND s.submitted_at >= s.submission_deadline_at - INTERVAL '24 hours')::int,
      (SELECT count(*) FROM submitted)::int, NULL, NULL, NULL
  UNION ALL SELECT 'lapsed', NULL, NULL, NULL,
      (SELECT count(*) FROM t WHERE t.status = 'lapsed' AND t.submission_deadline_at >= v_s AND t.submission_deadline_at < v_e)::int,
      NULL, NULL, NULL, NULL, NULL, NULL
  UNION ALL SELECT 'documents_expiring', d.days::text, NULL, NULL,
      (SELECT count(*) FROM public.company_documents cd
        WHERE cd.archived_at IS NULL AND cd.superseded_at IS NULL AND cd.expires_on IS NOT NULL
          AND cd.expires_on >= v_today AND cd.expires_on <= v_today + d.days
          AND (p_business IS NULL OR cd.business IS NULL OR cd.business = p_business))::int,
      NULL, NULL, NULL, NULL, NULL, NULL
    FROM (VALUES (30), (60)) AS d(days)
  UNION ALL SELECT 'registration', t.issuer, CASE WHEN t.registration_valid_until >= v_today THEN 'valid' ELSE 'expired' END,
      NULL, count(*)::int, NULL, NULL, NULL, NULL, NULL, NULL
    FROM t WHERE t.tender_type = 'supplier_registration' AND t.status = 'awarded'
    GROUP BY t.issuer, CASE WHEN t.registration_valid_until >= v_today THEN 'valid' ELSE 'expired' END
  UNION ALL SELECT 'value_estimated', NULL, NULL, t.estimated_currency, count(*)::int, sum(t.estimated_value), NULL, NULL, NULL, NULL, NULL
    FROM t WHERE t.is_open AND t.estimated_value IS NOT NULL GROUP BY t.estimated_currency
  UNION ALL SELECT 'value_bid', NULL, NULL, s.bid_currency, count(*)::int, sum(s.bid_value), NULL, NULL, NULL, NULL, NULL
    FROM submitted s WHERE s.bid_value IS NOT NULL GROUP BY s.bid_currency
  UNION ALL SELECT 'value_awarded', NULL, NULL, r.awarded_currency, count(*)::int, sum(r.awarded_value), NULL, NULL, NULL, NULL, NULL
    FROM resolved r WHERE r.status = 'awarded' AND r.awarded_value IS NOT NULL GROUP BY r.awarded_currency
  UNION ALL SELECT 'linked_to_opportunity', NULL, NULL, NULL,
      (SELECT count(*) FROM t WHERE t.is_open AND t.related_opportunity_id IN (SELECT id FROM open_opps))::int,
      NULL, NULL, (SELECT count(*) FROM t WHERE t.is_open)::int, NULL, NULL, NULL
  UNION ALL SELECT 'open_pursuits', NULL, NULL, NULL,
      ((SELECT count(*) FROM open_opps)
        + (SELECT count(*) FROM t WHERE t.is_open
            AND (t.related_opportunity_id IS NULL OR t.related_opportunity_id NOT IN (SELECT id FROM open_opps))))::int,
      NULL, (SELECT count(*) FROM open_opps)::int,
      (SELECT count(*) FROM t WHERE t.is_open)::int, NULL, NULL, NULL;
END;
$$;

-- 10. Proposals (plan §8.7) -------------------------------------------------------------------
-- Proposals created in the period (archived ones left out). metrics: by_status (dim1 status,
-- dim2 doc type), acceptance_rate (num accepted, den accepted + declined), time_to_approval,
-- time_to_response (median and average days, from history), accepted_value (per currency,
-- the accepted version's total), expired_unanswered (sent, validity passed).
CREATE OR REPLACE FUNCTION public.report_proposals(p_from DATE, p_to DATE, p_business TEXT DEFAULT NULL)
RETURNS TABLE (metric TEXT, dim1 TEXT, dim2 TEXT, currency TEXT, n INTEGER, amount NUMERIC,
  num INTEGER, den INTEGER, median_days NUMERIC, avg_days NUMERIC, ref_id UUID)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_today DATE;
BEGIN
  PERFORM public.report_check(p_from, p_to, p_business);
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'Proposal reports need a period' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_today := public.report_today();
  RETURN QUERY
  WITH p AS (
    SELECT pr.* FROM public.proposals pr
    WHERE pr.archived_at IS NULL
      AND pr.created_at >= public.report_day_start(p_from) AND pr.created_at < public.report_day_start(p_to + 1)
      AND (p_business IS NULL OR pr.business = p_business)
  ),
  ev AS (
    SELECT p.id,
      (SELECT min(h.created_at) FROM public.proposal_history h WHERE h.proposal_id = p.id AND h.event = 'submitted') AS submitted_at,
      (SELECT min(h.created_at) FROM public.proposal_history h WHERE h.proposal_id = p.id AND h.event = 'approved') AS approved_at,
      (SELECT min(h.created_at) FROM public.proposal_history h WHERE h.proposal_id = p.id AND h.event = 'sent') AS sent_at,
      (SELECT min(h.created_at) FROM public.proposal_history h WHERE h.proposal_id = p.id AND h.event IN ('accepted', 'declined')) AS responded_at
    FROM p
  ),
  d AS (
    SELECT extract(epoch FROM (ev.approved_at - ev.submitted_at)) / 86400.0 AS approve_days,
      extract(epoch FROM (ev.responded_at - ev.sent_at)) / 86400.0 AS respond_days
    FROM ev
  )
  SELECT 'by_status'::text, p.status, p.doc_type, NULL::text, count(*)::int, NULL::numeric, NULL::int, NULL::int,
      NULL::numeric, NULL::numeric, NULL::uuid FROM p GROUP BY p.status, p.doc_type
  UNION ALL SELECT 'acceptance_rate', NULL, NULL, NULL, NULL, NULL,
      (SELECT count(*) FROM p WHERE p.status = 'accepted')::int,
      (SELECT count(*) FROM p WHERE p.status IN ('accepted', 'declined'))::int, NULL, NULL, NULL
  UNION ALL SELECT 'time_to_approval', NULL, NULL, NULL, count(*)::int, NULL, NULL, NULL,
      round((percentile_cont(0.5) WITHIN GROUP (ORDER BY d.approve_days))::numeric, 1), round(avg(d.approve_days)::numeric, 1), NULL
    FROM d WHERE d.approve_days IS NOT NULL HAVING count(*) > 0
  UNION ALL SELECT 'time_to_response', NULL, NULL, NULL, count(*)::int, NULL, NULL, NULL,
      round((percentile_cont(0.5) WITHIN GROUP (ORDER BY d.respond_days))::numeric, 1), round(avg(d.respond_days)::numeric, 1), NULL
    FROM d WHERE d.respond_days IS NOT NULL HAVING count(*) > 0
  UNION ALL SELECT 'accepted_value', NULL, NULL, p.currency, count(*)::int, sum(v.total), NULL, NULL, NULL, NULL, NULL
    FROM p JOIN public.proposal_versions v ON v.proposal_id = p.id AND v.version = p.accepted_version
    WHERE p.status = 'accepted' GROUP BY p.currency
  UNION ALL SELECT 'expired_unanswered', NULL, NULL, NULL,
      (SELECT count(*) FROM p JOIN public.proposal_versions v ON v.proposal_id = p.id AND v.version = p.current_version
        WHERE p.status = 'sent' AND v.valid_until < v_today)::int, NULL, NULL, NULL, NULL, NULL, NULL;
END;
$$;

-- 11. Activity (plan §8.8) -------------------------------------------------------------------
-- Archived activities are left out. metrics: completed (dim1 kind, dim2 Kampala month), planned, overdue (planned, due before
-- today); by_owner (completed per owner) for administrators only (R8, Q2). p_owner is
-- honoured only for administrators; for staff it is ignored and a note row says so.
CREATE OR REPLACE FUNCTION public.report_activity(p_from DATE, p_to DATE, p_business TEXT DEFAULT NULL,
  p_owner UUID DEFAULT NULL)
RETURNS TABLE (metric TEXT, dim1 TEXT, dim2 TEXT, currency TEXT, n INTEGER, amount NUMERIC,
  num INTEGER, den INTEGER, median_days NUMERIC, avg_days NUMERIC, ref_id UUID)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_admin BOOLEAN;
  v_owner UUID;
  v_today DATE;
BEGIN
  PERFORM public.report_check(p_from, p_to, p_business);
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'Activity reports need a period' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_admin := public.is_admin();
  v_owner := CASE WHEN v_admin THEN p_owner END;
  v_today := public.report_today();
  RETURN QUERY
  WITH a AS (
    SELECT ac.* FROM public.activities ac
    WHERE ac.archived_at IS NULL AND (p_business IS NULL OR ac.business = p_business)
      AND (v_owner IS NULL OR ac.owner_id = v_owner)
  ),
  done AS (
    SELECT * FROM a WHERE a.status = 'completed'
      AND a.occurred_at >= public.report_day_start(p_from) AND a.occurred_at < public.report_day_start(p_to + 1)
  )
  SELECT 'completed'::text, d.kind, to_char(d.occurred_at AT TIME ZONE 'Africa/Kampala', 'YYYY-MM'), NULL::text,
      count(*)::int, NULL::numeric, NULL::int, NULL::int, NULL::numeric, NULL::numeric, NULL::uuid
    FROM done d GROUP BY d.kind, to_char(d.occurred_at AT TIME ZONE 'Africa/Kampala', 'YYYY-MM')
  UNION ALL SELECT 'planned', NULL, NULL, NULL, (SELECT count(*) FROM a WHERE a.status = 'planned')::int,
      NULL, NULL, NULL, NULL, NULL, NULL
  UNION ALL SELECT 'overdue', NULL, NULL, NULL,
      (SELECT count(*) FROM a WHERE a.status = 'planned' AND a.due_on < v_today)::int, NULL, NULL, NULL, NULL, NULL, NULL
  UNION ALL SELECT 'by_owner', coalesce(pr.full_name, pr.email, 'Unknown'), NULL, NULL, count(*)::int,
      NULL, NULL, NULL, NULL, NULL, d.owner_id
    FROM done d LEFT JOIN public.profiles pr ON pr.id = d.owner_id
    WHERE v_admin GROUP BY d.owner_id, coalesce(pr.full_name, pr.email, 'Unknown')
  UNION ALL SELECT 'note', 'owner_filter_ignored', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
    WHERE p_owner IS NOT NULL AND NOT v_admin;
END;
$$;

-- 12. Won versus invoiced (plan §8.9; administrators only, R13) ------------------------------
-- metrics: won (one row per won opportunity closed in the period: ref_id, dim1 reference,
-- dim2 organisation, currency and amount = confirmed value, n = linked projects);
-- invoiced (per opportunity and invoice currency: issued invoices, i.e. not draft or
-- cancelled, on its linked projects); draft_invoices (same, drafts only). Different
-- currencies are separate rows and are never added together.
CREATE OR REPLACE FUNCTION public.report_won_vs_invoiced(p_from DATE, p_to DATE, p_business TEXT DEFAULT NULL)
RETURNS TABLE (metric TEXT, dim1 TEXT, dim2 TEXT, currency TEXT, n INTEGER, amount NUMERIC,
  num INTEGER, den INTEGER, median_days NUMERIC, avg_days NUMERIC, ref_id UUID)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  PERFORM public.report_check(p_from, p_to, p_business);
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an administrator can compare won and invoiced values' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'The comparison needs a period' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  WITH w AS (
    SELECT op.id, op.reference, op.currency AS cur, op.confirmed_value AS val,
      (SELECT org.name FROM public.organizations org WHERE org.id = op.organization_id) AS org_name
    FROM public.opportunities op
    WHERE op.outcome = 'won' AND op.actual_close_on BETWEEN p_from AND p_to
      AND (p_business IS NULL OR op.business = p_business)
  ),
  inv AS (
    SELECT w.id AS opp_id, i.currency AS cur, i.status, i.total
    FROM w JOIN public.projects pj ON pj.opportunity_id = w.id
    JOIN public.invoices i ON i.project_id = pj.id
    WHERE i.status <> 'cancelled'
  )
  SELECT 'won'::text, w.reference, w.org_name, w.cur, (SELECT count(*) FROM public.projects pj WHERE pj.opportunity_id = w.id)::int,
      w.val, NULL::int, NULL::int, NULL::numeric, NULL::numeric, w.id
    FROM w
  UNION ALL SELECT 'invoiced', NULL, NULL, inv.cur, count(*)::int, sum(inv.total), NULL, NULL, NULL, NULL, inv.opp_id
    FROM inv WHERE inv.status <> 'draft' GROUP BY inv.opp_id, inv.cur
  UNION ALL SELECT 'draft_invoices', NULL, NULL, inv.cur, count(*)::int, sum(inv.total), NULL, NULL, NULL, NULL, inv.opp_id
    FROM inv WHERE inv.status = 'draft' GROUP BY inv.opp_id, inv.cur;
END;
$$;

-- 13. Export audit (plan §10, R10, Q6) --------------------------------------------------------
-- The only SECURITY DEFINER function here: it writes one audit row before a CSV is sent.
-- The report name must be on the fixed list; filters may hold only the known keys.
CREATE OR REPLACE FUNCTION public.record_report_export(p_report TEXT, p_filters JSONB DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  k TEXT;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Only Synergy staff can export business development reports' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_report IS NULL OR p_report NOT IN ('pipeline', 'forecast', 'stage_rates', 'funnel', 'outcomes', 'stage_times',
      'tenders', 'proposals', 'activity', 'won_vs_invoiced') THEN
    RAISE EXCEPTION 'Unknown report' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_report = 'won_vs_invoiced' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an administrator can export this report' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_filters IS NULL OR jsonb_typeof(p_filters) <> 'object' OR length(p_filters::text) > 500 THEN
    RAISE EXCEPTION 'Invalid filters' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR k IN SELECT jsonb_object_keys(p_filters) LOOP
    IF k NOT IN ('from', 'to', 'business', 'owner', 'dimension', 'months') THEN
      RAISE EXCEPTION 'Invalid filter %', k USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END LOOP;
  PERFORM public.write_audit_log('report.exported', 'reports', NULL, NULL, NULL,
    jsonb_build_object('report', p_report, 'filters', p_filters));
END;
$$;

-- 14. Grants ---------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.report_today() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_day_start(DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_wilson(INTEGER, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_check(DATE, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_pipeline_now(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_stage_win_rates(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_forecast(TEXT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_funnel(DATE, DATE, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_outcomes(DATE, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_stage_times(DATE, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_tenders(DATE, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_proposals(DATE, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_activity(DATE, DATE, TEXT, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.report_won_vs_invoiced(DATE, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_report_export(TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_today(), public.report_day_start(DATE), public.report_wilson(INTEGER, INTEGER),
  public.report_check(DATE, DATE, TEXT), public.report_pipeline_now(TEXT), public.report_stage_win_rates(TEXT),
  public.report_forecast(TEXT, INTEGER), public.report_funnel(DATE, DATE, TEXT, TEXT),
  public.report_outcomes(DATE, DATE, TEXT), public.report_stage_times(DATE, DATE, TEXT),
  public.report_tenders(DATE, DATE, TEXT), public.report_proposals(DATE, DATE, TEXT),
  public.report_activity(DATE, DATE, TEXT, UUID), public.report_won_vs_invoiced(DATE, DATE, TEXT),
  public.record_report_export(TEXT, JSONB)
  TO authenticated;

COMMIT;
