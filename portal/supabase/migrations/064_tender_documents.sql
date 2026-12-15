-- ============================================================================
-- Migration 064: Tender assessment, requirements, documents and the company
-- document library (Client Acquisition, Phase 5)
-- SCH Portal / Synergy Concepts Hub
--
--   tender_assessment_items  bid/no-bid criteria: four knockout criteria (pass,
--                            fail, unknown) and six rated ones (strong, partial,
--                            weak, unknown); a rule-based band, no numeric score
--   tender_requirements      the checklist (category "security_or_bond" covers bid
--                            securities, performance bonds and similar, Q2)
--   tender_documents         versioned metadata of files in the private bucket, an
--                            external link, or a pinned company library version;
--                            never deleted; submitted copies frozen
--   company_documents        the library (T10): group-wide (business NULL) or per
--                            business, with optional issue and expiry dates (Q4)
--   bucket tender-documents  private, 20 MB, PDF/DOCX/XLSX/PPTX/JPEG/PNG, and no
--                            storage.objects policies: only server actions using
--                            the service key reach it, after their own role checks
--
-- No antivirus scanning is available; the server checks file signatures and
-- rejects macro-enabled Office files (plan §11, §17).
-- Signed-in admin and staff can only read; writes go through migration 065.
-- Reversed by down/064_tender_documents.down.sql (which never deletes files).
-- ============================================================================

BEGIN;

-- 1. Assessment ---------------------------------------------------------------------------------

-- Band (plan §10.2), checked in this order:
--   blocked       any knockout criterion fails
--   insufficient  more than half of the ten criteria are unknown (or not rated)
--   favourable    every knockout passes and no rated criterion is weak
--   mixed         everything else
-- p: { criterion: rating }. lib/tenders/assessment.ts mirrors this; a test checks both agree.
CREATE OR REPLACE FUNCTION public.tender_assessment_band(p JSONB)
RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  WITH c(criterion, knockout) AS (VALUES
    ('services_match', true), ('eligibility', true), ('mandatory_documents_available', true),
    ('deadline_feasible', true), ('relevant_experience', false), ('technical_capacity', false),
    ('financial_capacity', false), ('delivery_capacity', false), ('commercial_attractiveness', false),
    ('risk', false)),
  r AS (SELECT c.knockout, coalesce(nullif(p ->> c.criterion, ''), 'unknown') AS rating FROM c),
  s AS (SELECT
    count(*) FILTER (WHERE knockout AND rating = 'fail') AS ko_fail,
    count(*) FILTER (WHERE knockout AND rating = 'pass') AS ko_pass,
    count(*) FILTER (WHERE NOT knockout AND rating = 'weak') AS weak,
    count(*) FILTER (WHERE rating = 'unknown') AS unknown
    FROM r)
  SELECT CASE
    WHEN s.ko_fail > 0 THEN 'blocked'
    WHEN s.unknown > 5 THEN 'insufficient'
    WHEN s.ko_pass = 4 AND s.weak = 0 THEN 'favourable'
    ELSE 'mixed'
  END FROM s
$$;

CREATE TABLE IF NOT EXISTS public.tender_assessment_items (
  tender_id UUID NOT NULL REFERENCES public.tenders(id) ON DELETE RESTRICT,
  criterion TEXT NOT NULL CHECK (criterion IN (
    'services_match', 'eligibility', 'mandatory_documents_available', 'deadline_feasible',
    'relevant_experience', 'technical_capacity', 'financial_capacity', 'delivery_capacity',
    'commercial_attractiveness', 'risk')),
  rating TEXT NOT NULL,
  note TEXT NULL CHECK (char_length(note) <= 1000 AND public.check_no_secrets_in_text(note)),
  rated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  rated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tender_id, criterion),
  CONSTRAINT tender_assessment_rating CHECK (
    CASE WHEN criterion IN ('services_match', 'eligibility', 'mandatory_documents_available', 'deadline_feasible')
      THEN rating IN ('pass', 'fail', 'unknown')
      ELSE rating IN ('strong', 'partial', 'weak', 'unknown') END)
);

