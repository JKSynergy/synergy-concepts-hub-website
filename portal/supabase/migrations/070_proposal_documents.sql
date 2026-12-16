-- ============================================================================
-- Migration 070: Signed acceptance copies of proposals (Client Acquisition, Phase 6, R12)
-- SCH Portal / Synergy Concepts Hub
--
-- A private bucket for the signed copy a client returns: PDF only, 10 MB, no
-- storage object policies, so nobody can list, upload, download or sign an
-- object directly. The server prepares a signed upload for a fixed path
-- (<proposal id>/<name>), re-reads the stored object and checks it, then calls
-- register_proposal_signed_copy. Downloads go through
-- record_proposal_signed_copy_download, which audits them; the server then
-- creates a 60-second signed URL. Generated proposal PDFs are never stored.
--
-- Reversed by down/070_proposal_documents.down.sql, which never deletes the
-- bucket or any object.
-- ============================================================================

BEGIN;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('proposal-documents', 'proposal-documents', false, 10485760, ARRAY['application/pdf']::text[])
ON CONFLICT (id) DO UPDATE
  SET public = false, file_size_limit = 10485760, allowed_mime_types = ARRAY['application/pdf']::text[];

CREATE OR REPLACE FUNCTION public.register_proposal_signed_copy(p_id UUID, p_path TEXT, p_name TEXT, p_sha256 TEXT,
  p_size BIGINT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.proposal_lock(p_id);
  PERFORM public.proposal_assert_editor(v);
  IF v.status <> 'accepted' THEN
    RAISE EXCEPTION 'A signed copy can be added once the proposal is accepted' USING ERRCODE = 'check_violation';
  END IF;
  IF v.signed_copy_path IS NOT NULL THEN
    RAISE EXCEPTION 'A signed copy is already recorded' USING ERRCODE = 'check_violation';
  END IF;
  IF p_path IS NULL OR split_part(p_path, '/', 1) <> p_id::text OR p_path ~ '\.\.' OR p_path !~ '\.pdf$' THEN
    RAISE EXCEPTION 'The signed copy must be a PDF stored under this proposal' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.proposals SET signed_copy_path = p_path, signed_copy_name = left(btrim(p_name), 200),
    signed_copy_sha256 = lower(p_sha256), signed_copy_size = p_size, signed_copy_uploaded_at = now(),
    signed_copy_uploaded_by = auth.uid(), updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('proposal.signed_copy_added', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'name', left(btrim(p_name), 200), 'size', p_size,
      'sha256', lower(p_sha256)));
END;
$$;

-- Returns the stored path for the server to sign, after checking and auditing.
CREATE OR REPLACE FUNCTION public.record_proposal_signed_copy_download(p_id UUID)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.proposals WHERE id = p_id;
  IF NOT FOUND OR v.signed_copy_path IS NULL THEN
    RAISE EXCEPTION 'No signed copy' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (public.is_staff() OR (public.is_finance() AND v.status = 'accepted' AND v.archived_at IS NULL)) THEN
    RAISE EXCEPTION 'You cannot download this document' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.write_audit_log('proposal.signed_copy_downloaded', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'name', v.signed_copy_name));
  RETURN v.signed_copy_path;
END;
$$;

REVOKE ALL ON FUNCTION public.register_proposal_signed_copy(UUID, TEXT, TEXT, TEXT, BIGINT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_proposal_signed_copy_download(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_proposal_signed_copy(UUID, TEXT, TEXT, TEXT, BIGINT),
  public.record_proposal_signed_copy_download(UUID) TO authenticated;

COMMIT;
