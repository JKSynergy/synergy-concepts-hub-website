-- ============================================================================
-- Migration 044: Delivery albums
-- ============================================================================
-- Staff group a delivery's photos into albums (Ceremony, Reception, Family…)
-- that clients see as tabs. Subfolders of an uploaded folder become albums
-- automatically; staff can then create, rename, reorder and delete albums and
-- move photos between them. Each file is in at most one album.
--
-- Writes go through the server after a staff check (service role).
-- Authenticated users read only.

BEGIN;

CREATE TABLE public.delivery_albums (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES public.deliveries(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT delivery_albums_unique_name UNIQUE (delivery_id, name)
);
CREATE INDEX idx_delivery_albums_delivery ON public.delivery_albums (delivery_id, position);

ALTER TABLE public.delivery_files
  ADD COLUMN album_id uuid REFERENCES public.delivery_albums(id) ON DELETE SET NULL;
CREATE INDEX idx_delivery_files_album ON public.delivery_files (album_id) WHERE album_id IS NOT NULL;

-- A file can only be in an album of its own delivery.
CREATE OR REPLACE FUNCTION public.guard_delivery_file_album()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.album_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.delivery_albums a WHERE a.id = NEW.album_id AND a.delivery_id = NEW.delivery_id
  ) THEN
    RAISE EXCEPTION 'Album belongs to another delivery' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER delivery_files_album_guard
  BEFORE INSERT OR UPDATE OF album_id, delivery_id ON public.delivery_files
  FOR EACH ROW EXECUTE FUNCTION public.guard_delivery_file_album();

ALTER TABLE public.delivery_albums ENABLE ROW LEVEL SECURITY;
CREATE POLICY "delivery_albums_select" ON public.delivery_albums
  FOR SELECT USING (public.is_staff() OR public.client_can_see_delivery(delivery_id));

REVOKE ALL ON public.delivery_albums FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.delivery_albums TO authenticated;

COMMIT;
