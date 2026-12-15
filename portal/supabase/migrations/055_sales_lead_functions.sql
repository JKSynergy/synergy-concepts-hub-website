-- ============================================================================
-- Migration 055: Sales lead functions (Client Acquisition, Phase 2)
-- SCH Portal / Synergy Concepts Hub
--
-- Every write to sales_leads and sales_lead_businesses goes through these
-- SECURITY DEFINER functions. Each checks the caller's role itself
-- (org_assert_staff / org_assert_admin from migration 053) and writes the audit
-- log in the same transaction. sales_lead_history is written by trigger (054).
--
--   Admin and staff:
--     start_sales_lead_from_enquiry   idempotent: one sales lead per website enquiry
--     save_sales_lead                 create / edit the descriptive fields
--     find_open_sales_leads           duplicate warning data (read only)
--     link_sales_lead_organization    link an organisation; optionally record
--                                     the enquirer as a contact (explicit only)
--     set_sales_lead_businesses       businesses and services, one primary
--     set_sales_lead_status           the only way to change status
--     set_sales_lead_fit              six ratings, evidence, optional override
--     verify_sales_lead_info          a person confirms external / AI information
--     sales_lead_qualification_gaps   what is still missing to qualify (read only)
--   Admin only:
--     archive_sales_lead              archive / restore (never a delete)
--
-- Nothing here creates a sign-in account, a client account, an opportunity or
-- marks anything won. The original website enquiry (public.leads) is read,
-- never changed.
-- Reversed by down/055_sales_lead_functions.down.sql.
-- ============================================================================

BEGIN;

-- 0. Helpers ----------------------------------------------------------------------------------

-- Lock a lead for change; refuses archived leads unless p_allow_archived.
CREATE OR REPLACE FUNCTION public.sales_lead_lock(p_id UUID, p_allow_archived BOOLEAN DEFAULT false)
RETURNS public.sales_leads
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.sales_leads%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.sales_leads WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sales lead not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v.archived_at IS NOT NULL AND NOT p_allow_archived THEN
    RAISE EXCEPTION 'This lead is archived. An administrator must restore it before it can be changed.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN v;
END;
$$;

-- Replace a lead's businesses. p: [{ business, services, is_primary }]
CREATE OR REPLACE FUNCTION public.sales_lead_replace_businesses(p_id UUID, p JSONB)
RETURNS TEXT[]
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item JSONB;
  v_codes TEXT[] := '{}';
  v_primary INT := 0;
  v_code TEXT;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'array' THEN
    RAISE EXCEPTION 'Invalid business list' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(p) LOOP
    v_code := public.org_text(v_item, 'business');
    IF v_code IS NULL OR NOT EXISTS (SELECT 1 FROM public.business_units WHERE code = v_code) THEN
      RAISE EXCEPTION 'Unknown Synergy business' USING ERRCODE = 'check_violation';
    END IF;
    IF v_code = ANY (v_codes) THEN
      RAISE EXCEPTION 'Each business can be listed once' USING ERRCODE = 'check_violation';
    END IF;
    v_codes := v_codes || v_code;
    IF coalesce((v_item->>'is_primary')::boolean, false) THEN v_primary := v_primary + 1; END IF;
  END LOOP;
  IF cardinality(v_codes) > 0 AND v_primary <> 1 THEN
    RAISE EXCEPTION 'Choose exactly one primary business' USING ERRCODE = 'check_violation';
  END IF;

  DELETE FROM public.sales_lead_businesses WHERE sales_lead_id = p_id;
  INSERT INTO public.sales_lead_businesses (sales_lead_id, business, services, is_primary)
  SELECT p_id, public.org_text(e, 'business'), public.org_text(e, 'services'), coalesce((e->>'is_primary')::boolean, false)
  FROM jsonb_array_elements(p) e;
  RETURN v_codes;
END;
$$;

