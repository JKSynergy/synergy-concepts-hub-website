-- ============================================================================
-- Migration 065: Tender functions (Client Acquisition, Phase 5)
-- SCH Portal / Synergy Concepts Hub
--
-- Every write to the tender tables goes through these SECURITY DEFINER
-- functions. Each checks the caller's role and relationship to the tender, locks
-- the tender row, and writes the audit log; tender_history is written by
-- trigger (063, 064). Refusals use SQLSTATE 42501.
--
-- "Editor" = the tender's owner or an active team member (T14). Admin and staff:
--   save_tender                 create (any staff) or edit (editor)
--   find_tender_duplicates      same issuer reference, same title or same deadline
--   set_tender_businesses       editor, until approved (Q5: no relationship needed)
--   set_tender_team             owner or admin
--   assign_tender_owner         admin: any; staff: hand over their own
--   rate_tender_criteria        editor, before the decision
--   recommend_tender            editor, while assessing
--   set_tender_status           editor: the permitted single-step moves (§9.2)
--   record_tender_submission    editor, once approved
--   record_tender_outcome       editor, once submitted
--   save_tender_requirement     editor (waiving, removing or un-mandating a
--                               mandatory item is admin only)
--   register_tender_document    editor, after the server's upload checks
--   mark_tender_submitted_copy  editor, before submission
--   attach_company_document     editor: pins the current library version
--   record_document_download    any staff: returns the stored path and audits it
--   tender_summaries            band, readiness, documents, expiry warnings
--   tender_attention_count      the navigation count (T18)
-- Administrator only:
--   decide_tender               bid / no bid (self-decision recorded, Q3)
--   approve_tender_submission   self-approval recorded and shown (T16, Q3)
--   reopen_tender, archive_tender, restore_tender
--   archive_tender_document, save_company_document, archive_company_document
--
-- Nothing here creates or changes a lead, opportunity, client, project,
-- invoice, agreement, quotation, portal account or organisation relationship,
-- and nothing sends any message. Values are never converted or combined.
-- Reversed by down/065_tender_functions.down.sql.
-- ============================================================================

BEGIN;

-- 0. Helpers (not callable by users) -------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.tender_lock(p_id UUID)
RETURNS public.tenders
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.tenders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tender not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This tender was archived and cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.tender_set_note(p_note TEXT)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$ SELECT set_config('app.tender_note', coalesce(left(btrim(p_note), 2000), ''), true) $$;

CREATE OR REPLACE FUNCTION public.tender_date(p JSONB, k TEXT)
RETURNS DATE
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v TEXT := public.org_text(p, k);
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  IF v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'bad'; END IF;
  RETURN v::date;
EXCEPTION WHEN others THEN
  RAISE EXCEPTION 'Enter dates as YYYY-MM-DD' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

