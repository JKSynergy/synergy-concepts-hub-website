-- ============================================================================
-- Migration 058: Opportunity functions (Client Acquisition, Phase 3)
-- SCH Portal / Synergy Concepts Hub
--
-- Every write to the opportunity tables goes through these SECURITY DEFINER
-- functions. Each checks the caller's role itself (org_assert_staff /
-- org_assert_admin from migration 053) and writes the audit log in the same
-- transaction. opportunity_history is written by trigger (057).
--
--   Admin and staff:
--     preview_opportunities_from_lead   what conversion would create (read only)
--     create_opportunities_from_lead    one opportunity per chosen business; all or nothing
--     save_opportunity                  title, description, contact, expected close,
--                                       next action, notes
--     set_opportunity_value             unknown / estimated / confirmed, UGX or USD
--     set_opportunity_stage             the only way to change stage (incl. won/lost/closed)
--     opportunity_stage_gaps            what is missing for a stage (read only)
--     assign_opportunity_owner          staff: only while unassigned; admin: any time
--     set_opportunity_collaborators     replace the collaborator list
--   Admin only:
--     reopen_opportunity                won / lost / closed back to an open stage
--     set_opportunity_transition        switch an adjustable move on or off
--
-- Nothing here creates a sign-in account, client, project, agreement, booking,
-- quotation, invoice or payment, and nothing changes the lead it came from.
-- Reversed by down/058_opportunity_functions.down.sql.
-- ============================================================================

BEGIN;

-- 0. Helpers ------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.opportunity_lock(p_id UUID)
RETURNS public.opportunities
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.opportunities%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.opportunities WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Opportunity not found' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN v;
END;
$$;

-- Sets the note the history trigger records with a value or owner change.
CREATE OR REPLACE FUNCTION public.opportunity_set_note(p_note TEXT)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$ SELECT set_config('app.opportunity_note', coalesce(left(btrim(p_note), 2000), ''), true) $$;

CREATE OR REPLACE FUNCTION public.opportunity_amount(p JSONB, k TEXT)
RETURNS NUMERIC
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v TEXT := public.org_text(p, k);
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  RETURN round(replace(v, ',', '')::numeric, 2);
EXCEPTION WHEN others THEN
  RAISE EXCEPTION 'Enter amounts as numbers' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

CREATE OR REPLACE FUNCTION public.opportunity_date(p JSONB, k TEXT)
RETURNS DATE
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v TEXT := public.org_text(p, k);
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  RETURN v::date;
EXCEPTION WHEN others THEN
  RAISE EXCEPTION 'Enter dates as YYYY-MM-DD' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

-- What a row is missing to be in a stage. Codes:
--   owner, next_action, description, value, expected_close, confirmed_value,
--   outcome_reason, outcome_note, close_date
-- Mirrors the CHECK constraints in 057 (a test keeps them in step).
CREATE OR REPLACE FUNCTION public.opportunity_gaps_for(v public.opportunities, p_stage TEXT)
RETURNS TEXT[]
LANGUAGE plpgsql STABLE
SET search_path = public
AS $$
DECLARE
  g TEXT[] := '{}';
  v_pos INT;
BEGIN
  SELECT position INTO v_pos FROM public.opportunity_stages WHERE code = p_stage;
  IF v_pos BETWEEN 2 AND 9 THEN
    IF v.owner_id IS NULL THEN g := array_append(g, 'owner'); END IF;
    IF v.next_action IS NULL OR v.next_action_on IS NULL THEN g := array_append(g, 'next_action'); END IF;
  END IF;
  IF v_pos BETWEEN 3 AND 9 AND char_length(btrim(coalesce(v.description, ''))) < 20 THEN
    g := array_append(g, 'description');
  END IF;
  IF v_pos BETWEEN 6 AND 9 THEN
    IF v.value_status = 'unknown' THEN g := array_append(g, 'value'); END IF;
    IF v.expected_close_on IS NULL THEN g := array_append(g, 'expected_close'); END IF;
  END IF;
  IF p_stage = 'won' AND (v.value_status <> 'confirmed' OR v.confirmed_value IS NULL OR v.currency IS NULL) THEN
    g := array_append(g, 'confirmed_value');
  END IF;
  IF v_pos >= 10 THEN
    IF v.outcome_reason IS NULL THEN g := array_append(g, 'outcome_reason'); END IF;
    IF v.outcome_reason = 'other' AND char_length(btrim(coalesce(v.outcome_note, ''))) < 5 THEN
      g := array_append(g, 'outcome_note');
    END IF;
    IF v.actual_close_on IS NULL THEN g := array_append(g, 'close_date'); END IF;
  END IF;
  RETURN g;
