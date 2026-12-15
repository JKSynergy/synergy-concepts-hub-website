-- ============================================================================
-- Migration 063: Tenders and RFQs (Client Acquisition, Phase 5)
-- SCH Portal / Synergy Concepts Hub
--
-- A tender is its own pursuit with its own lifecycle (decision T1): an RFQ, RFP,
-- open tender, expression of interest, supplier registration, corporate service
-- request or partnership call from an issuing organisation. It never creates or
-- changes a sales lead, opportunity, client, project, invoice, agreement,
-- quotation, portal account or organisation relationship.
--
--   tenders            one row per pursuit; TND-YYYY-NNNN; the issuer is required
--   tender_businesses  the Synergy businesses taking part, exactly one lead; any
--                      business may take part whether or not it has a relationship
--                      with the issuer (Q5), and none is ever created here
--   tender_team        colleagues working on the bid with the owner (T14)
--   tender_history     append-only record of every change (written by trigger)
--
-- The 16 statuses and the permitted single-step moves are fixed (T6). Each
-- status's entry requirements that live on the row are CHECK constraints here;
-- those that depend on other tables are checked by the functions in 065. Moves
-- are also checked by trigger, so no code path can skip a step. Reopening a
-- closed tender is the only way back and is administrator-only (065).
-- Values are per currency (UGX or USD), never converted or combined.
-- Signed-in admin and staff can only read; every write goes through the
-- SECURITY DEFINER functions in migration 065. Finance and clients see nothing
-- (T15). Nothing is ever deleted: archive with a reason.
-- Reversed by down/063_tenders.down.sql.
-- ============================================================================

BEGIN;

-- 0. Fixed vocabulary -------------------------------------------------------------------