-- What is still missing before a lead can be qualified (empty array = ready).
CREATE OR REPLACE FUNCTION public.sales_lead_gaps_for(v public.sales_leads)
RETURNS TEXT[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  g TEXT[] := '{}';
  v_total INT;
  v_primary INT;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE is_primary) INTO v_total, v_primary
  FROM public.sales_lead_businesses WHERE sales_lead_id = v.id;
  IF v.organization_id IS NULL THEN g := g || 'organisation'::text; END IF;
  IF v_total = 0 THEN g := g || 'business'::text;
  ELSIF v_primary <> 1 THEN g := g || 'primary_business'::text; END IF;
  IF v.needs IS NULL OR btrim(v.needs) = '' THEN g := g || 'needs'::text; END IF;
  IF v.owner_id IS NULL THEN g := g || 'owner'::text; END IF;
  IF v.next_action IS NULL THEN g := g || 'next_action'::text; END IF;
  IF v.next_action_on IS NULL THEN g := g || 'next_action_date'::text; END IF;
  IF v.fit_need = 'unknown' THEN g := g || 'fit_need'::text; END IF;
  IF v.fit_service = 'unknown' THEN g := g || 'fit_service'::text; END IF;
  IF v.info_origin IN ('external_source', 'ai_suggested') AND v.verified_at IS NULL THEN g := g || 'verification'::text; END IF;
  RETURN g;
END;
$$;

