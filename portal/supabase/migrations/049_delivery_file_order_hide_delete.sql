-- ============================================================================
-- Migration 049: Photo order, hidden photos, deleting photos
-- ============================================================================
-- 1. position: staff set the order of photos within an album (null = by name).
-- 2. hidden: staff hide a photo from the client and share links without
--    deleting it. Hidden photos are invisible to clients at the database level.
-- 3. delete_delivery_files(): administrators remove photos from a gallery
--    (audited). It returns the storage keys so the server deletes the files.
--
-- Requires migrations 042 and 043.

BEGIN;

ALTER TABLE public.delivery_files
  ADD COLUMN position integer CONSTRAINT delivery_files_position_check CHECK (position >= 0),
  ADD COLUMN hidden boolean NOT NULL DEFAULT false;

-- Clients never see hidden files (staff see everything, as before).
DROP POLICY "delivery_files_select_staff_or_client" ON public.delivery_files;
CREATE POLICY "delivery_files_select_staff_or_client" ON public.delivery_files
  FOR SELECT USING (
    public.is_staff()
    OR (status = 'ready' AND NOT hidden AND public.client_can_see_delivery(delivery_id))
  );

CREATE OR REPLACE FUNCTION public.delete_delivery_files(
  p_delivery_id uuid,
  p_file_ids uuid[]
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.deliveries%ROWTYPE;
  v_keys text[];
  v_names text[];
  v_count integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only active administrators may delete photos'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_file_ids IS NULL OR cardinality(p_file_ids) = 0 OR cardinality(p_file_ids) > 3000 THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'nothing');
  END IF;

  SELECT * INTO v FROM public.deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR v.status NOT IN ('ready', 'uploading') THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'not_found');
  END IF;

  WITH gone AS (
    DELETE FROM public.delivery_files f
    WHERE f.delivery_id = p_delivery_id AND f.id = ANY (p_file_ids)
    RETURNING f.object_key, f.thumb_key, f.preview_key, f.preview_wm_key, f.relative_path
  )
  SELECT
    array_remove(array_agg(object_key) || array_agg(thumb_key) || array_agg(preview_key) || array_agg(preview_wm_key), NULL),
    array_agg(relative_path),
    count(*)
  INTO v_keys, v_names, v_count
  FROM gone;

  IF v_count = 0 THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'not_found');
  END IF;

  UPDATE public.deliveries d
  SET file_count = (SELECT count(*) FROM public.delivery_files WHERE delivery_id = d.id AND status = 'ready'),
      total_bytes = (SELECT coalesce(sum(size_bytes), 0) FROM public.delivery_files WHERE delivery_id = d.id AND status = 'ready')
  WHERE d.id = p_delivery_id;

  PERFORM public.write_audit_log(
    'delivery.files_deleted',
    'deliveries',
    v.id,
    jsonb_build_object('file_count', v.file_count),
    jsonb_build_object('deleted', v_count),
    jsonb_build_object('project_id', v.project_id, 'title', v.title, 'files', to_jsonb(v_names[1:50]))
  );

  RETURN jsonb_build_object('changed', true, 'deleted', v_count, 'keys', to_jsonb(v_keys));
END;
$$;

REVOKE ALL ON FUNCTION public.delete_delivery_files(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_delivery_files(uuid, uuid[]) TO authenticated;

COMMIT;
