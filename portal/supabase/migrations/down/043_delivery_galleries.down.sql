-- Rollback for migration 043 — delivery galleries.
BEGIN;
DROP TABLE IF EXISTS public.delivery_shares;
DROP TABLE IF EXISTS public.delivery_favourites;
DROP FUNCTION IF EXISTS public.guard_delivery_favourite();
DROP FUNCTION IF EXISTS public.set_delivery_cover(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.set_delivery_downloads(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public.delivery_unlocked_for_display(uuid);
DROP FUNCTION IF EXISTS public.delivery_downloads_allowed(uuid);
DROP FUNCTION IF EXISTS public.project_invoices_cleared_internal(uuid);
DROP TRIGGER IF EXISTS deliveries_cover_guard ON public.deliveries;
DROP FUNCTION IF EXISTS public.guard_delivery_cover();
ALTER TABLE public.delivery_files
  DROP CONSTRAINT IF EXISTS delivery_files_preview_wm_in_delivery,
  DROP CONSTRAINT IF EXISTS delivery_files_preview_in_delivery,
  DROP COLUMN IF EXISTS preview_wm_key,
  DROP COLUMN IF EXISTS preview_key,
  DROP COLUMN IF EXISTS height,
  DROP COLUMN IF EXISTS width;
ALTER TABLE public.deliveries
  DROP COLUMN IF EXISTS cover_file_id,
  DROP COLUMN IF EXISTS downloads_unlocked;
COMMIT;
