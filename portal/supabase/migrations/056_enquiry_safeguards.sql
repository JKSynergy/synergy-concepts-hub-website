-- ============================================================================
-- Migration 056: Enquiry safeguards (Client Acquisition, Phase 2)
-- SCH Portal / Synergy Concepts Hub
--
-- Website enquiries (public.leads) are kept for historical reference and
-- accountability: signed-in users can no longer delete them. No screen deletes
-- enquiries; the client-deletion flow only clears converted_client_id (an
-- UPDATE), and server code using the service role is unaffected.
-- Select and update for admin and staff are unchanged, as is public intake
-- (submit_quote_request).
-- Reversed by down/056_enquiry_safeguards.down.sql.
-- ============================================================================

BEGIN;

DROP POLICY IF EXISTS "leads_delete_staff" ON public.leads;
REVOKE DELETE, TRUNCATE ON public.leads FROM authenticated, anon;

COMMIT;
