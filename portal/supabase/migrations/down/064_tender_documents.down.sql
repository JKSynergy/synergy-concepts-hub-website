-- Reverses 064_tender_documents.sql. Apply after down/066 and down/065.
-- WARNING: this drops every assessment rating, requirement, tender document row
-- and company library row. To protect real records it refuses when any of them
-- exists, unless the operator confirms in the same session:
--   SET app.confirm_drop_tenders = 'yes';
-- It NEVER deletes stored files or the 'tender-documents' bucket: list the
-- objects (bucket 'tender-documents') in the rollback report and review them by
-- hand. Take a backup first (docs/BACKUP-AND-RECOVERY.md).
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.tender_documents') IS NOT NULL
     AND (EXISTS (SELECT 1 FROM public.tender_documents) OR EXISTS (SELECT 1 FROM public.company_documents)
          OR EXISTS (SELECT 1 FROM public.tender_requirements) OR EXISTS (SELECT 1 FROM public.tender_assessment_items))
     AND coalesce(current_setting('app.confirm_drop_tenders', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'Tender documents, requirements or ratings exist. Back them up, then SET app.confirm_drop_tenders = ''yes'' to drop them.';
  END IF;
END;
$$;
DROP TABLE IF EXISTS public.tender_documents;
DROP TABLE IF EXISTS public.company_documents;
DROP TABLE IF EXISTS public.tender_requirements;
DROP TABLE IF EXISTS public.tender_assessment_items;
DROP FUNCTION IF EXISTS public.record_tender_document_history();
DROP FUNCTION IF EXISTS public.guard_tender_document();
DROP FUNCTION IF EXISTS public.guard_company_document();
DROP FUNCTION IF EXISTS public.record_tender_requirement_history();
DROP FUNCTION IF EXISTS public.guard_tender_requirement();
DROP FUNCTION IF EXISTS public.record_tender_assessment_history();
DROP FUNCTION IF EXISTS public.guard_tender_assessment_item();
DROP FUNCTION IF EXISTS public.tender_assessment_band(JSONB);
-- The bucket and any files in it are intentionally left in place (see above).
COMMIT;