-- Moments must carry their offset (the app sends Kampala time as +03:00), so the
-- database session's time zone never changes their meaning.
CREATE OR REPLACE FUNCTION public.tender_moment(p JSONB, k TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v TEXT := public.org_text(p, k);
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  IF v !~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN RAISE EXCEPTION 'bad'; END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN
  RAISE EXCEPTION 'Enter date and time with its time zone' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

CREATE OR REPLACE FUNCTION public.tender_number(p JSONB, k TEXT)
RETURNS NUMERIC
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v TEXT := public.org_text(p, k);
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  RETURN round(v::numeric, 2);
EXCEPTION WHEN others THEN
  RAISE EXCEPTION 'Enter amounts as numbers' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

CREATE OR REPLACE FUNCTION public.tender_uuid(p JSONB, k TEXT)
RETURNS UUID
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v TEXT := public.org_text(p, k);
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  RETURN v::uuid;
EXCEPTION WHEN others THEN
  RAISE EXCEPTION 'Invalid linked record' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

CREATE OR REPLACE FUNCTION public.tender_bool(p JSONB, k TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p IS NULL OR NOT (p ? k) OR jsonb_typeof(p -> k) = 'null' THEN RETURN NULL; END IF;
  RETURN (p ->> k)::boolean;
EXCEPTION WHEN others THEN
  RAISE EXCEPTION 'Yes or no expected' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

CREATE OR REPLACE FUNCTION public.tender_is_editor(v public.tenders)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_admin() OR v.owner_id = auth.uid() OR EXISTS (
    SELECT 1 FROM public.tender_team t WHERE t.tender_id = v.id AND t.profile_id = auth.uid() AND t.removed_at IS NULL)
$$;

CREATE OR REPLACE FUNCTION public.tender_assert_editor(v public.tenders)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.tender_is_editor(v) THEN
    RAISE EXCEPTION 'Only the owner of this tender, its team or an administrator can change it'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.tender_assert_open(v public.tenders)
RETURNS void
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF public.tender_is_terminal(v.status) THEN
    RAISE EXCEPTION 'This tender is closed; an administrator can reopen it' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.tender_band_of(p_tender UUID)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.tender_assessment_band(coalesce(
    (SELECT jsonb_object_agg(criterion, rating) FROM public.tender_assessment_items WHERE tender_id = p_tender),
    '{}'::jsonb))
$$;

-- What still blocks entering a status that depends on other tables (§9.3).
CREATE OR REPLACE FUNCTION public.tender_assert_ready_for_review(v public.tenders)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n INT;
BEGIN
  SELECT count(*) INTO n FROM public.tender_requirements
  WHERE tender_id = v.id AND removed_at IS NULL AND mandatory AND status NOT IN ('ready', 'not_applicable', 'waived');
  IF n > 0 THEN
    RAISE EXCEPTION '% mandatory requirement(s) are not ready yet', n USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tender_documents
                 WHERE tender_id = v.id AND archived_at IS NULL AND category IN ('technical_submission', 'supporting')) THEN
    RAISE EXCEPTION 'Add at least one technical submission or supporting document first'
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.tender_no_bid_reasons()
RETURNS TEXT[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$ SELECT ARRAY['not_our_services', 'not_eligible', 'missing_documents', 'insufficient_capacity',
  'deadline_too_short', 'value_too_low', 'commercial_risk', 'location', 'conflict_of_interest', 'strategic', 'other'] $$;

-- 1. Duplicates ------------------------------------------------------------------------------------

-- Active tenders from the same issuer with the same issuer reference, the same
-- title (ignoring case, spaces and punctuation) or a deadline on the same day.
CREATE OR REPLACE FUNCTION public.find_tender_duplicates(p_org UUID, p_title TEXT, p_issuer_reference TEXT DEFAULT NULL,
  p_deadline TIMESTAMPTZ DEFAULT NULL, p_exclude UUID DEFAULT NULL)
RETURNS TABLE (id UUID, reference TEXT, title TEXT, status TEXT, submission_deadline_at TIMESTAMPTZ, reasons TEXT[])
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title TEXT := lower(regexp_replace(coalesce(p_title, ''), '[^[:alnum:]]+', '', 'g'));
BEGIN
  PERFORM public.org_assert_staff();
  RETURN QUERY
  SELECT t.id, t.reference, t.title, t.status, t.submission_deadline_at,
    array_remove(ARRAY[
      CASE WHEN p_issuer_reference IS NOT NULL AND t.issuer_reference IS NOT NULL
             AND lower(btrim(t.issuer_reference)) = lower(btrim(p_issuer_reference)) THEN 'same_issuer_reference' END,
      CASE WHEN v_title <> '' AND lower(regexp_replace(t.title, '[^[:alnum:]]+', '', 'g')) = v_title THEN 'same_title' END,
      CASE WHEN p_deadline IS NOT NULL AND t.submission_deadline_at IS NOT NULL
             AND public.kampala_date(t.submission_deadline_at) = public.kampala_date(p_deadline) THEN 'same_deadline' END
    ], NULL)
  FROM public.tenders t
  WHERE t.organization_id = p_org AND t.archived_at IS NULL AND (p_exclude IS NULL OR t.id <> p_exclude)
    AND (NOT public.tender_is_terminal(t.status) OR t.created_at > now() - interval '180 days')
    AND ((p_issuer_reference IS NOT NULL AND lower(btrim(t.issuer_reference)) = lower(btrim(p_issuer_reference)))
      OR (v_title <> '' AND lower(regexp_replace(t.title, '[^[:alnum:]]+', '', 'g')) = v_title)
      OR (p_deadline IS NOT NULL AND t.submission_deadline_at IS NOT NULL
          AND public.kampala_date(t.submission_deadline_at) = public.kampala_date(p_deadline)))
  ORDER BY t.created_at DESC
  LIMIT 10;
END;
$$;

-- 2. Create and edit ------------------------------------------------------------------------------

-- Keys that save_tender may set on create and change on edit.
CREATE OR REPLACE FUNCTION public.tender_editable_keys()
RETURNS TEXT[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$ SELECT ARRAY['tender_type', 'title', 'issuer_reference', 'contact_id', 'description', 'source',
  'source_detail', 'source_url', 'origin_lead_id', 'related_opportunity_id', 'district', 'location', 'published_on',
  'clarification_deadline_at', 'site_visit_at', 'site_visit_mandatory', 'internal_review_due_on',
  'submission_deadline_at', 'submission_method', 'submission_address', 'opening_at', 'bid_validity_days',
  'expected_decision_on', 'estimated_value', 'estimated_currency', 'value_basis', 'bid_value', 'bid_currency',
  'expected_cost', 'cost_currency'] $$;

-- Create (p_id NULL). p: the editable keys, plus organization_id, owner_id and
--   lead_business (or businesses: [{business, is_lead, services}]).
--   Quick capture needs only tender_type, title, organization_id, source and the
--   lead business (§4.1.2). A similar tender from the same issuer raises
--   'possible_duplicate' unless p_confirm_duplicate; the same issuer reference
--   always raises 'duplicate_issuer_reference'.
-- Edit (p_id set): only the editable keys present change.
CREATE OR REPLACE FUNCTION public.save_tender(p_id UUID, p JSONB, p_confirm_duplicate BOOLEAN DEFAULT false)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.tenders%ROWTYPE;
  v_new public.tenders%ROWTYPE;
  v_org UUID;
  v_owner UUID;
  v_businesses JSONB;
  v_bad TEXT[];
  v_changed TEXT[];
  v_est NUMERIC;
  v_basis TEXT;
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid tender details' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_id IS NULL THEN
    v_org := public.tender_uuid(p, 'organization_id');
    IF v_org IS NULL THEN
      RAISE EXCEPTION 'Choose the issuing organisation' USING ERRCODE = 'check_violation';
    END IF;
    IF char_length(coalesce(public.org_text(p, 'title'), '')) < 3 THEN
      RAISE EXCEPTION 'Give the tender a title' USING ERRCODE = 'check_violation';
    END IF;
    v_owner := coalesce(public.tender_uuid(p, 'owner_id'), auth.uid());
    PERFORM public.org_assert_owner(v_owner);
    IF public.org_text(p, 'issuer_reference') IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.tenders t WHERE t.organization_id = v_org AND t.archived_at IS NULL
        AND lower(btrim(t.issuer_reference)) = lower(public.org_text(p, 'issuer_reference'))
    ) THEN
      RAISE EXCEPTION 'duplicate_issuer_reference' USING ERRCODE = 'P0001',
        HINT = 'A tender from this issuer with the same reference already exists.';
    END IF;
    IF NOT coalesce(p_confirm_duplicate, false) AND EXISTS (
      SELECT 1 FROM public.find_tender_duplicates(v_org, public.org_text(p, 'title'), NULL,
        public.tender_moment(p, 'submission_deadline_at'), NULL)
    ) THEN
      RAISE EXCEPTION 'possible_duplicate' USING ERRCODE = 'P0001',
        HINT = 'Review the possible duplicates, then confirm to save anyway.';
    END IF;

    v_businesses := CASE WHEN jsonb_typeof(p -> 'businesses') = 'array' THEN p -> 'businesses'
      WHEN public.org_text(p, 'lead_business') IS NOT NULL THEN
        jsonb_build_array(jsonb_build_object('business', public.org_text(p, 'lead_business'), 'is_lead', true))
      ELSE '[]'::jsonb END;
    IF jsonb_array_length(v_businesses) = 0 THEN
      RAISE EXCEPTION 'Choose the lead business' USING ERRCODE = 'check_violation';
    END IF;
    v_est := public.tender_number(p, 'estimated_value');
    v_basis := coalesce(public.org_text(p, 'value_basis'), CASE WHEN v_est IS NULL THEN 'unknown' ELSE 'our_estimate' END);

    PERFORM public.tender_set_note(NULL);
    INSERT INTO public.tenders (
      reference, tender_type, title, issuer_reference, organization_id, contact_id, description, source,
      source_detail, source_url, origin_lead_id, related_opportunity_id, district, location, published_on,
      clarification_deadline_at, site_visit_at, site_visit_mandatory, internal_review_due_on, submission_deadline_at,
      submission_method, submission_address, opening_at, bid_validity_days, expected_decision_on,
      estimated_value, estimated_currency, value_basis, bid_value, bid_currency, expected_cost, cost_currency,
      owner_id, created_by, updated_by)
    VALUES (
      public.next_document_number('tender', 'TND'), public.org_text(p, 'tender_type'), public.org_text(p, 'title'),
      public.org_text(p, 'issuer_reference'), v_org, public.tender_uuid(p, 'contact_id'),
      public.org_text(p, 'description'), public.org_text(p, 'source'), public.org_text(p, 'source_detail'),
      public.org_text(p, 'source_url'), public.tender_uuid(p, 'origin_lead_id'),
      public.tender_uuid(p, 'related_opportunity_id'), public.org_text(p, 'district'), public.org_text(p, 'location'),
      public.tender_date(p, 'published_on'), public.tender_moment(p, 'clarification_deadline_at'),
      public.tender_moment(p, 'site_visit_at'), coalesce(public.tender_bool(p, 'site_visit_mandatory'), false),
      public.tender_date(p, 'internal_review_due_on'), public.tender_moment(p, 'submission_deadline_at'),
      public.org_text(p, 'submission_method'), public.org_text(p, 'submission_address'),
      public.tender_moment(p, 'opening_at'), public.tender_number(p, 'bid_validity_days')::int,
      public.tender_date(p, 'expected_decision_on'),
      v_est, public.org_text(p, 'estimated_currency'), v_basis,
      public.tender_number(p, 'bid_value'), public.org_text(p, 'bid_currency'),
      public.tender_number(p, 'expected_cost'), public.org_text(p, 'cost_currency'),
      v_owner, auth.uid(), auth.uid())
    RETURNING * INTO v_new;

    INSERT INTO public.tender_businesses (tender_id, business, is_lead, services, added_by)
    SELECT v_new.id, b ->> 'business', coalesce((b ->> 'is_lead')::boolean, false), nullif(btrim(b ->> 'services'), ''),
      auth.uid()
    FROM jsonb_array_elements(v_businesses) b;

    PERFORM public.write_audit_log('tender.created', 'tenders', v_new.id, NULL, NULL,
      jsonb_build_object('reference', v_new.reference, 'tender_type', v_new.tender_type, 'organization_id', v_org,
        'owner', v_owner, 'source', v_new.source, 'businesses', jsonb_array_length(v_businesses),
        'confirmed_duplicate', coalesce(p_confirm_duplicate, false)));
    RETURN v_new.id;
  END IF;

  v_old := public.tender_lock(p_id);
  PERFORM public.tender_assert_editor(v_old);
  PERFORM public.tender_assert_open(v_old);
  SELECT array_agg(k) INTO v_bad FROM jsonb_object_keys(p) k WHERE k <> ALL (public.tender_editable_keys());
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'These cannot be changed here: %', array_to_string(v_bad, ', ') USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p ? 'title' AND char_length(coalesce(public.org_text(p, 'title'), '')) < 3 THEN
    RAISE EXCEPTION 'Give the tender a title' USING ERRCODE = 'check_violation';
  END IF;
  -- The approved pack is fixed: change the bid or type only after going back to preparing.
  IF v_old.status IN ('approved', 'submitted', 'evaluation')
     AND ((p ? 'bid_value' AND public.tender_number(p, 'bid_value') IS DISTINCT FROM v_old.bid_value)
       OR (p ? 'bid_currency' AND public.org_text(p, 'bid_currency') IS DISTINCT FROM v_old.bid_currency)
       OR (p ? 'tender_type' AND public.org_text(p, 'tender_type') IS DISTINCT FROM v_old.tender_type)) THEN
    RAISE EXCEPTION 'The bid value and type are fixed once the submission is approved' USING ERRCODE = 'check_violation';
  END IF;
  IF p ? 'issuer_reference' AND public.org_text(p, 'issuer_reference') IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.tenders t WHERE t.organization_id = v_old.organization_id AND t.archived_at IS NULL
      AND t.id <> p_id AND lower(btrim(t.issuer_reference)) = lower(public.org_text(p, 'issuer_reference'))
  ) THEN
    RAISE EXCEPTION 'duplicate_issuer_reference' USING ERRCODE = 'P0001',
      HINT = 'A tender from this issuer with the same reference already exists.';
  END IF;
  v_est := CASE WHEN p ? 'estimated_value' THEN public.tender_number(p, 'estimated_value') ELSE v_old.estimated_value END;
  v_basis := CASE WHEN p ? 'value_basis' THEN coalesce(public.org_text(p, 'value_basis'), 'unknown')
    ELSE v_old.value_basis END;
  IF v_est IS NULL THEN v_basis := 'unknown';
  ELSIF v_basis = 'unknown' THEN v_basis := 'our_estimate';
  END IF;
  PERFORM public.tender_set_note(NULL);

  UPDATE public.tenders SET
    tender_type = CASE WHEN p ? 'tender_type' THEN public.org_text(p, 'tender_type') ELSE tender_type END,
    title = CASE WHEN p ? 'title' THEN public.org_text(p, 'title') ELSE title END,
    issuer_reference = CASE WHEN p ? 'issuer_reference' THEN public.org_text(p, 'issuer_reference') ELSE issuer_reference END,
    contact_id = CASE WHEN p ? 'contact_id' THEN public.tender_uuid(p, 'contact_id') ELSE contact_id END,
    description = CASE WHEN p ? 'description' THEN public.org_text(p, 'description') ELSE description END,
    source = CASE WHEN p ? 'source' THEN public.org_text(p, 'source') ELSE source END,
    source_detail = CASE WHEN p ? 'source_detail' THEN public.org_text(p, 'source_detail') ELSE source_detail END,
    source_url = CASE WHEN p ? 'source_url' THEN public.org_text(p, 'source_url') ELSE source_url END,
    origin_lead_id = CASE WHEN p ? 'origin_lead_id' THEN public.tender_uuid(p, 'origin_lead_id') ELSE origin_lead_id END,
    related_opportunity_id = CASE WHEN p ? 'related_opportunity_id' THEN public.tender_uuid(p, 'related_opportunity_id')
      ELSE related_opportunity_id END,
    district = CASE WHEN p ? 'district' THEN public.org_text(p, 'district') ELSE district END,
    location = CASE WHEN p ? 'location' THEN public.org_text(p, 'location') ELSE location END,
    published_on = CASE WHEN p ? 'published_on' THEN public.tender_date(p, 'published_on') ELSE published_on END,
    clarification_deadline_at = CASE WHEN p ? 'clarification_deadline_at'
      THEN public.tender_moment(p, 'clarification_deadline_at') ELSE clarification_deadline_at END,
    site_visit_at = CASE WHEN p ? 'site_visit_at' THEN public.tender_moment(p, 'site_visit_at') ELSE site_visit_at END,
    site_visit_mandatory = CASE WHEN p ? 'site_visit_mandatory'
      THEN coalesce(public.tender_bool(p, 'site_visit_mandatory'), false) ELSE site_visit_mandatory END,
    internal_review_due_on = CASE WHEN p ? 'internal_review_due_on' THEN public.tender_date(p, 'internal_review_due_on')
      ELSE internal_review_due_on END,
    submission_deadline_at = CASE WHEN p ? 'submission_deadline_at' THEN public.tender_moment(p, 'submission_deadline_at')
      ELSE submission_deadline_at END,
    submission_method = CASE WHEN p ? 'submission_method' THEN public.org_text(p, 'submission_method')
      ELSE submission_method END,
    submission_address = CASE WHEN p ? 'submission_address' THEN public.org_text(p, 'submission_address')
      ELSE submission_address END,
    opening_at = CASE WHEN p ? 'opening_at' THEN public.tender_moment(p, 'opening_at') ELSE opening_at END,
    bid_validity_days = CASE WHEN p ? 'bid_validity_days' THEN public.tender_number(p, 'bid_validity_days')::int
      ELSE bid_validity_days END,
    expected_decision_on = CASE WHEN p ? 'expected_decision_on' THEN public.tender_date(p, 'expected_decision_on')
      ELSE expected_decision_on END,
    estimated_value = v_est,
    estimated_currency = CASE WHEN p ? 'estimated_currency' THEN public.org_text(p, 'estimated_currency')
      ELSE estimated_currency END,
    value_basis = v_basis,
    bid_value = CASE WHEN p ? 'bid_value' THEN public.tender_number(p, 'bid_value') ELSE bid_value END,
    bid_currency = CASE WHEN p ? 'bid_currency' THEN public.org_text(p, 'bid_currency') ELSE bid_currency END,
    expected_cost = CASE WHEN p ? 'expected_cost' THEN public.tender_number(p, 'expected_cost') ELSE expected_cost END,
    cost_currency = CASE WHEN p ? 'cost_currency' THEN public.org_text(p, 'cost_currency') ELSE cost_currency END,
    updated_by = auth.uid()
  WHERE id = p_id
  RETURNING * INTO v_new;

  SELECT array_agg(k ORDER BY k) INTO v_changed
  FROM unnest(public.tender_editable_keys()) k
  WHERE to_jsonb(v_new) -> k IS DISTINCT FROM to_jsonb(v_old) -> k;
  IF v_changed IS NOT NULL THEN
    PERFORM public.write_audit_log('tender.updated', 'tenders', p_id, NULL, NULL,
      jsonb_build_object('reference', v_old.reference, 'changed', to_jsonb(v_changed)));
  END IF;
  RETURN p_id;
END;
$$;

-- 3. Businesses, team and owner --------------------------------------------------------------------

-- p: { businesses: [{business, is_lead, services}] } — the complete new set.
-- Any of the four businesses may take part; no organisation relationship is
-- required or created (Q5). Fixed once approved (until moved back to preparing).
CREATE OR REPLACE FUNCTION public.set_tender_businesses(p_id UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_set JSONB := CASE WHEN jsonb_typeof(p -> 'businesses') = 'array' THEN p -> 'businesses' ELSE '[]'::jsonb END;
  v_lead TEXT;
  n INT;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.tender_lock(p_id);
  PERFORM public.tender_assert_editor(v);
  IF v.status NOT IN ('identified', 'screening', 'assessing', 'decision_pending', 'preparing', 'internal_review') THEN
    RAISE EXCEPTION 'The businesses are fixed once the submission is approved' USING ERRCODE = 'check_violation';
  END IF;
  SELECT max(b ->> 'business') FILTER (WHERE coalesce((b ->> 'is_lead')::boolean, false))
  INTO v_lead FROM jsonb_array_elements(v_set) b;
  IF jsonb_array_length(v_set) = 0 OR jsonb_array_length(v_set) > 4
     OR (SELECT count(DISTINCT b ->> 'business') FROM jsonb_array_elements(v_set) b) <> jsonb_array_length(v_set) THEN
    RAISE EXCEPTION 'Choose one to four different businesses' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(v_set) b WHERE coalesce((b ->> 'is_lead')::boolean, false)) <> 1 THEN
    RAISE EXCEPTION 'Choose exactly one lead business' USING ERRCODE = 'check_violation';
  END IF;
  -- The old lead steps down first (one lead at a time), then removals, changes and additions.
  UPDATE public.tender_businesses SET is_lead = false
  WHERE tender_id = p_id AND removed_at IS NULL AND is_lead AND business <> v_lead;
  UPDATE public.tender_businesses SET is_lead = false, removed_at = now(), removed_by = auth.uid()
  WHERE tender_id = p_id AND removed_at IS NULL
    AND business NOT IN (SELECT b ->> 'business' FROM jsonb_array_elements(v_set) b);
  UPDATE public.tender_businesses tb SET is_lead = coalesce((b ->> 'is_lead')::boolean, false),
    services = nullif(btrim(b ->> 'services'), '')
  FROM jsonb_array_elements(v_set) b
  WHERE tb.tender_id = p_id AND tb.removed_at IS NULL AND tb.business = b ->> 'business'
    AND (tb.is_lead IS DISTINCT FROM coalesce((b ->> 'is_lead')::boolean, false)
      OR tb.services IS DISTINCT FROM nullif(btrim(b ->> 'services'), ''));
  INSERT INTO public.tender_businesses (tender_id, business, is_lead, services, added_by)
  SELECT p_id, b ->> 'business', coalesce((b ->> 'is_lead')::boolean, false), nullif(btrim(b ->> 'services'), ''),
    auth.uid()
  FROM jsonb_array_elements(v_set) b
  WHERE NOT EXISTS (SELECT 1 FROM public.tender_businesses x
                    WHERE x.tender_id = p_id AND x.removed_at IS NULL AND x.business = b ->> 'business');
  PERFORM public.write_audit_log('tender.businesses_changed', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'lead', v_lead, 'businesses', v_set));
