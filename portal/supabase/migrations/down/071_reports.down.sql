-- Rollback for 071_reports.sql (Client Acquisition, Phase 7).
-- The report functions and indexes hold no data, so this is safe at any time.
-- Audit rows written by record_report_export ('report.exported') are kept.
DROP FUNCTION IF EXISTS public.record_report_export(TEXT, JSONB);
DROP FUNCTION IF EXISTS public.report_won_vs_invoiced(DATE, DATE, TEXT);
DROP FUNCTION IF EXISTS public.report_activity(DATE, DATE, TEXT, UUID);
DROP FUNCTION IF EXISTS public.report_proposals(DATE, DATE, TEXT);
DROP FUNCTION IF EXISTS public.report_tenders(DATE, DATE, TEXT);
DROP FUNCTION IF EXISTS public.report_stage_times(DATE, DATE, TEXT);
DROP FUNCTION IF EXISTS public.report_outcomes(DATE, DATE, TEXT);
DROP FUNCTION IF EXISTS public.report_funnel(DATE, DATE, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.report_forecast(TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.report_stage_win_rates(TEXT);
DROP FUNCTION IF EXISTS public.report_pipeline_now(TEXT);
DROP FUNCTION IF EXISTS public.report_check(DATE, DATE, TEXT);
DROP FUNCTION IF EXISTS public.report_wilson(INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.report_day_start(DATE);
DROP FUNCTION IF EXISTS public.report_today();
DROP INDEX IF EXISTS public.activities_status_occurred_idx;
DROP INDEX IF EXISTS public.opportunity_history_event_idx;
DROP INDEX IF EXISTS public.opportunities_actual_close_idx;
