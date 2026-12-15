-- Reverses 058_opportunity_functions.sql. Apply down/059 first.
-- Removes only the functions; opportunities and their history stay (read only).
BEGIN;
DROP FUNCTION IF EXISTS public.set_opportunity_transition(TEXT, TEXT, BOOLEAN, BOOLEAN);
DROP FUNCTION IF EXISTS public.set_opportunity_collaborators(UUID, UUID[]);
DROP FUNCTION IF EXISTS public.assign_opportunity_owner(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.reopen_opportunity(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.set_opportunity_stage(UUID, TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.opportunity_stage_gaps(UUID, TEXT);
DROP FUNCTION IF EXISTS public.set_opportunity_value(UUID, TEXT, NUMERIC, NUMERIC, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.save_opportunity(UUID, JSONB);
DROP FUNCTION IF EXISTS public.create_opportunities_from_lead(UUID, JSONB);
DROP FUNCTION IF EXISTS public.preview_opportunities_from_lead(UUID);
DROP FUNCTION IF EXISTS public.opportunity_reason_valid(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.opportunity_gaps_for(public.opportunities, TEXT);
DROP FUNCTION IF EXISTS public.opportunity_date(JSONB, TEXT);
DROP FUNCTION IF EXISTS public.opportunity_amount(JSONB, TEXT);
DROP FUNCTION IF EXISTS public.opportunity_set_note(TEXT);
DROP FUNCTION IF EXISTS public.opportunity_lock(UUID);
COMMIT;