EXCEPTION WHEN invalid_text_representation THEN
  RAISE EXCEPTION 'Invalid business choice' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

-- p: { members: [{profile_id, team_role}] } — the complete new team (owner excluded).
CREATE OR REPLACE FUNCTION public.set_tender_team(p_id UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_set JSONB := CASE WHEN jsonb_typeof(p -> 'members') = 'array' THEN p -> 'members' ELSE '[]'::jsonb END;
  v_added INT;
  v_removed INT;
  v_changed INT;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.tender_lock(p_id);
  IF NOT (public.is_admin() OR v.owner_id = auth.uid()) THEN
    RAISE EXCEPTION 'Only the owner of this tender, or an administrator, can change its team'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.tender_assert_open(v);
  IF jsonb_array_length(v_set) > 15 THEN
    RAISE EXCEPTION 'A team has at most 15 people' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT count(DISTINCT m ->> 'profile_id') FROM jsonb_array_elements(v_set) m) <> jsonb_array_length(v_set) THEN
    RAISE EXCEPTION 'Each person can be on the team once' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_set) m WHERE (m ->> 'profile_id')::uuid = v.owner_id) THEN
    RAISE EXCEPTION 'The owner is already responsible for the tender; choose other team members'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.tender_team SET removed_at = now(), removed_by = auth.uid()
  WHERE tender_id = p_id AND removed_at IS NULL
    AND profile_id NOT IN (SELECT (m ->> 'profile_id')::uuid FROM jsonb_array_elements(v_set) m);
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  UPDATE public.tender_team tt SET team_role = m ->> 'team_role'
  FROM jsonb_array_elements(v_set) m
  WHERE tt.tender_id = p_id AND tt.removed_at IS NULL AND tt.profile_id = (m ->> 'profile_id')::uuid
    AND tt.team_role <> m ->> 'team_role';
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  INSERT INTO public.tender_team (tender_id, profile_id, team_role, added_by)
  SELECT p_id, (m ->> 'profile_id')::uuid, coalesce(nullif(m ->> 'team_role', ''), 'other'), auth.uid()
  FROM jsonb_array_elements(v_set) m
  WHERE NOT EXISTS (SELECT 1 FROM public.tender_team x
                    WHERE x.tender_id = p_id AND x.removed_at IS NULL AND x.profile_id = (m ->> 'profile_id')::uuid);
  GET DIAGNOSTICS v_added = ROW_COUNT;
  IF v_added + v_removed + v_changed > 0 THEN
    PERFORM public.write_audit_log('tender.team_changed', 'tenders', p_id, NULL, NULL,
      jsonb_build_object('reference', v.reference, 'added', v_added, 'removed', v_removed, 'changed', v_changed));
  END IF;