CREATE OR REPLACE FUNCTION public.guard_tender_assessment_item()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.tender_id <> OLD.tender_id OR NEW.criterion <> OLD.criterion) THEN
    RAISE EXCEPTION 'Only the rating and note of a criterion can change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tender_assessment_items_guard ON public.tender_assessment_items;
CREATE TRIGGER tender_assessment_items_guard BEFORE INSERT OR UPDATE ON public.tender_assessment_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_tender_assessment_item();
DROP TRIGGER IF EXISTS tender_assessment_items_no_delete ON public.tender_assessment_items;
CREATE TRIGGER tender_assessment_items_no_delete BEFORE DELETE ON public.tender_assessment_items
  FOR EACH ROW EXECUTE FUNCTION public.reject_tender_delete();
DROP TRIGGER IF EXISTS tender_assessment_items_no_truncate ON public.tender_assessment_items;
CREATE TRIGGER tender_assessment_items_no_truncate BEFORE TRUNCATE ON public.tender_assessment_items
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_tender_delete();

CREATE OR REPLACE FUNCTION public.record_tender_assessment_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.rating = OLD.rating AND NEW.note IS NOT DISTINCT FROM OLD.note THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.tender_history (tender_id, event, field, old_value, new_value, actor_id)
  VALUES (NEW.tender_id, 'assessed', NEW.criterion,
    CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('rating', OLD.rating, 'note', OLD.note) END,
    jsonb_build_object('rating', NEW.rating, 'note', NEW.note), auth.uid());
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tender_assessment_items_history ON public.tender_assessment_items;
CREATE TRIGGER tender_assessment_items_history AFTER INSERT OR UPDATE ON public.tender_assessment_items
  FOR EACH ROW EXECUTE FUNCTION public.record_tender_assessment_history();

-- 2. Requirements checklist ----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tender_requirements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id UUID NOT NULL REFERENCES public.tenders(id) ON DELETE RESTRICT,
  category TEXT NOT NULL CHECK (category IN (
    'eligibility', 'statutory_document', 'company_profile', 'experience', 'technical_proposal',
    'financial_proposal', 'form', 'sample_or_portfolio', 'security_or_bond', 'site_visit', 'other')),
  description TEXT NOT NULL CHECK (char_length(btrim(description)) BETWEEN 3 AND 500
    AND public.check_no_secrets_in_text(description)),
  mandatory BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'ready', 'not_applicable', 'waived')),
  status_note TEXT NULL CHECK (char_length(status_note) <= 2000 AND public.check_no_secrets_in_text(status_note)),
  assignee_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  due_on DATE NULL,
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ NULL,
  removed_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- Waiving or marking not applicable is explained.
  CONSTRAINT tender_requirements_status_note CHECK (
    status NOT IN ('waived', 'not_applicable') OR char_length(btrim(coalesce(status_note, ''))) >= 10)
);
CREATE INDEX IF NOT EXISTS tender_requirements_tender_idx ON public.tender_requirements (tender_id, position)
  WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS tender_requirements_assignee_idx ON public.tender_requirements (assignee_id)
  WHERE assignee_id IS NOT NULL AND removed_at IS NULL;

DROP TRIGGER IF EXISTS set_tender_requirements_updated_at ON public.tender_requirements;
CREATE TRIGGER set_tender_requirements_updated_at BEFORE UPDATE ON public.tender_requirements
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.guard_tender_requirement()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.tender_id <> OLD.tender_id OR NEW.created_at <> OLD.created_at
      OR NEW.created_by IS DISTINCT FROM OLD.created_by OR OLD.removed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A removed requirement cannot change, and a requirement stays on its tender'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.assignee_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id) AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW.assignee_id AND p.role IN ('admin', 'staff') AND p.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The person responsible must be an active Synergy team member' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tender_requirements_guard ON public.tender_requirements;
CREATE TRIGGER tender_requirements_guard BEFORE INSERT OR UPDATE ON public.tender_requirements
  FOR EACH ROW EXECUTE FUNCTION public.guard_tender_requirement();
DROP TRIGGER IF EXISTS tender_requirements_no_delete ON public.tender_requirements;
CREATE TRIGGER tender_requirements_no_delete BEFORE DELETE ON public.tender_requirements
  FOR EACH ROW EXECUTE FUNCTION public.reject_tender_delete();
