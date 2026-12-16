-- Rollback for 073_prospect_import.sql.
-- Refuses while any of 073's values is in use (an outside reference, a do-not-contact mark, a lead
-- priority or the finance sector), so nothing recorded is lost silently. Audit rows are kept.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.organizations WHERE external_ref IS NOT NULL OR do_not_contact_at IS NOT NULL OR sector = 'finance')
     OR EXISTS (SELECT 1 FROM public.organization_contacts WHERE do_not_contact_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.sales_leads WHERE external_ref IS NOT NULL OR priority IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.activities WHERE external_ref IS NOT NULL OR external_thread IS NOT NULL) THEN
    RAISE EXCEPTION '073 is in use (outside references, do-not-contact marks, lead priorities or finance organisations); not rolled back'
      USING ERRCODE = 'object_in_use';
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.record_outreach_event(JSONB);
DROP FUNCTION IF EXISTS public.outreach_cancel_follow_ups(UUID, TEXT);
DROP FUNCTION IF EXISTS public.outreach_next_working_day(DATE);
DROP FUNCTION IF EXISTS public.set_sales_lead_priority(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.set_do_not_contact(TEXT, UUID, BOOLEAN, TEXT);
DROP FUNCTION IF EXISTS public.set_external_ref(TEXT, UUID, TEXT, TEXT);

DROP TRIGGER IF EXISTS guard_organizations_external_ref ON public.organizations;
DROP TRIGGER IF EXISTS guard_sales_leads_external_ref ON public.sales_leads;
DROP TRIGGER IF EXISTS guard_activities_external_ref ON public.activities;
DROP FUNCTION IF EXISTS public.guard_external_ref();
DROP FUNCTION IF EXISTS public.guard_activity_external_ref();

DROP INDEX IF EXISTS public.organizations_external_ref_key;
DROP INDEX IF EXISTS public.sales_leads_external_ref_key;
DROP INDEX IF EXISTS public.activities_external_ref_key;
DROP INDEX IF EXISTS public.activities_external_thread_idx;

ALTER TABLE public.sales_leads DROP COLUMN IF EXISTS priority;
ALTER TABLE public.sales_leads DROP COLUMN IF EXISTS external_ref;
ALTER TABLE public.activities DROP COLUMN IF EXISTS external_ref;
ALTER TABLE public.activities DROP COLUMN IF EXISTS external_thread;
ALTER TABLE public.organization_contacts DROP CONSTRAINT IF EXISTS organization_contacts_do_not_contact_reason;
ALTER TABLE public.organization_contacts DROP COLUMN IF EXISTS do_not_contact_at,
  DROP COLUMN IF EXISTS do_not_contact_reason, DROP COLUMN IF EXISTS do_not_contact_by;
ALTER TABLE public.organizations DROP CONSTRAINT IF EXISTS organizations_do_not_contact_reason;
ALTER TABLE public.organizations DROP COLUMN IF EXISTS do_not_contact_at,
  DROP COLUMN IF EXISTS do_not_contact_reason, DROP COLUMN IF EXISTS do_not_contact_by;
ALTER TABLE public.organizations DROP COLUMN IF EXISTS external_ref;

ALTER TABLE public.organizations DROP CONSTRAINT IF EXISTS organizations_sector_check;
ALTER TABLE public.organizations ADD CONSTRAINT organizations_sector_check CHECK (sector IN (
  'hospitality', 'real_estate', 'education', 'healthcare', 'religious',
  'corporate', 'ngo', 'government', 'media', 'retail', 'manufacturing', 'other'));
COMMIT;