-- Permitted moves (plan §9.2). Reopening is separate (reopen_tender, 065).
CREATE OR REPLACE FUNCTION public.tender_move_allowed(p_from TEXT, p_to TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT CASE p_from
    WHEN 'identified' THEN p_to IN ('screening', 'dismissed', 'cancelled_by_issuer')
    WHEN 'screening' THEN p_to IN ('assessing', 'dismissed', 'cancelled_by_issuer')
    WHEN 'assessing' THEN p_to IN ('decision_pending', 'dismissed', 'cancelled_by_issuer', 'lapsed')
    WHEN 'decision_pending' THEN p_to IN ('preparing', 'no_bid', 'assessing')
    WHEN 'preparing' THEN p_to IN ('internal_review', 'withdrawn', 'cancelled_by_issuer', 'lapsed')
    WHEN 'internal_review' THEN p_to IN ('approved', 'preparing')
    WHEN 'approved' THEN p_to IN ('submitted', 'preparing', 'withdrawn', 'lapsed')
    WHEN 'submitted' THEN p_to IN ('evaluation', 'awarded', 'not_awarded', 'cancelled_by_issuer', 'withdrawn')
    WHEN 'evaluation' THEN p_to IN ('awarded', 'not_awarded', 'cancelled_by_issuer', 'withdrawn')
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION public.tender_is_terminal(p_status TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$ SELECT p_status IN ('awarded', 'not_awarded', 'no_bid', 'dismissed', 'withdrawn', 'cancelled_by_issuer', 'lapsed') $$;

-- 1. tenders ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT NOT NULL UNIQUE CHECK (reference ~ '^TND-[0-9]{4}-[0-9]{4,}$'),
  tender_type TEXT NOT NULL CHECK (tender_type IN (
    'rfq', 'rfp', 'itt', 'eoi', 'supplier_registration', 'service_request', 'partnership', 'other')),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 3 AND 200 AND public.check_no_secrets_in_text(title)),
  issuer_reference TEXT NULL CHECK (char_length(btrim(issuer_reference)) BETWEEN 1 AND 120
    AND public.check_no_secrets_in_text(issuer_reference)),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  contact_id UUID NULL REFERENCES public.organization_contacts(id) ON DELETE RESTRICT,
  description TEXT NULL CHECK (char_length(description) <= 8000 AND public.check_no_secrets_in_text(description)),

  -- Manual capture only (Q1). source_url is shown as a link and never fetched.
  source TEXT NOT NULL CHECK (source IN (
    'direct_invitation', 'email_invitation', 'referral', 'procurement_portal', 'newspaper', 'issuer_website',
    'social_media', 'existing_client', 'partner', 'other')),
  source_detail TEXT NULL CHECK (char_length(source_detail) <= 300 AND public.check_no_secrets_in_text(source_detail)),
  source_url TEXT NULL CHECK (char_length(source_url) <= 500 AND source_url ~ '^https://[^[:space:]]+$'
    AND public.check_no_secrets_in_text(source_url)),
  -- Context only (T1): no status or value is ever synchronised.
  origin_lead_id UUID NULL REFERENCES public.sales_leads(id) ON DELETE RESTRICT,
  related_opportunity_id UUID NULL REFERENCES public.opportunities(id) ON DELETE RESTRICT,
  district TEXT NULL CHECK (char_length(district) <= 80 AND public.check_no_secrets_in_text(district)),
  location TEXT NULL CHECK (char_length(location) <= 300 AND public.check_no_secrets_in_text(location)),

  -- Key dates. Moments are stored with their time zone and shown in Kampala time.
  published_on DATE NULL,
  clarification_deadline_at TIMESTAMPTZ NULL,
  site_visit_at TIMESTAMPTZ NULL,
  site_visit_mandatory BOOLEAN NOT NULL DEFAULT false,
  internal_review_due_on DATE NULL,
  submission_deadline_at TIMESTAMPTZ NULL,
  submission_method TEXT NULL CHECK (submission_method IN ('email', 'portal', 'physical', 'other')),
  submission_address TEXT NULL CHECK (char_length(submission_address) <= 500
    AND public.check_no_secrets_in_text(submission_address)),
  opening_at TIMESTAMPTZ NULL,
  bid_validity_days INTEGER NULL CHECK (bid_validity_days BETWEEN 1 AND 365),
  expected_decision_on DATE NULL,

  -- Values: each with its own currency, never converted or added across currencies.
  estimated_value NUMERIC(16, 2) NULL CHECK (estimated_value >= 0),
  estimated_currency TEXT NULL CHECK (estimated_currency IN ('UGX', 'USD')),
  value_basis TEXT NOT NULL DEFAULT 'unknown' CHECK (value_basis IN ('unknown', 'issuer_budget', 'our_estimate')),
  bid_value NUMERIC(16, 2) NULL CHECK (bid_value >= 0),
  bid_currency TEXT NULL CHECK (bid_currency IN ('UGX', 'USD')),
  expected_cost NUMERIC(16, 2) NULL CHECK (expected_cost >= 0),
  cost_currency TEXT NULL CHECK (cost_currency IN ('UGX', 'USD')),
  awarded_value NUMERIC(16, 2) NULL CHECK (awarded_value >= 0),
  awarded_currency TEXT NULL CHECK (awarded_currency IN ('UGX', 'USD')),

  status TEXT NOT NULL DEFAULT 'identified' CHECK (status IN (
    'identified', 'screening', 'assessing', 'decision_pending', 'preparing', 'internal_review', 'approved',
    'submitted', 'evaluation', 'awarded', 'not_awarded', 'no_bid', 'dismissed', 'withdrawn',
    'cancelled_by_issuer', 'lapsed')),
  status_reason TEXT NULL,
  -- The note of the latest move (copied into the history).
  status_note TEXT NULL CHECK (char_length(status_note) <= 2000 AND public.check_no_secrets_in_text(status_note)),
  owner_id UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,

  recommendation TEXT NULL CHECK (recommendation IN ('bid', 'no_bid', 'need_info')),
  recommendation_note TEXT NULL CHECK (char_length(recommendation_note) <= 2000
    AND public.check_no_secrets_in_text(recommendation_note)),
  recommended_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  recommended_at TIMESTAMPTZ NULL,

  -- Administrator only (T8). An administrator may decide their own tender (Q3):
  -- decided_by_owner records it and the page shows "self-decided".
  decision TEXT NULL CHECK (decision IN ('bid', 'no_bid')),
  decision_note TEXT NULL CHECK (char_length(decision_note) <= 2000 AND public.check_no_secrets_in_text(decision_note)),
  decided_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ NULL,
  decided_by_owner BOOLEAN NULL,

  -- Administrator only; self-approval allowed, recorded and shown (T16, Q3).
  submission_approved_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  submission_approved_at TIMESTAMPTZ NULL,
  approved_by_owner BOOLEAN NULL,
  approval_note TEXT NULL CHECK (char_length(approval_note) <= 2000 AND public.check_no_secrets_in_text(approval_note)),

  submitted_at TIMESTAMPTZ NULL,
  submitted_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  submission_confirmation TEXT NULL CHECK (char_length(submission_confirmation) <= 300
    AND public.check_no_secrets_in_text(submission_confirmation)),
  submission_note TEXT NULL CHECK (char_length(submission_note) <= 2000 AND public.check_no_secrets_in_text(submission_note)),

  outcome_on DATE NULL,
  outcome_note TEXT NULL CHECK (char_length(outcome_note) <= 2000 AND public.check_no_secrets_in_text(outcome_note)),
  win_factors TEXT[] NULL,
  registration_valid_until DATE NULL,

  archived_at TIMESTAMPTZ NULL,
  archived_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  archive_reason TEXT NULL CHECK (char_length(archive_reason) <= 2000 AND public.check_no_secrets_in_text(archive_reason)),

  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Every value and its currency are set together.
  CONSTRAINT tenders_value_pairs CHECK (
    (estimated_value IS NULL) = (estimated_currency IS NULL) AND (bid_value IS NULL) = (bid_currency IS NULL)
    AND (expected_cost IS NULL) = (cost_currency IS NULL) AND (awarded_value IS NULL) = (awarded_currency IS NULL)),
  -- The expected cost is in the bid's currency (T12).
  CONSTRAINT tenders_cost_currency CHECK (expected_cost IS NULL OR cost_currency = bid_currency),
  CONSTRAINT tenders_value_basis CHECK ((estimated_value IS NULL) = (value_basis = 'unknown')),

  -- Dates in order (calendar dates in Kampala).
  CONSTRAINT tenders_deadline_order CHECK (
    submission_deadline_at IS NULL OR (
      (published_on IS NULL OR published_on <= (submission_deadline_at AT TIME ZONE 'Africa/Kampala')::date)
      AND (clarification_deadline_at IS NULL OR clarification_deadline_at <= submission_deadline_at)
      AND (site_visit_at IS NULL OR site_visit_at <= submission_deadline_at)
      AND (internal_review_due_on IS NULL
           OR internal_review_due_on <= (submission_deadline_at AT TIME ZONE 'Africa/Kampala')::date))),
  CONSTRAINT tenders_site_visit_flag CHECK (NOT site_visit_mandatory OR site_visit_at IS NOT NULL),

  -- Entry requirements per status (plan §9.3).
  -- An owner once the tender is being worked.
  CONSTRAINT tenders_stage_owner CHECK (
    status IN ('identified', 'dismissed', 'cancelled_by_issuer') OR owner_id IS NOT NULL),
  -- A submission deadline from assessing (rolling supplier registration excepted, T7).
  CONSTRAINT tenders_stage_deadline CHECK (
    status NOT IN ('assessing', 'decision_pending', 'preparing', 'internal_review', 'approved', 'submitted',
      'evaluation', 'awarded', 'not_awarded')
    OR submission_deadline_at IS NOT NULL OR tender_type = 'supplier_registration'),
  -- Awaiting decision: a recommendation with its note.
  CONSTRAINT tenders_stage_recommendation CHECK (
    status <> 'decision_pending'
    OR (recommendation IS NOT NULL AND char_length(btrim(coalesce(recommendation_note, ''))) >= 5
        AND recommended_at IS NOT NULL)),
  -- No decision before it is made; a decision to bid for every status after it.
  CONSTRAINT tenders_stage_decision CHECK (
    CASE
      WHEN status IN ('identified', 'screening', 'assessing', 'decision_pending') THEN
        decision IS NULL AND decided_by IS NULL AND decided_at IS NULL AND decided_by_owner IS NULL
      WHEN status IN ('preparing', 'internal_review', 'approved', 'submitted', 'evaluation', 'awarded',
        'not_awarded', 'withdrawn') THEN
        decision = 'bid' AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND decided_by_owner IS NOT NULL
        AND char_length(btrim(coalesce(decision_note, ''))) >= 5
      WHEN status = 'no_bid' THEN
        decision = 'no_bid' AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND decided_by_owner IS NOT NULL
        AND char_length(btrim(coalesce(decision_note, ''))) >= 5
      ELSE true
    END),
  -- Approval: none before it; from approved, the approver and (except for
  -- registrations and expressions of interest) the bid value.
  CONSTRAINT tenders_stage_approval CHECK (
    CASE
      WHEN status IN ('identified', 'screening', 'assessing', 'decision_pending', 'preparing', 'internal_review') THEN
        submission_approved_by IS NULL AND submission_approved_at IS NULL AND approved_by_owner IS NULL
      WHEN status IN ('approved', 'submitted', 'evaluation', 'awarded', 'not_awarded') THEN
        submission_approved_by IS NOT NULL AND submission_approved_at IS NOT NULL AND approved_by_owner IS NOT NULL
        AND (bid_value IS NOT NULL OR tender_type IN ('supplier_registration', 'eoi'))
      ELSE true
    END),
  -- Submission: none before it; from submitted, when, by whom and how.
  CONSTRAINT tenders_stage_submission CHECK (
    CASE
      WHEN status IN ('identified', 'screening', 'assessing', 'decision_pending', 'preparing', 'internal_review',
        'approved') THEN submitted_at IS NULL AND submitted_by IS NULL
      WHEN status IN ('submitted', 'evaluation', 'awarded', 'not_awarded') THEN
        submitted_at IS NOT NULL AND submitted_by IS NOT NULL AND submission_method IS NOT NULL
      ELSE true
    END),
  -- A late submission is explained.
  CONSTRAINT tenders_late_submission_note CHECK (
    submitted_at IS NULL OR submission_deadline_at IS NULL OR submitted_at <= submission_deadline_at
    OR char_length(btrim(coalesce(submission_note, ''))) >= 10),
  -- Outcome: only on awarded and not awarded.
  CONSTRAINT tenders_stage_outcome CHECK (
    CASE
      WHEN status = 'awarded' THEN
        outcome_on IS NOT NULL AND (bid_value IS NULL OR awarded_value IS NOT NULL)
        AND (tender_type <> 'supplier_registration' OR registration_valid_until IS NOT NULL)
        AND cardinality(coalesce(win_factors, '{}'::text[])) >= 1
      WHEN status = 'not_awarded' THEN
        outcome_on IS NOT NULL AND awarded_value IS NULL AND win_factors IS NULL
      ELSE outcome_on IS NULL AND awarded_value IS NULL AND win_factors IS NULL
    END),
  CONSTRAINT tenders_win_factors CHECK (
    win_factors IS NULL OR win_factors <@ ARRAY['price', 'quality', 'portfolio', 'relationship', 'speed',
      'local_presence', 'other']::text[]),
  CONSTRAINT tenders_registration_only CHECK (
    registration_valid_until IS NULL OR (tender_type = 'supplier_registration' AND status = 'awarded')),
  -- Reason codes per closing status (plan §9.4); none while open.
  CONSTRAINT tenders_status_reason_valid CHECK (
    CASE status
      WHEN 'no_bid' THEN status_reason IN ('not_our_services', 'not_eligible', 'missing_documents',
        'insufficient_capacity', 'deadline_too_short', 'value_too_low', 'commercial_risk', 'location',
        'conflict_of_interest', 'strategic', 'other')
      WHEN 'dismissed' THEN status_reason IN ('not_our_services', 'not_eligible', 'missing_documents',
        'insufficient_capacity', 'deadline_too_short', 'value_too_low', 'commercial_risk', 'location',
        'conflict_of_interest', 'strategic', 'other')
      WHEN 'not_awarded' THEN status_reason IN ('price', 'technical_score', 'experience', 'non_compliance', 'late',
        'incumbent', 'cancelled_award', 'no_feedback', 'other')
      WHEN 'withdrawn' THEN status_reason IN ('capacity', 'commercial', 'requirements_changed', 'other')
      ELSE status_reason IS NULL
    END),
  -- Closing without an outcome needs a note; "other" always needs one.
  CONSTRAINT tenders_closing_note CHECK (
    status NOT IN ('dismissed', 'withdrawn', 'cancelled_by_issuer', 'lapsed')
    OR char_length(btrim(coalesce(status_note, ''))) >= 5),
  CONSTRAINT tenders_other_reason_note CHECK (
    status_reason IS DISTINCT FROM 'other'
    OR char_length(btrim(coalesce(status_note, ''))) >= 5
    OR char_length(btrim(coalesce(outcome_note, ''))) >= 5
    OR char_length(btrim(coalesce(decision_note, ''))) >= 5),
  CONSTRAINT tenders_archive_reason CHECK (
    (archived_at IS NULL) = (archive_reason IS NULL)
    AND (archive_reason IS NULL OR char_length(btrim(archive_reason)) >= 10))
);

