-- ============================================================================
-- Migration 050: Gallery extras
-- ============================================================================
-- 1. Comments on photos: the client writes a note on a photo ("brighten this
--    one"); staff read them and mark them done.
-- 2. Guest downloads: staff may let share-link guests download web-size
--    photos (never originals) for one gallery.
-- 3. Cover layout for the gallery page.
-- 4. Share links can have a password (stored as a scrypt hash, written by the
--    server only) and a date they stop working.
--
-- Requires migrations 042 and 043.

BEGIN;

ALTER TABLE public.deliveries
  ADD COLUMN guest_downloads boolean NOT NULL DEFAULT false,
  ADD COLUMN cover_style text NOT NULL DEFAULT 'full'
    CONSTRAINT deliveries_cover_style_check CHECK (cover_style IN ('full', 'split', 'title'));

ALTER TABLE public.delivery_shares
  ADD COLUMN passcode_hash text CONSTRAINT delivery_shares_passcode_hash_check CHECK (passcode_hash IS NULL OR passcode_hash LIKE 'scrypt$%'),
  ADD COLUMN expires_at timestamptz;

-- Comments -------------------------------------------------------------------
CREATE TABLE public.delivery_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES public.deliveries(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES public.delivery_files(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  body text NOT NULL CONSTRAINT delivery_comments_body_check CHECK (char_length(btrim(body)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX delivery_comments_delivery_idx ON public.delivery_comments (delivery_id, created_at);

-- The photo must belong to the same delivery.
CREATE OR REPLACE FUNCTION public.guard_delivery_comment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.delivery_files f WHERE f.id = NEW.file_id AND f.delivery_id = NEW.delivery_id) THEN
    RAISE EXCEPTION 'Comment must be on a file of the same delivery' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER delivery_comments_guard
  BEFORE INSERT OR UPDATE OF file_id, delivery_id ON public.delivery_comments
  FOR EACH ROW EXECUTE FUNCTION public.guard_delivery_comment();

ALTER TABLE public.delivery_comments ENABLE ROW LEVEL SECURITY;

-- Clients: write and read their own comments on deliveries they can see.
-- Staff: read all. Marking done goes through the server.
CREATE POLICY "delivery_comments_select" ON public.delivery_comments
  FOR SELECT USING (public.is_staff() OR (user_id = auth.uid() AND public.client_can_see_delivery(delivery_id)));
CREATE POLICY "delivery_comments_insert_own" ON public.delivery_comments
  FOR INSERT WITH CHECK (user_id = auth.uid() AND resolved_at IS NULL AND public.client_can_see_delivery(delivery_id));
CREATE POLICY "delivery_comments_delete_own_open" ON public.delivery_comments
  FOR DELETE USING (user_id = auth.uid() AND resolved_at IS NULL);

REVOKE ALL ON public.delivery_comments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.delivery_comments TO authenticated;

COMMIT;
