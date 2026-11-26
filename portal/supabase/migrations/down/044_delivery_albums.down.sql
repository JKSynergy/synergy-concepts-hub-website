-- Rollback for migration 044 — delivery albums.
BEGIN;
DROP TRIGGER IF EXISTS delivery_files_album_guard ON public.delivery_files;
DROP FUNCTION IF EXISTS public.guard_delivery_file_album();
ALTER TABLE public.delivery_files DROP COLUMN IF EXISTS album_id;
DROP TABLE IF EXISTS public.delivery_albums;
COMMIT;