CREATE INDEX IF NOT EXISTS tenders_status_deadline_idx ON public.tenders (status, submission_deadline_at)
  WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS tenders_owner_status_idx ON public.tenders (owner_id, status);
CREATE INDEX IF NOT EXISTS tenders_org_idx ON public.tenders (organization_id);
CREATE INDEX IF NOT EXISTS tenders_contact_idx ON public.tenders (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tenders_origin_lead_idx ON public.tenders (origin_lead_id) WHERE origin_lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tenders_related_opportunity_idx ON public.tenders (related_opportunity_id)
  WHERE related_opportunity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tenders_created_idx ON public.tenders (created_at DESC);
-- Duplicate guard (T5): one active tender per issuer and issuer reference.
CREATE UNIQUE INDEX IF NOT EXISTS tenders_issuer_reference_uq ON public.tenders (organization_id, lower(issuer_reference))
  WHERE issuer_reference IS NOT NULL AND archived_at IS NULL;

DROP TRIGGER IF EXISTS set_tenders_updated_at ON public.tenders;
CREATE TRIGGER set_tenders_updated_at BEFORE UPDATE ON public.tenders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Integrity on every write, whatever the caller:
--   * reference, issuer, creator and creation time never change;
--   * a new tender starts as "identified" with an active issuer;
--   * status moves follow the fixed matrix; going back from a closed status is
--     only possible through reopen_tender (065), which sets app.tender_reopen;
--   * an archived tender changes only by being restored;
--   * the contact and related opportunity belong to the issuer; the origin lead
--     has no organisation or the issuer; the owner is an active admin or staff.
CREATE OR REPLACE FUNCTION public.guard_tender()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reopen BOOLEAN := coalesce(current_setting('app.tender_reopen', true), '') = 'on';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'identified' THEN
      RAISE EXCEPTION 'A new tender starts as identified' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = NEW.organization_id AND o.archived_at IS NULL) THEN
      RAISE EXCEPTION 'The issuing organisation was not found or is archived' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF NEW.reference <> OLD.reference OR NEW.organization_id <> OLD.organization_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'The reference, issuer and creator of a tender cannot change' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.archived_at IS NOT NULL AND NEW.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'This tender was archived; restore it first' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> OLD.status THEN
      IF v_reopen THEN
        IF NOT public.tender_is_terminal(OLD.status) OR public.tender_is_terminal(NEW.status) THEN
          RAISE EXCEPTION 'Only a closed tender can be reopened' USING ERRCODE = 'check_violation';
        END IF;
      ELSIF NOT public.tender_move_allowed(OLD.status, NEW.status) THEN
        RAISE EXCEPTION 'A tender cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  IF NEW.contact_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.contact_id IS DISTINCT FROM OLD.contact_id) AND NOT EXISTS (
    SELECT 1 FROM public.organization_contacts c
    WHERE c.id = NEW.contact_id AND c.organization_id = NEW.organization_id AND c.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The contact must be an active contact of the issuing organisation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.related_opportunity_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.related_opportunity_id IS DISTINCT FROM OLD.related_opportunity_id) AND NOT EXISTS (
    SELECT 1 FROM public.opportunities o WHERE o.id = NEW.related_opportunity_id AND o.organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION 'The related opportunity must belong to the issuing organisation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.origin_lead_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.origin_lead_id IS DISTINCT FROM OLD.origin_lead_id) AND NOT EXISTS (
    SELECT 1 FROM public.sales_leads l
    WHERE l.id = NEW.origin_lead_id AND (l.organization_id IS NULL OR l.organization_id = NEW.organization_id)
  ) THEN
    RAISE EXCEPTION 'The origin lead must be for the issuing organisation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.owner_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.owner_id IS DISTINCT FROM OLD.owner_id) AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW.owner_id AND p.role IN ('admin', 'staff') AND p.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The owner must be an active Synergy team member' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tenders_guard ON public.tenders;
