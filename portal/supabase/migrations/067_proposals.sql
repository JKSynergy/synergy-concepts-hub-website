-- ============================================================================
-- Migration 067: Proposals and quotations (Client Acquisition, Phase 6)
-- SCH Portal / Synergy Concepts Hub
--
-- A proposal (or quotation, R3) is a priced offer to a prospect. It belongs to
-- an opportunity, a tender, or both (R2), and is numbered PRO-YYYY-NNNN (R4).
--
--   proposals          one row per proposal; status and acceptance
--   proposal_versions  each revision; frozen once an administrator approves it
--                      (R6): content, lines and totals never change afterwards
--   proposal_items     priced lines of a version (the package and invoice line
--                      shape: charge or discount); frozen with the version
--   proposal_history   append-only record of every change
--
-- Statuses and permitted moves are fixed (plan §9). Totals are calculated by
-- the database when a version is approved (068). One currency per proposal,
-- never converted (R9). Admin and staff read everything; finance reads accepted
-- proposals and their accepted version only (R18); clients see nothing. Every
-- write goes through the SECURITY DEFINER functions in 068 and 069. Nothing is
-- ever deleted except the lines of a draft version, which are replaced as a set.
-- Nothing here creates an account, client, project, invoice, agreement or
-- relationship, and nothing sends any message.
-- Reversed by down/067_proposals.down.sql.
-- ============================================================================

BEGIN;