CREATE OR REPLACE FUNCTION public.sales_lead_qualification_gaps(p_id UUID)
RETURNS TEXT[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.sales_leads%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  SELECT * INTO v FROM public.sales_leads WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sales lead not found' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN public.sales_lead_gaps_for(v);
END;
$$;

-- 1. Duplicate warning data -----------------------------------------------------------------
-- Open (not disqualified, not archived) leads for the organisation. With
-- p_businesses, only leads that share a business or have none recorded yet.
CREATE OR REPLACE FUNCTION public.find_open_sales_leads(p_org UUID, p_businesses TEXT[] DEFAULT NULL, p_exclude UUID DEFAULT NULL)
RETURNS TABLE (id UUID, reference TEXT, title TEXT, status TEXT, businesses TEXT[])
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.org_assert_staff();
  RETURN QUERY
  SELECT l.id, l.reference, l.title, l.status,
         coalesce((SELECT array_agg(b.business ORDER BY b.is_primary DESC, b.business)
                   FROM public.sales_lead_businesses b WHERE b.sales_lead_id = l.id), '{}')
  FROM public.sales_leads l
  WHERE p_org IS NOT NULL AND l.organization_id = p_org AND l.archived_at IS NULL AND l.status <> 'disqualified'
    AND (p_exclude IS NULL OR l.id <> p_exclude)
    AND (coalesce(cardinality(p_businesses), 0) = 0
         OR NOT EXISTS (SELECT 1 FROM public.sales_lead_businesses b WHERE b.sales_lead_id = l.id)
         OR EXISTS (SELECT 1 FROM public.sales_lead_businesses b WHERE b.sales_lead_id = l.id AND b.business = ANY (p_businesses)))
  ORDER BY l.created_at DESC;
END;
$$;

-- 2. From a website enquiry (idempotent) ------------------------------------------------------
-- Returns the enquiry's sales lead, creating it on the first call. The enquiry
-- row is locked, so two people pressing Qualify at once get the same lead.
-- Copies no personal details: the title comes from the service of interest.
CREATE OR REPLACE FUNCTION public.start_sales_lead_from_enquiry(p_enquiry UUID)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_enquiry public.leads%ROWTYPE;
  v_id UUID;
  v_title TEXT;
  v_ref TEXT;
BEGIN
  PERFORM public.org_assert_staff();
  SELECT * INTO v_enquiry FROM public.leads WHERE id = p_enquiry FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Enquiry not found' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT id INTO v_id FROM public.sales_leads WHERE enquiry_id = p_enquiry;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  v_title := left('Website enquiry' || coalesce(': ' || nullif(btrim(replace(v_enquiry.service_interest, '_', ' ')), ''), ''), 160);
  IF NOT public.check_no_secrets_in_text(v_title) THEN v_title := 'Website enquiry'; END IF;
  v_ref := public.next_document_number('sales_lead', 'LD');

  INSERT INTO public.sales_leads (reference, title, source, enquiry_id, info_origin, created_by, updated_by)
  VALUES (v_ref, v_title, 'website_enquiry', p_enquiry, 'enquiry_form', auth.uid(), auth.uid())
  ON CONFLICT (enquiry_id) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.sales_leads WHERE enquiry_id = p_enquiry;
    RETURN v_id;
  END IF;

  PERFORM public.write_audit_log('sales_lead.created', 'sales_leads', v_id, NULL, NULL,
    jsonb_build_object('reference', v_ref, 'source', 'website_enquiry', 'enquiry_id', p_enquiry));
  RETURN v_id;
END;
$$;

-- 3. Create / edit ------------------------------------------------------------------------------
-- p: { title, source, source_detail, contact_id, decision_maker_contact_id, owner_id,
--      needs, budget_status, budget_min, budget_max, currency, timeline, decision_date,
--      decision_status, next_action, next_action_on, notes, info_origin }
-- On create only: organization_id and businesses ([{ business, services, is_primary }]).
-- The organisation of an existing lead changes only through link_sales_lead_organization.
-- Status, fit and verification have their own functions.
CREATE OR REPLACE FUNCTION public.save_sales_lead(p_id UUID, p JSONB, p_confirm_duplicate BOOLEAN DEFAULT false)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.sales_leads%ROWTYPE;
  v_new public.sales_leads%ROWTYPE;
  v_org UUID;
  v_origin TEXT := coalesce(public.org_text(p, 'info_origin'), 'staff');
  v_businesses TEXT[];
  v_dups UUID[];
  v_changed TEXT[];
  v_budget_status TEXT := coalesce(public.org_text(p, 'budget_status'), 'unknown');
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid lead details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF public.org_text(p, 'title') IS NULL OR char_length(public.org_text(p, 'title')) < 3 THEN
    RAISE EXCEPTION 'Describe the lead in a few words' USING ERRCODE = 'check_violation';
  END IF;

  IF p_id IS NOT NULL THEN
    v_old := public.sales_lead_lock(p_id);
    v_org := v_old.organization_id;
  ELSE
    IF public.org_text(p, 'source') IS NULL THEN
      RAISE EXCEPTION 'Choose where the lead came from' USING ERRCODE = 'check_violation';
    END IF;
    v_org := nullif(p->>'organization_id', '')::uuid;
    IF v_org IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = v_org AND archived_at IS NULL) THEN
      RAISE EXCEPTION 'Organisation not found or archived' USING ERRCODE = 'no_data_found';
    END IF;
    IF jsonb_typeof(p->'businesses') = 'array' THEN
      SELECT array_agg(e->>'business') INTO v_businesses FROM jsonb_array_elements(p->'businesses') e;
    END IF;
    IF v_org IS NOT NULL THEN
      SELECT array_agg(d.id) INTO v_dups FROM public.find_open_sales_leads(v_org, v_businesses, NULL) d;
      IF v_dups IS NOT NULL AND NOT coalesce(p_confirm_duplicate, false) THEN
        RAISE EXCEPTION 'possible_duplicate' USING ERRCODE = 'P0001',
          HINT = 'This organisation already has an open lead. Open it, or confirm that this is a separate need.';
      END IF;
    END IF;
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.sales_leads (
      reference, title, source, source_detail, organization_id, contact_id, decision_maker_contact_id, owner_id,
      needs, budget_status, budget_min, budget_max, currency, timeline, decision_date, decision_status,
      next_action, next_action_on, notes, info_origin, created_by, updated_by)
    VALUES (
      public.next_document_number('sales_lead', 'LD'), public.org_text(p, 'title'), public.org_text(p, 'source'),
      public.org_text(p, 'source_detail'), v_org, nullif(p->>'contact_id', '')::uuid,
      nullif(p->>'decision_maker_contact_id', '')::uuid, nullif(p->>'owner_id', '')::uuid,
      public.org_text(p, 'needs'), v_budget_status, public.org_text(p, 'budget_min')::numeric,
      public.org_text(p, 'budget_max')::numeric, public.org_text(p, 'currency'),
      coalesce(public.org_text(p, 'timeline'), 'unknown'), public.org_text(p, 'decision_date')::date,
      coalesce(public.org_text(p, 'decision_status'), 'unknown'), public.org_text(p, 'next_action'),
      public.org_text(p, 'next_action_on')::date, public.org_text(p, 'notes'), v_origin, auth.uid(), auth.uid())
    RETURNING * INTO v_new;
    IF jsonb_typeof(p->'businesses') = 'array' THEN
      PERFORM public.sales_lead_replace_businesses(v_new.id, p->'businesses');
    END IF;
    PERFORM public.write_audit_log('sales_lead.created', 'sales_leads', v_new.id, NULL, NULL,
      jsonb_build_object('reference', v_new.reference, 'source', v_new.source, 'organization_id', v_org,
        'businesses', to_jsonb(coalesce(v_businesses, '{}'::text[])))
      || CASE WHEN v_dups IS NOT NULL THEN jsonb_build_object('confirmed_possible_duplicates', to_jsonb(v_dups)) ELSE '{}'::jsonb END);
  ELSE
    UPDATE public.sales_leads SET
      title = public.org_text(p, 'title'),
      source = coalesce(public.org_text(p, 'source'), v_old.source),
      source_detail = public.org_text(p, 'source_detail'),
      contact_id = nullif(p->>'contact_id', '')::uuid,
      decision_maker_contact_id = nullif(p->>'decision_maker_contact_id', '')::uuid,
      owner_id = nullif(p->>'owner_id', '')::uuid,
      needs = public.org_text(p, 'needs'),
      budget_status = v_budget_status,
      budget_min = public.org_text(p, 'budget_min')::numeric,
      budget_max = public.org_text(p, 'budget_max')::numeric,
      currency = public.org_text(p, 'currency'),
      timeline = coalesce(public.org_text(p, 'timeline'), 'unknown'),
      decision_date = public.org_text(p, 'decision_date')::date,
      decision_status = coalesce(public.org_text(p, 'decision_status'), 'unknown'),
      next_action = public.org_text(p, 'next_action'),
      next_action_on = public.org_text(p, 'next_action_on')::date,
      notes = public.org_text(p, 'notes'),
      info_origin = coalesce(public.org_text(p, 'info_origin'), v_old.info_origin),
      -- Changing where the information came from to an unchecked source clears the verification.
      verified_at = CASE WHEN coalesce(public.org_text(p, 'info_origin'), v_old.info_origin) IS DISTINCT FROM v_old.info_origin
                          THEN NULL ELSE v_old.verified_at END,
      verified_by = CASE WHEN coalesce(public.org_text(p, 'info_origin'), v_old.info_origin) IS DISTINCT FROM v_old.info_origin
                          THEN NULL ELSE v_old.verified_by END,
      updated_by = auth.uid()
    WHERE id = p_id
    RETURNING * INTO v_new;
    SELECT array_agg(k ORDER BY k) INTO v_changed
    FROM jsonb_each(to_jsonb(v_new)) n(k, v)
    WHERE k NOT IN ('updated_at', 'updated_by') AND v IS DISTINCT FROM to_jsonb(v_old)->k;
    PERFORM public.write_audit_log('sales_lead.updated', 'sales_leads', v_new.id, NULL, NULL,
      jsonb_build_object('reference', v_new.reference, 'changed_fields', to_jsonb(coalesce(v_changed, '{}'::text[]))));
  END IF;
  RETURN v_new.id;
