-- ============================================================================
-- Migration 046: A cover photo for each delivery album
-- ============================================================================
-- Opening an album (Makeover, Couple, Ceremony…) shows that album's own cover.
-- The cover must be a file of the same delivery. Written by the server only.
--
-- Requires migration 044.

BEGIN;

ALTER TABLE public.delivery_albums
  ADD COLUMN cover_file_id uuid REFERENCES public.delivery_files(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.guard_delivery_album_cover()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.cover_file_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.delivery_files f
    WHERE f.id = NEW.cover_file_id AND f.delivery_id = NEW.delivery_id AND f.status = 'ready'
  ) THEN
    RAISE EXCEPTION 'Album cover must be a finished file of the same delivery' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER delivery_albums_cover_guard
  BEFORE INSERT OR UPDATE OF cover_file_id, delivery_id ON public.delivery_albums
  FOR EACH ROW EXECUTE FUNCTION public.guard_delivery_album_cover();

COMMIT;
