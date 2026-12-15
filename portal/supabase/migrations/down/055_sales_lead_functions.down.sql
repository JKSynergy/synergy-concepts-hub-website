-- Reverses 055_sales_lead_functions.sql. Data in sales_leads is untouched
-- (apply down/054 to remove the tables).
BEGIN;
DROP FUNCTION IF EXISTS public.archive_sales_lead(UUID, BOOLEAN);
DROP FUNCTION IF EXISTS public.verify_sales_lead_info(UUID);
DROP FUNCTION IF EXISTS public.set_sales_lead_fit(UUID, JSONB);
DROP FUNCTION IF EXISTS public.set_sales_lead_status(UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.set_sales_lead_businesses(UUID, JSONB);
DROP FUNCTION IF EXISTS public.link_sales_lead_organization(UUID, UUID, BOOLEAN, BOOLEAN);
DROP FUNCTION IF EXISTS public.save_sales_lead(UUID, JSONB, BOOLEAN);
DROP FUNCTION IF EXISTS public.start_sales_lead_from_enquiry(UUID);
DROP FUNCTION IF EXISTS public.find_open_sales_leads(UUID, TEXT[], UUID);
DROP FUNCTION IF EXISTS public.sales_lead_qualification_gaps(UUID);
DROP FUNCTION IF EXISTS public.sales_lead_gaps_for(public.sales_leads);
DROP FUNCTION IF EXISTS public.sales_lead_replace_businesses(UUID, JSONB);
DROP FUNCTION IF EXISTS public.sales_lead_lock(UUID, BOOLEAN);
COMMIT;
