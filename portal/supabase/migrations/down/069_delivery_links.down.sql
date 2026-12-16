-- Reverses 069_delivery_links.sql. Apply after down/070 and before down/068.
-- It refuses while any booking, project or agreement is linked to an
-- opportunity or proposal: those links record what a win became and cannot be
-- removed by a rollback. Review them first. No other data is touched.
BEGIN;
DO $$
BEGIN
  IF (to_regclass('public.projects') IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.projects WHERE opportunity_id IS NOT NULL OR proposal_id IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.service_agreements WHERE opportunity_id IS NOT NULL OR proposal_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.bookings WHERE opportunity_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Bookings, projects or agreements are linked to opportunities or proposals. Review them before rolling back 069.';
  END IF;
END;
$$;
DROP FUNCTION IF EXISTS public.start_delivery_from_proposal(UUID, UUID, JSONB);
DROP FUNCTION IF EXISTS public.revoke_proposal_acceptance(UUID, TEXT);
DROP FUNCTION IF EXISTS public.set_booking_opportunity(UUID, UUID);
DROP TRIGGER IF EXISTS opportunities_guard_delivery ON public.opportunities;
DROP TRIGGER IF EXISTS bookings_guard_opportunity ON public.bookings;
DROP TRIGGER IF EXISTS service_agreements_guard_delivery_links ON public.service_agreements;
DROP TRIGGER IF EXISTS projects_guard_delivery_links ON public.projects;
DROP FUNCTION IF EXISTS public.guard_opportunity_delivery();
DROP FUNCTION IF EXISTS public.guard_booking_opportunity();
DROP FUNCTION IF EXISTS public.guard_delivery_links();
DROP INDEX IF EXISTS public.service_agreements_proposal_idx;
DROP INDEX IF EXISTS public.service_agreements_opportunity_idx;
DROP INDEX IF EXISTS public.projects_proposal_idx;
DROP INDEX IF EXISTS public.projects_opportunity_idx;
DROP INDEX IF EXISTS public.bookings_opportunity_idx;
ALTER TABLE public.service_agreements DROP COLUMN IF EXISTS proposal_id, DROP COLUMN IF EXISTS opportunity_id;
ALTER TABLE public.projects DROP COLUMN IF EXISTS proposal_id, DROP COLUMN IF EXISTS opportunity_id;
ALTER TABLE public.bookings DROP COLUMN IF EXISTS opportunity_id;
COMMIT;