END;
$$;

-- 4. Organisation and contact ------------------------------------------------------------------
-- Links (or with p_org NULL, unlinks) the organisation. Contacts that do not
-- belong to the new organisation are cleared. With p_add_enquirer the website
-- enquirer is recorded as a contact of that organisation (or an existing contact
-- with the same email is reused) and becomes the lead's contact. Returns the
-- contact id when one was added or reused.
CREATE OR REPLACE FUNCTION public.link_sales_lead_organization(
  p_id UUID, p_org UUID, p_add_enquirer BOOLEAN DEFAULT false, p_confirm_duplicate BOOLEAN DEFAULT false
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.sales_leads%ROWTYPE;
  v_enquiry public.leads%ROWTYPE;
  v_contact UUID;
  v_created BOOLEAN := false;
  v_dups UUID[];
  v_businesses TEXT[];
BEGIN
  PERFORM public.org_assert_staff();
  v_old := public.sales_lead_lock(p_id);
  IF p_org IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_org AND archived_at IS NULL) THEN
    RAISE EXCEPTION 'Organisation not found or archived' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_org IS NULL AND v_old.status = 'qualified' THEN
    RAISE EXCEPTION 'A qualified lead must keep its organisation' USING ERRCODE = 'check_violation';
  END IF;

  IF p_org IS NOT NULL AND p_org IS DISTINCT FROM v_old.organization_id THEN
    SELECT array_agg(business) INTO v_businesses FROM public.sales_lead_businesses WHERE sales_lead_id = p_id;
    SELECT array_agg(d.id) INTO v_dups FROM public.find_open_sales_leads(p_org, v_businesses, p_id) d;
    IF v_dups IS NOT NULL AND NOT coalesce(p_confirm_duplicate, false) THEN
      RAISE EXCEPTION 'possible_duplicate' USING ERRCODE = 'P0001',
        HINT = 'This organisation already has an open lead. Open it, or confirm that this is a separate need.';
    END IF;
  END IF;

  UPDATE public.sales_leads SET
    organization_id = p_org,
    contact_id = CASE WHEN p_org IS NOT DISTINCT FROM v_old.organization_id THEN contact_id END,
    decision_maker_contact_id = CASE WHEN p_org IS NOT DISTINCT FROM v_old.organization_id THEN decision_maker_contact_id END,
    updated_by = auth.uid()
  WHERE id = p_id;

  IF coalesce(p_add_enquirer, false) THEN
    IF p_org IS NULL THEN
      RAISE EXCEPTION 'Link an organisation before adding the enquirer as a contact' USING ERRCODE = 'check_violation';
    END IF;
    IF v_old.enquiry_id IS NULL THEN
      RAISE EXCEPTION 'This lead did not come from a website enquiry' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO v_enquiry FROM public.leads WHERE id = v_old.enquiry_id;
    SELECT c.id INTO v_contact FROM public.organization_contacts c
    WHERE c.organization_id = p_org AND c.archived_at IS NULL AND lower(c.email) = lower(v_enquiry.email)
    LIMIT 1;
    IF v_contact IS NULL THEN
      v_contact := public.save_organization_contact(NULL, p_org, jsonb_build_object(
        'full_name', v_enquiry.name, 'email', v_enquiry.email, 'phone', v_enquiry.phone,
        'source', 'Website enquiry', 'consent_basis', 'provided_by_contact'));
      v_created := true;
    END IF;
    UPDATE public.sales_leads SET contact_id = v_contact WHERE id = p_id;
  END IF;

  PERFORM public.write_audit_log('sales_lead.organization_linked', 'sales_leads', p_id, NULL, NULL,
    jsonb_build_object('reference', v_old.reference, 'from_organization_id', v_old.organization_id,
      'organization_id', p_org, 'contact_id', v_contact, 'contact_created', v_created)
    || CASE WHEN v_dups IS NOT NULL THEN jsonb_build_object('confirmed_possible_duplicates', to_jsonb(v_dups)) ELSE '{}'::jsonb END);
  RETURN v_contact;
