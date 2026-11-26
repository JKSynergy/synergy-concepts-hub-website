-- ============================================================================
-- Migration 042: Client deliveries (photo and video folders in Cloudflare R2)
-- ============================================================================
-- A delivery is one folder of finished work (for example a wedding's edited
-- photos) attached to a project. Files live in a private R2 bucket; the
-- database holds the records and decides who may see them.
--
-- * Writes happen only through the server (service role) after the app has
--   checked the caller is active operational staff, or through the governed
--   RPCs below. Authenticated users get SELECT only.
-- * Clients see a delivery only when it is finished, published, not expired,
--   and on a project they own.
-- * Publishing starts a 30-day availability window; staff can extend it.
--   A daily job removes expired files from storage and marks the delivery
--   expired (the record is kept).

BEGIN;

CREATE TABLE public.deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 180),
  status text NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'ready', 'expired', 'deleted')),
  is_visible_to_client boolean NOT NULL DEFAULT false,
  file_count integer NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  total_bytes bigint NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  storage_prefix text NOT NULL UNIQUE,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ready_at timestamptz,
  published_at timestamptz,
  expires_at timestamptz,
  purged_at timestamptz,
  CONSTRAINT deliveries_visible_only_when_ready
    CHECK (NOT is_visible_to_client OR status = 'ready'),
  CONSTRAINT deliveries_prefix_in_project
    CHECK (storage_prefix = 'd/' || project_id::text || '/' || id::text || '/')
);

CREATE INDEX idx_deliveries_project ON public.deliveries (project_id, created_at DESC);
CREATE INDEX idx_deliveries_cleanup ON public.deliveries (status, expires_at) WHERE purged_at IS NULL;

CREATE TABLE public.delivery_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES public.deliveries(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  relative_path text NOT NULL CHECK (char_length(relative_path) BETWEEN 1 AND 400),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  content_type text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'document', 'archive')),
  object_key text NOT NULL UNIQUE,
  thumb_key text UNIQUE,
  upload_id text,
  -- CRC-32 of the file, computed in the uploader's browser. The zip Worker
  -- writes it into the archive so it can stream files without reading them twice.
  crc32 bigint CHECK (crc32 BETWEEN 0 AND 4294967295),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT delivery_files_ready_has_crc CHECK (status <> 'ready' OR crc32 IS NOT NULL),
  CONSTRAINT delivery_files_unique_path UNIQUE (delivery_id, relative_path),
  CONSTRAINT delivery_files_key_in_delivery
    CHECK (object_key = 'd/' || project_id::text || '/' || delivery_id::text || '/f/' || id::text),
  CONSTRAINT delivery_files_thumb_in_delivery
    CHECK (thumb_key IS NULL OR thumb_key = 'd/' || project_id::text || '/' || delivery_id::text || '/t/' || id::text || '.jpg')
);

CREATE INDEX idx_delivery_files_delivery ON public.delivery_files (delivery_id, relative_path);

-- A file must belong to the same project as its delivery.
CREATE OR REPLACE FUNCTION public.guard_delivery_file_project()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.deliveries d
    WHERE d.id = NEW.delivery_id AND d.project_id = NEW.project_id
  ) THEN
    RAISE EXCEPTION 'Delivery file project does not match its delivery'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER delivery_files_project_guard
  BEFORE INSERT OR UPDATE OF delivery_id, project_id ON public.delivery_files
  FOR EACH ROW EXECUTE FUNCTION public.guard_delivery_file_project();

-- ── Row-level security ──────────────────────────────────────────────────────
ALTER TABLE public.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_files ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.client_can_see_delivery(p_delivery_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.deliveries d
    WHERE d.id = p_delivery_id
      AND d.status = 'ready'
      AND d.is_visible_to_client
      AND d.expires_at > now()
      AND public.owns_project(d.project_id)
  );