DROP TRIGGER IF EXISTS tender_requirements_no_truncate ON public.tender_requirements;
CREATE TRIGGER tender_requirements_no_truncate BEFORE TRUNCATE ON public.tender_requirements
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_tender_delete();

CREATE OR REPLACE FUNCTION public.record_tender_requirement_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old JSONB;
  v_new JSONB;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.tender_history (tender_id, event, field, new_value, actor_id)
    VALUES (NEW.tender_id, 'requirement_added', NEW.id::text,
      jsonb_build_object('category', NEW.category, 'description', NEW.description, 'mandatory', NEW.mandatory,
        'status', NEW.status), auth.uid());
    RETURN NEW;
  END IF;
  IF NEW.removed_at IS NOT NULL AND OLD.removed_at IS NULL THEN
    INSERT INTO public.tender_history (tender_id, event, field, old_value, actor_id)
    VALUES (NEW.tender_id, 'requirement_removed', NEW.id::text,
      jsonb_build_object('description', OLD.description, 'status', OLD.status), auth.uid());
    RETURN NEW;
  END IF;
  SELECT jsonb_object_agg(k, to_jsonb(OLD) -> k), jsonb_object_agg(k, to_jsonb(NEW) -> k) INTO v_old, v_new
  FROM unnest(ARRAY['category', 'description', 'mandatory', 'status', 'status_note', 'assignee_id', 'due_on',
    'position']) k
  WHERE to_jsonb(OLD) -> k IS DISTINCT FROM to_jsonb(NEW) -> k;
  IF v_new IS NOT NULL THEN
    INSERT INTO public.tender_history (tender_id, event, field, old_value, new_value, actor_id)
    VALUES (NEW.tender_id, 'requirement_changed', NEW.id::text, v_old, v_new, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tender_requirements_history ON public.tender_requirements;
CREATE TRIGGER tender_requirements_history AFTER INSERT OR UPDATE ON public.tender_requirements
  FOR EACH ROW EXECUTE FUNCTION public.record_tender_requirement_history();

-- 3. Company document library (T10, Q4) ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL: belongs to Synergy Concepts Hub as a group.
  business TEXT NULL REFERENCES public.business_units(code) ON DELETE RESTRICT,
  doc_type TEXT NOT NULL CHECK (doc_type IN (
    'incorporation', 'tin', 'tax_clearance', 'trading_licence', 'nssf', 'vat_registration', 'company_profile',
    'portfolio', 'bank_reference', 'insurance', 'other')),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 3 AND 200 AND public.check_no_secrets_in_text(title)),
  issued_on DATE NULL,
  expires_on DATE NULL,
  storage_path TEXT NOT NULL UNIQUE CHECK (storage_path ~ '^library/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9][A-Za-z0-9._-]{0,119}$'),
  original_name TEXT NOT NULL CHECK (char_length(original_name) BETWEEN 1 AND 255),
  mime_type TEXT NOT NULL CHECK (mime_type IN (
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg', 'image/png')),
  size_bytes BIGINT NOT NULL CHECK (size_bytes BETWEEN 1 AND 20971520),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- Versions: version_of points at the first version; the old file is kept.
  version_of UUID NULL REFERENCES public.company_documents(id) ON DELETE RESTRICT,
  version_no INTEGER NOT NULL DEFAULT 1 CHECK (version_no >= 1),
  superseded_at TIMESTAMPTZ NULL,
  superseded_by UUID NULL REFERENCES public.company_documents(id) ON DELETE RESTRICT,
  uploaded_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ NULL,
  archived_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  archive_reason TEXT NULL CHECK (char_length(archive_reason) <= 2000 AND public.check_no_secrets_in_text(archive_reason)),
  CONSTRAINT company_documents_dates CHECK (issued_on IS NULL OR expires_on IS NULL OR expires_on > issued_on),
  CONSTRAINT company_documents_version_chain CHECK ((version_of IS NULL) = (version_no = 1)),
  CONSTRAINT company_documents_superseded CHECK ((superseded_at IS NULL) = (superseded_by IS NULL)),
  CONSTRAINT company_documents_archive_reason CHECK (
    (archived_at IS NULL) = (archive_reason IS NULL)
    AND (archive_reason IS NULL OR char_length(btrim(archive_reason)) >= 5))
);
CREATE UNIQUE INDEX IF NOT EXISTS company_documents_version_uq ON public.company_documents (version_of, version_no)
  WHERE version_of IS NOT NULL;
CREATE INDEX IF NOT EXISTS company_documents_current_idx ON public.company_documents (doc_type, business)
  WHERE superseded_at IS NULL AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS company_documents_expiry_idx ON public.company_documents (expires_on)
  WHERE expires_on IS NOT NULL AND superseded_at IS NULL AND archived_at IS NULL;

-- The file and its metadata never change. Only the title and dates (to correct
-- them), superseding (once) and archiving (once) are possible.
CREATE OR REPLACE FUNCTION public.guard_company_document()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.version_of IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.company_documents d WHERE d.id = NEW.version_of AND d.version_of IS NULL
    ) THEN
      RAISE EXCEPTION 'A new version must point at the first version of the document' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.storage_path <> OLD.storage_path OR NEW.original_name <> OLD.original_name OR NEW.mime_type <> OLD.mime_type
     OR NEW.size_bytes <> OLD.size_bytes OR NEW.sha256 <> OLD.sha256 OR NEW.version_of IS DISTINCT FROM OLD.version_of
     OR NEW.version_no <> OLD.version_no OR NEW.uploaded_at <> OLD.uploaded_at
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by OR NEW.doc_type <> OLD.doc_type
     OR NEW.business IS DISTINCT FROM OLD.business THEN
    RAISE EXCEPTION 'A library file, its type and its business never change; upload a new version'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'An archived library document cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.superseded_at IS NOT NULL AND (NEW.superseded_at IS DISTINCT FROM OLD.superseded_at
      OR NEW.superseded_by IS DISTINCT FROM OLD.superseded_by) THEN
    RAISE EXCEPTION 'A document is superseded only once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS company_documents_guard ON public.company_documents;