CREATE TRIGGER tenders_guard BEFORE INSERT OR UPDATE ON public.tenders
  FOR EACH ROW EXECUTE FUNCTION public.guard_tender();

-- Nothing in the tender tables is ever deleted.
CREATE OR REPLACE FUNCTION public.reject_tender_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Tender records are never deleted; an administrator can archive a mistaken record'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS tenders_no_delete ON public.tenders;
CREATE TRIGGER tenders_no_delete BEFORE DELETE ON public.tenders
  FOR EACH ROW EXECUTE FUNCTION public.reject_tender_delete();
DROP TRIGGER IF EXISTS tenders_no_truncate ON public.tenders;
CREATE TRIGGER tenders_no_truncate BEFORE TRUNCATE ON public.tenders
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_tender_delete();

-- 2. tender_businesses ------------------------------------------------------------------------
-- No relationship with the issuer is required, and none is created (Q5).
CREATE TABLE IF NOT EXISTS public.tender_businesses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id UUID NOT NULL REFERENCES public.tenders(id) ON DELETE RESTRICT,
  business TEXT NOT NULL REFERENCES public.business_units(code) ON DELETE RESTRICT,
  is_lead BOOLEAN NOT NULL DEFAULT false,
  services TEXT NULL CHECK (char_length(services) <= 300 AND public.check_no_secrets_in_text(services)),
  added_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ NULL,
  removed_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT tender_businesses_removed_not_lead CHECK (removed_at IS NULL OR NOT is_lead)
);
CREATE UNIQUE INDEX IF NOT EXISTS tender_businesses_active_uq ON public.tender_businesses (tender_id, business)
  WHERE removed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tender_businesses_one_lead ON public.tender_businesses (tender_id)
  WHERE is_lead AND removed_at IS NULL;
