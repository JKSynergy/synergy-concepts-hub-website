-- Reverses 057_opportunities.sql. Apply down/059 and down/058 first.
-- WARNING: this drops every opportunity, its collaborators and its history, and the
-- transition settings. Sales leads, organisations and contacts are untouched.
-- Take a backup first (docs/BACKUP-AND-RECOVERY.md).
BEGIN;
DROP TABLE IF EXISTS public.opportunity_history;
DROP TABLE IF EXISTS public.opportunity_collaborators;
DROP TABLE IF EXISTS public.opportunities;
DROP TABLE IF EXISTS public.opportunity_stage_transitions;
DROP TABLE IF EXISTS public.opportunity_stages;
DROP FUNCTION IF EXISTS public.record_opportunity_collaborator_history();
DROP FUNCTION IF EXISTS public.record_opportunity_history();
DROP FUNCTION IF EXISTS public.reject_opportunity_history_change();
DROP FUNCTION IF EXISTS public.guard_opportunity_collaborator();
DROP FUNCTION IF EXISTS public.guard_opportunity_links();
DROP FUNCTION IF EXISTS public.guard_opportunity_transition_change();
DROP FUNCTION IF EXISTS public.reject_opportunity_stage_change();
DELETE FROM public.document_counters WHERE kind = 'opportunity';
COMMIT;
