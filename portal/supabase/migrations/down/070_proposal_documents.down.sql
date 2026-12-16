-- Reverses 070_proposal_documents.sql: drops the signed-copy functions only.
-- It NEVER deletes the 'proposal-documents' bucket or any stored file, and it
-- refuses while any proposal records a signed copy, so no recorded file loses
-- its way back. Review stored objects by hand; take a backup first
-- (docs/BACKUP-AND-RECOVERY.md). Apply before down/069.
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.proposals') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.proposals WHERE signed_copy_path IS NOT NULL) THEN
    RAISE EXCEPTION 'Proposals record signed copies. Review them before rolling back 070.';
  END IF;
END;
$$;
DROP FUNCTION IF EXISTS public.record_proposal_signed_copy_download(UUID);
DROP FUNCTION IF EXISTS public.register_proposal_signed_copy(UUID, TEXT, TEXT, TEXT, BIGINT);
-- The bucket and any files in it are intentionally left in place (see above).
COMMIT;