END;
$$;

CREATE OR REPLACE FUNCTION public.opportunity_reason_valid(p_outcome TEXT, p_reason TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(CASE p_outcome
    WHEN 'won' THEN p_reason IN ('price', 'quality', 'relationship', 'referral', 'availability', 'scope_fit', 'other')
    WHEN 'lost' THEN p_reason IN ('competitor', 'price', 'no_budget', 'timing', 'scope_changed', 'in_house', 'unresponsive', 'other')
    WHEN 'closed' THEN p_reason IN ('withdrawn', 'cancelled', 'no_response', 'created_in_error', 'duplicate', 'other')
    ELSE false END, false)
$$;

-- 1. Conversion -----------------------------------------------------------------------------------

-- The proposed opportunities for a lead, one per business, primary first.
-- Returns { lead_id, reference, eligible, problems[], rows[] }. Prefills:
--   title        "<lead title>: <business short name>"
--   description  the business's services on the lead, then the lead's needs
--   contact, owner, expected close (lead decision date), next action and date
--   value        only when the lead has exactly one business and a single,
--                unambiguous budget figure (min = max, or only one given), as an
--                estimate in the lead's currency. Otherwise unknown: a lead budget
--                is never divided between businesses.
CREATE OR REPLACE FUNCTION public.preview_opportunities_from_lead(p_lead UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.sales_leads%ROWTYPE;
  v_problems TEXT[] := '{}';
  v_count INT;
  v_amount NUMERIC;
  v_rows JSONB;
BEGIN
  PERFORM public.org_assert_staff();
  SELECT * INTO v FROM public.sales_leads WHERE id = p_lead;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sales lead not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v.status <> 'qualified' THEN v_problems := array_append(v_problems, 'not_qualified'); END IF;
  IF v.archived_at IS NOT NULL THEN v_problems := array_append(v_problems, 'archived'); END IF;
  IF v.organization_id IS NULL THEN v_problems := array_append(v_problems, 'no_organization'); END IF;

  SELECT count(*) INTO v_count FROM public.sales_lead_businesses WHERE sales_lead_id = p_lead;
  IF v_count = 0 THEN v_problems := array_append(v_problems, 'no_business'); END IF;
  IF v_count = 1 AND v.budget_status IN ('estimated', 'confirmed') AND v.currency IS NOT NULL
     AND (v.budget_min IS NULL OR v.budget_max IS NULL OR v.budget_min = v.budget_max) THEN
    v_amount := coalesce(v.budget_max, v.budget_min);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'business', b.business,
      'business_name', u.short_name,
      'is_primary', b.is_primary,
      'services', b.services,
      'existing_id', o.id,
      'existing_reference', o.reference,
      'title', left(v.title || ': ' || u.short_name, 160),
      'description', nullif(left(concat_ws(E'\n\n',
          CASE WHEN b.services IS NOT NULL THEN 'Services: ' || b.services END, v.needs), 4000), ''),
      'contact_id', v.contact_id,
      'owner_id', v.owner_id,
      'value_status', CASE WHEN v_amount IS NOT NULL THEN 'estimated' ELSE 'unknown' END,
      'estimated_value', v_amount,
      'currency', CASE WHEN v_amount IS NOT NULL THEN v.currency END,
      'expected_close_on', v.decision_date,
      'next_action', v.next_action,
      'next_action_on', v.next_action_on
    ) ORDER BY b.is_primary DESC, u.position), '[]'::jsonb)
  INTO v_rows
  FROM public.sales_lead_businesses b
  JOIN public.business_units u ON u.code = b.business
  LEFT JOIN public.opportunities o ON o.sales_lead_id = b.sales_lead_id AND o.business = b.business
  WHERE b.sales_lead_id = p_lead;

  RETURN jsonb_build_object(
    'lead_id', v.id, 'reference', v.reference, 'organization_id', v.organization_id,
    'eligible', cardinality(v_problems) = 0, 'problems', to_jsonb(v_problems), 'rows', v_rows);