CREATE INDEX IF NOT EXISTS tender_businesses_business_idx ON public.tender_businesses (business) WHERE removed_at IS NULL;

-- Only is_lead, services and the removal (once) may change.
CREATE OR REPLACE FUNCTION public.guard_tender_business()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.tender_id <> OLD.tender_id OR NEW.business <> OLD.business
      OR NEW.added_at <> OLD.added_at OR NEW.added_by IS DISTINCT FROM OLD.added_by OR OLD.removed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A tender business can only change its role or services, or be removed once'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tender_businesses_guard ON public.tender_businesses;
CREATE TRIGGER tender_businesses_guard BEFORE INSERT OR UPDATE ON public.tender_businesses
  FOR EACH ROW EXECUTE FUNCTION public.guard_tender_business();
DROP TRIGGER IF EXISTS tender_businesses_no_delete ON public.tender_businesses;
CREATE TRIGGER tender_businesses_no_delete BEFORE DELETE ON public.tender_businesses
  FOR EACH ROW EXECUTE FUNCTION public.reject_tender_delete();
DROP TRIGGER IF EXISTS tender_businesses_no_truncate ON public.tender_businesses;
CREATE TRIGGER tender_businesses_no_truncate BEFORE TRUNCATE ON public.tender_businesses
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_tender_delete();