EXCEPTION WHEN invalid_text_representation THEN
  RAISE EXCEPTION 'Invalid team member' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

-- Admin: reassign any open tender. Staff: hand over a tender they own.
CREATE OR REPLACE FUNCTION public.assign_tender_owner(p_id UUID, p_owner UUID, p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.tender_lock(p_id);
  IF NOT public.is_admin() AND v.owner_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only an administrator can take or reassign a tender someone else owns'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.tender_assert_open(v);
  IF p_owner IS NULL THEN
    RAISE EXCEPTION 'Choose who will own it' USING ERRCODE = 'check_violation';
  END IF;
  IF p_owner = v.owner_id THEN RETURN; END IF;
  PERFORM public.org_assert_owner(p_owner);
  -- The owner is implicit, so a team member who becomes owner leaves the team list.
  UPDATE public.tender_team SET removed_at = now(), removed_by = auth.uid()
  WHERE tender_id = p_id AND profile_id = p_owner AND removed_at IS NULL;
  PERFORM public.tender_set_note(p_note);
  UPDATE public.tenders SET owner_id = p_owner, updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.tender_set_note(NULL);
  PERFORM public.write_audit_log('tender.owner_changed', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'from_owner', v.owner_id, 'to_owner', p_owner,
      'handover', v.owner_id = auth.uid()));
END;
$$;

-- 4. Assessment, recommendation and decision ----------------------------------------------------------

-- p: { criterion: { rating, note } }. Before the recommendation is sent for decision.
-- Returns the band.
CREATE OR REPLACE FUNCTION public.rate_tender_criteria(p_id UUID, p JSONB)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  k TEXT;
  r JSONB;
  v_rating TEXT;
  n INT := 0;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.tender_lock(p_id);
  PERFORM public.tender_assert_editor(v);
  IF v.status NOT IN ('identified', 'screening', 'assessing') THEN
    RAISE EXCEPTION 'The assessment can only change before it goes for a decision' USING ERRCODE = 'check_violation';
  END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid assessment' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR k, r IN SELECT key, value FROM jsonb_each(p) LOOP
    v_rating := CASE WHEN jsonb_typeof(r) = 'object' THEN public.org_text(r, 'rating') ELSE NULL END;
    IF v_rating IS NULL THEN
      RAISE EXCEPTION 'Choose a rating for %', k USING ERRCODE = 'invalid_parameter_value';
    END IF;
    INSERT INTO public.tender_assessment_items AS i (tender_id, criterion, rating, note, rated_by, rated_at)
    VALUES (p_id, k, v_rating, public.org_text(r, 'note'), auth.uid(), now())
    ON CONFLICT (tender_id, criterion) DO UPDATE SET rating = EXCLUDED.rating, note = EXCLUDED.note,
      rated_by = EXCLUDED.rated_by, rated_at = EXCLUDED.rated_at
    WHERE i.rating IS DISTINCT FROM EXCLUDED.rating OR i.note IS DISTINCT FROM EXCLUDED.note;
    n := n + 1;
  END LOOP;
  PERFORM public.write_audit_log('tender.assessed', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'criteria', n, 'band', public.tender_band_of(p_id)));
  RETURN public.tender_band_of(p_id);
END;
$$;

-- bid | no_bid | need_info, with a note (5+). A "bid" recommendation on a blocked
-- assessment needs an override note of 20+ characters (§10.2).
CREATE OR REPLACE FUNCTION public.recommend_tender(p_id UUID, p_recommendation TEXT, p_note TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_band TEXT;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.tender_lock(p_id);
  PERFORM public.tender_assert_editor(v);
  IF v.status <> 'assessing' THEN
    RAISE EXCEPTION 'Recommend once the tender is being assessed' USING ERRCODE = 'check_violation';
  END IF;
  IF p_recommendation IS NULL OR p_recommendation NOT IN ('bid', 'no_bid', 'need_info') THEN
    RAISE EXCEPTION 'Choose bid, no bid or more information needed' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(btrim(coalesce(p_note, ''))) < 5 THEN
    RAISE EXCEPTION 'Explain the recommendation (at least 5 characters)' USING ERRCODE = 'check_violation';
  END IF;
  v_band := public.tender_band_of(p_id);
  IF p_recommendation = 'bid' AND v_band = 'blocked' AND char_length(btrim(p_note)) < 20 THEN
    RAISE EXCEPTION 'A knockout criterion failed: explain why bidding is still recommended (at least 20 characters)'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.tenders SET recommendation = p_recommendation, recommendation_note = btrim(p_note),
    recommended_by = auth.uid(), recommended_at = now(), updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('tender.recommended', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'recommendation', p_recommendation, 'band', v_band));
END;
$$;

-- Administrator only (T8): bid moves to preparing, no bid closes with a reason.
-- An administrator may decide their own tender; it is recorded as self-decided (Q3).
CREATE OR REPLACE FUNCTION public.decide_tender(p_id UUID, p_decision TEXT, p_reason TEXT, p_note TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_self BOOLEAN;
BEGIN
  PERFORM public.org_assert_admin();
  v := public.tender_lock(p_id);
  IF v.status <> 'decision_pending' THEN
    RAISE EXCEPTION 'This tender is not awaiting a bid decision' USING ERRCODE = 'check_violation';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('bid', 'no_bid') THEN
    RAISE EXCEPTION 'Decide bid or no bid' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(btrim(coalesce(p_note, ''))) < 5 THEN
    RAISE EXCEPTION 'Record why (at least 5 characters)' USING ERRCODE = 'check_violation';
  END IF;
  IF p_decision = 'no_bid' AND (p_reason IS NULL OR p_reason <> ALL (public.tender_no_bid_reasons())) THEN
    RAISE EXCEPTION 'Choose the main reason for not bidding' USING ERRCODE = 'check_violation';
  END IF;
  v_self := v.owner_id = auth.uid();
  PERFORM public.tender_set_note(p_note);
  UPDATE public.tenders SET
    status = CASE p_decision WHEN 'bid' THEN 'preparing' ELSE 'no_bid' END,
    status_reason = CASE WHEN p_decision = 'no_bid' THEN p_reason END,
    status_note = btrim(p_note),
    decision = p_decision, decision_note = btrim(p_note), decided_by = auth.uid(), decided_at = now(),
    decided_by_owner = v_self, updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.tender_set_note(NULL);
  PERFORM public.write_audit_log('tender.decided', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'decision', p_decision, 'reason', p_reason, 'self_decided', v_self,
      'recommendation', v.recommendation));
END;
$$;

-- 5. Moves -------------------------------------------------------------------------------------------

