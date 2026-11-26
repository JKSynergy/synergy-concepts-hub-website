-- ============================================================================
-- Migration 043: Delivery galleries — payment lock, previews, favourites, sharing
-- ============================================================================
-- * Downloads of originals (single files and "Download all") open only when
--   the project's invoices are cleared: at least one issued invoice on the
--   project, and every issued invoice paid in full (settled payments cover the
--   total). Staff can unlock a delivery early (audited).
-- * Until then clients browse web-size previews that carry a watermark. The
--   uploader's browser makes three images per photo: a grid thumbnail, a clean
--   preview and a watermarked preview. The server picks which preview to sign.
-- * Clients can heart photos (favourites) and share a view-only gallery link
--   with guests. Guests never download.

BEGIN;

-- ── Columns ─────────────────────────────────────────────────────────────────
ALTER TABLE public.deliveries
  ADD COLUMN downloads_unlocked boolean NOT NULL DEFAULT false,
  ADD COLUMN cover_file_id uuid REFERENCES public.delivery_files(id) ON DELETE SET NULL;

ALTER TABLE public.delivery_files
  ADD COLUMN width integer CHECK (width IS NULL OR width BETWEEN 1 AND 100000),
  ADD COLUMN height integer CHECK (height IS NULL OR height BETWEEN 1 AND 100000),
  ADD COLUMN preview_key text UNIQUE,
  ADD COLUMN preview_wm_key text UNIQUE,
  ADD CONSTRAINT delivery_files_preview_in_delivery
    CHECK (preview_key IS NULL OR preview_key = 'd/' || project_id::text || '/' || delivery_id::text || '/p/' || id::text || '.jpg'),
  ADD CONSTRAINT delivery_files_preview_wm_in_delivery
    CHECK (preview_wm_key IS NULL OR preview_wm_key = 'd/' || project_id::text || '/' || delivery_id::text || '/w/' || id::text || '.jpg');

-- The cover must be a file of the same delivery.
CREATE OR REPLACE FUNCTION public.guard_delivery_cover()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.cover_file_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.delivery_files f WHERE f.id = NEW.cover_file_id AND f.delivery_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'Cover photo must belong to this delivery' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER deliveries_cover_guard
  BEFORE INSERT OR UPDATE OF cover_file_id ON public.deliveries
  FOR EACH ROW EXECUTE FUNCTION public.guard_delivery_cover();

-- ── Payment lock ────────────────────────────────────────────────────────────