-- Checked when the transaction commits: every tender has exactly one lead business.
CREATE OR REPLACE FUNCTION public.check_tender_businesses()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID := CASE WHEN TG_TABLE_NAME = 'tenders' THEN NEW.id ELSE (to_jsonb(NEW) ->> 'tender_id')::uuid END;
BEGIN
  IF (SELECT count(*) FROM public.tender_businesses
      WHERE tender_id = v_id AND is_lead AND removed_at IS NULL) <> 1 THEN
    RAISE EXCEPTION 'Choose exactly one lead business for the tender' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS tenders_has_lead_business ON public.tenders;
CREATE CONSTRAINT TRIGGER tenders_has_lead_business AFTER INSERT ON public.tenders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_tender_businesses();
DROP TRIGGER IF EXISTS tender_businesses_one_lead_check ON public.tender_businesses;
CREATE CONSTRAINT TRIGGER tender_businesses_one_lead_check AFTER INSERT OR UPDATE ON public.tender_businesses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_tender_businesses();

-- 3. tender_team ------------------------------------------------------------------------------
-- Team members may edit the tender with its owner (T14). The owner is implicit.
CREATE TABLE IF NOT EXISTS public.tender_team (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id UUID NOT NULL REFERENCES public.tenders(id) ON DELETE RESTRICT,
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  team_role TEXT NOT NULL CHECK (team_role IN ('technical', 'financial', 'documents', 'reviewer', 'other')),
  added_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ NULL,
  removed_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tender_team_active_uq ON public.tender_team (tender_id, profile_id)
  WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS tender_team_profile_idx ON public.tender_team (profile_id) WHERE removed_at IS NULL;

CREATE OR REPLACE FUNCTION public.guard_tender_team()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tender_id <> OLD.tender_id OR NEW.profile_id <> OLD.profile_id OR NEW.added_at <> OLD.added_at
       OR NEW.added_by IS DISTINCT FROM OLD.added_by OR OLD.removed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A team member can only change role, or be removed once' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW.profile_id AND p.role IN ('admin', 'staff') AND p.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Team members must be active Synergy team members' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tender_team_guard ON public.tender_team;
CREATE TRIGGER tender_team_guard BEFORE INSERT OR UPDATE ON public.tender_team
  FOR EACH ROW EXECUTE FUNCTION public.guard_tender_team();
DROP TRIGGER IF EXISTS tender_team_no_delete ON public.tender_team;
CREATE TRIGGER tender_team_no_delete BEFORE DELETE ON public.tender_team
  FOR EACH ROW EXECUTE FUNCTION public.reject_tender_delete();
DROP TRIGGER IF EXISTS tender_team_no_truncate ON public.tender_team;
CREATE TRIGGER tender_team_no_truncate BEFORE TRUNCATE ON public.tender_team
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_tender_delete();

-- 4. tender_history (append-only) ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tender_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id UUID NOT NULL REFERENCES public.tenders(id) ON DELETE RESTRICT,
  event TEXT NOT NULL CHECK (event IN (
    'created', 'edited', 'status_changed', 'owner_changed', 'team_added', 'team_removed', 'business_changed',
    'assessed', 'recommended', 'decided', 'requirement_added', 'requirement_changed', 'requirement_removed',
    'document_added', 'document_archived', 'approved', 'submitted', 'outcome_recorded', 'reopened', 'archived',
    'restored')),
  from_status TEXT NULL,
  to_status TEXT NULL,
  field TEXT NULL,
  old_value JSONB NULL,
  new_value JSONB NULL,
  note TEXT NULL CHECK (char_length(note) <= 2000),
  actor_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS tender_history_tender_idx ON public.tender_history (tender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tender_history_event_idx ON public.tender_history (event, created_at DESC);

CREATE OR REPLACE FUNCTION public.reject_tender_history_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Tender history cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS tender_history_append_only ON public.tender_history;
CREATE TRIGGER tender_history_append_only BEFORE UPDATE OR DELETE ON public.tender_history
  FOR EACH ROW EXECUTE FUNCTION public.reject_tender_history_change();
DROP TRIGGER IF EXISTS tender_history_no_truncate ON public.tender_history;
CREATE TRIGGER tender_history_no_truncate BEFORE TRUNCATE ON public.tender_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_tender_history_change();

-- Written by trigger, so no code path can change a tender without a record.
-- The functions in 065 pass the note through app.tender_note.
CREATE OR REPLACE FUNCTION public.record_tender_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_note TEXT := nullif(current_setting('app.tender_note', true), '');
  v_event TEXT;
  v_changes_old JSONB;
  v_changes_new JSONB;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.tender_history (tender_id, event, to_status, new_value, note, actor_id)
    VALUES (NEW.id, 'created', NEW.status,
      jsonb_build_object('reference', NEW.reference, 'tender_type', NEW.tender_type, 'owner_id', NEW.owner_id,
        'source', NEW.source),
      v_note, auth.uid());
    RETURN NEW;
  END IF;
  IF NEW.recommendation IS NOT NULL AND (NEW.recommendation IS DISTINCT FROM OLD.recommendation
      OR NEW.recommended_at IS DISTINCT FROM OLD.recommended_at) THEN
    INSERT INTO public.tender_history (tender_id, event, from_status, to_status, old_value, new_value, note, actor_id)
    VALUES (NEW.id, 'recommended', OLD.status, NEW.status,
      jsonb_build_object('recommendation', OLD.recommendation),
      jsonb_build_object('recommendation', NEW.recommendation), NEW.recommendation_note, auth.uid());
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_event := CASE
      WHEN coalesce(current_setting('app.tender_reopen', true), '') = 'on' THEN 'reopened'
      WHEN NEW.decision IS NOT NULL AND NEW.decided_at IS DISTINCT FROM OLD.decided_at THEN 'decided'
      WHEN NEW.status = 'approved' THEN 'approved'
      WHEN NEW.status = 'submitted' THEN 'submitted'
      WHEN NEW.status IN ('awarded', 'not_awarded') THEN 'outcome_recorded'
      ELSE 'status_changed' END;
    INSERT INTO public.tender_history (tender_id, event, from_status, to_status, old_value, new_value, note, actor_id)
    VALUES (NEW.id, v_event, OLD.status, NEW.status,
      CASE WHEN v_event = 'reopened' THEN jsonb_strip_nulls(jsonb_build_object(
        'status_reason', OLD.status_reason, 'status_note', OLD.status_note, 'decision', OLD.decision,
        'decision_note', OLD.decision_note, 'decided_by', OLD.decided_by, 'outcome_on', OLD.outcome_on,
        'awarded_value', OLD.awarded_value, 'awarded_currency', OLD.awarded_currency,
        'win_factors', to_jsonb(OLD.win_factors), 'outcome_note', OLD.outcome_note,
        'registration_valid_until', OLD.registration_valid_until)) END,
      jsonb_strip_nulls(CASE v_event
        WHEN 'decided' THEN jsonb_build_object('decision', NEW.decision, 'self_decided', NEW.decided_by_owner,
          'status_reason', NEW.status_reason)
        WHEN 'approved' THEN jsonb_build_object('self_approved', NEW.approved_by_owner,
          'bid_value', NEW.bid_value, 'bid_currency', NEW.bid_currency)
        WHEN 'submitted' THEN jsonb_build_object('submitted_at', NEW.submitted_at, 'method', NEW.submission_method,
          'confirmation', NEW.submission_confirmation,
          'late', NEW.submission_deadline_at IS NOT NULL AND NEW.submitted_at > NEW.submission_deadline_at)
        WHEN 'outcome_recorded' THEN jsonb_build_object('outcome_on', NEW.outcome_on, 'status_reason', NEW.status_reason,
          'awarded_value', NEW.awarded_value, 'awarded_currency', NEW.awarded_currency,
          'win_factors', to_jsonb(NEW.win_factors), 'registration_valid_until', NEW.registration_valid_until)
        ELSE jsonb_build_object('status_reason', NEW.status_reason) END),
      CASE v_event
        WHEN 'decided' THEN NEW.decision_note
        WHEN 'approved' THEN coalesce(NEW.approval_note, v_note)
        WHEN 'submitted' THEN coalesce(NEW.submission_note, v_note)
        WHEN 'outcome_recorded' THEN coalesce(NEW.outcome_note, v_note)
        ELSE coalesce(v_note, NEW.status_note) END,
      auth.uid());
  END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    INSERT INTO public.tender_history (tender_id, event, old_value, new_value, note, actor_id)
    VALUES (NEW.id, 'owner_changed', jsonb_build_object('owner_id', OLD.owner_id),
      jsonb_build_object('owner_id', NEW.owner_id), v_note, auth.uid());
  END IF;
  IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN
    INSERT INTO public.tender_history (tender_id, event, note, actor_id)
    VALUES (NEW.id, 'archived', NEW.archive_reason, auth.uid());
  ELSIF NEW.archived_at IS NULL AND OLD.archived_at IS NOT NULL THEN
    INSERT INTO public.tender_history (tender_id, event, old_value, note, actor_id)
    VALUES (NEW.id, 'restored', jsonb_build_object('archive_reason', OLD.archive_reason), v_note, auth.uid());
  END IF;
  -- Field edits (old and new values).
  SELECT jsonb_object_agg(k, to_jsonb(OLD) -> k), jsonb_object_agg(k, to_jsonb(NEW) -> k)
  INTO v_changes_old, v_changes_new
  FROM unnest(ARRAY['tender_type', 'title', 'issuer_reference', 'contact_id', 'description', 'source',
    'source_detail', 'source_url', 'origin_lead_id', 'related_opportunity_id', 'district', 'location',
    'published_on', 'clarification_deadline_at', 'site_visit_at', 'site_visit_mandatory', 'internal_review_due_on',
    'submission_deadline_at', 'submission_method', 'submission_address', 'opening_at', 'bid_validity_days',
    'expected_decision_on', 'estimated_value', 'estimated_currency', 'value_basis', 'bid_value', 'bid_currency',
    'expected_cost', 'cost_currency']) k
  WHERE to_jsonb(OLD) -> k IS DISTINCT FROM to_jsonb(NEW) -> k;
  IF v_changes_new IS NOT NULL THEN
    INSERT INTO public.tender_history (tender_id, event, old_value, new_value, actor_id)
    VALUES (NEW.id, 'edited', v_changes_old, v_changes_new, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tenders_history ON public.tenders;
CREATE TRIGGER tenders_history AFTER INSERT OR UPDATE ON public.tenders
  FOR EACH ROW EXECUTE FUNCTION public.record_tender_history();

CREATE OR REPLACE FUNCTION public.record_tender_business_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.tender_history (tender_id, event, field, old_value, new_value, actor_id)
  VALUES (NEW.tender_id, 'business_changed', NEW.business,
    CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('is_lead', OLD.is_lead, 'services', OLD.services,
      'removed', OLD.removed_at IS NOT NULL) END,
    jsonb_build_object('is_lead', NEW.is_lead, 'services', NEW.services, 'removed', NEW.removed_at IS NOT NULL),
    auth.uid());
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tender_businesses_history ON public.tender_businesses;
CREATE TRIGGER tender_businesses_history AFTER INSERT OR UPDATE ON public.tender_businesses
  FOR EACH ROW EXECUTE FUNCTION public.record_tender_business_history();

CREATE OR REPLACE FUNCTION public.record_tender_team_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.tender_history (tender_id, event, field, old_value, new_value, actor_id)
  VALUES (NEW.tender_id,
    CASE WHEN NEW.removed_at IS NOT NULL THEN 'team_removed' ELSE 'team_added' END,
    NEW.profile_id::text,
    CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('team_role', OLD.team_role) END,
    jsonb_build_object('team_role', NEW.team_role), auth.uid());
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tender_team_history ON public.tender_team;
CREATE TRIGGER tender_team_history AFTER INSERT OR UPDATE ON public.tender_team
  FOR EACH ROW EXECUTE FUNCTION public.record_tender_team_history();

-- 5. Access -----------------------------------------------------------------------------------------
ALTER TABLE public.tenders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_team ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.tenders, public.tender_businesses, public.tender_team, public.tender_history FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.tenders, public.tender_businesses, public.tender_team,
  public.tender_history FROM authenticated;
GRANT SELECT ON public.tenders, public.tender_businesses, public.tender_team, public.tender_history TO authenticated;
-- The server's service client only reads; every write goes through the functions in 065.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.tenders, public.tender_businesses, public.tender_team,
  public.tender_history FROM service_role;
GRANT SELECT ON public.tenders, public.tender_businesses, public.tender_team, public.tender_history TO service_role;

DROP POLICY IF EXISTS tenders_select_staff ON public.tenders;
CREATE POLICY tenders_select_staff ON public.tenders FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS tender_businesses_select_staff ON public.tender_businesses;
CREATE POLICY tender_businesses_select_staff ON public.tender_businesses
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS tender_team_select_staff ON public.tender_team;
CREATE POLICY tender_team_select_staff ON public.tender_team FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS tender_history_select_staff ON public.tender_history;
CREATE POLICY tender_history_select_staff ON public.tender_history
  FOR SELECT TO authenticated USING (public.is_staff());

REVOKE ALL ON FUNCTION public.tender_move_allowed(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_is_terminal(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_tender() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reject_tender_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_tender_business() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_tender_businesses() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_tender_team() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reject_tender_history_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_tender_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_tender_business_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_tender_team_history() FROM PUBLIC, anon, authenticated;

COMMIT;
