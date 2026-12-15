-- Reverses 054_sales_leads.sql. Apply down/055 first.
-- WARNING: this drops every sales lead, its businesses and its history.
-- Website enquiries (public.leads), organisations and contacts are untouched.
-- Take a backup first (docs/BACKUP-AND-RECOVERY.md).
BEGIN;
DROP TABLE IF EXISTS public.sales_lead_history;
DROP TABLE IF EXISTS public.sales_lead_businesses;
DROP TABLE IF EXISTS public.sales_leads;
DROP FUNCTION IF EXISTS public.record_sales_lead_history();
DROP FUNCTION IF EXISTS public.reject_sales_lead_history_change();
DROP FUNCTION IF EXISTS public.check_sales_lead_businesses();
DROP FUNCTION IF EXISTS public.guard_sales_lead_links();
DROP FUNCTION IF EXISTS public.sales_lead_fit_band(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
DELETE FROM public.document_counters WHERE kind = 'sales_lead';
COMMIT;