$$;
REVOKE ALL ON FUNCTION public.client_can_see_delivery(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_can_see_delivery(uuid) TO authenticated;

CREATE POLICY "deliveries_select_staff_or_client" ON public.deliveries
  FOR SELECT USING (
    public.is_staff()
    OR (
      status = 'ready'
      AND is_visible_to_client
      AND expires_at > now()
      AND public.owns_project(project_id)
    )
  );

CREATE POLICY "delivery_files_select_staff_or_client" ON public.delivery_files
  FOR SELECT USING (
    public.is_staff()
    OR (status = 'ready' AND public.client_can_see_delivery(delivery_id))
  );

REVOKE ALL ON public.deliveries, public.delivery_files FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.deliveries, public.delivery_files TO authenticated;

-- ── Governed changes (active admin/staff, audited) ──────────────────────────

CREATE OR REPLACE FUNCTION public.set_delivery_visibility(
  p_delivery_id uuid,
  p_project_id uuid,
  p_visible boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.deliveries%ROWTYPE;
  v_expires timestamptz;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_staff() THEN
    RAISE EXCEPTION 'Only active administrators or staff may publish deliveries'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_delivery_id IS NULL OR p_project_id IS NULL OR p_visible IS NULL THEN
    RAISE EXCEPTION 'Delivery, project and visibility are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v FROM public.deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR v.project_id <> p_project_id THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'not_found');
  END IF;
  IF p_visible AND v.status <> 'ready' THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'not_ready', 'status', v.status);
  END IF;
  IF v.is_visible_to_client = p_visible THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'already_set', 'expires_at', v.expires_at);
  END IF;

  -- Publishing opens (or reopens) a 30-day window; an unexpired window is kept.
  v_expires := CASE
    WHEN p_visible AND (v.expires_at IS NULL OR v.expires_at <= now()) THEN now() + interval '30 days'
    ELSE v.expires_at
  END;

  UPDATE public.deliveries
  SET is_visible_to_client = p_visible,
      published_at = CASE WHEN p_visible THEN coalesce(published_at, now()) ELSE published_at END,
      expires_at = v_expires
  WHERE id = v.id;

  PERFORM public.write_audit_log(
    CASE WHEN p_visible THEN 'delivery.published' ELSE 'delivery.unpublished' END,
    'deliveries',
    v.id,
    jsonb_build_object('is_visible_to_client', v.is_visible_to_client, 'expires_at', v.expires_at),
    jsonb_build_object('is_visible_to_client', p_visible, 'expires_at', v_expires),
    jsonb_build_object('project_id', v.project_id, 'title', v.title, 'file_count', v.file_count)
  );

  RETURN jsonb_build_object('changed', true, 'visibility', p_visible, 'expires_at', v_expires);
END;
$$;

CREATE OR REPLACE FUNCTION public.extend_delivery(
  p_delivery_id uuid,
  p_project_id uuid,
  p_days integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.deliveries%ROWTYPE;
  v_expires timestamptz;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_staff() THEN
    RAISE EXCEPTION 'Only active administrators or staff may extend deliveries'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_days IS NULL OR p_days < 1 OR p_days > 90 THEN
    RAISE EXCEPTION 'Extend by 1 to 90 days' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v FROM public.deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR v.project_id <> p_project_id THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'not_found');
  END IF;
  IF v.status <> 'ready' THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'not_ready', 'status', v.status);
  END IF;

  v_expires := greatest(coalesce(v.expires_at, now()), now()) + make_interval(days => p_days);
  UPDATE public.deliveries SET expires_at = v_expires WHERE id = v.id;

  PERFORM public.write_audit_log(
    'delivery.extended', 'deliveries', v.id,
    jsonb_build_object('expires_at', v.expires_at),
    jsonb_build_object('expires_at', v_expires),
    jsonb_build_object('project_id', v.project_id, 'title', v.title, 'days', p_days)
  );
  RETURN jsonb_build_object('changed', true, 'expires_at', v_expires);
END;
$$;

-- Deleting is admin-only. The record is kept (status 'deleted'); the daily
-- job, or the server straight away, removes the files from storage.
CREATE OR REPLACE FUNCTION public.mark_delivery_deleted(
  p_delivery_id uuid,
  p_project_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.deliveries%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only active administrators may delete deliveries'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v FROM public.deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR v.project_id <> p_project_id THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'not_found');
  END IF;
  IF v.status = 'deleted' THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'already_set');
  END IF;

  UPDATE public.deliveries
  SET status = 'deleted', is_visible_to_client = false
  WHERE id = v.id;

  PERFORM public.write_audit_log(
    'delivery.deleted', 'deliveries', v.id,
    jsonb_build_object('status', v.status, 'is_visible_to_client', v.is_visible_to_client),
    jsonb_build_object('status', 'deleted', 'is_visible_to_client', false),
    jsonb_build_object('project_id', v.project_id, 'title', v.title, 'file_count', v.file_count, 'total_bytes', v.total_bytes)
  );
  RETURN jsonb_build_object('changed', true);
END;
$$;

REVOKE ALL ON FUNCTION public.set_delivery_visibility(uuid, uuid, boolean) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.extend_delivery(uuid, uuid, integer) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.mark_delivery_deleted(uuid, uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.set_delivery_visibility(uuid, uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.extend_delivery(uuid, uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_delivery_deleted(uuid, uuid) TO authenticated;

COMMIT;