END;
$$;

-- Creates one opportunity per row: [{ business, title, description, contact_id, owner_id,
--   value_status, estimated_value, confirmed_value, currency, expected_close_on, next_action,
--   next_action_on }]. All or nothing. The lead row is locked first, so two people
-- confirming at once are serialised; a business that already has an opportunity
-- stops the whole call ("opportunity_exists", DETAIL = the businesses) and the
-- unique (lead, business) constraint is the final guard.
-- Returns [{ id, reference, business }].
CREATE OR REPLACE FUNCTION public.create_opportunities_from_lead(p_lead UUID, p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lead public.sales_leads%ROWTYPE;
  v_item JSONB;
  v_codes TEXT[] := '{}';
  v_code TEXT;
  v_existing TEXT[];
  v_id UUID;
  v_ref TEXT;
  v_status TEXT;
  v_out JSONB := '[]'::jsonb;
BEGIN
  PERFORM public.org_assert_staff();
  v_lead := public.sales_lead_lock(p_lead);
  IF v_lead.status <> 'qualified' THEN
    RAISE EXCEPTION 'Only a qualified lead can be converted into opportunities' USING ERRCODE = 'check_violation';
  END IF;
  IF v_lead.organization_id IS NULL THEN
    RAISE EXCEPTION 'Link the lead to an organisation first' USING ERRCODE = 'check_violation';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'Choose at least one business' USING ERRCODE = 'check_violation';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_code := public.org_text(v_item, 'business');
    IF v_code IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.sales_lead_businesses WHERE sales_lead_id = p_lead AND business = v_code
    ) THEN
      RAISE EXCEPTION 'Each business must be one of the lead''s businesses' USING ERRCODE = 'check_violation';
    END IF;
    IF v_code = ANY (v_codes) THEN
      RAISE EXCEPTION 'Each business can be chosen once' USING ERRCODE = 'check_violation';
    END IF;
    v_codes := v_codes || v_code;
  END LOOP;

  SELECT array_agg(business ORDER BY business) INTO v_existing
  FROM public.opportunities WHERE sales_lead_id = p_lead AND business = ANY (v_codes);
  IF v_existing IS NOT NULL THEN
    RAISE EXCEPTION 'opportunity_exists' USING ERRCODE = 'unique_violation',
      DETAIL = array_to_string(v_existing, ','),
      HINT = 'An opportunity already exists for this lead and business. Nothing was created.';
  END IF;

  PERFORM public.opportunity_set_note(NULL);
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_code := public.org_text(v_item, 'business');
    v_status := coalesce(public.org_text(v_item, 'value_status'), 'unknown');
    v_ref := public.next_document_number('opportunity', 'OPP');
    INSERT INTO public.opportunities (
      reference, sales_lead_id, business, organization_id, contact_id, title, description, owner_id,
      value_status, estimated_value, confirmed_value, currency, expected_close_on, next_action, next_action_on,
      created_by, updated_by)
    VALUES (
      v_ref, p_lead, v_code, v_lead.organization_id,
      (public.org_text(v_item, 'contact_id'))::uuid,
      coalesce(public.org_text(v_item, 'title'), left(v_lead.title, 160)),
      public.org_text(v_item, 'description'),
      (public.org_text(v_item, 'owner_id'))::uuid,
      v_status,
      CASE WHEN v_status <> 'unknown' THEN public.opportunity_amount(v_item, 'estimated_value') END,
      CASE WHEN v_status = 'confirmed' THEN public.opportunity_amount(v_item, 'confirmed_value') END,
      CASE WHEN v_status <> 'unknown' THEN public.org_text(v_item, 'currency') END,
      public.opportunity_date(v_item, 'expected_close_on'),
      public.org_text(v_item, 'next_action'),
      public.opportunity_date(v_item, 'next_action_on'),
      auth.uid(), auth.uid())
    RETURNING id INTO v_id;

    PERFORM public.write_audit_log('opportunity.created', 'opportunities', v_id, NULL, NULL,
      jsonb_build_object('reference', v_ref, 'sales_lead_id', p_lead, 'lead_reference', v_lead.reference,
        'business', v_code, 'value_status', v_status));
    v_out := v_out || jsonb_build_object('id', v_id, 'reference', v_ref, 'business', v_code);
  END LOOP;

  PERFORM public.write_audit_log('sales_lead.converted', 'sales_leads', p_lead, NULL, NULL,
    jsonb_build_object('reference', v_lead.reference, 'opportunities', v_out));
  RETURN v_out;
