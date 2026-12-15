-- Reverses 056_enquiry_safeguards.sql: staff may delete enquiries again
-- (the policy and grant as they were after migrations 003 and 013).
BEGIN;
GRANT DELETE ON public.leads TO authenticated;
DROP POLICY IF EXISTS "leads_delete_staff" ON public.leads;
CREATE POLICY "leads_delete_staff" ON public.leads
  FOR DELETE USING (public.is_staff());
COMMIT;