-- The permitted single-step moves (§9.2) other than those with their own function:
-- the decision (decide_tender), approval (approve_tender_submission), submission
-- (record_tender_submission) and outcome (record_tender_outcome).
-- p: { note, reason }.
CREATE OR REPLACE FUNCTION public.set_tender_status(p_id UUID, p_status TEXT, p JSONB DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_note TEXT := public.org_text(coalesce(p, '{}'::jsonb), 'note');
  v_reason TEXT := public.org_text(coalesce(p, '{}'::jsonb), 'reason');
  v_missing INT;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.tender_lock(p_id);
  PERFORM public.tender_assert_editor(v);
  IF p_status IS NULL OR p_status = v.status THEN
    RAISE EXCEPTION 'Choose a different status' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF public.tender_is_terminal(v.status) THEN
    RAISE EXCEPTION 'This tender is closed; an administrator can reopen it' USING ERRCODE = 'check_violation';
  END IF;
  IF v.status = 'decision_pending' AND p_status IN ('preparing', 'no_bid') THEN
    RAISE EXCEPTION 'An administrator records the bid decision' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_status = 'approved' THEN
    RAISE EXCEPTION 'An administrator approves the submission' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_status = 'submitted' THEN
    RAISE EXCEPTION 'Record the submission with its details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_status IN ('awarded', 'not_awarded') THEN
    RAISE EXCEPTION 'Record the outcome with its details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT public.tender_move_allowed(v.status, p_status) THEN
    RAISE EXCEPTION 'A tender cannot move from % to % in one step', v.status, p_status USING ERRCODE = 'check_violation';
  END IF;
  -- Administrator-only moves.
  IF (v.status = 'approved' AND p_status IN ('preparing', 'withdrawn'))
     OR (v.status IN ('submitted', 'evaluation') AND p_status = 'withdrawn') THEN
    PERFORM public.org_assert_admin();
  END IF;

  -- Entry requirements that depend on other records, and notes.
  IF p_status = 'screening' AND v.owner_id IS NULL THEN
    RAISE EXCEPTION 'Assign an owner first' USING ERRCODE = 'check_violation';
  END IF;
  IF p_status = 'assessing' AND v.submission_deadline_at IS NULL AND v.tender_type <> 'supplier_registration' THEN
    RAISE EXCEPTION 'Enter the submission deadline first' USING ERRCODE = 'check_violation';
  END IF;
  IF p_status = 'decision_pending' THEN
    SELECT 10 - count(*) INTO v_missing FROM public.tender_assessment_items WHERE tender_id = p_id;
    IF v_missing > 0 THEN
      RAISE EXCEPTION 'Rate every criterion first (% not rated)', v_missing USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.tender_assessment_items WHERE tender_id = p_id AND rating = 'unknown'
               AND char_length(btrim(coalesce(note, ''))) < 5) THEN
      RAISE EXCEPTION 'Add a note to every criterion rated unknown' USING ERRCODE = 'check_violation';
    END IF;
    IF v.recommendation IS NULL THEN
      RAISE EXCEPTION 'Record a recommendation first' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF p_status = 'internal_review' THEN
    PERFORM public.tender_assert_ready_for_review(v);
  END IF;
  IF (v.status = 'decision_pending' AND p_status = 'assessing') OR (p_status = 'preparing')
     OR p_status IN ('dismissed', 'withdrawn', 'cancelled_by_issuer', 'lapsed') THEN
    IF char_length(btrim(coalesce(v_note, ''))) < 5 THEN
      RAISE EXCEPTION 'Add a note explaining this (at least 5 characters)' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF p_status = 'dismissed' AND (v_reason IS NULL OR v_reason <> ALL (public.tender_no_bid_reasons())) THEN
    RAISE EXCEPTION 'Choose the main reason for dismissing it' USING ERRCODE = 'check_violation';
  END IF;
  IF p_status = 'withdrawn' AND (v_reason IS NULL OR v_reason NOT IN ('capacity', 'commercial', 'requirements_changed', 'other')) THEN
    RAISE EXCEPTION 'Choose the main reason for withdrawing' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM public.tender_set_note(v_note);
  UPDATE public.tenders SET
    status = p_status,
    status_reason = CASE WHEN p_status IN ('dismissed', 'withdrawn') THEN v_reason END,
    status_note = coalesce(btrim(v_note), status_note),
    -- Back to assessing for more information: a new recommendation is needed.
    recommendation = CASE WHEN p_status = 'assessing' THEN NULL ELSE recommendation END,
    recommendation_note = CASE WHEN p_status = 'assessing' THEN NULL ELSE recommendation_note END,
    recommended_by = CASE WHEN p_status = 'assessing' THEN NULL ELSE recommended_by END,
    recommended_at = CASE WHEN p_status = 'assessing' THEN NULL ELSE recommended_at END,
    -- Back to preparing from approved: the approval no longer applies.
    submission_approved_by = CASE WHEN p_status = 'preparing' THEN NULL ELSE submission_approved_by END,
    submission_approved_at = CASE WHEN p_status = 'preparing' THEN NULL ELSE submission_approved_at END,
    approved_by_owner = CASE WHEN p_status = 'preparing' THEN NULL ELSE approved_by_owner END,
    approval_note = CASE WHEN p_status = 'preparing' THEN NULL ELSE approval_note END,
    updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.tender_set_note(NULL);
  PERFORM public.write_audit_log('tender.status_changed', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'from', v.status, 'to', p_status, 'reason', v_reason));
END;
$$;

-- Administrator only. Self-approval allowed, recorded and shown (T16, Q3).
CREATE OR REPLACE FUNCTION public.approve_tender_submission(p_id UUID, p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_self BOOLEAN;
BEGIN
  PERFORM public.org_assert_admin();
  v := public.tender_lock(p_id);
  IF v.status <> 'internal_review' THEN
    RAISE EXCEPTION 'Only a tender in internal review can be approved' USING ERRCODE = 'check_violation';
  END IF;
  IF v.bid_value IS NULL AND v.tender_type NOT IN ('supplier_registration', 'eoi') THEN
    RAISE EXCEPTION 'Enter the bid value and currency first' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.tender_assert_ready_for_review(v);
  v_self := v.owner_id = auth.uid();
  PERFORM public.tender_set_note(p_note);
  UPDATE public.tenders SET status = 'approved', submission_approved_by = auth.uid(), submission_approved_at = now(),
    approved_by_owner = v_self, approval_note = nullif(btrim(p_note), ''), updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.tender_set_note(NULL);
  PERFORM public.write_audit_log('tender.approved', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'self_approved', v_self, 'bid_value', v.bid_value,
      'bid_currency', v.bid_currency));
END;
$$;

-- p: { submitted_at, submission_method, submission_address, submission_confirmation, note }.
-- Needs confirmation text or a submission receipt document; a late submission needs a note (10+).
CREATE OR REPLACE FUNCTION public.record_tender_submission(p_id UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_at TIMESTAMPTZ := coalesce(public.tender_moment(p, 'submitted_at'), now());
  v_method TEXT;
  v_confirmation TEXT := public.org_text(p, 'submission_confirmation');
  v_note TEXT := public.org_text(p, 'note');
BEGIN
  PERFORM public.org_assert_staff();
  v := public.tender_lock(p_id);
  PERFORM public.tender_assert_editor(v);
  IF v.status <> 'approved' THEN
    RAISE EXCEPTION 'Only an approved tender can be recorded as submitted' USING ERRCODE = 'check_violation';
  END IF;
  IF v_at > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'The submission time cannot be in the future' USING ERRCODE = 'check_violation';
  END IF;
  v_method := coalesce(public.org_text(p, 'submission_method'), v.submission_method);
  IF v_method IS NULL THEN
    RAISE EXCEPTION 'Choose how it was submitted' USING ERRCODE = 'check_violation';
  END IF;
  IF v_confirmation IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.tender_documents
    WHERE tender_id = p_id AND category = 'submission_receipt' AND archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Enter the confirmation (receipt number or email subject) or add the receipt document'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v.submission_deadline_at IS NOT NULL AND v_at > v.submission_deadline_at
     AND char_length(btrim(coalesce(v_note, ''))) < 10 THEN
    RAISE EXCEPTION 'This was after the deadline: explain the late submission (at least 10 characters)'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.tender_set_note(v_note);
  UPDATE public.tenders SET status = 'submitted', submitted_at = v_at, submitted_by = auth.uid(),
    submission_method = v_method,
    submission_address = coalesce(public.org_text(p, 'submission_address'), submission_address),
    submission_confirmation = v_confirmation, submission_note = v_note, updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.tender_set_note(NULL);
  PERFORM public.write_audit_log('tender.submitted', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'submitted_at', v_at, 'method', v_method,
      'late', v.submission_deadline_at IS NOT NULL AND v_at > v.submission_deadline_at,
      'submitted_copies', (SELECT count(*) FROM public.tender_documents
                           WHERE tender_id = p_id AND is_submitted_copy AND archived_at IS NULL)));
END;
$$;

-- p: { outcome: awarded|not_awarded, outcome_on, awarded_value, awarded_currency,
--      registration_valid_until, win_factors[], reason, note }.
-- Recording a win creates nothing else (no project, invoice, agreement, client or
-- organisation relationship); the page then prompts an administrator (T21).
CREATE OR REPLACE FUNCTION public.record_tender_outcome(p_id UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_outcome TEXT := public.org_text(p, 'outcome');
  v_on DATE := public.tender_date(p, 'outcome_on');
  v_reason TEXT := public.org_text(p, 'reason');
  v_note TEXT := public.org_text(p, 'note');
  v_factors TEXT[];
  v_valid DATE := public.tender_date(p, 'registration_valid_until');
BEGIN
  PERFORM public.org_assert_staff();
  v := public.tender_lock(p_id);
  PERFORM public.tender_assert_editor(v);
  IF v.status NOT IN ('submitted', 'evaluation') THEN
    RAISE EXCEPTION 'Record the outcome once the tender is submitted' USING ERRCODE = 'check_violation';
  END IF;
  IF v_outcome IS NULL OR v_outcome NOT IN ('awarded', 'not_awarded') THEN
    RAISE EXCEPTION 'Choose awarded or not awarded' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_on IS NULL THEN
    RAISE EXCEPTION 'Enter the date of the outcome' USING ERRCODE = 'check_violation';
  END IF;
  IF v_on > public.kampala_date(now()) THEN
    RAISE EXCEPTION 'The outcome date cannot be in the future' USING ERRCODE = 'check_violation';
  END IF;
  IF v_on < public.kampala_date(v.submitted_at) THEN
    RAISE EXCEPTION 'The outcome cannot be before the submission' USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_typeof(p -> 'win_factors') = 'array' THEN
    v_factors := array(SELECT DISTINCT x FROM jsonb_array_elements_text(p -> 'win_factors') x WHERE x <> '');
  END IF;
  IF v_outcome = 'awarded' THEN
    IF cardinality(coalesce(v_factors, '{}')) = 0 THEN
      RAISE EXCEPTION 'Choose at least one reason we won' USING ERRCODE = 'check_violation';
    END IF;
    IF v.bid_value IS NOT NULL AND public.tender_number(p, 'awarded_value') IS NULL THEN
      RAISE EXCEPTION 'Enter the awarded value and currency' USING ERRCODE = 'check_violation';
    END IF;
    IF v.tender_type = 'supplier_registration' AND v_valid IS NULL THEN
      RAISE EXCEPTION 'Enter until when the registration is valid' USING ERRCODE = 'check_violation';
    END IF;
    IF v_valid IS NOT NULL AND v_valid <= v_on THEN
      RAISE EXCEPTION 'The registration must be valid after the outcome date' USING ERRCODE = 'check_violation';
    END IF;
    IF 'other' = ANY (v_factors) AND char_length(btrim(coalesce(v_note, ''))) < 5 THEN
      RAISE EXCEPTION 'Describe the other reason (at least 5 characters)' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF v_reason IS NULL OR v_reason NOT IN ('price', 'technical_score', 'experience', 'non_compliance', 'late',
      'incumbent', 'cancelled_award', 'no_feedback', 'other') THEN
      RAISE EXCEPTION 'Choose the main reason it was not awarded' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  PERFORM public.tender_set_note(v_note);
  UPDATE public.tenders SET status = v_outcome, outcome_on = v_on, outcome_note = v_note,
    status_reason = CASE WHEN v_outcome = 'not_awarded' THEN v_reason END,
    awarded_value = CASE WHEN v_outcome = 'awarded' THEN public.tender_number(p, 'awarded_value') END,
    awarded_currency = CASE WHEN v_outcome = 'awarded' THEN public.org_text(p, 'awarded_currency') END,
    win_factors = CASE WHEN v_outcome = 'awarded' THEN v_factors END,
    registration_valid_until = CASE WHEN v_outcome = 'awarded' THEN v_valid END,
    updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.tender_set_note(NULL);
  PERFORM public.write_audit_log('tender.outcome_recorded', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'outcome', v_outcome, 'reason', v_reason, 'win_factors', v_factors,
      'awarded_value', public.tender_number(p, 'awarded_value'), 'awarded_currency', public.org_text(p, 'awarded_currency')));
