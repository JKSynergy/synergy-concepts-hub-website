-- Reverses 060_activities.sql. Apply down/062 and down/061 first.
-- WARNING: this drops every activity, link and history row. Organisations,
-- contacts, leads and opportunities are untouched. Take a backup first
-- (docs/BACKUP-AND-RECOVERY.md). To protect real records it refuses when any
-- activity exists, unless the operator confirms in the same session:
--   SET app.confirm_drop_activities = 'yes';
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.activities') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.activities)
     AND coalesce(current_setting('app.confirm_drop_activities', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'Activities exist. Back them up, then SET app.confirm_drop_activities = ''yes'' to drop them.';
  END IF;
END;
$$;
DROP TABLE IF EXISTS public.activity_history;
DROP TABLE IF EXISTS public.activity_links;
DROP TABLE IF EXISTS public.activities;
DROP FUNCTION IF EXISTS public.record_activity_link_history();
DROP FUNCTION IF EXISTS public.record_activity_history();
DROP FUNCTION IF EXISTS public.reject_activity_history_change();
DROP FUNCTION IF EXISTS public.check_activity_has_subject();
DROP FUNCTION IF EXISTS public.guard_activity_link();
DROP FUNCTION IF EXISTS public.reject_activity_delete();
DROP FUNCTION IF EXISTS public.guard_activity();
DROP FUNCTION IF EXISTS public.activity_due_at(DATE, TIME);
DROP FUNCTION IF EXISTS public.kampala_date(TIMESTAMPTZ);
DELETE FROM public.document_counters WHERE kind = 'activity';
COMMIT;