-- Internal: are all issued invoices on this project paid in full? (No checks
-- on the caller; not executable by users.)
CREATE OR REPLACE FUNCTION public.project_invoices_cleared_internal(p_project_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH issued AS (
    SELECT i.id, round(i.total * 100)::bigint AS total_minor
    FROM public.invoices i
    WHERE i.project_id = p_project_id
      AND i.status::text NOT IN ('draft', 'cancelled')
  ),
  owing AS (
    SELECT iss.id,
           iss.total_minor - coalesce((
             SELECT sum(round(p.amount * 100)::bigint)
             FROM public.payments p
             WHERE p.invoice_id = iss.id AND p.paid_at IS NOT NULL
           ), 0) AS balance_minor
    FROM issued iss
  )
  SELECT EXISTS (SELECT 1 FROM issued)
     AND NOT EXISTS (SELECT 1 FROM owing WHERE balance_minor > 0);
$$;
REVOKE ALL ON FUNCTION public.project_invoices_cleared_internal(uuid) FROM PUBLIC, anon, authenticated;

-- Can the caller download originals from this delivery?
-- Staff: always. Owning client: when the delivery is visible to them and
-- either staff unlocked it or the project's invoices are cleared.
CREATE OR REPLACE FUNCTION public.delivery_downloads_allowed(p_delivery_id uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.deliveries%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RETURN false; END IF;
  SELECT * INTO v FROM public.deliveries WHERE id = p_delivery_id;
  IF NOT FOUND OR v.status <> 'ready' THEN RETURN false; END IF;
  IF public.is_staff() THEN RETURN true; END IF;
  IF NOT public.client_can_see_delivery(p_delivery_id) THEN RETURN false; END IF;
  RETURN v.downloads_unlocked OR public.project_invoices_cleared_internal(v.project_id);
END;
$$;
REVOKE ALL ON FUNCTION public.delivery_downloads_allowed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delivery_downloads_allowed(uuid) TO authenticated;

-- Lock state for a guest share page (server only, called with the service role).
CREATE OR REPLACE FUNCTION public.delivery_unlocked_for_display(p_delivery_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce((
    SELECT d.downloads_unlocked OR public.project_invoices_cleared_internal(d.project_id)
    FROM public.deliveries d WHERE d.id = p_delivery_id
  ), false);
$$;
REVOKE ALL ON FUNCTION public.delivery_unlocked_for_display(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delivery_unlocked_for_display(uuid) TO service_role;

-- Staff override: unlock (or re-lock) downloads before the invoice is cleared.
CREATE OR REPLACE FUNCTION public.set_delivery_downloads(
  p_delivery_id uuid,
  p_project_id uuid,
  p_unlocked boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.deliveries%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_staff() THEN
    RAISE EXCEPTION 'Only active administrators or staff may change download access'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_unlocked IS NULL THEN
    RAISE EXCEPTION 'Choose unlock or lock' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO v FROM public.deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR v.project_id <> p_project_id OR v.status IN ('expired', 'deleted') THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'not_found');
  END IF;
  IF v.downloads_unlocked = p_unlocked THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'already_set');
  END IF;
  UPDATE public.deliveries SET downloads_unlocked = p_unlocked WHERE id = v.id;
  PERFORM public.write_audit_log(
    CASE WHEN p_unlocked THEN 'delivery.downloads_unlocked' ELSE 'delivery.downloads_locked' END,
    'deliveries', v.id,
    jsonb_build_object('downloads_unlocked', v.downloads_unlocked),
    jsonb_build_object('downloads_unlocked', p_unlocked),
    jsonb_build_object('project_id', v.project_id, 'title', v.title,
                       'invoices_cleared', public.project_invoices_cleared_internal(v.project_id))
  );
  RETURN jsonb_build_object('changed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.set_delivery_downloads(uuid, uuid, boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.set_delivery_downloads(uuid, uuid, boolean) TO authenticated;

-- Staff pick the cover photo.
CREATE OR REPLACE FUNCTION public.set_delivery_cover(
  p_delivery_id uuid,
  p_project_id uuid,
  p_file_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_staff() THEN
    RAISE EXCEPTION 'Only active administrators or staff may set the cover'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.delivery_files f
    JOIN public.deliveries d ON d.id = f.delivery_id
    WHERE f.id = p_file_id AND d.id = p_delivery_id AND d.project_id = p_project_id
      AND f.status = 'ready' AND f.kind = 'image'
  ) THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'not_found');
  END IF;
  UPDATE public.deliveries SET cover_file_id = p_file_id WHERE id = p_delivery_id;
  RETURN jsonb_build_object('changed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.set_delivery_cover(uuid, uuid, uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.set_delivery_cover(uuid, uuid, uuid) TO authenticated;

-- ── Favourites ──────────────────────────────────────────────────────────────
CREATE TABLE public.delivery_favourites (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES public.delivery_files(id) ON DELETE CASCADE,
  delivery_id uuid NOT NULL REFERENCES public.deliveries(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, file_id)
);
CREATE INDEX idx_delivery_favourites_delivery ON public.delivery_favourites (delivery_id);

CREATE OR REPLACE FUNCTION public.guard_delivery_favourite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.delivery_files f WHERE f.id = NEW.file_id AND f.delivery_id = NEW.delivery_id) THEN
    RAISE EXCEPTION 'Favourite does not match its delivery' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER delivery_favourites_guard
  BEFORE INSERT OR UPDATE ON public.delivery_favourites
  FOR EACH ROW EXECUTE FUNCTION public.guard_delivery_favourite();

ALTER TABLE public.delivery_favourites ENABLE ROW LEVEL SECURITY;

CREATE POLICY "delivery_favourites_select" ON public.delivery_favourites
  FOR SELECT USING (user_id = auth.uid() OR public.is_staff());
CREATE POLICY "delivery_favourites_insert_own" ON public.delivery_favourites
  FOR INSERT WITH CHECK (user_id = auth.uid() AND public.client_can_see_delivery(delivery_id));
CREATE POLICY "delivery_favourites_delete_own" ON public.delivery_favourites
  FOR DELETE USING (user_id = auth.uid());

REVOKE ALL ON public.delivery_favourites FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.delivery_favourites TO authenticated;

-- ── Share links (view only, for guests) ─────────────────────────────────────
-- No token is stored: the link is the row id plus a server-side HMAC of it
-- (lib/delivery/share-token.ts), so a database row alone is not a working link.
CREATE TABLE public.delivery_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES public.deliveries(id) ON DELETE CASCADE,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX idx_delivery_shares_one_active ON public.delivery_shares (delivery_id) WHERE revoked_at IS NULL;

ALTER TABLE public.delivery_shares ENABLE ROW LEVEL SECURITY;
CREATE POLICY "delivery_shares_select" ON public.delivery_shares
  FOR SELECT USING (public.is_staff() OR public.client_can_see_delivery(delivery_id));
REVOKE ALL ON public.delivery_shares FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.delivery_shares TO authenticated;

COMMIT;