END;
$$;

-- Administrator only: back to the last open status before it closed, with a
-- reason (10+). What it was (reasons, decision, outcome) stays in the history.
CREATE OR REPLACE FUNCTION public.reopen_tender(p_id UUID, p_status TEXT, p_reason TEXT)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_to TEXT;
BEGIN
  PERFORM public.org_assert_admin();
  v := public.tender_lock(p_id);
  IF NOT public.tender_is_terminal(v.status) THEN
    RAISE EXCEPTION 'This tender is not closed' USING ERRCODE = 'check_violation';
  END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Give a reason for reopening (at least 10 characters)' USING ERRCODE = 'check_violation';
  END IF;
  SELECT h.from_status INTO v_to FROM public.tender_history h
  WHERE h.tender_id = p_id AND h.to_status = v.status AND h.from_status IS NOT NULL
    AND NOT public.tender_is_terminal(h.from_status)
  ORDER BY h.created_at DESC, h.id DESC LIMIT 1;
  IF v_to IS NULL THEN
    RAISE EXCEPTION 'The status before it closed could not be found' USING ERRCODE = 'check_violation';
  END IF;
  IF p_status IS NOT NULL AND p_status <> v_to THEN
    RAISE EXCEPTION 'A tender reopens to the status it had before it closed (%)', v_to USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.tender_set_note(p_reason);
  PERFORM set_config('app.tender_reopen', 'on', true);
  UPDATE public.tenders SET status = v_to, status_reason = NULL, status_note = btrim(p_reason),
    outcome_on = NULL, outcome_note = NULL, awarded_value = NULL, awarded_currency = NULL, win_factors = NULL,
    registration_valid_until = NULL,
    decision = CASE WHEN v_to IN ('identified', 'screening', 'assessing', 'decision_pending') THEN NULL ELSE decision END,
    decision_note = CASE WHEN v_to IN ('identified', 'screening', 'assessing', 'decision_pending') THEN NULL
      ELSE decision_note END,
    decided_by = CASE WHEN v_to IN ('identified', 'screening', 'assessing', 'decision_pending') THEN NULL ELSE decided_by END,
    decided_at = CASE WHEN v_to IN ('identified', 'screening', 'assessing', 'decision_pending') THEN NULL ELSE decided_at END,
    decided_by_owner = CASE WHEN v_to IN ('identified', 'screening', 'assessing', 'decision_pending') THEN NULL
      ELSE decided_by_owner END,
    updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM set_config('app.tender_reopen', '', true);
  PERFORM public.tender_set_note(NULL);
  PERFORM public.write_audit_log('tender.reopened', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'from', v.status, 'to', v_to, 'reason', btrim(p_reason)));
  RETURN v_to;
END;
$$;