CREATE TRIGGER company_documents_guard BEFORE INSERT OR UPDATE ON public.company_documents
  FOR EACH ROW EXECUTE FUNCTION public.guard_company_document();
DROP TRIGGER IF EXISTS set_company_documents_updated_at ON public.company_documents;
CREATE TRIGGER set_company_documents_updated_at BEFORE UPDATE ON public.company_documents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS company_documents_no_delete ON public.company_documents;
CREATE TRIGGER company_documents_no_delete BEFORE DELETE ON public.company_documents
  FOR EACH ROW EXECUTE FUNCTION public.reject_tender_delete();
DROP TRIGGER IF EXISTS company_documents_no_truncate ON public.company_documents;
CREATE TRIGGER company_documents_no_truncate BEFORE TRUNCATE ON public.company_documents
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_tender_delete();

-- 4. Tender documents ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tender_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id UUID NOT NULL REFERENCES public.tenders(id) ON DELETE RESTRICT,
  category TEXT NOT NULL CHECK (category IN (
    'notice', 'addendum', 'clarification', 'technical_submission', 'financial_submission', 'supporting',
    'submission_receipt', 'award_letter', 'regret_letter', 'other')),
  requirement_id UUID NULL REFERENCES public.tender_requirements(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 3 AND 200 AND public.check_no_secrets_in_text(title)),
  storage_path TEXT NULL UNIQUE CHECK (storage_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9][A-Za-z0-9._-]{0,119}$'),
  external_url TEXT NULL CHECK (char_length(external_url) <= 500 AND external_url ~ '^https://[^[:space:]]+$'
    AND public.check_no_secrets_in_text(external_url)),
  company_document_id UUID NULL REFERENCES public.company_documents(id) ON DELETE RESTRICT,
  original_name TEXT NULL CHECK (char_length(original_name) BETWEEN 1 AND 255),
  mime_type TEXT NULL CHECK (mime_type IN (
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg', 'image/png')),
  size_bytes BIGINT NULL CHECK (size_bytes BETWEEN 1 AND 20971520),
  sha256 TEXT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  version_of UUID NULL REFERENCES public.tender_documents(id) ON DELETE RESTRICT,
  version_no INTEGER NOT NULL DEFAULT 1 CHECK (version_no >= 1),
  -- The exact file sent to the issuer. Frozen once the tender is submitted.
  is_submitted_copy BOOLEAN NOT NULL DEFAULT false,
  uploaded_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ NULL,
  archived_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  archive_reason TEXT NULL CHECK (char_length(archive_reason) <= 2000 AND public.check_no_secrets_in_text(archive_reason)),
  -- Exactly one of: a stored file, an external link, a library version.
  CONSTRAINT tender_documents_one_source CHECK (num_nonnulls(storage_path, external_url, company_document_id) = 1),
  -- A stored file has its checked metadata; a link or library version has none here.
  CONSTRAINT tender_documents_file_metadata CHECK (
    CASE WHEN storage_path IS NOT NULL
      THEN original_name IS NOT NULL AND mime_type IS NOT NULL AND size_bytes IS NOT NULL AND sha256 IS NOT NULL
        AND split_part(storage_path, '/', 1) = tender_id::text
      ELSE original_name IS NULL AND mime_type IS NULL AND size_bytes IS NULL AND sha256 IS NULL
    END),
  CONSTRAINT tender_documents_version_chain CHECK ((version_of IS NULL) = (version_no = 1)),
  CONSTRAINT tender_documents_archive_reason CHECK (
    (archived_at IS NULL) = (archive_reason IS NULL)
    AND (archive_reason IS NULL OR char_length(btrim(archive_reason)) >= 5))
);
CREATE INDEX IF NOT EXISTS tender_documents_tender_idx ON public.tender_documents (tender_id, category);
CREATE UNIQUE INDEX IF NOT EXISTS tender_documents_version_uq ON public.tender_documents (version_of, version_no)
  WHERE version_of IS NOT NULL;
CREATE INDEX IF NOT EXISTS tender_documents_company_idx ON public.tender_documents (company_document_id)
  WHERE company_document_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tender_documents_requirement_idx ON public.tender_documents (requirement_id)
  WHERE requirement_id IS NOT NULL;

-- Rows never change except archiving (once) and marking a submitted copy before
-- submission. Once the tender is submitted, its submitted copies are frozen.
CREATE OR REPLACE FUNCTION public.guard_tender_document()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tender public.tenders%ROWTYPE;
BEGIN
  SELECT * INTO v_tender FROM public.tenders WHERE id = NEW.tender_id;
  IF TG_OP = 'INSERT' THEN
    IF v_tender.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'This tender was archived' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.is_submitted_copy AND v_tender.submitted_at IS NOT NULL THEN
      RAISE EXCEPTION 'The tender was already submitted; its submitted copies cannot change'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.requirement_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.tender_requirements r
      WHERE r.id = NEW.requirement_id AND r.tender_id = NEW.tender_id AND r.removed_at IS NULL
    ) THEN
      RAISE EXCEPTION 'The requirement must be on the same tender' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.version_of IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.tender_documents d
      WHERE d.id = NEW.version_of AND d.tender_id = NEW.tender_id AND d.version_of IS NULL
    ) THEN
      RAISE EXCEPTION 'A new version must point at the first version of a document on the same tender'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.company_document_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.company_documents c
      WHERE c.id = NEW.company_document_id AND c.archived_at IS NULL AND c.superseded_at IS NULL
    ) THEN
      RAISE EXCEPTION 'Attach the current version of an active library document' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tender_id <> OLD.tender_id OR NEW.category <> OLD.category OR NEW.requirement_id IS DISTINCT FROM OLD.requirement_id
     OR NEW.title <> OLD.title OR NEW.storage_path IS DISTINCT FROM OLD.storage_path
     OR NEW.external_url IS DISTINCT FROM OLD.external_url
     OR NEW.company_document_id IS DISTINCT FROM OLD.company_document_id
     OR NEW.original_name IS DISTINCT FROM OLD.original_name OR NEW.mime_type IS DISTINCT FROM OLD.mime_type
     OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes OR NEW.sha256 IS DISTINCT FROM OLD.sha256
     OR NEW.version_of IS DISTINCT FROM OLD.version_of OR NEW.version_no <> OLD.version_no
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by OR NEW.uploaded_at <> OLD.uploaded_at THEN
    RAISE EXCEPTION 'A tender document never changes; upload a new version' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'An archived document cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF v_tender.submitted_at IS NOT NULL AND (OLD.is_submitted_copy OR NEW.is_submitted_copy) THEN
    RAISE EXCEPTION 'The tender was already submitted; its submitted copies cannot change'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tender_documents_guard ON public.tender_documents;
