BEGIN;
DROP FUNCTION IF EXISTS public.record_delivery_view(uuid, text);
DROP TABLE IF EXISTS public.delivery_view_counts;
DROP POLICY IF EXISTS "delivery_favourites_insert_own" ON public.delivery_favourites;
DROP POLICY IF EXISTS "delivery_favourites_delete_own" ON public.delivery_favourites;
CREATE POLICY "delivery_favourites_insert_own" ON public.delivery_favourites
  FOR INSERT WITH CHECK (user_id = auth.uid() AND public.client_can_see_delivery(delivery_id));
CREATE POLICY "delivery_favourites_delete_own" ON public.delivery_favourites
  FOR DELETE USING (user_id = auth.uid());
DROP FUNCTION IF EXISTS public.delivery_selection_has_room(uuid);
DROP FUNCTION IF EXISTS public.delivery_selection_open(uuid);
ALTER TABLE public.deliveries
  DROP COLUMN IF EXISTS client_downloaded_at,
  DROP COLUMN IF EXISTS selection_submitted_at,
  DROP COLUMN IF EXISTS selection_label,
  DROP COLUMN IF EXISTS selection_limit;
COMMIT;