CREATE OR REPLACE FUNCTION public.archive_tender(p_id UUID, p_reason TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  v := public.tender_lock(p_id);
  IF char_length(btrim(coalesce(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Give a reason for archiving (at least 10 characters)' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.tenders SET archived_at = now(), archived_by = auth.uid(), archive_reason = btrim(p_reason),
    updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('tender.archived', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'reason', btrim(p_reason)));
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_tender(p_id UUID, p_reason TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  SELECT * INTO v FROM public.tenders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tender not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v.archived_at IS NULL THEN
    RAISE EXCEPTION 'This tender is not archived' USING ERRCODE = 'check_violation';
  END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Give a reason for restoring (at least 10 characters)' USING ERRCODE = 'check_violation';
  END IF;
  IF v.issuer_reference IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.tenders t WHERE t.organization_id = v.organization_id AND t.archived_at IS NULL AND t.id <> p_id
      AND lower(btrim(t.issuer_reference)) = lower(btrim(v.issuer_reference))
  ) THEN
    RAISE EXCEPTION 'duplicate_issuer_reference' USING ERRCODE = 'P0001',
      HINT = 'Another active tender from this issuer has the same reference.';
  END IF;
  PERFORM public.tender_set_note(p_reason);
  UPDATE public.tenders SET archived_at = NULL, archived_by = NULL, archive_reason = NULL, updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.tender_set_note(NULL);
  PERFORM public.write_audit_log('tender.restored', 'tenders', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'reason', btrim(p_reason)));
END;
$$;

-- 6. Requirements ------------------------------------------------------------------------------------

-- Create (p_id NULL, p_tender set) or edit (p_id). p: { category, description,
-- mandatory, status, status_note, assignee_id, due_on, position, removed }.
-- Editors, until internal review. Waiving a mandatory item, making it optional
-- or removing it is administrator only.
CREATE OR REPLACE FUNCTION public.save_tender_requirement(p_id UUID, p_tender UUID, p JSONB)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_old public.tender_requirements%ROWTYPE;
  v_new public.tender_requirements%ROWTYPE;
  v_due DATE := public.tender_date(p, 'due_on');
  v_mandatory BOOLEAN;
  v_status TEXT;
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid requirement' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO v_old FROM public.tender_requirements WHERE id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Requirement not found' USING ERRCODE = 'no_data_found';
    END IF;
    IF p_tender IS NOT NULL AND p_tender <> v_old.tender_id THEN
      RAISE EXCEPTION 'Requirement not found on this tender' USING ERRCODE = 'no_data_found';
    END IF;
    p_tender := v_old.tender_id;
  END IF;
  v := public.tender_lock(p_tender);
  PERFORM public.tender_assert_editor(v);
  IF v.status NOT IN ('identified', 'screening', 'assessing', 'decision_pending', 'preparing', 'internal_review') THEN
    RAISE EXCEPTION 'The checklist is fixed once the submission is approved' USING ERRCODE = 'check_violation';
  END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO v_old FROM public.tender_requirements WHERE id = p_id FOR UPDATE;
    IF v_old.removed_at IS NOT NULL THEN
      RAISE EXCEPTION 'This requirement was removed' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  v_mandatory := coalesce(CASE WHEN p ? 'mandatory' THEN public.tender_bool(p, 'mandatory') END,
    v_old.mandatory, true);
  v_status := coalesce(CASE WHEN p ? 'status' THEN public.org_text(p, 'status') END, v_old.status, 'pending');
  IF NOT public.is_admin() THEN
    IF v_status = 'waived' AND v_mandatory AND v_old.status IS DISTINCT FROM 'waived' THEN
      RAISE EXCEPTION 'Only an administrator can waive a mandatory requirement' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_old.mandatory AND NOT v_mandatory THEN
      RAISE EXCEPTION 'Only an administrator can make a mandatory requirement optional'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_id IS NOT NULL AND v_old.mandatory AND coalesce(public.tender_bool(p, 'removed'), false) THEN
      RAISE EXCEPTION 'Only an administrator can remove a mandatory requirement' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF v_due IS NOT NULL AND v.submission_deadline_at IS NOT NULL
     AND v_due > public.kampala_date(v.submission_deadline_at) THEN
    RAISE EXCEPTION 'A requirement must be due by the submission deadline' USING ERRCODE = 'check_violation';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.tender_requirements (tender_id, category, description, mandatory, status, status_note,
      assignee_id, due_on, position, created_by, updated_by)
    VALUES (p_tender, coalesce(public.org_text(p, 'category'), 'other'), public.org_text(p, 'description'), v_mandatory,
      v_status, public.org_text(p, 'status_note'), public.tender_uuid(p, 'assignee_id'), v_due,
      coalesce(public.tender_number(p, 'position')::int,
        (SELECT coalesce(max(position), 0) + 1 FROM public.tender_requirements WHERE tender_id = p_tender)),
      auth.uid(), auth.uid())
    RETURNING * INTO v_new;
  ELSIF coalesce(public.tender_bool(p, 'removed'), false) THEN
    UPDATE public.tender_requirements SET removed_at = now(), removed_by = auth.uid(), updated_by = auth.uid()
    WHERE id = p_id RETURNING * INTO v_new;
  ELSE
    UPDATE public.tender_requirements SET
      category = CASE WHEN p ? 'category' THEN coalesce(public.org_text(p, 'category'), category) ELSE category END,
      description = CASE WHEN p ? 'description' THEN public.org_text(p, 'description') ELSE description END,
      mandatory = v_mandatory,
      status = v_status,
      status_note = CASE WHEN p ? 'status_note' THEN public.org_text(p, 'status_note') ELSE status_note END,
      assignee_id = CASE WHEN p ? 'assignee_id' THEN public.tender_uuid(p, 'assignee_id') ELSE assignee_id END,
      due_on = CASE WHEN p ? 'due_on' THEN v_due ELSE due_on END,
      position = CASE WHEN p ? 'position' THEN coalesce(public.tender_number(p, 'position')::int, position) ELSE position END,
      updated_by = auth.uid()
    WHERE id = p_id RETURNING * INTO v_new;
  END IF;
  PERFORM public.write_audit_log('tender.requirement_saved', 'tender_requirements', v_new.id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'created', p_id IS NULL, 'removed', v_new.removed_at IS NOT NULL,
      'mandatory', v_new.mandatory, 'status', v_new.status));
  RETURN v_new.id;
END;
$$;

-- 7. Documents ---------------------------------------------------------------------------------------

-- Called by the server only after it has checked the uploaded file itself (size,
-- first bytes, no macros) and computed its SHA-256 (plan §11.1).
-- p: { id, category, title, requirement_id, storage_path | external_url,
--      original_name, mime_type, size_bytes, sha256, version_of, is_submitted_copy }.
CREATE OR REPLACE FUNCTION public.register_tender_document(p_tender UUID, p JSONB)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  v_id UUID := coalesce(public.tender_uuid(p, 'id'), gen_random_uuid());
  v_path TEXT := public.org_text(p, 'storage_path');
  v_root UUID;
  v_version INT := 1;
  v_new public.tender_documents%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid document' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v := public.tender_lock(p_tender);
  PERFORM public.tender_assert_editor(v);
  IF v_path IS NOT NULL AND v_path NOT LIKE p_tender::text || '/' || v_id::text || '/%' THEN
    RAISE EXCEPTION 'The file is not stored where this tender''s documents belong' USING ERRCODE = 'check_violation';
  END IF;
  IF public.tender_uuid(p, 'version_of') IS NOT NULL THEN
    SELECT coalesce(d.version_of, d.id) INTO v_root FROM public.tender_documents d
    WHERE d.id = public.tender_uuid(p, 'version_of') AND d.tender_id = p_tender;
    IF v_root IS NULL THEN
      RAISE EXCEPTION 'The earlier version was not found on this tender' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM 1 FROM public.tender_documents WHERE id = v_root FOR UPDATE;
    SELECT max(version_no) + 1 INTO v_version FROM public.tender_documents WHERE id = v_root OR version_of = v_root;
  END IF;
  INSERT INTO public.tender_documents (id, tender_id, category, requirement_id, title, storage_path, external_url,
    original_name, mime_type, size_bytes, sha256, version_of, version_no, is_submitted_copy, uploaded_by)
  VALUES (v_id, p_tender, public.org_text(p, 'category'), public.tender_uuid(p, 'requirement_id'),
    public.org_text(p, 'title'), v_path, public.org_text(p, 'external_url'), public.org_text(p, 'original_name'),
    public.org_text(p, 'mime_type'), public.tender_number(p, 'size_bytes')::bigint, lower(public.org_text(p, 'sha256')),
    v_root, v_version, coalesce(public.tender_bool(p, 'is_submitted_copy'), false), auth.uid())
  RETURNING * INTO v_new;
  PERFORM public.write_audit_log('tender.document_registered', 'tender_documents', v_id, NULL, NULL,
    jsonb_strip_nulls(jsonb_build_object('reference', v.reference, 'category', v_new.category,
      'version_no', v_version, 'version_of', v_root, 'sha256', v_new.sha256, 'size_bytes', v_new.size_bytes,
      'mime_type', v_new.mime_type, 'external', v_new.external_url IS NOT NULL,
      'submitted_copy', v_new.is_submitted_copy)));
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_tender_submitted_copy(p_id UUID, p_value BOOLEAN)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  d public.tender_documents%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  SELECT * INTO d FROM public.tender_documents WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Document not found' USING ERRCODE = 'no_data_found';
  END IF;
  v := public.tender_lock(d.tender_id);
  PERFORM public.tender_assert_editor(v);
  IF d.is_submitted_copy = coalesce(p_value, false) THEN RETURN; END IF;
  UPDATE public.tender_documents SET is_submitted_copy = coalesce(p_value, false) WHERE id = p_id;
  PERFORM public.write_audit_log('tender.document_submitted_copy', 'tender_documents', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'submitted_copy', coalesce(p_value, false)));
END;
$$;

-- Administrator only. The row and the file are kept; a submitted copy of a
-- submitted tender cannot be archived (trigger).
CREATE OR REPLACE FUNCTION public.archive_tender_document(p_id UUID, p_reason TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d public.tender_documents%ROWTYPE;
  v public.tenders%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  SELECT * INTO d FROM public.tender_documents WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Document not found' USING ERRCODE = 'no_data_found';
  END IF;
  v := public.tender_lock(d.tender_id);
  IF char_length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason for archiving (at least 5 characters)' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.tender_documents SET archived_at = now(), archived_by = auth.uid(), archive_reason = btrim(p_reason)
  WHERE id = p_id;
  PERFORM public.write_audit_log('tender.document_archived', 'tender_documents', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'reason', btrim(p_reason)));
END;
$$;

-- Pins the current version of a library document to the tender (§11.4).
CREATE OR REPLACE FUNCTION public.attach_company_document(p_tender UUID, p_company_document UUID,
  p_requirement UUID DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.tenders%ROWTYPE;
  c public.company_documents%ROWTYPE;
  v_id UUID;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.tender_lock(p_tender);
  PERFORM public.tender_assert_editor(v);
  SELECT * INTO c FROM public.company_documents WHERE id = p_company_document;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Library document not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tender_documents WHERE tender_id = p_tender AND company_document_id = c.id
             AND archived_at IS NULL) THEN
    RAISE EXCEPTION 'This library document is already attached' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.tender_documents (tender_id, category, requirement_id, title, company_document_id, uploaded_by)
  VALUES (p_tender, 'supporting', p_requirement, c.title, c.id, auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.write_audit_log('company_document.attached', 'tender_documents', v_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'company_document_id', c.id, 'doc_type', c.doc_type,
      'version_no', c.version_no, 'expires_on', c.expires_on));
  RETURN v_id;
END;
$$;

-- Any admin or staff member: returns where a stored file is and writes the
-- download to the audit log (T19). The server then issues a 60-second signed URL.
-- p_kind: tender | library.
CREATE OR REPLACE FUNCTION public.record_document_download(p_kind TEXT, p_id UUID)
RETURNS TABLE (storage_path TEXT, original_name TEXT, mime_type TEXT)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_path TEXT;
  v_name TEXT;
  v_mime TEXT;
  v_tender UUID;
BEGIN
  PERFORM public.org_assert_staff();
  IF p_kind = 'tender' THEN
    SELECT coalesce(d.storage_path, c.storage_path), coalesce(d.original_name, c.original_name),
           coalesce(d.mime_type, c.mime_type), d.tender_id
    INTO v_path, v_name, v_mime, v_tender
    FROM public.tender_documents d LEFT JOIN public.company_documents c ON c.id = d.company_document_id
    WHERE d.id = p_id;
  ELSIF p_kind = 'library' THEN
    SELECT c.storage_path, c.original_name, c.mime_type INTO v_path, v_name, v_mime
    FROM public.company_documents c WHERE c.id = p_id;
  ELSE
    RAISE EXCEPTION 'Unknown document kind' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_path IS NULL THEN
    RAISE EXCEPTION 'No stored file for this document' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM public.write_audit_log('tender.document_downloaded',
    CASE p_kind WHEN 'tender' THEN 'tender_documents' ELSE 'company_documents' END, p_id, NULL, NULL,
    jsonb_strip_nulls(jsonb_build_object('kind', p_kind, 'tender_id', v_tender, 'name', v_name)));
  RETURN QUERY SELECT v_path, v_name, v_mime;
END;
$$;

-- 8. Company library (administrator) -----------------------------------------------------------------