CREATE TRIGGER tender_documents_guard BEFORE INSERT OR UPDATE ON public.tender_documents
  FOR EACH ROW EXECUTE FUNCTION public.guard_tender_document();
DROP TRIGGER IF EXISTS tender_documents_no_delete ON public.tender_documents;
CREATE TRIGGER tender_documents_no_delete BEFORE DELETE ON public.tender_documents
  FOR EACH ROW EXECUTE FUNCTION public.reject_tender_delete();
DROP TRIGGER IF EXISTS tender_documents_no_truncate ON public.tender_documents;
CREATE TRIGGER tender_documents_no_truncate BEFORE TRUNCATE ON public.tender_documents
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_tender_delete();

CREATE OR REPLACE FUNCTION public.record_tender_document_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.tender_history (tender_id, event, field, new_value, actor_id)
    VALUES (NEW.tender_id, 'document_added', NEW.id::text,
      jsonb_strip_nulls(jsonb_build_object('title', NEW.title, 'category', NEW.category, 'version_no', NEW.version_no,
        'version_of', NEW.version_of, 'sha256', NEW.sha256, 'size_bytes', NEW.size_bytes,
        'external', NEW.external_url IS NOT NULL, 'company_document_id', NEW.company_document_id,
        'submitted_copy', NEW.is_submitted_copy)), auth.uid());
  ELSIF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN
    INSERT INTO public.tender_history (tender_id, event, field, note, actor_id)
    VALUES (NEW.tender_id, 'document_archived', NEW.id::text, NEW.archive_reason, auth.uid());
  ELSIF NEW.is_submitted_copy IS DISTINCT FROM OLD.is_submitted_copy THEN
    INSERT INTO public.tender_history (tender_id, event, field, old_value, new_value, actor_id)
    VALUES (NEW.tender_id, 'edited', 'document:' || NEW.id::text,
      jsonb_build_object('is_submitted_copy', OLD.is_submitted_copy),
      jsonb_build_object('is_submitted_copy', NEW.is_submitted_copy), auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tender_documents_history ON public.tender_documents;
CREATE TRIGGER tender_documents_history AFTER INSERT OR UPDATE ON public.tender_documents
  FOR EACH ROW EXECUTE FUNCTION public.record_tender_document_history();

-- 5. Access ------------------------------------------------------------------------------------------
ALTER TABLE public.tender_assessment_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_documents ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.tender_assessment_items, public.tender_requirements, public.company_documents,
  public.tender_documents FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.tender_assessment_items, public.tender_requirements,
  public.company_documents, public.tender_documents FROM authenticated, service_role;
GRANT SELECT ON public.tender_assessment_items, public.tender_requirements, public.company_documents,
  public.tender_documents TO authenticated, service_role;

DROP POLICY IF EXISTS tender_assessment_items_select_staff ON public.tender_assessment_items;
CREATE POLICY tender_assessment_items_select_staff ON public.tender_assessment_items
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS tender_requirements_select_staff ON public.tender_requirements;
CREATE POLICY tender_requirements_select_staff ON public.tender_requirements
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS company_documents_select_staff ON public.company_documents;
CREATE POLICY company_documents_select_staff ON public.company_documents
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS tender_documents_select_staff ON public.tender_documents;
CREATE POLICY tender_documents_select_staff ON public.tender_documents
  FOR SELECT TO authenticated USING (public.is_staff());

REVOKE ALL ON FUNCTION public.tender_assessment_band(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tender_assessment_band(JSONB) TO authenticated;
REVOKE ALL ON FUNCTION public.guard_tender_assessment_item() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_tender_assessment_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_tender_requirement() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_tender_requirement_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_company_document() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_tender_document() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_tender_document_history() FROM PUBLIC, anon, authenticated;

-- 6. Storage: private bucket, no object policies (T9) -----------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('tender-documents', 'tender-documents', false, 20971520, ARRAY[
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/jpeg', 'image/png']::text[])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 20971520, allowed_mime_types = ARRAY[
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/jpeg', 'image/png']::text[];

COMMIT;