END;
$$;

-- 2. Editing ----------------------------------------------------------------------------------------

-- p: { title, description, contact_id, expected_close_on, next_action, next_action_on, notes }
-- Only the keys present are changed. Lead, business and organisation never change.
CREATE OR REPLACE FUNCTION public.save_opportunity(p_id UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.opportunities%ROWTYPE;
  v_new public.opportunities%ROWTYPE;
  v_changed TEXT[];
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid opportunity details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_old := public.opportunity_lock(p_id);
  IF p ? 'title' AND char_length(coalesce(public.org_text(p, 'title'), '')) < 3 THEN
    RAISE EXCEPTION 'Describe the opportunity in a few words' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.opportunity_set_note(NULL);

  UPDATE public.opportunities SET
    title = CASE WHEN p ? 'title' THEN public.org_text(p, 'title') ELSE title END,
    description = CASE WHEN p ? 'description' THEN public.org_text(p, 'description') ELSE description END,
    contact_id = CASE WHEN p ? 'contact_id' THEN (public.org_text(p, 'contact_id'))::uuid ELSE contact_id END,
    expected_close_on = CASE WHEN p ? 'expected_close_on' THEN public.opportunity_date(p, 'expected_close_on') ELSE expected_close_on END,
    next_action = CASE WHEN p ? 'next_action' THEN public.org_text(p, 'next_action') ELSE next_action END,
    next_action_on = CASE WHEN p ? 'next_action_on' THEN public.opportunity_date(p, 'next_action_on') ELSE next_action_on END,
    notes = CASE WHEN p ? 'notes' THEN public.org_text(p, 'notes') ELSE notes END,
    updated_by = auth.uid()
  WHERE id = p_id
  RETURNING * INTO v_new;

  SELECT array_agg(k) INTO v_changed FROM (VALUES
    ('title', v_old.title IS DISTINCT FROM v_new.title),
    ('description', v_old.description IS DISTINCT FROM v_new.description),
    ('contact_id', v_old.contact_id IS DISTINCT FROM v_new.contact_id),
    ('expected_close_on', v_old.expected_close_on IS DISTINCT FROM v_new.expected_close_on),
    ('next_action', v_old.next_action IS DISTINCT FROM v_new.next_action),
    ('next_action_on', v_old.next_action_on IS DISTINCT FROM v_new.next_action_on),
    ('notes', v_old.notes IS DISTINCT FROM v_new.notes)) AS c(k, changed)
  WHERE changed;
  IF v_changed IS NOT NULL THEN
    PERFORM public.write_audit_log('opportunity.updated', 'opportunities', p_id, NULL, NULL,
      jsonb_build_object('reference', v_old.reference, 'changed', to_jsonb(v_changed)));
  END IF;
END;
$$;

-- Value: status unknown | estimated | confirmed; amounts in UGX or USD, never
-- converted. A note is required when an existing value is revised. The value of
-- a won, lost or closed opportunity is fixed (an administrator reopens it first).
CREATE OR REPLACE FUNCTION public.set_opportunity_value(
  p_id UUID, p_status TEXT, p_estimated NUMERIC, p_confirmed NUMERIC, p_currency TEXT, p_note TEXT DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.opportunities%ROWTYPE;
  v_new public.opportunities%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  v_old := public.opportunity_lock(p_id);
  IF v_old.outcome <> 'open' THEN
    RAISE EXCEPTION 'The value of a closed opportunity cannot change. An administrator can reopen it.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF p_status NOT IN ('unknown', 'estimated', 'confirmed') THEN
    RAISE EXCEPTION 'Unknown value status' USING ERRCODE = 'check_violation';
  END IF;
  IF p_status <> 'unknown' AND p_currency NOT IN ('UGX', 'USD') THEN
    RAISE EXCEPTION 'Choose UGX or USD' USING ERRCODE = 'check_violation';
  END IF;
  IF v_old.value_status <> 'unknown' AND char_length(btrim(coalesce(p_note, ''))) < 3 THEN
    RAISE EXCEPTION 'Say why the value changed' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.opportunity_set_note(p_note);

  UPDATE public.opportunities SET
    value_status = p_status,
    estimated_value = CASE WHEN p_status = 'unknown' THEN NULL ELSE p_estimated END,
    confirmed_value = CASE WHEN p_status = 'confirmed' THEN p_confirmed END,
    currency = CASE WHEN p_status = 'unknown' THEN NULL ELSE p_currency END,
    updated_by = auth.uid()
  WHERE id = p_id
  RETURNING * INTO v_new;

  IF v_new.value_status IS DISTINCT FROM v_old.value_status OR v_new.estimated_value IS DISTINCT FROM v_old.estimated_value
     OR v_new.confirmed_value IS DISTINCT FROM v_old.confirmed_value OR v_new.currency IS DISTINCT FROM v_old.currency THEN
    PERFORM public.write_audit_log('opportunity.value_changed', 'opportunities', p_id, NULL, NULL,
      jsonb_build_object('reference', v_old.reference, 'from_status', v_old.value_status, 'to_status', p_status,
        'from_currency', v_old.currency, 'to_currency', v_new.currency));
  END IF;
  PERFORM public.opportunity_set_note(NULL);
END;
$$;

-- 3. Stages -------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.opportunity_stage_gaps(p_id UUID, p_stage TEXT)
RETURNS TEXT[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.opportunities%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  SELECT * INTO v FROM public.opportunities WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Opportunity not found' USING ERRCODE = 'no_data_found';
  END IF;
  -- The outcome details are given in the move itself, so only list what the record lacks.
  RETURN array(SELECT g FROM unnest(public.opportunity_gaps_for(v, p_stage)) g
               WHERE g NOT IN ('outcome_reason', 'outcome_note', 'close_date')
                 AND NOT (g = 'confirmed_value' AND p_stage = 'won'));
END;
$$;

-- The only way to change stage. Checks, in order: role; the opportunity is open;
-- the target is a real stage other than the current one and never "opened"; the
-- move is permitted (opportunity_stage_transitions) and has a note when one is
-- required; the outcome details for won / lost / closed; the target stage's entry
-- criteria ("not_ready_for_stage", DETAIL = the missing items). The table's CHECK
-- constraints repeat the entry criteria, so a direct write cannot skip them.
-- p (won): { confirmed_value, currency, actual_close_on }; (lost / closed): { actual_close_on }.
CREATE OR REPLACE FUNCTION public.set_opportunity_stage(
  p_id UUID, p_stage TEXT, p_reason TEXT DEFAULT NULL, p_note TEXT DEFAULT NULL, p JSONB DEFAULT '{}'::jsonb
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.opportunities%ROWTYPE;
  v public.opportunities%ROWTYPE;
  t public.opportunity_stage_transitions%ROWTYPE;
  v_to public.opportunity_stages%ROWTYPE;
  v_note TEXT := nullif(btrim(coalesce(p_note, '')), '');
  v_gaps TEXT[];
  v_amount NUMERIC;
BEGIN
  PERFORM public.org_assert_staff();
  p := coalesce(p, '{}'::jsonb);
  v_old := public.opportunity_lock(p_id);
  IF v_old.outcome <> 'open' THEN
    RAISE EXCEPTION 'This opportunity is closed. Only an administrator can reopen it.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_to FROM public.opportunity_stages WHERE code = p_stage;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown pipeline stage' USING ERRCODE = 'check_violation';
  END IF;
  IF p_stage = v_old.stage THEN
    RAISE EXCEPTION 'The opportunity is already at this stage' USING ERRCODE = 'check_violation';
  END IF;
  IF p_stage = 'opened' THEN
    RAISE EXCEPTION 'An opportunity cannot move back to Opened' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO t FROM public.opportunity_stage_transitions WHERE from_stage = v_old.stage AND to_stage = p_stage;
  IF NOT FOUND OR NOT t.allowed THEN
    RAISE EXCEPTION 'transition_not_allowed' USING ERRCODE = 'check_violation',
      DETAIL = v_old.stage || '>' || p_stage,
      HINT = 'This move is not permitted. An administrator manages the permitted moves.';
  END IF;
  IF (t.note_required OR t.kind = 'backward') AND char_length(coalesce(v_note, '')) < 3 THEN
    RAISE EXCEPTION 'Add a note explaining this move' USING ERRCODE = 'check_violation';
  END IF;

  v := v_old;
  v.stage := p_stage;
  v.stage_note := v_note;
  IF v_to.outcome <> 'open' THEN
    IF NOT public.opportunity_reason_valid(v_to.outcome, p_reason) THEN
      RAISE EXCEPTION 'Choose a reason' USING ERRCODE = 'check_violation';
    END IF;
    IF p_reason = 'other' AND char_length(coalesce(v_note, '')) < 5 THEN
      RAISE EXCEPTION 'Explain the reason in the note' USING ERRCODE = 'check_violation';
    END IF;
    v.outcome_reason := p_reason;
    v.outcome_note := v_note;
    v.actual_close_on := coalesce(public.opportunity_date(p, 'actual_close_on'), current_date);
    IF v.actual_close_on > current_date THEN
      RAISE EXCEPTION 'The close date cannot be in the future' USING ERRCODE = 'check_violation';
    END IF;
    IF v.actual_close_on < v_old.created_at::date THEN
      RAISE EXCEPTION 'The close date cannot be before the opportunity was opened' USING ERRCODE = 'check_violation';
    END IF;
    v.closed_at := now();
    v.closed_by := auth.uid();
    IF p_stage = 'won' THEN
      v_amount := public.opportunity_amount(p, 'confirmed_value');
      IF v_amount IS NOT NULL THEN
        IF public.org_text(p, 'currency') NOT IN ('UGX', 'USD') THEN
          RAISE EXCEPTION 'Choose UGX or USD' USING ERRCODE = 'check_violation';
        END IF;
        v.value_status := 'confirmed';
        v.confirmed_value := v_amount;
        v.currency := public.org_text(p, 'currency');
        v.estimated_value := CASE WHEN v_old.currency IS NOT DISTINCT FROM v.currency THEN v_old.estimated_value END;
      END IF;
    END IF;
  END IF;

  v_gaps := public.opportunity_gaps_for(v, p_stage);
  IF cardinality(v_gaps) > 0 THEN
    RAISE EXCEPTION 'not_ready_for_stage' USING ERRCODE = 'check_violation',
      DETAIL = array_to_string(v_gaps, ','),
      HINT = 'Some details are missing for this stage.';
  END IF;

  PERFORM public.opportunity_set_note(CASE WHEN p_stage = 'won' THEN 'Agreed value recorded when won' END);
  UPDATE public.opportunities SET
    stage = v.stage, stage_note = v.stage_note, outcome_reason = v.outcome_reason, outcome_note = v.outcome_note,
    actual_close_on = v.actual_close_on, closed_at = v.closed_at, closed_by = v.closed_by,
    value_status = v.value_status, estimated_value = v.estimated_value, confirmed_value = v.confirmed_value,
    currency = v.currency, updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.opportunity_set_note(NULL);

  PERFORM public.write_audit_log(
    CASE v_to.outcome WHEN 'won' THEN 'opportunity.won' WHEN 'lost' THEN 'opportunity.lost'
      WHEN 'closed' THEN 'opportunity.closed' ELSE 'opportunity.stage_changed' END,
    'opportunities', p_id, NULL, NULL,
    jsonb_build_object('reference', v_old.reference, 'from', v_old.stage, 'to', p_stage, 'reason', p_reason)
    || CASE WHEN p_stage = 'won' THEN jsonb_build_object('confirmed_value', v.confirmed_value, 'currency', v.currency)
       ELSE '{}'::jsonb END);
END;
$$;

-- Admin only: back from won / lost / closed to an open stage (never "opened"),
-- with a reason of at least 10 characters. Defaults to the stage it closed from.
-- The outcome and close date are cleared; the history keeps the closing record.
CREATE OR REPLACE FUNCTION public.reopen_opportunity(p_id UUID, p_stage TEXT, p_reason TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.opportunities%ROWTYPE;
  v public.opportunities%ROWTYPE;
  v_to TEXT := nullif(btrim(coalesce(p_stage, '')), '');
  v_gaps TEXT[];
BEGIN
  PERFORM public.org_assert_admin();
  IF char_length(btrim(coalesce(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Give a reason of at least 10 characters for reopening' USING ERRCODE = 'check_violation';
  END IF;
  v_old := public.opportunity_lock(p_id);
  IF v_old.outcome = 'open' THEN
    RAISE EXCEPTION 'This opportunity is already open' USING ERRCODE = 'check_violation';
  END IF;
  IF v_to IS NULL THEN
    SELECT h.from_stage INTO v_to FROM public.opportunity_history h
    WHERE h.opportunity_id = p_id AND h.event = 'stage_changed' AND h.to_stage = v_old.stage
    ORDER BY h.created_at DESC LIMIT 1;
    IF v_to IS NULL OR v_to = 'opened' THEN v_to := 'discovery'; END IF;
  END IF;
  IF v_to = 'opened' OR NOT EXISTS (SELECT 1 FROM public.opportunity_stages WHERE code = v_to AND outcome = 'open') THEN
    RAISE EXCEPTION 'Reopen to an open stage after Opened' USING ERRCODE = 'check_violation';
  END IF;

  v := v_old;
  v.stage := v_to;
  v.outcome_reason := NULL;
  v.outcome_note := NULL;
  v.actual_close_on := NULL;
  v.closed_at := NULL;
  v.closed_by := NULL;
  v_gaps := public.opportunity_gaps_for(v, v_to);
  IF cardinality(v_gaps) > 0 THEN
    RAISE EXCEPTION 'not_ready_for_stage' USING ERRCODE = 'check_violation',
      DETAIL = array_to_string(v_gaps, ','),
      HINT = 'Some details are missing for this stage. Choose an earlier stage.';
  END IF;

  PERFORM public.opportunity_set_note(NULL);
  UPDATE public.opportunities SET
    stage = v_to, stage_note = left(btrim(p_reason), 2000), outcome_reason = NULL, outcome_note = NULL,
    actual_close_on = NULL, closed_at = NULL, closed_by = NULL, updated_by = auth.uid()
  WHERE id = p_id;

  PERFORM public.write_audit_log('opportunity.reopened', 'opportunities', p_id, NULL, NULL,
    jsonb_build_object('reference', v_old.reference, 'from', v_old.stage, 'to', v_to,
      'previous_reason', v_old.outcome_reason, 'reason', left(btrim(p_reason), 500)));
END;
$$;

-- 4. Ownership and collaborators -------------------------------------------------------------------

-- Staff may set the owner only while the opportunity is unassigned (claiming it,
-- or assigning it to a colleague). Changing or removing an existing owner is
-- admin only. After "opened" an opportunity always keeps an owner (057).
CREATE OR REPLACE FUNCTION public.assign_opportunity_owner(p_id UUID, p_owner UUID, p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.opportunities%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  v_old := public.opportunity_lock(p_id);
  IF p_owner IS NOT DISTINCT FROM v_old.owner_id THEN
    RETURN;
  END IF;
  IF v_old.owner_id IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an administrator can reassign an opportunity that already has an owner'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_owner IS NULL AND v_old.stage <> 'opened' THEN
    RAISE EXCEPTION 'An opportunity being worked must keep an owner' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.org_assert_owner(p_owner);
  PERFORM public.opportunity_set_note(p_note);
  UPDATE public.opportunities SET owner_id = p_owner, updated_by = auth.uid() WHERE id = p_id;
  -- An owner is not also a collaborator.
  DELETE FROM public.opportunity_collaborators WHERE opportunity_id = p_id AND profile_id = p_owner;
  PERFORM public.opportunity_set_note(NULL);
  PERFORM public.write_audit_log(
    CASE WHEN v_old.owner_id IS NULL THEN 'opportunity.owner_assigned' ELSE 'opportunity.owner_reassigned' END,
    'opportunities', p_id, NULL, NULL,
    jsonb_build_object('reference', v_old.reference, 'from_owner', v_old.owner_id, 'to_owner', p_owner,
      'claimed', p_owner = auth.uid()));
END;
$$;

-- Replaces the collaborator list (at most 10 active admin/staff members, not the owner).
CREATE OR REPLACE FUNCTION public.set_opportunity_collaborators(p_id UUID, p_people UUID[])
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.opportunities%ROWTYPE;
  v_people UUID[] := array(SELECT DISTINCT x FROM unnest(coalesce(p_people, '{}'::uuid[])) x WHERE x IS NOT NULL);
  v_added UUID[];
  v_removed UUID[];
BEGIN
  PERFORM public.org_assert_staff();
  v_old := public.opportunity_lock(p_id);
  IF cardinality(v_people) > 10 THEN
    RAISE EXCEPTION 'Add at most 10 collaborators' USING ERRCODE = 'check_violation';
  END IF;
  IF v_old.owner_id = ANY (v_people) THEN
    RAISE EXCEPTION 'The owner is already accountable and cannot also be a collaborator' USING ERRCODE = 'check_violation';
  END IF;
  WITH d AS (
    DELETE FROM public.opportunity_collaborators
    WHERE opportunity_id = p_id AND NOT (profile_id = ANY (v_people)) RETURNING profile_id
  ) SELECT array_agg(profile_id) INTO v_removed FROM d;
  WITH i AS (
    INSERT INTO public.opportunity_collaborators (opportunity_id, profile_id, added_by)
    SELECT p_id, x, auth.uid() FROM unnest(v_people) x
    ON CONFLICT (opportunity_id, profile_id) DO NOTHING RETURNING profile_id
  ) SELECT array_agg(profile_id) INTO v_added FROM i;
  IF v_added IS NOT NULL OR v_removed IS NOT NULL THEN
    PERFORM public.write_audit_log('opportunity.collaborators_changed', 'opportunities', p_id, NULL, NULL,
      jsonb_build_object('reference', v_old.reference, 'added', to_jsonb(coalesce(v_added, '{}')),
        'removed', to_jsonb(coalesce(v_removed, '{}'))));
  END IF;
END;
$$;

-- 5. Transition configuration (admin) --------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_opportunity_transition(
  p_from TEXT, p_to TEXT, p_allowed BOOLEAN, p_note_required BOOLEAN
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.opportunity_stage_transitions%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  SELECT * INTO v_old FROM public.opportunity_stage_transitions WHERE from_stage = p_from AND to_stage = p_to FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'There is no such move between stages' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT v_old.adjustable THEN
    RAISE EXCEPTION 'This move is a fixed rule and cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF p_allowed IS NULL OR p_note_required IS NULL THEN
    RAISE EXCEPTION 'Choose whether the move is allowed and whether it needs a note' USING ERRCODE = 'check_violation';
  END IF;
  IF v_old.kind = 'backward' AND NOT p_note_required THEN
    RAISE EXCEPTION 'Moving back always needs a note' USING ERRCODE = 'check_violation';
  END IF;
  IF p_allowed = v_old.allowed AND p_note_required = v_old.note_required THEN
    RETURN;
  END IF;
  UPDATE public.opportunity_stage_transitions
  SET allowed = p_allowed, note_required = p_note_required, updated_by = auth.uid(), updated_at = now()
  WHERE from_stage = p_from AND to_stage = p_to;
  PERFORM public.write_audit_log('opportunity.transition_changed', 'opportunity_stage_transitions', NULL,
    jsonb_build_object('allowed', v_old.allowed, 'note_required', v_old.note_required),
    jsonb_build_object('allowed', p_allowed, 'note_required', p_note_required),
    jsonb_build_object('from', p_from, 'to', p_to, 'kind', v_old.kind));
END;
$$;

-- 6. Execute rights -------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.opportunity_lock(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.opportunity_set_note(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.opportunity_amount(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.opportunity_date(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.opportunity_gaps_for(public.opportunities, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.opportunity_reason_valid(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.preview_opportunities_from_lead(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_opportunities_from_lead(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_opportunity(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_opportunity_value(UUID, TEXT, NUMERIC, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.opportunity_stage_gaps(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_opportunity_stage(UUID, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reopen_opportunity(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assign_opportunity_owner(UUID, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_opportunity_collaborators(UUID, UUID[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_opportunity_transition(TEXT, TEXT, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.preview_opportunities_from_lead(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_opportunities_from_lead(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_opportunity(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_opportunity_value(UUID, TEXT, NUMERIC, NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.opportunity_stage_gaps(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_opportunity_stage(UUID, TEXT, TEXT, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_opportunity(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assign_opportunity_owner(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_opportunity_collaborators(UUID, UUID[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_opportunity_transition(TEXT, TEXT, BOOLEAN, BOOLEAN) TO authenticated;

COMMIT;