END;
$$;

-- 5. Businesses -----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_sales_lead_businesses(p_id UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.sales_leads%ROWTYPE;
  v_codes TEXT[];
BEGIN
  PERFORM public.org_assert_staff();
  v_old := public.sales_lead_lock(p_id);
  IF v_old.status = 'qualified' AND (p IS NULL OR jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) = 0) THEN
    RAISE EXCEPTION 'A qualified lead needs at least one Synergy business' USING ERRCODE = 'check_violation';
  END IF;
  v_codes := public.sales_lead_replace_businesses(p_id, p);
  UPDATE public.sales_leads SET updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.write_audit_log('sales_lead.businesses_set', 'sales_leads', p_id, NULL, NULL,
    jsonb_build_object('reference', v_old.reference, 'businesses', to_jsonb(v_codes),
      'primary', (SELECT e->>'business' FROM jsonb_array_elements(p) e WHERE coalesce((e->>'is_primary')::boolean, false) LIMIT 1)));
END;
$$;

-- 6. Status ---------------------------------------------------------------------------------------
-- new is set only on creation. A disqualified lead can only be reopened to
-- assessing, with a note. On hold and disqualified need a reason from their own
-- list. Qualified needs every item of sales_lead_gaps_for to be satisfied.
CREATE OR REPLACE FUNCTION public.set_sales_lead_status(p_id UUID, p_status TEXT, p_reason TEXT DEFAULT NULL, p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.sales_leads%ROWTYPE;
  v_gaps TEXT[];
  v_note TEXT := nullif(btrim(coalesce(p_note, '')), '');
  v_reason TEXT := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  PERFORM public.org_assert_staff();
  v_old := public.sales_lead_lock(p_id);
  IF p_status IS NULL OR p_status NOT IN ('assessing', 'awaiting_info', 'qualified', 'on_hold', 'disqualified') THEN
    RAISE EXCEPTION 'Choose a valid status' USING ERRCODE = 'check_violation';
  END IF;
  IF p_status = v_old.status THEN
    RAISE EXCEPTION 'The lead already has this status' USING ERRCODE = 'check_violation';
  END IF;
  IF v_old.status = 'disqualified' THEN
    IF p_status <> 'assessing' THEN
      RAISE EXCEPTION 'Reopen a disqualified lead to Under assessment first' USING ERRCODE = 'check_violation';
    END IF;
    IF v_note IS NULL THEN
      RAISE EXCEPTION 'Explain why the lead is being reopened' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF p_status IN ('on_hold', 'disqualified') AND v_reason IS NULL THEN
    RAISE EXCEPTION 'Choose a reason' USING ERRCODE = 'check_violation';
  END IF;
  IF p_status = 'awaiting_info' AND v_old.next_action IS NULL THEN
    RAISE EXCEPTION 'Record the next action (what information is needed) first' USING ERRCODE = 'check_violation';
  END IF;
  IF p_status = 'qualified' THEN
    v_gaps := public.sales_lead_gaps_for(v_old);
    IF cardinality(v_gaps) > 0 THEN
      RAISE EXCEPTION 'not_ready_to_qualify' USING ERRCODE = 'check_violation', DETAIL = array_to_string(v_gaps, ',');
    END IF;
  END IF;

  UPDATE public.sales_leads SET
    status = p_status,
    status_reason = CASE WHEN p_status IN ('on_hold', 'disqualified') THEN v_reason END,
    status_note = v_note,
    qualified_at = CASE WHEN p_status = 'qualified' THEN now() END,
    qualified_by = CASE WHEN p_status = 'qualified' THEN auth.uid() END,
    updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('sales_lead.status_changed', 'sales_leads', p_id, NULL, NULL,
    jsonb_build_object('reference', v_old.reference, 'from', v_old.status, 'to', p_status, 'reason', v_reason));
END;
$$;

-- 7. Fit assessment -------------------------------------------------------------------------------
-- p: { fit_need, fit_service, fit_budget, fit_timing, fit_access, fit_value, fit_notes,
--      fit_override (strong|possible|weak|null), fit_override_reason }
CREATE OR REPLACE FUNCTION public.set_sales_lead_fit(p_id UUID, p JSONB)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.sales_leads%ROWTYPE;
  v_new public.sales_leads%ROWTYPE;
  v_override TEXT := public.org_text(p, 'fit_override');
  v_reason TEXT := public.org_text(p, 'fit_override_reason');
BEGIN
  PERFORM public.org_assert_staff();
  v_old := public.sales_lead_lock(p_id);
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid fit assessment' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_override IS NOT NULL AND (v_reason IS NULL OR char_length(v_reason) < 5) THEN
    RAISE EXCEPTION 'Explain why the fit band is being overridden' USING ERRCODE = 'check_violation';
  END IF;
  IF v_old.status = 'qualified'
     AND (coalesce(public.org_text(p, 'fit_need'), 'unknown') = 'unknown' OR coalesce(public.org_text(p, 'fit_service'), 'unknown') = 'unknown') THEN
    RAISE EXCEPTION 'A qualified lead must keep need and service fit assessed' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.sales_leads SET
    fit_need = coalesce(public.org_text(p, 'fit_need'), 'unknown'),
    fit_service = coalesce(public.org_text(p, 'fit_service'), 'unknown'),
    fit_budget = coalesce(public.org_text(p, 'fit_budget'), 'unknown'),
    fit_timing = coalesce(public.org_text(p, 'fit_timing'), 'unknown'),
    fit_access = coalesce(public.org_text(p, 'fit_access'), 'unknown'),
    fit_value = coalesce(public.org_text(p, 'fit_value'), 'unknown'),
    fit_notes = public.org_text(p, 'fit_notes'),
    fit_override = v_override,
    fit_override_reason = CASE WHEN v_override IS NOT NULL THEN v_reason END,
    updated_by = auth.uid()
  WHERE id = p_id
  RETURNING * INTO v_new;
  PERFORM public.write_audit_log('sales_lead.fit_updated', 'sales_leads', p_id, NULL, NULL,
    jsonb_build_object('reference', v_old.reference, 'from_band', v_old.fit_band, 'band', v_new.fit_band,
      'from_override', v_old.fit_override, 'override', v_new.fit_override));
  RETURN v_new.fit_band_effective;
END;
$$;

-- 8. Verification ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_sales_lead_info(p_id UUID)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.sales_leads%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  v_old := public.sales_lead_lock(p_id);
  IF v_old.verified_at IS NOT NULL THEN RETURN; END IF;
  UPDATE public.sales_leads SET verified_at = now(), verified_by = auth.uid(), updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.write_audit_log('sales_lead.verified', 'sales_leads', p_id, NULL, NULL,
    jsonb_build_object('reference', v_old.reference, 'info_origin', v_old.info_origin));
END;
$$;

-- 9. Archive / restore (admin) ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.archive_sales_lead(p_id UUID, p_archive BOOLEAN)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.sales_leads%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  v_old := public.sales_lead_lock(p_id, true);
  IF p_archive THEN
    IF v_old.archived_at IS NOT NULL THEN RETURN; END IF;
    UPDATE public.sales_leads SET archived_at = now(), archived_by = auth.uid(), updated_by = auth.uid() WHERE id = p_id;
  ELSE
    IF v_old.archived_at IS NULL THEN RETURN; END IF;
    UPDATE public.sales_leads SET archived_at = NULL, archived_by = NULL, updated_by = auth.uid() WHERE id = p_id;
  END IF;
  PERFORM public.write_audit_log(CASE WHEN p_archive THEN 'sales_lead.archived' ELSE 'sales_lead.restored' END,
    'sales_leads', p_id, NULL, NULL, jsonb_build_object('reference', v_old.reference));
END;
$$;

-- 10. Execute rights -------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.sales_lead_lock(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_lead_replace_businesses(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sales_lead_gaps_for(public.sales_leads) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_sales_lead_links() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_sales_lead_businesses() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_sales_lead_history() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.sales_lead_qualification_gaps(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.find_open_sales_leads(UUID, TEXT[], UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.start_sales_lead_from_enquiry(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_sales_lead(UUID, JSONB, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.link_sales_lead_organization(UUID, UUID, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_sales_lead_businesses(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_sales_lead_status(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_sales_lead_fit(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.verify_sales_lead_info(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_sales_lead(UUID, BOOLEAN) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.sales_lead_qualification_gaps(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.find_open_sales_leads(UUID, TEXT[], UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_sales_lead_from_enquiry(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_sales_lead(UUID, JSONB, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.link_sales_lead_organization(UUID, UUID, BOOLEAN, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_sales_lead_businesses(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_sales_lead_status(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_sales_lead_fit(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.verify_sales_lead_info(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_sales_lead(UUID, BOOLEAN) TO authenticated;

COMMIT;
