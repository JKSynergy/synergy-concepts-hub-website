-- ============================================================================
-- Migration 047: Album selection (proofing), view counts, first download
-- ============================================================================
-- 1. Album selection. Staff ask the client to choose up to N photos (for
--    example 60 for the printed album). The client's hearts are the choice;
--    the database caps them at N and freezes them once the client submits.
--    Staff can reopen the selection.
-- 2. View counts per day: how often the client (visits, 10 minutes apart) and
--    share-link guests opened the gallery. Written only by the server; staff read them.
-- 3. When the client first downloaded anything.
--
-- Requires migration 043.

BEGIN;

ALTER TABLE public.deliveries
  ADD COLUMN selection_limit integer
    CONSTRAINT deliveries_selection_limit_check CHECK (selection_limit BETWEEN 1 AND 3000),
  ADD COLUMN selection_label text
    CONSTRAINT deliveries_selection_label_check CHECK (char_length(selection_label) BETWEEN 1 AND 80),
  ADD COLUMN selection_submitted_at timestamptz,
  ADD COLUMN client_downloaded_at timestamptz;

-- The selection is open while no submission is recorded.
CREATE OR REPLACE FUNCTION public.delivery_selection_open(p_delivery_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.deliveries d
    WHERE d.id = p_delivery_id AND d.selection_limit IS NOT NULL AND d.selection_submitted_at IS NOT NULL
  );
$$;

-- Room for one more heart from this user under the delivery's limit (no limit: always).
CREATE OR REPLACE FUNCTION public.delivery_selection_has_room(p_delivery_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT (SELECT count(*) FROM public.delivery_favourites f
             WHERE f.delivery_id = p_delivery_id AND f.user_id = auth.uid()) < d.selection_limit
     FROM public.deliveries d WHERE d.id = p_delivery_id AND d.selection_limit IS NOT NULL),
    true);
$$;

REVOKE ALL ON FUNCTION public.delivery_selection_open(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delivery_selection_has_room(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delivery_selection_open(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delivery_selection_has_room(uuid) TO authenticated, service_role;

DROP POLICY "delivery_favourites_insert_own" ON public.delivery_favourites;
DROP POLICY "delivery_favourites_delete_own" ON public.delivery_favourites;
CREATE POLICY "delivery_favourites_insert_own" ON public.delivery_favourites
  FOR INSERT WITH CHECK (
    user_id = auth.uid()
    AND public.client_can_see_delivery(delivery_id)
    AND public.delivery_selection_open(delivery_id)
    AND public.delivery_selection_has_room(delivery_id)
  );
CREATE POLICY "delivery_favourites_delete_own" ON public.delivery_favourites
  FOR DELETE USING (user_id = auth.uid() AND public.delivery_selection_open(delivery_id));

-- View counts ----------------------------------------------------------------
CREATE TABLE public.delivery_view_counts (
  delivery_id uuid NOT NULL REFERENCES public.deliveries(id) ON DELETE CASCADE,
  day date NOT NULL,
  audience text NOT NULL CONSTRAINT delivery_view_counts_audience_check CHECK (audience IN ('client', 'guest')),
  views integer NOT NULL DEFAULT 0 CHECK (views >= 0),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (delivery_id, day, audience)
);

ALTER TABLE public.delivery_view_counts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "delivery_view_counts_staff_select" ON public.delivery_view_counts
  FOR SELECT USING (public.is_staff());
REVOKE ALL ON public.delivery_view_counts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.delivery_view_counts TO authenticated;

CREATE OR REPLACE FUNCTION public.record_delivery_view(p_delivery_id uuid, p_audience text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.delivery_view_counts (delivery_id, day, audience, views, last_seen_at)
  VALUES (p_delivery_id, (now() AT TIME ZONE 'Africa/Kampala')::date, p_audience, 1, now())
  ON CONFLICT (delivery_id, day, audience)
  -- The client's own page reloads while it waits for a payment, so their
  -- openings within 10 minutes count as one visit. Every guest opening counts.
  DO UPDATE SET
    views = public.delivery_view_counts.views + CASE
      WHEN EXCLUDED.audience = 'guest' OR public.delivery_view_counts.last_seen_at < now() - interval '10 minutes' THEN 1
      ELSE 0 END,
    last_seen_at = now();
$$;

REVOKE ALL ON FUNCTION public.record_delivery_view(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_delivery_view(uuid, text) TO service_role;

COMMIT;