-- 0. Fixed vocabulary -------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.proposal_move_allowed(p_from TEXT, p_to TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT CASE p_from
    WHEN 'draft' THEN p_to IN ('in_review', 'approved', 'withdrawn')
    WHEN 'in_review' THEN p_to IN ('draft', 'approved', 'withdrawn')
    WHEN 'approved' THEN p_to IN ('sent', 'draft', 'withdrawn')
    WHEN 'sent' THEN p_to IN ('accepted', 'declined', 'draft', 'withdrawn')
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION public.proposal_is_terminal(p_status TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$ SELECT p_status IN ('accepted', 'declined', 'withdrawn') $$;

-- 1. proposals -------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT NOT NULL UNIQUE CHECK (reference ~ '^PRO-[0-9]{4}-[0-9]{4,}$'),
  doc_type TEXT NOT NULL DEFAULT 'quotation' CHECK (doc_type IN ('quotation', 'proposal')),
  opportunity_id UUID NULL REFERENCES public.opportunities(id) ON DELETE RESTRICT,
  tender_id UUID NULL REFERENCES public.tenders(id) ON DELETE RESTRICT,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  business TEXT NOT NULL REFERENCES public.business_units(code) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 3 AND 200 AND public.check_no_secrets_in_text(title)),
  contact_id UUID NULL REFERENCES public.organization_contacts(id) ON DELETE RESTRICT,
  owner_id UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL DEFAULT 'UGX' CHECK (currency IN ('UGX', 'USD')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft', 'in_review', 'approved', 'sent', 'accepted', 'declined', 'withdrawn')),
  status_note TEXT NULL CHECK (char_length(status_note) <= 2000 AND public.check_no_secrets_in_text(status_note)),
  current_version INTEGER NOT NULL DEFAULT 1 CHECK (current_version >= 1),

  accepted_version INTEGER NULL CHECK (accepted_version >= 1),
  accepted_at TIMESTAMPTZ NULL,
  accepted_by_name TEXT NULL CHECK (char_length(btrim(accepted_by_name)) BETWEEN 2 AND 120
    AND public.check_no_secrets_in_text(accepted_by_name)),
  accepted_by_title TEXT NULL CHECK (char_length(accepted_by_title) <= 120
    AND public.check_no_secrets_in_text(accepted_by_title)),
  acceptance_note TEXT NULL CHECK (char_length(acceptance_note) <= 2000
    AND public.check_no_secrets_in_text(acceptance_note)),
  declined_reason TEXT NULL CHECK (declined_reason IN (
    'price', 'scope', 'timing', 'chose_competitor', 'budget_withdrawn', 'no_response', 'other')),
  declined_note TEXT NULL CHECK (char_length(declined_note) <= 2000 AND public.check_no_secrets_in_text(declined_note)),
  withdrawn_reason TEXT NULL CHECK (withdrawn_reason IN ('superseded', 'client_request', 'capacity', 'error', 'other')),
  withdrawn_note TEXT NULL CHECK (char_length(withdrawn_note) <= 2000
    AND public.check_no_secrets_in_text(withdrawn_note)),

  -- Signed acceptance copy (R12; the bucket and its functions are in 070).
  signed_copy_path TEXT NULL CHECK (char_length(signed_copy_path) <= 500),
  signed_copy_name TEXT NULL CHECK (char_length(signed_copy_name) <= 200),
  signed_copy_sha256 TEXT NULL CHECK (signed_copy_sha256 ~ '^[0-9a-f]{64}$'),
  signed_copy_size BIGINT NULL CHECK (signed_copy_size > 0 AND signed_copy_size <= 10485760),
  signed_copy_uploaded_at TIMESTAMPTZ NULL,
  signed_copy_uploaded_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,

  archived_at TIMESTAMPTZ NULL,
  archived_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  archive_reason TEXT NULL CHECK (char_length(archive_reason) <= 500 AND public.check_no_secrets_in_text(archive_reason)),
  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT proposals_has_parent CHECK (opportunity_id IS NOT NULL OR tender_id IS NOT NULL),
  CONSTRAINT proposals_accepted_complete CHECK (status <> 'accepted'
    OR (accepted_version IS NOT NULL AND accepted_at IS NOT NULL AND accepted_by_name IS NOT NULL)),
  CONSTRAINT proposals_accepted_version_le_current CHECK (accepted_version IS NULL OR accepted_version <= current_version),
  CONSTRAINT proposals_declined_reason CHECK (status <> 'declined' OR declined_reason IS NOT NULL),
  CONSTRAINT proposals_withdrawn_reason CHECK (status <> 'withdrawn' OR withdrawn_reason IS NOT NULL),
  CONSTRAINT proposals_signed_copy_complete CHECK ((signed_copy_path IS NULL) = (signed_copy_sha256 IS NULL)
    AND (signed_copy_path IS NULL) = (signed_copy_name IS NULL) AND (signed_copy_path IS NULL) = (signed_copy_size IS NULL)),
  CONSTRAINT proposals_archive_complete CHECK ((archived_at IS NULL) = (archive_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS proposals_opportunity_idx ON public.proposals (opportunity_id) WHERE opportunity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS proposals_tender_idx ON public.proposals (tender_id) WHERE tender_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS proposals_org_idx ON public.proposals (organization_id);
CREATE INDEX IF NOT EXISTS proposals_owner_idx ON public.proposals (owner_id) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS proposals_status_idx ON public.proposals (status) WHERE archived_at IS NULL;

DROP TRIGGER IF EXISTS set_proposals_updated_at ON public.proposals;
CREATE TRIGGER set_proposals_updated_at BEFORE UPDATE ON public.proposals
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- The parent, issuer and business are checked here, so no code path can attach a
-- proposal to someone else's records. Moves are checked against the fixed matrix;
-- only revoking an acceptance (069, admin only) may go from accepted back to sent.
CREATE OR REPLACE FUNCTION public.guard_proposal()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_revoke BOOLEAN := coalesce(current_setting('app.proposal_revoke', true), '') = 'on';
  v_opp public.opportunities%ROWTYPE;
  v_tender public.tenders%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.current_version <> 1 THEN
      RAISE EXCEPTION 'A new proposal starts as a draft, version 1' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.opportunity_id IS NOT NULL THEN
      SELECT * INTO v_opp FROM public.opportunities WHERE id = NEW.opportunity_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Opportunity not found' USING ERRCODE = 'check_violation';
      END IF;
      IF v_opp.outcome <> 'open' THEN
        RAISE EXCEPTION 'Proposals can only be started on an open opportunity' USING ERRCODE = 'check_violation';
      END IF;
      IF v_opp.organization_id <> NEW.organization_id THEN
        RAISE EXCEPTION 'The proposal must be for the opportunity''s organisation' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.business <> v_opp.business THEN
        RAISE EXCEPTION 'The proposal must be from the opportunity''s business' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    IF NEW.tender_id IS NOT NULL THEN
      SELECT * INTO v_tender FROM public.tenders WHERE id = NEW.tender_id;
      IF NOT FOUND OR v_tender.archived_at IS NOT NULL THEN
        RAISE EXCEPTION 'Tender not found' USING ERRCODE = 'check_violation';
      END IF;
      IF public.tender_is_terminal(v_tender.status) THEN
        RAISE EXCEPTION 'Proposals can only be started on an open tender' USING ERRCODE = 'check_violation';
      END IF;
      IF v_tender.organization_id <> NEW.organization_id THEN
        RAISE EXCEPTION 'The proposal must be for the tender''s issuer' USING ERRCODE = 'check_violation';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.tender_businesses b
                     WHERE b.tender_id = NEW.tender_id AND b.business = NEW.business AND b.removed_at IS NULL) THEN
        RAISE EXCEPTION 'The proposal must be from a business taking part in the tender' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.opportunity_id IS NOT NULL AND v_tender.related_opportunity_id IS DISTINCT FROM NEW.opportunity_id THEN
        RAISE EXCEPTION 'The tender is not linked to this opportunity' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSE
    IF NEW.reference <> OLD.reference OR NEW.organization_id <> OLD.organization_id
       OR NEW.opportunity_id IS DISTINCT FROM OLD.opportunity_id OR NEW.tender_id IS DISTINCT FROM OLD.tender_id
       OR NEW.business <> OLD.business OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'The reference, parent, organisation, business and creator of a proposal cannot change'
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.archived_at IS NOT NULL AND NEW.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'This proposal was archived; restore it first' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.current_version < OLD.current_version OR NEW.current_version > OLD.current_version + 1 THEN
      RAISE EXCEPTION 'Versions are added one at a time' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.currency <> OLD.currency AND EXISTS (
      SELECT 1 FROM public.proposal_versions v WHERE v.proposal_id = NEW.id AND v.approved_at IS NOT NULL) THEN
      RAISE EXCEPTION 'The currency is fixed once a version is approved' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> OLD.status THEN
      IF v_revoke THEN
        IF NOT (OLD.status = 'accepted' AND NEW.status = 'sent') THEN
          RAISE EXCEPTION 'Only an accepted proposal can have its acceptance revoked' USING ERRCODE = 'check_violation';
        END IF;
      ELSIF NOT public.proposal_move_allowed(OLD.status, NEW.status) THEN
        RAISE EXCEPTION 'A proposal cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
      END IF;
    ELSIF public.proposal_is_terminal(OLD.status) AND (
      NEW.title IS DISTINCT FROM OLD.title OR NEW.contact_id IS DISTINCT FROM OLD.contact_id
      OR NEW.doc_type IS DISTINCT FROM OLD.doc_type OR NEW.currency IS DISTINCT FROM OLD.currency
      OR NEW.accepted_version IS DISTINCT FROM OLD.accepted_version OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
      OR NEW.accepted_by_name IS DISTINCT FROM OLD.accepted_by_name
      OR NEW.declined_reason IS DISTINCT FROM OLD.declined_reason
      OR NEW.withdrawn_reason IS DISTINCT FROM OLD.withdrawn_reason) THEN
      RAISE EXCEPTION 'A closed proposal cannot be edited' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.signed_copy_path IS NOT NULL AND NEW.signed_copy_path IS DISTINCT FROM OLD.signed_copy_path THEN
      RAISE EXCEPTION 'The signed copy is kept once recorded' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.contact_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.contact_id IS DISTINCT FROM OLD.contact_id) AND NOT EXISTS (
    SELECT 1 FROM public.organization_contacts c
    WHERE c.id = NEW.contact_id AND c.organization_id = NEW.organization_id AND c.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The addressee must be an active contact of the organisation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.owner_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.owner_id IS DISTINCT FROM OLD.owner_id) AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW.owner_id AND p.role IN ('admin', 'staff') AND p.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The owner must be an active Synergy team member' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS proposals_guard ON public.proposals;
CREATE TRIGGER proposals_guard BEFORE INSERT OR UPDATE ON public.proposals
  FOR EACH ROW EXECUTE FUNCTION public.guard_proposal();

CREATE OR REPLACE FUNCTION public.reject_proposal_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Proposal records are never deleted; an administrator can archive a mistaken record'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS proposals_no_delete ON public.proposals;
CREATE TRIGGER proposals_no_delete BEFORE DELETE ON public.proposals
  FOR EACH ROW EXECUTE FUNCTION public.reject_proposal_delete();
DROP TRIGGER IF EXISTS proposals_no_truncate ON public.proposals;
CREATE TRIGGER proposals_no_truncate BEFORE TRUNCATE ON public.proposals
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_proposal_delete();

-- 2. proposal_versions ----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.proposal_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id UUID NOT NULL REFERENCES public.proposals(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK (version >= 1),
  summary TEXT NULL CHECK (char_length(summary) <= 8000 AND public.check_no_secrets_in_text(summary)),
  scope_included TEXT NULL CHECK (char_length(scope_included) <= 8000 AND public.check_no_secrets_in_text(scope_included)),
  scope_excluded TEXT NULL CHECK (char_length(scope_excluded) <= 8000 AND public.check_no_secrets_in_text(scope_excluded)),
  deliverables TEXT NULL CHECK (char_length(deliverables) <= 8000 AND public.check_no_secrets_in_text(deliverables)),
  timeline TEXT NULL CHECK (char_length(timeline) <= 4000 AND public.check_no_secrets_in_text(timeline)),
  assumptions TEXT NULL CHECK (char_length(assumptions) <= 4000 AND public.check_no_secrets_in_text(assumptions)),
  payment_terms TEXT NULL CHECK (char_length(payment_terms) <= 4000 AND public.check_no_secrets_in_text(payment_terms)),
  valid_until DATE NULL,
  tax_label TEXT NULL CHECK (char_length(btrim(tax_label)) BETWEEN 2 AND 40 AND public.check_no_secrets_in_text(tax_label)),
  tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  subtotal NUMERIC(16, 2) NULL CHECK (subtotal >= 0),
  discount_total NUMERIC(16, 2) NULL CHECK (discount_total >= 0),
  tax_amount NUMERIC(16, 2) NULL CHECK (tax_amount >= 0),
  total NUMERIC(16, 2) NULL CHECK (total >= 0),
  source_package_id UUID NULL REFERENCES public.service_packages(id) ON DELETE SET NULL,
  source_version_id UUID NULL REFERENCES public.proposal_versions(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  approved_by_owner BOOLEAN NULL,
  approval_note TEXT NULL CHECK (char_length(approval_note) <= 2000 AND public.check_no_secrets_in_text(approval_note)),
  sent_at TIMESTAMPTZ NULL,
  sent_channel TEXT NULL CHECK (sent_channel IN ('email', 'hand_delivery', 'portal_upload', 'procurement_portal', 'other')),
  sent_to TEXT NULL CHECK (char_length(sent_to) <= 300 AND public.check_no_secrets_in_text(sent_to)),
  sent_note TEXT NULL CHECK (char_length(sent_note) <= 2000 AND public.check_no_secrets_in_text(sent_note)),
  sent_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT proposal_versions_uq UNIQUE (proposal_id, version),
  CONSTRAINT proposal_versions_tax_label CHECK (tax_rate = 0 OR tax_label IS NOT NULL),
  CONSTRAINT proposal_versions_approved_complete CHECK (approved_at IS NULL OR (
    approved_by IS NOT NULL AND approved_by_owner IS NOT NULL AND valid_until IS NOT NULL
    AND subtotal IS NOT NULL AND discount_total IS NOT NULL AND tax_amount IS NOT NULL AND total IS NOT NULL
    AND total = subtotal - discount_total + tax_amount)),
  CONSTRAINT proposal_versions_totals_only_when_approved CHECK (approved_at IS NOT NULL OR (
    subtotal IS NULL AND discount_total IS NULL AND tax_amount IS NULL AND total IS NULL)),
  CONSTRAINT proposal_versions_sent_after_approval CHECK (sent_at IS NULL OR (approved_at IS NOT NULL
    AND sent_channel IS NOT NULL AND sent_at >= approved_at - interval '1 day'))
);
CREATE INDEX IF NOT EXISTS proposal_versions_proposal_idx ON public.proposal_versions (proposal_id, version DESC);

-- R6: once approved, a version is frozen. Only the sending details may be filled in,
-- once. Before approval, the identity of a version never changes.
CREATE OR REPLACE FUNCTION public.guard_proposal_version()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.approved_at IS NOT NULL OR NEW.sent_at IS NOT NULL THEN
      RAISE EXCEPTION 'A new version starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.proposal_id <> OLD.proposal_id OR NEW.version <> OLD.version OR NEW.created_at <> OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.source_version_id IS DISTINCT FROM OLD.source_version_id THEN
    RAISE EXCEPTION 'The identity of a proposal version cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.approved_at IS NOT NULL THEN
    IF (to_jsonb(NEW) - ARRAY['sent_at', 'sent_channel', 'sent_to', 'sent_note', 'sent_by'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['sent_at', 'sent_channel', 'sent_to', 'sent_note', 'sent_by'])
       OR (OLD.sent_at IS NOT NULL AND (to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD))) THEN
      RAISE EXCEPTION 'An approved proposal version is frozen; revise the proposal to change it'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS proposal_versions_guard ON public.proposal_versions;
CREATE TRIGGER proposal_versions_guard BEFORE INSERT OR UPDATE ON public.proposal_versions
  FOR EACH ROW EXECUTE FUNCTION public.guard_proposal_version();
DROP TRIGGER IF EXISTS proposal_versions_no_delete ON public.proposal_versions;
CREATE TRIGGER proposal_versions_no_delete BEFORE DELETE ON public.proposal_versions
  FOR EACH ROW EXECUTE FUNCTION public.reject_proposal_delete();
DROP TRIGGER IF EXISTS proposal_versions_no_truncate ON public.proposal_versions;
CREATE TRIGGER proposal_versions_no_truncate BEFORE TRUNCATE ON public.proposal_versions
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_proposal_delete();

-- 3. proposal_items --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.proposal_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id UUID NOT NULL REFERENCES public.proposal_versions(id) ON DELETE RESTRICT,
  section TEXT NULL CHECK (section IS NULL OR char_length(btrim(section)) BETWEEN 1 AND 120),
  description TEXT NOT NULL CHECK (char_length(btrim(description)) BETWEEN 2 AND 200
    AND public.check_no_secrets_in_text(description)),
  detail TEXT NULL CHECK (detail IS NULL OR (char_length(detail) <= 400 AND public.check_no_secrets_in_text(detail))),
  quantity NUMERIC(10, 2) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit TEXT NULL CHECK (unit IS NULL OR char_length(unit) <= 24),
  unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'charge' CHECK (kind IN ('charge', 'discount')),
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT proposal_items_kind_price CHECK (
    (kind = 'charge' AND unit_price >= 0) OR (kind = 'discount' AND unit_price < 0))
);
CREATE INDEX IF NOT EXISTS proposal_items_version_idx ON public.proposal_items (version_id, position);

-- Lines can only be written while their version is a draft; deleting is allowed
-- then too (the line set is replaced as a whole), and never afterwards.
CREATE OR REPLACE FUNCTION public.guard_proposal_item()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_version UUID := CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.version_id <> OLD.version_id THEN
    RAISE EXCEPTION 'A line cannot move to another version' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.proposal_versions v WHERE v.id = v_version AND v.approved_at IS NOT NULL) THEN
    RAISE EXCEPTION 'An approved proposal version is frozen; revise the proposal to change it'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
DROP TRIGGER IF EXISTS proposal_items_guard ON public.proposal_items;
CREATE TRIGGER proposal_items_guard BEFORE INSERT OR UPDATE OR DELETE ON public.proposal_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_proposal_item();
DROP TRIGGER IF EXISTS proposal_items_no_truncate ON public.proposal_items;
CREATE TRIGGER proposal_items_no_truncate BEFORE TRUNCATE ON public.proposal_items
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_proposal_delete();

-- 4. proposal_history (append-only) ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.proposal_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id UUID NOT NULL REFERENCES public.proposals(id) ON DELETE RESTRICT,
  version INTEGER NULL,
  event TEXT NOT NULL CHECK (event IN (
    'created', 'edited', 'version_created', 'version_edited', 'items_replaced', 'submitted', 'returned', 'approved',
    'sent', 'accepted', 'declined', 'withdrawn', 'acceptance_revoked', 'owner_changed', 'archived', 'restored',
    'signed_copy_added', 'handover', 'delivery_record_created')),
  from_status TEXT NULL,
  to_status TEXT NULL,
  old_value JSONB NULL,
  new_value JSONB NULL,
  note TEXT NULL CHECK (char_length(note) <= 2000),
  actor_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS proposal_history_proposal_idx ON public.proposal_history (proposal_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.reject_proposal_history_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Proposal history cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS proposal_history_append_only ON public.proposal_history;
CREATE TRIGGER proposal_history_append_only BEFORE UPDATE OR DELETE ON public.proposal_history
  FOR EACH ROW EXECUTE FUNCTION public.reject_proposal_history_change();
DROP TRIGGER IF EXISTS proposal_history_no_truncate ON public.proposal_history;
CREATE TRIGGER proposal_history_no_truncate BEFORE TRUNCATE ON public.proposal_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_proposal_history_change();

-- History of the proposal row: creation, every status move, owner, archive, and
-- edited header fields. The note of a move comes from app.proposal_note.
CREATE OR REPLACE FUNCTION public.record_proposal_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_note TEXT := nullif(current_setting('app.proposal_note', true), '');
  v_event TEXT;
  v_old JSONB;
  v_new JSONB;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.proposal_history (proposal_id, version, event, to_status, new_value, note, actor_id)
    VALUES (NEW.id, 1, 'created', NEW.status, jsonb_strip_nulls(jsonb_build_object('reference', NEW.reference,
      'doc_type', NEW.doc_type, 'opportunity_id', NEW.opportunity_id, 'tender_id', NEW.tender_id,
      'business', NEW.business, 'currency', NEW.currency, 'owner_id', NEW.owner_id)), v_note, auth.uid());
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_event := CASE
      WHEN coalesce(current_setting('app.proposal_revoke', true), '') = 'on' THEN 'acceptance_revoked'
      WHEN NEW.status = 'in_review' THEN 'submitted'
      WHEN NEW.status = 'draft' AND OLD.status = 'in_review' THEN 'returned'
      WHEN NEW.status = 'draft' THEN 'version_created'
      WHEN NEW.status IN ('approved', 'sent', 'accepted', 'declined', 'withdrawn') THEN NEW.status
      ELSE 'edited' END;
    INSERT INTO public.proposal_history (proposal_id, version, event, from_status, to_status, new_value, note, actor_id)
    VALUES (NEW.id, NEW.current_version, v_event, OLD.status, NEW.status,
      jsonb_strip_nulls(CASE NEW.status
        WHEN 'approved' THEN (SELECT jsonb_build_object('self_approved', v.approved_by_owner, 'subtotal', v.subtotal,
          'discount_total', v.discount_total, 'tax_amount', v.tax_amount, 'total', v.total, 'currency', NEW.currency,
          'valid_until', v.valid_until)
          FROM public.proposal_versions v WHERE v.proposal_id = NEW.id AND v.version = NEW.current_version)
        WHEN 'sent' THEN (SELECT jsonb_build_object('sent_at', v.sent_at, 'channel', v.sent_channel, 'sent_to', v.sent_to,
          'total', v.total, 'currency', NEW.currency)
          FROM public.proposal_versions v WHERE v.proposal_id = NEW.id AND v.version = NEW.current_version)
        WHEN 'accepted' THEN jsonb_build_object('accepted_version', NEW.accepted_version, 'accepted_at', NEW.accepted_at,
          'accepted_by_name', NEW.accepted_by_name, 'accepted_by_title', NEW.accepted_by_title)
        WHEN 'declined' THEN jsonb_build_object('reason', NEW.declined_reason)
        WHEN 'withdrawn' THEN jsonb_build_object('reason', NEW.withdrawn_reason)
        ELSE '{}'::jsonb END),
      coalesce(v_note, CASE NEW.status WHEN 'accepted' THEN NEW.acceptance_note WHEN 'declined' THEN NEW.declined_note
        WHEN 'withdrawn' THEN NEW.withdrawn_note ELSE NEW.status_note END),
      auth.uid());
  END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    INSERT INTO public.proposal_history (proposal_id, event, old_value, new_value, note, actor_id)
    VALUES (NEW.id, 'owner_changed', jsonb_build_object('owner_id', OLD.owner_id),
      jsonb_build_object('owner_id', NEW.owner_id), v_note, auth.uid());
  END IF;
  IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN
    INSERT INTO public.proposal_history (proposal_id, event, note, actor_id)
    VALUES (NEW.id, 'archived', NEW.archive_reason, auth.uid());
  ELSIF NEW.archived_at IS NULL AND OLD.archived_at IS NOT NULL THEN
    INSERT INTO public.proposal_history (proposal_id, event, old_value, note, actor_id)
    VALUES (NEW.id, 'restored', jsonb_build_object('archive_reason', OLD.archive_reason), v_note, auth.uid());
  END IF;
  IF NEW.signed_copy_path IS NOT NULL AND OLD.signed_copy_path IS NULL THEN
    INSERT INTO public.proposal_history (proposal_id, event, new_value, actor_id)
    VALUES (NEW.id, 'signed_copy_added', jsonb_build_object('name', NEW.signed_copy_name, 'size', NEW.signed_copy_size,
      'sha256', NEW.signed_copy_sha256), auth.uid());
  END IF;
  SELECT jsonb_object_agg(k, to_jsonb(OLD) -> k), jsonb_object_agg(k, to_jsonb(NEW) -> k)
  INTO v_old, v_new
  FROM unnest(ARRAY['doc_type', 'title', 'contact_id', 'currency']) k
  WHERE to_jsonb(OLD) -> k IS DISTINCT FROM to_jsonb(NEW) -> k;
  IF v_new IS NOT NULL THEN
    INSERT INTO public.proposal_history (proposal_id, event, old_value, new_value, actor_id)
    VALUES (NEW.id, 'edited', v_old, v_new, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS proposals_history ON public.proposals;
CREATE TRIGGER proposals_history AFTER INSERT OR UPDATE ON public.proposals
  FOR EACH ROW EXECUTE FUNCTION public.record_proposal_history();

-- History of a version's content edits and its sending details. Approval and
-- sending are also recorded as status moves on the proposal row.
CREATE OR REPLACE FUNCTION public.record_proposal_version_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old JSONB;
  v_new JSONB;
BEGIN
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  SELECT jsonb_object_agg(k, to_jsonb(OLD) -> k), jsonb_object_agg(k, to_jsonb(NEW) -> k)
  INTO v_old, v_new
  FROM unnest(ARRAY['summary', 'scope_included', 'scope_excluded', 'deliverables', 'timeline', 'assumptions',
    'payment_terms', 'valid_until', 'tax_label', 'tax_rate', 'source_package_id']) k
  WHERE to_jsonb(OLD) -> k IS DISTINCT FROM to_jsonb(NEW) -> k;
  IF v_new IS NOT NULL THEN
    INSERT INTO public.proposal_history (proposal_id, version, event, old_value, new_value, actor_id)
    VALUES (NEW.proposal_id, NEW.version, 'version_edited', v_old, v_new, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS proposal_versions_history ON public.proposal_versions;
CREATE TRIGGER proposal_versions_history AFTER UPDATE ON public.proposal_versions
  FOR EACH ROW EXECUTE FUNCTION public.record_proposal_version_history();

-- 5. Row-level security ----------------------------------------------------------------------
ALTER TABLE public.proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.proposals, public.proposal_versions, public.proposal_items, public.proposal_history
  FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.proposals, public.proposal_versions, public.proposal_items,
  public.proposal_history FROM authenticated, service_role;
GRANT SELECT ON public.proposals, public.proposal_versions, public.proposal_items, public.proposal_history
  TO authenticated, service_role;

-- Finance (R18) sees accepted proposals and only their accepted version and its lines.
CREATE OR REPLACE FUNCTION public.proposal_version_visible_to_finance(p_version UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_finance() AND EXISTS (
    SELECT 1 FROM public.proposal_versions v JOIN public.proposals p ON p.id = v.proposal_id
    WHERE v.id = p_version AND p.status = 'accepted' AND p.accepted_version = v.version AND p.archived_at IS NULL)
$$;

DROP POLICY IF EXISTS proposals_select ON public.proposals;
CREATE POLICY proposals_select ON public.proposals FOR SELECT TO authenticated
  USING (public.is_staff() OR (public.is_finance() AND status = 'accepted' AND archived_at IS NULL));
DROP POLICY IF EXISTS proposal_versions_select ON public.proposal_versions;
CREATE POLICY proposal_versions_select ON public.proposal_versions FOR SELECT TO authenticated
  USING (public.is_staff() OR public.proposal_version_visible_to_finance(id));
DROP POLICY IF EXISTS proposal_items_select ON public.proposal_items;
CREATE POLICY proposal_items_select ON public.proposal_items FOR SELECT TO authenticated
  USING (public.is_staff() OR public.proposal_version_visible_to_finance(version_id));
DROP POLICY IF EXISTS proposal_history_select ON public.proposal_history;
CREATE POLICY proposal_history_select ON public.proposal_history FOR SELECT TO authenticated
  USING (public.is_staff());

REVOKE ALL ON FUNCTION public.proposal_move_allowed(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_is_terminal(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_proposal() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reject_proposal_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_proposal_version() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_proposal_item() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reject_proposal_history_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_proposal_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_proposal_version_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_version_visible_to_finance(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.proposal_version_visible_to_finance(UUID) TO authenticated;

COMMIT;
