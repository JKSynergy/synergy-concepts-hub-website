-- ============================================================================
-- Migration 059: Lead conversion safeguards (Client Acquisition, Phase 3)
-- SCH Portal / Synergy Concepts Hub
--
-- Once a sales lead has opportunities (migration 057):
--   1. it must stay qualified (no hold, disqualification or reopening to assessing);
--   2. its organisation cannot change (opportunities always share the lead's
--      organisation);
--   3. a business that has an opportunity cannot be removed from the lead.
--
-- (3) is a foreign key from each opportunity to its lead's business row. It is
-- checked at the end of the transaction, so Phase 2's set_sales_lead_businesses,
-- which replaces the whole list in one transaction, still works whenever the
-- converted businesses are kept.
--
-- Leads without opportunities behave exactly as in Phase 2. No existing row is
-- changed. Reversed by down/059_lead_conversion_safeguards.down.sql.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.guard_converted_sales_lead()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (NEW.status IS DISTINCT FROM OLD.status OR NEW.organization_id IS DISTINCT FROM OLD.organization_id)
     AND EXISTS (SELECT 1 FROM public.opportunities o WHERE o.sales_lead_id = NEW.id) THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'This lead has opportunities, so it must stay qualified' USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'This lead has opportunities, so its organisation cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sales_leads_guard_converted ON public.sales_leads;
CREATE TRIGGER sales_leads_guard_converted BEFORE UPDATE OF status, organization_id ON public.sales_leads
  FOR EACH ROW EXECUTE FUNCTION public.guard_converted_sales_lead();
REVOKE ALL ON FUNCTION public.guard_converted_sales_lead() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.opportunities DROP CONSTRAINT IF EXISTS opportunities_lead_business_fk;
ALTER TABLE public.opportunities ADD CONSTRAINT opportunities_lead_business_fk
  FOREIGN KEY (sales_lead_id, business) REFERENCES public.sales_lead_businesses (sales_lead_id, business)
  ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

COMMIT;
