BEGIN;
DROP TRIGGER IF EXISTS delivery_albums_cover_guard ON public.delivery_albums;
DROP FUNCTION IF EXISTS public.guard_delivery_album_cover();
ALTER TABLE public.delivery_albums DROP COLUMN IF EXISTS cover_file_id;
COMMIT;