-- Create (p_id NULL): p: { id, business, doc_type, title, issued_on, expires_on,
--   storage_path, original_name, mime_type, size_bytes, sha256, version_of }.
--   A new version keeps the first version's type and business and supersedes the
--   current one (its file is kept).
-- Edit (p_id): only title, issued_on and expires_on.
CREATE OR REPLACE FUNCTION public.save_company_document(p_id UUID, p JSONB)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID := coalesce(public.tender_uuid(p, 'id'), gen_random_uuid());
  v_root public.company_documents%ROWTYPE;
  v_current UUID;
  v_version INT := 1;
  v_new public.company_documents%ROWTYPE;
  v_old public.company_documents%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid library document' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO v_old FROM public.company_documents WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Library document not found' USING ERRCODE = 'no_data_found';
    END IF;
    UPDATE public.company_documents SET
      title = CASE WHEN p ? 'title' THEN public.org_text(p, 'title') ELSE title END,
      issued_on = CASE WHEN p ? 'issued_on' THEN public.tender_date(p, 'issued_on') ELSE issued_on END,
      expires_on = CASE WHEN p ? 'expires_on' THEN public.tender_date(p, 'expires_on') ELSE expires_on END,
      updated_by = auth.uid()
    WHERE id = p_id RETURNING * INTO v_new;
    PERFORM public.write_audit_log('company_document.saved', 'company_documents', p_id,
      jsonb_build_object('title', v_old.title, 'issued_on', v_old.issued_on, 'expires_on', v_old.expires_on),
      jsonb_build_object('title', v_new.title, 'issued_on', v_new.issued_on, 'expires_on', v_new.expires_on), NULL);
    RETURN p_id;
  END IF;
  IF public.org_text(p, 'storage_path') IS NULL OR public.org_text(p, 'storage_path') NOT LIKE 'library/' || v_id::text || '/%' THEN
    RAISE EXCEPTION 'The file is not stored where library documents belong' USING ERRCODE = 'check_violation';
  END IF;
  IF public.tender_uuid(p, 'version_of') IS NOT NULL THEN
    SELECT r.* INTO v_root FROM public.company_documents d
    JOIN public.company_documents r ON r.id = coalesce(d.version_of, d.id)
    WHERE d.id = public.tender_uuid(p, 'version_of');
    IF v_root.id IS NULL THEN
      RAISE EXCEPTION 'The earlier version was not found' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM 1 FROM public.company_documents WHERE id = v_root.id FOR UPDATE;
    SELECT max(version_no) + 1 INTO v_version FROM public.company_documents WHERE id = v_root.id OR version_of = v_root.id;
    SELECT id INTO v_current FROM public.company_documents
    WHERE (id = v_root.id OR version_of = v_root.id) AND superseded_at IS NULL AND archived_at IS NULL
    ORDER BY version_no DESC LIMIT 1;
  END IF;
  INSERT INTO public.company_documents (id, business, doc_type, title, issued_on, expires_on, storage_path,
    original_name, mime_type, size_bytes, sha256, version_of, version_no, uploaded_by, updated_by)
  VALUES (v_id,
    CASE WHEN v_root.id IS NOT NULL THEN v_root.business ELSE public.org_text(p, 'business') END,
    CASE WHEN v_root.id IS NOT NULL THEN v_root.doc_type ELSE public.org_text(p, 'doc_type') END,
    coalesce(public.org_text(p, 'title'), v_root.title), public.tender_date(p, 'issued_on'),
    public.tender_date(p, 'expires_on'), public.org_text(p, 'storage_path'), public.org_text(p, 'original_name'),
    public.org_text(p, 'mime_type'), public.tender_number(p, 'size_bytes')::bigint, lower(public.org_text(p, 'sha256')),
    v_root.id, v_version, auth.uid(), auth.uid())
  RETURNING * INTO v_new;
  IF v_current IS NOT NULL THEN
    UPDATE public.company_documents SET superseded_at = now(), superseded_by = v_id, updated_by = auth.uid()
    WHERE id = v_current;
  END IF;
  PERFORM public.write_audit_log('company_document.saved', 'company_documents', v_id, NULL, NULL,
    jsonb_strip_nulls(jsonb_build_object('doc_type', v_new.doc_type, 'business', v_new.business,
      'version_no', v_version, 'supersedes', v_current, 'sha256', v_new.sha256, 'expires_on', v_new.expires_on)));
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.archive_company_document(p_id UUID, p_reason TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c public.company_documents%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  SELECT * INTO c FROM public.company_documents WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Library document not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF c.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This library document is already archived' USING ERRCODE = 'check_violation';
  END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason for archiving (at least 5 characters)' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.company_documents SET archived_at = now(), archived_by = auth.uid(), archive_reason = btrim(p_reason),
    updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('company_document.archived', 'company_documents', p_id, NULL, NULL,
    jsonb_build_object('doc_type', c.doc_type, 'reason', btrim(p_reason)));
END;
$$;

-- 9. Reading ------------------------------------------------------------------------------------------

-- For the list and detail pages: band, checklist readiness, documents and the
-- number of attached library documents that expire before the deadline.
CREATE OR REPLACE FUNCTION public.tender_summaries(p_ids UUID[])
RETURNS TABLE (tender_id UUID, band TEXT, mandatory_total INTEGER, mandatory_ready INTEGER,
  requirements_total INTEGER, documents_count INTEGER, submitted_copies INTEGER, lead_business TEXT,
  expiring_attachments INTEGER)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.org_assert_staff();
  RETURN QUERY
  SELECT t.id, public.tender_band_of(t.id),
    (SELECT count(*)::int FROM public.tender_requirements r WHERE r.tender_id = t.id AND r.removed_at IS NULL AND r.mandatory),
    (SELECT count(*)::int FROM public.tender_requirements r WHERE r.tender_id = t.id AND r.removed_at IS NULL AND r.mandatory
       AND r.status IN ('ready', 'not_applicable', 'waived')),
    (SELECT count(*)::int FROM public.tender_requirements r WHERE r.tender_id = t.id AND r.removed_at IS NULL),
    (SELECT count(*)::int FROM public.tender_documents d WHERE d.tender_id = t.id AND d.archived_at IS NULL),
    (SELECT count(*)::int FROM public.tender_documents d WHERE d.tender_id = t.id AND d.archived_at IS NULL
       AND d.is_submitted_copy),
    (SELECT b.business FROM public.tender_businesses b WHERE b.tender_id = t.id AND b.is_lead AND b.removed_at IS NULL),
    (SELECT count(*)::int FROM public.tender_documents d JOIN public.company_documents c ON c.id = d.company_document_id
       WHERE d.tender_id = t.id AND d.archived_at IS NULL AND c.expires_on IS NOT NULL
         AND c.expires_on < coalesce(public.kampala_date(t.submission_deadline_at), public.kampala_date(now())))
  FROM public.tenders t
  WHERE t.id = ANY (coalesce(p_ids, '{}'::uuid[]));
END;
$$;

-- The navigation count (T18): my open tenders whose submission deadline is within
-- 7 days or has passed (before submission), plus, for administrators, tenders
-- awaiting a bid decision or approval.
CREATE OR REPLACE FUNCTION public.tender_attention_count()
RETURNS INTEGER
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n INTEGER;
BEGIN
  PERFORM public.org_assert_staff();
  SELECT count(*)::int INTO n FROM public.tenders t
  WHERE t.archived_at IS NULL AND (
    (t.owner_id = auth.uid()
      AND t.status IN ('identified', 'screening', 'assessing', 'decision_pending', 'preparing', 'internal_review', 'approved')
      AND t.submission_deadline_at IS NOT NULL AND t.submission_deadline_at <= now() + interval '7 days')
    OR (public.is_admin() AND t.status IN ('decision_pending', 'internal_review')));
  RETURN n;
END;
$$;

-- 10. Execute rights ------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.tender_lock(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_set_note(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_date(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_moment(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_number(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_uuid(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_bool(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_is_editor(public.tenders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_assert_editor(public.tenders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_assert_open(public.tenders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_band_of(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_assert_ready_for_review(public.tenders) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_no_bid_reasons() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tender_editable_keys() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.find_tender_duplicates(UUID, TEXT, TEXT, TIMESTAMPTZ, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_tender(UUID, JSONB, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_tender_businesses(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_tender_team(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assign_tender_owner(UUID, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rate_tender_criteria(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.recommend_tender(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.decide_tender(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_tender_status(UUID, TEXT, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.approve_tender_submission(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_tender_submission(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_tender_outcome(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reopen_tender(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_tender(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.restore_tender(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_tender_requirement(UUID, UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.register_tender_document(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mark_tender_submitted_copy(UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_tender_document(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.attach_company_document(UUID, UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_document_download(TEXT, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_company_document(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_company_document(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.tender_summaries(UUID[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.tender_attention_count() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.find_tender_duplicates(UUID, TEXT, TEXT, TIMESTAMPTZ, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_tender(UUID, JSONB, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_tender_businesses(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_tender_team(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assign_tender_owner(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rate_tender_criteria(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.recommend_tender(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.decide_tender(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_tender_status(UUID, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.approve_tender_submission(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_tender_submission(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_tender_outcome(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_tender(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_tender(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.restore_tender(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_tender_requirement(UUID, UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_tender_document(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_tender_submitted_copy(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_tender_document(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.attach_company_document(UUID, UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_document_download(TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_company_document(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_company_document(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.tender_summaries(UUID[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.tender_attention_count() TO authenticated;

COMMIT;
