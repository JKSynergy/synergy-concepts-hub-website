BEGIN;
DROP FUNCTION IF EXISTS public.delete_delivery_files(uuid, uuid[]);
DROP POLICY IF EXISTS "delivery_files_select_staff_or_client" ON public.delivery_files;
CREATE POLICY "delivery_files_select_staff_or_client" ON public.delivery_files
  FOR SELECT USING (
    public.is_staff()
    OR (status = 'ready' AND public.client_can_see_delivery(delivery_id))
  );
ALTER TABLE public.delivery_files
  DROP COLUMN IF EXISTS hidden,
  DROP COLUMN IF EXISTS position;
COMMIT;
