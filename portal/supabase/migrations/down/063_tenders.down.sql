-- Reverses 063_tenders.sql. Apply after down/066, down/065 and down/064.
-- WARNING: this drops every tender, its businesses, team and history.
-- Organisations, contacts, leads, opportunities and activities are untouched.
-- To protect real records it refuses when any tender exists, unless the operator
-- confirms in the same session:
--   SET app.confirm_drop_tenders = 'yes';
-- Take a backup first (docs/BACKUP-AND-RECOVERY.md).
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.tenders') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.tenders)
     AND coalesce(current_setting('app.confirm_drop_tenders', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'Tenders exist. Back them up, then SET app.confirm_drop_tenders = ''yes'' to drop them.';
  END IF;
END;
$$;
DROP TABLE IF EXISTS public.tender_history;
DROP TABLE IF EXISTS public.tender_team;
DROP TABLE IF EXISTS public.tender_businesses;
DROP TABLE IF EXISTS public.tenders;
DROP FUNCTION IF EXISTS public.record_tender_team_history();
DROP FUNCTION IF EXISTS public.record_tender_business_history();
DROP FUNCTION IF EXISTS public.record_tender_history();
DROP FUNCTION IF EXISTS public.reject_tender_history_change();
DROP FUNCTION IF EXISTS public.guard_tender_team();
DROP FUNCTION IF EXISTS public.check_tender_businesses();
DROP FUNCTION IF EXISTS public.guard_tender_business();
DROP FUNCTION IF EXISTS public.reject_tender_delete();
DROP FUNCTION IF EXISTS public.guard_tender();
DROP FUNCTION IF EXISTS public.tender_is_terminal(TEXT);
DROP FUNCTION IF EXISTS public.tender_move_allowed(TEXT, TEXT);
DELETE FROM public.document_counters WHERE kind = 'tender';
COMMIT;
