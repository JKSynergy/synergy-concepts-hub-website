-- Reverses 059_lead_conversion_safeguards.sql. Leads and opportunities are untouched;
-- leads with opportunities can again be moved out of qualified (Phase 2 behaviour).
BEGIN;
ALTER TABLE IF EXISTS public.opportunities DROP CONSTRAINT IF EXISTS opportunities_lead_business_fk;
DROP TRIGGER IF EXISTS sales_leads_guard_converted ON public.sales_leads;
DROP FUNCTION IF EXISTS public.guard_converted_sales_lead();
COMMIT;
