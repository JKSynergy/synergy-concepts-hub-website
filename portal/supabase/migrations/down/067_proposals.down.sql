-- Reverses 067_proposals.sql. Apply after down/070, down/069 and down/068.
-- WARNING: this drops every proposal, version, line and history row.
-- Opportunities, tenders, organisations and delivery records are untouched.
-- To protect real records it refuses when any proposal exists, unless the
-- operator confirms in the same session:
--   SET app.confirm_drop_proposals = 'yes';
-- Take a backup first (docs/BACKUP-AND-RECOVERY.md).
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.proposals') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.proposals)
     AND coalesce(current_setting('app.confirm_drop_proposals', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'Proposals exist. Back them up, then SET app.confirm_drop_proposals = ''yes'' to drop them.';
  END IF;
END;
$$;
DROP TABLE IF EXISTS public.proposal_history;
DROP TABLE IF EXISTS public.proposal_items;
DROP TABLE IF EXISTS public.proposal_versions;
DROP TABLE IF EXISTS public.proposals;
DROP FUNCTION IF EXISTS public.proposal_version_visible_to_finance(UUID);
DROP FUNCTION IF EXISTS public.record_proposal_version_history();
DROP FUNCTION IF EXISTS public.record_proposal_history();
DROP FUNCTION IF EXISTS public.reject_proposal_history_change();
DROP FUNCTION IF EXISTS public.guard_proposal_item();
DROP FUNCTION IF EXISTS public.guard_proposal_version();
DROP FUNCTION IF EXISTS public.reject_proposal_delete();
DROP FUNCTION IF EXISTS public.guard_proposal();
DROP FUNCTION IF EXISTS public.proposal_is_terminal(TEXT);
DROP FUNCTION IF EXISTS public.proposal_move_allowed(TEXT, TEXT);
DELETE FROM public.document_counters WHERE kind = 'proposal';
COMMIT;
