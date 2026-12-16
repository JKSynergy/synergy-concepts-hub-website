-- ============================================================================
-- Migration 068: Proposal functions (Client Acquisition, Phase 6)
-- SCH Portal / Synergy Concepts Hub
--
-- Every write to the proposal tables goes through these SECURITY DEFINER
-- functions. Each checks the caller's role and relationship to the proposal,
-- locks the proposal row and writes the audit log; proposal_history is written
-- by trigger (067) and, for line changes, here. Refusals use SQLSTATE 42501.
--
-- "Editor" (R19) = an administrator, or a staff member who may edit the parent:
-- any staff member for an opportunity (Phase 3), the owner or team for a tender
-- (Phase 5, T14). When both are linked the tender rule applies.
--
--   create_proposal              staff; editor of a linked tender
--   save_proposal                editor, while draft
--   replace_proposal_items       editor, while draft (at most 200 lines)
--   copy_package_into_proposal   editor, while draft (one-off copy, R-§2)
--   submit_proposal              editor: draft → in_review
--   record_proposal_sent         editor: approved → sent (recorded by hand)
--   revise_proposal              editor: approved or sent → draft, version n+1
--   record_proposal_response     editor: sent → accepted or declined
--   withdraw_proposal            editor, with a reason
--   assign_proposal_owner        admin, or the current owner handing over
--   record_proposal_download     staff; finance for an accepted version (R11, R18)
--   proposal_attention_count     the navigation count
-- Administrator only:
--   return_proposal              in_review → draft, with a note
--   approve_proposal             freezes the version and its totals (R5, R6);
--                                self-approval is allowed and recorded (Q3)
--   archive_proposal, restore_proposal
--
-- Nothing here creates or changes an account, client, project, invoice,
-- agreement, opportunity, tender or relationship, and nothing sends a message.
-- Reversed by down/068_proposal_functions.down.sql.
-- ============================================================================

BEGIN;

-- 0. Helpers (not callable by users) -------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.proposal_lock(p_id UUID)
RETURNS public.proposals
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.proposals WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proposal not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This proposal was archived and cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.proposal_set_note(p_note TEXT)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$ SELECT set_config('app.proposal_note', coalesce(left(btrim(p_note), 2000), ''), true) $$;

CREATE OR REPLACE FUNCTION public.proposal_today()
RETURNS DATE
LANGUAGE sql STABLE
SET search_path = public
AS $$ SELECT (now() AT TIME ZONE 'Africa/Kampala')::date $$;

CREATE OR REPLACE FUNCTION public.proposal_is_editor(v public.proposals)
RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t public.tenders%ROWTYPE;
BEGIN
  IF public.is_admin() THEN RETURN true; END IF;
  IF NOT public.is_staff() THEN RETURN false; END IF;
  IF v.tender_id IS NULL THEN RETURN true; END IF;
  SELECT * INTO t FROM public.tenders WHERE id = v.tender_id;
  RETURN FOUND AND public.tender_is_editor(t);
END;
$$;

CREATE OR REPLACE FUNCTION public.proposal_assert_editor(v public.proposals)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.proposal_is_editor(v) THEN
    RAISE EXCEPTION 'Only an administrator, or a team member who can edit the opportunity or tender, can change this proposal'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.proposal_assert_status(v public.proposals, p_allowed TEXT[], p_message TEXT)
RETURNS void
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF NOT (v.status = ANY (p_allowed)) THEN
    RAISE EXCEPTION '%', p_message USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.proposal_version_row(p_proposal UUID, p_version INTEGER)
RETURNS public.proposal_versions
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposal_versions%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.proposal_versions WHERE proposal_id = p_proposal AND version = p_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proposal version not found' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN v;
END;
$$;

-- Totals of a version: charges, discounts (as a positive amount), tax on the net,
-- total. Line amounts are rounded to 2 decimals first, as on invoices.
CREATE OR REPLACE FUNCTION public.proposal_compute_totals(p_version UUID)
RETURNS TABLE (subtotal NUMERIC, discount_total NUMERIC, tax_amount NUMERIC, total NUMERIC, charge_lines INTEGER,
  line_count INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH l AS (
    SELECT i.kind, round(i.quantity * i.unit_price, 2) AS amount FROM public.proposal_items i WHERE i.version_id = p_version
  ), s AS (
    SELECT coalesce(sum(amount) FILTER (WHERE kind = 'charge'), 0)::numeric(16, 2) AS sub,
           coalesce(-sum(amount) FILTER (WHERE kind = 'discount'), 0)::numeric(16, 2) AS disc,
           count(*) FILTER (WHERE kind = 'charge')::int AS charges,
           count(*)::int AS lines
    FROM l
  )
  SELECT s.sub, s.disc,
    round((s.sub - s.disc) * v.tax_rate / 100, 2),
    (s.sub - s.disc) + round((s.sub - s.disc) * v.tax_rate / 100, 2),
    s.charges, s.lines
  FROM s, public.proposal_versions v WHERE v.id = p_version
$$;

-- What must be true before a version goes for review or approval.
CREATE OR REPLACE FUNCTION public.proposal_assert_ready(p_version UUID)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ver public.proposal_versions%ROWTYPE;
  t RECORD;
BEGIN
  SELECT * INTO ver FROM public.proposal_versions WHERE id = p_version;
  SELECT * INTO t FROM public.proposal_compute_totals(p_version);
  IF t.charge_lines = 0 THEN
    RAISE EXCEPTION 'Add at least one priced line' USING ERRCODE = 'check_violation';
  END IF;
  IF t.subtotal - t.discount_total < 0 THEN
    RAISE EXCEPTION 'Discounts cannot be larger than the charges' USING ERRCODE = 'check_violation';
  END IF;
  IF ver.valid_until IS NULL THEN
    RAISE EXCEPTION 'Set the date the price is valid until' USING ERRCODE = 'check_violation';
  END IF;
  IF ver.valid_until < public.proposal_today() THEN
    RAISE EXCEPTION 'The validity date has passed; choose a later date' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- Replace the lines of a draft version (no permission check: callers check).
CREATE OR REPLACE FUNCTION public.proposal_write_items(p_version UUID, p_items JSONB)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n INTEGER;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Lines must be a list' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  n := jsonb_array_length(p_items);
  IF n > 200 THEN
    RAISE EXCEPTION 'A proposal version can have at most 200 lines' USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM public.proposal_items WHERE version_id = p_version;
  BEGIN
    INSERT INTO public.proposal_items (version_id, section, description, detail, quantity, unit, unit_price, kind, position)
    SELECT p_version, nullif(btrim(e ->> 'section'), ''), btrim(e ->> 'description'), nullif(btrim(e ->> 'detail'), ''),
      coalesce(nullif(e ->> 'quantity', '')::numeric, 1), nullif(btrim(e ->> 'unit'), ''),
      coalesce(nullif(e ->> 'unit_price', '')::numeric, 0),
      coalesce(nullif(e ->> 'kind', ''), CASE WHEN coalesce(nullif(e ->> 'unit_price', '')::numeric, 0) < 0
        THEN 'discount' ELSE 'charge' END),
      (o - 1)::int
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS x(e, o);
  EXCEPTION
    WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Enter quantities and prices as numbers' USING ERRCODE = 'invalid_parameter_value';
    WHEN not_null_violation THEN
      RAISE EXCEPTION 'Every line needs a description' USING ERRCODE = 'check_violation';
  END;
  RETURN n;
END;
$$;

-- 1. Create and edit -------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_proposal(p JSONB)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_opp public.opportunities%ROWTYPE;
  v_tender public.tenders%ROWTYPE;
  v_opp_id UUID;
  v_tender_id UUID;
  v_org UUID;
  v_business TEXT;
  v_currency TEXT;
  v_owner UUID;
  v_new public.proposals%ROWTYPE;
  v_version UUID;
  v_package UUID;
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid proposal details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_opp_id := public.tender_uuid(p, 'opportunity_id');
  v_tender_id := public.tender_uuid(p, 'tender_id');
  IF v_opp_id IS NULL AND v_tender_id IS NULL THEN
    RAISE EXCEPTION 'Choose the opportunity or tender this proposal is for' USING ERRCODE = 'check_violation';
  END IF;
  IF v_opp_id IS NOT NULL THEN
    SELECT * INTO v_opp FROM public.opportunities WHERE id = v_opp_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Opportunity not found' USING ERRCODE = 'no_data_found'; END IF;
  END IF;
  IF v_tender_id IS NOT NULL THEN
    SELECT * INTO v_tender FROM public.tenders WHERE id = v_tender_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Tender not found' USING ERRCODE = 'no_data_found'; END IF;
    IF NOT public.tender_is_editor(v_tender) THEN
      RAISE EXCEPTION 'Only the tender''s owner, its team or an administrator can add a proposal to it'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  v_org := coalesce(v_opp.organization_id, v_tender.organization_id);
  v_business := coalesce(public.org_text(p, 'business'), v_opp.business,
    (SELECT b.business FROM public.tender_businesses b WHERE b.tender_id = v_tender_id AND b.is_lead AND b.removed_at IS NULL));
  v_currency := coalesce(public.org_text(p, 'currency'), v_opp.currency, v_tender.bid_currency, v_tender.estimated_currency,
    'UGX');
  v_owner := coalesce(public.tender_uuid(p, 'owner_id'), auth.uid());
  v_package := public.tender_uuid(p, 'package_id');

  PERFORM public.proposal_set_note(NULL);
  INSERT INTO public.proposals (reference, doc_type, opportunity_id, tender_id, organization_id, business, title,
    contact_id, owner_id, currency, created_by, updated_by)
  VALUES (public.next_document_number('proposal', 'PRO'), coalesce(public.org_text(p, 'doc_type'), 'quotation'),
    v_opp_id, v_tender_id, v_org, v_business,
    coalesce(public.org_text(p, 'title'), v_opp.title, v_tender.title),
    coalesce(public.tender_uuid(p, 'contact_id'), v_opp.contact_id, v_tender.contact_id),
    v_owner, v_currency, auth.uid(), auth.uid())
  RETURNING * INTO v_new;

  INSERT INTO public.proposal_versions (proposal_id, version, summary, valid_until, payment_terms, created_by)
  VALUES (v_new.id, 1, public.org_text(p, 'summary'), public.tender_date(p, 'valid_until'),
    public.org_text(p, 'payment_terms'), auth.uid())
  RETURNING id INTO v_version;

  IF v_package IS NOT NULL THEN
    PERFORM public.copy_package_into_proposal(v_new.id, v_package);
  END IF;

  PERFORM public.write_audit_log('proposal.created', 'proposals', v_new.id, NULL, NULL,
    jsonb_strip_nulls(jsonb_build_object('reference', v_new.reference, 'doc_type', v_new.doc_type,
      'opportunity_id', v_opp_id, 'tender_id', v_tender_id, 'organization_id', v_org, 'business', v_business,
      'currency', v_currency, 'owner', v_owner, 'package_id', v_package)));
  RETURN v_new.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_proposal(p_id UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
  ver public.proposal_versions%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid proposal details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v := public.proposal_lock(p_id);
  PERFORM public.proposal_assert_editor(v);
  PERFORM public.proposal_assert_status(v, ARRAY['draft'], 'Only a draft can be edited; revise the proposal first');
  ver := public.proposal_version_row(p_id, v.current_version);

  IF p ? 'title' AND char_length(coalesce(public.org_text(p, 'title'), '')) < 3 THEN
    RAISE EXCEPTION 'Give the proposal a title' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.proposals SET
    title = CASE WHEN p ? 'title' THEN public.org_text(p, 'title') ELSE title END,
    contact_id = CASE WHEN p ? 'contact_id' THEN public.tender_uuid(p, 'contact_id') ELSE contact_id END,
    doc_type = CASE WHEN p ? 'doc_type' THEN public.org_text(p, 'doc_type') ELSE doc_type END,
    currency = CASE WHEN p ? 'currency' THEN public.org_text(p, 'currency') ELSE currency END,
    updated_by = auth.uid()
  WHERE id = p_id;

  UPDATE public.proposal_versions SET
    summary = CASE WHEN p ? 'summary' THEN public.org_text(p, 'summary') ELSE summary END,
    scope_included = CASE WHEN p ? 'scope_included' THEN public.org_text(p, 'scope_included') ELSE scope_included END,
    scope_excluded = CASE WHEN p ? 'scope_excluded' THEN public.org_text(p, 'scope_excluded') ELSE scope_excluded END,
    deliverables = CASE WHEN p ? 'deliverables' THEN public.org_text(p, 'deliverables') ELSE deliverables END,
    timeline = CASE WHEN p ? 'timeline' THEN public.org_text(p, 'timeline') ELSE timeline END,
    assumptions = CASE WHEN p ? 'assumptions' THEN public.org_text(p, 'assumptions') ELSE assumptions END,
    payment_terms = CASE WHEN p ? 'payment_terms' THEN public.org_text(p, 'payment_terms') ELSE payment_terms END,
    valid_until = CASE WHEN p ? 'valid_until' THEN public.tender_date(p, 'valid_until') ELSE valid_until END,
    tax_label = CASE WHEN p ? 'tax_label' THEN public.org_text(p, 'tax_label') ELSE tax_label END,
    tax_rate = CASE WHEN p ? 'tax_rate' THEN coalesce(public.tender_number(p, 'tax_rate'), 0) ELSE tax_rate END
  WHERE id = ver.id;

  PERFORM public.write_audit_log('proposal.updated', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'version', v.current_version,
      'fields', (SELECT coalesce(jsonb_agg(k ORDER BY k), '[]'::jsonb) FROM jsonb_object_keys(p) k)));
END;
$$;

CREATE OR REPLACE FUNCTION public.replace_proposal_items(p_id UUID, p_items JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
  ver public.proposal_versions%ROWTYPE;
  n INTEGER;
  t RECORD;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.proposal_lock(p_id);
  PERFORM public.proposal_assert_editor(v);
  PERFORM public.proposal_assert_status(v, ARRAY['draft'], 'Only a draft can be edited; revise the proposal first');
  ver := public.proposal_version_row(p_id, v.current_version);
  n := public.proposal_write_items(ver.id, p_items);
  SELECT * INTO t FROM public.proposal_compute_totals(ver.id);
  INSERT INTO public.proposal_history (proposal_id, version, event, new_value, actor_id)
  VALUES (p_id, v.current_version, 'items_replaced', jsonb_build_object('lines', n, 'subtotal', t.subtotal,
    'discount_total', t.discount_total, 'total', t.total), auth.uid());
  PERFORM public.write_audit_log('proposal.items_replaced', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'version', v.current_version, 'lines', n, 'total', t.total));
END;
$$;

CREATE OR REPLACE FUNCTION public.copy_package_into_proposal(p_id UUID, p_package UUID)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
  ver public.proposal_versions%ROWTYPE;
  pkg public.service_packages%ROWTYPE;
  n INTEGER;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.proposal_lock(p_id);
  PERFORM public.proposal_assert_editor(v);
  PERFORM public.proposal_assert_status(v, ARRAY['draft'], 'Only a draft can be edited; revise the proposal first');
  SELECT * INTO pkg FROM public.service_packages WHERE id = p_package AND archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Package not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF pkg.currency <> v.currency THEN
    RAISE EXCEPTION 'This package is priced in %; the proposal is in %', pkg.currency, v.currency
      USING ERRCODE = 'check_violation';
  END IF;
  ver := public.proposal_version_row(p_id, v.current_version);
  n := public.proposal_write_items(ver.id, coalesce((
    SELECT jsonb_agg(jsonb_build_object('section', i.section, 'description', i.description, 'detail', i.detail,
      'quantity', i.quantity, 'unit', i.unit, 'unit_price', i.unit_price, 'kind', i.kind) ORDER BY i.position, i.created_at)
    FROM public.service_package_items i WHERE i.package_id = p_package), '[]'::jsonb));
  UPDATE public.proposal_versions SET
    scope_included = coalesce(scope_included, pkg.scope_included),
    scope_excluded = coalesce(scope_excluded, pkg.scope_excluded),
    summary = coalesce(summary, pkg.description),
    source_package_id = p_package
  WHERE id = ver.id;
  INSERT INTO public.proposal_history (proposal_id, version, event, new_value, actor_id)
  VALUES (p_id, v.current_version, 'items_replaced',
    jsonb_build_object('lines', n, 'from_package', p_package, 'package', pkg.name), auth.uid());
  PERFORM public.write_audit_log('proposal.package_copied', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'version', v.current_version, 'package_id', p_package, 'lines', n));
END;
$$;

-- 2. Review, approval and sending -------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.submit_proposal(p_id UUID, p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
  ver public.proposal_versions%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.proposal_lock(p_id);
  PERFORM public.proposal_assert_editor(v);
  PERFORM public.proposal_assert_status(v, ARRAY['draft'], 'Only a draft can be sent for approval');
  ver := public.proposal_version_row(p_id, v.current_version);
  PERFORM public.proposal_assert_ready(ver.id);
  PERFORM public.proposal_set_note(p_note);
  UPDATE public.proposals SET status = 'in_review', status_note = nullif(left(btrim(coalesce(p_note, '')), 2000), ''),
    updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.write_audit_log('proposal.submitted_for_review', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'version', v.current_version));
END;
$$;

CREATE OR REPLACE FUNCTION public.return_proposal(p_id UUID, p_note TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  IF char_length(btrim(coalesce(p_note, ''))) < 5 THEN
    RAISE EXCEPTION 'Say what needs to change' USING ERRCODE = 'check_violation';
  END IF;
  v := public.proposal_lock(p_id);
  PERFORM public.proposal_assert_status(v, ARRAY['in_review'], 'Only a proposal awaiting approval can be returned');
  PERFORM public.proposal_set_note(p_note);
  UPDATE public.proposals SET status = 'draft', status_note = left(btrim(p_note), 2000), updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('proposal.returned', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'version', v.current_version));
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_proposal(p_id UUID, p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
  ver public.proposal_versions%ROWTYPE;
  t RECORD;
  v_self BOOLEAN;
BEGIN
  PERFORM public.org_assert_admin();
  v := public.proposal_lock(p_id);
  PERFORM public.proposal_assert_status(v, ARRAY['draft', 'in_review'], 'Only a draft or a proposal awaiting approval can be approved');
  ver := public.proposal_version_row(p_id, v.current_version);
  PERFORM public.proposal_assert_ready(ver.id);
  SELECT * INTO t FROM public.proposal_compute_totals(ver.id);
  v_self := v.owner_id IS NOT DISTINCT FROM auth.uid() OR v.created_by IS NOT DISTINCT FROM auth.uid();
  UPDATE public.proposal_versions SET
    subtotal = t.subtotal, discount_total = t.discount_total, tax_amount = t.tax_amount, total = t.total,
    approved_by = auth.uid(), approved_at = now(), approved_by_owner = v_self,
    approval_note = nullif(left(btrim(coalesce(p_note, '')), 2000), '')
  WHERE id = ver.id;
  PERFORM public.proposal_set_note(p_note);
  UPDATE public.proposals SET status = 'approved', status_note = nullif(left(btrim(coalesce(p_note, '')), 2000), ''),
    updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.write_audit_log('proposal.approved', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'version', v.current_version, 'self_approved', v_self,
      'total', t.total, 'currency', v.currency));
END;
$$;

CREATE OR REPLACE FUNCTION public.record_proposal_sent(p_id UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
  ver public.proposal_versions%ROWTYPE;
  v_at TIMESTAMPTZ;
  v_channel TEXT;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.proposal_lock(p_id);
  PERFORM public.proposal_assert_editor(v);
  PERFORM public.proposal_assert_status(v, ARRAY['approved'], 'Only an approved proposal can be marked as sent');
  ver := public.proposal_version_row(p_id, v.current_version);
  v_channel := public.org_text(p, 'channel');
  IF v_channel IS NULL THEN
    RAISE EXCEPTION 'Say how the proposal was sent' USING ERRCODE = 'check_violation';
  END IF;
  v_at := coalesce(public.tender_moment(p, 'sent_at'), now());
  IF v_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'The sending time cannot be in the future' USING ERRCODE = 'check_violation';
  END IF;
  IF v_at < ver.approved_at - interval '1 day' THEN
    RAISE EXCEPTION 'A proposal cannot have been sent before it was approved' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.proposal_versions SET sent_at = v_at, sent_channel = v_channel, sent_to = public.org_text(p, 'sent_to'),
    sent_note = public.org_text(p, 'note'), sent_by = auth.uid()
  WHERE id = ver.id;
  PERFORM public.proposal_set_note(public.org_text(p, 'note'));
  UPDATE public.proposals SET status = 'sent', status_note = public.org_text(p, 'note'), updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('proposal.sent', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'version', v.current_version, 'channel', v_channel, 'sent_at', v_at,
      'total', ver.total, 'currency', v.currency));
END;
$$;

CREATE OR REPLACE FUNCTION public.revise_proposal(p_id UUID, p_note TEXT DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
  ver public.proposal_versions%ROWTYPE;
  v_new UUID;
  v_next INTEGER;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.proposal_lock(p_id);
  PERFORM public.proposal_assert_editor(v);
  PERFORM public.proposal_assert_status(v, ARRAY['approved', 'sent'], 'Only an approved or sent proposal can be revised');
  ver := public.proposal_version_row(p_id, v.current_version);
  v_next := v.current_version + 1;
  INSERT INTO public.proposal_versions (proposal_id, version, summary, scope_included, scope_excluded, deliverables,
    timeline, assumptions, payment_terms, valid_until, tax_label, tax_rate, source_package_id, source_version_id,
    created_by)
  VALUES (p_id, v_next, ver.summary, ver.scope_included, ver.scope_excluded, ver.deliverables, ver.timeline,
    ver.assumptions, ver.payment_terms, ver.valid_until, ver.tax_label, ver.tax_rate, ver.source_package_id, ver.id,
    auth.uid())
  RETURNING id INTO v_new;
  INSERT INTO public.proposal_items (version_id, section, description, detail, quantity, unit, unit_price, kind, position)
  SELECT v_new, section, description, detail, quantity, unit, unit_price, kind, position
  FROM public.proposal_items WHERE version_id = ver.id;
  PERFORM public.proposal_set_note(p_note);
  UPDATE public.proposals SET status = 'draft', current_version = v_next,
    status_note = nullif(left(btrim(coalesce(p_note, '')), 2000), ''), updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('proposal.revised', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'from_version', v.current_version, 'to_version', v_next,
      'was', v.status));
  RETURN v_next;
END;
$$;

-- 3. Response, withdrawal, ownership, archive ----------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_proposal_response(p_id UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
  ver public.proposal_versions%ROWTYPE;
  v_outcome TEXT := public.org_text(p, 'outcome');
  v_at TIMESTAMPTZ;
  v_note TEXT := public.org_text(p, 'note');
BEGIN
  PERFORM public.org_assert_staff();
  v := public.proposal_lock(p_id);
  PERFORM public.proposal_assert_editor(v);
  PERFORM public.proposal_assert_status(v, ARRAY['sent'], 'Only a sent proposal can be accepted or declined');
  ver := public.proposal_version_row(p_id, v.current_version);
  v_at := coalesce(public.tender_moment(p, 'at'), now());
  IF v_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'The response time cannot be in the future' USING ERRCODE = 'check_violation';
  END IF;
  IF v_at < ver.sent_at - interval '1 day' THEN
    RAISE EXCEPTION 'The response cannot be before the proposal was sent' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.proposal_set_note(v_note);
  IF v_outcome = 'accepted' THEN
    IF char_length(coalesce(public.org_text(p, 'accepted_by_name'), '')) < 2 THEN
      RAISE EXCEPTION 'Record who accepted the proposal' USING ERRCODE = 'check_violation';
    END IF;
    IF (v_at AT TIME ZONE 'Africa/Kampala')::date > ver.valid_until AND char_length(coalesce(v_note, '')) < 5 THEN
      RAISE EXCEPTION 'expired_needs_note' USING ERRCODE = 'check_violation',
        HINT = 'The price had expired when it was accepted. Add a note explaining why it still stands.';
    END IF;
    UPDATE public.proposals SET status = 'accepted', accepted_version = v.current_version, accepted_at = v_at,
      accepted_by_name = public.org_text(p, 'accepted_by_name'), accepted_by_title = public.org_text(p, 'accepted_by_title'),
      acceptance_note = v_note, updated_by = auth.uid()
    WHERE id = p_id;
  ELSIF v_outcome = 'declined' THEN
    IF public.org_text(p, 'reason') IS NULL THEN
      RAISE EXCEPTION 'Choose why the proposal was declined' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.proposals SET status = 'declined', declined_reason = public.org_text(p, 'reason'),
      declined_note = v_note, updated_by = auth.uid()
    WHERE id = p_id;
  ELSE
    RAISE EXCEPTION 'Choose accepted or declined' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM public.write_audit_log('proposal.' || v_outcome, 'proposals', p_id, NULL, NULL,
    jsonb_strip_nulls(jsonb_build_object('reference', v.reference, 'version', v.current_version, 'at', v_at,
      'total', ver.total, 'currency', v.currency, 'reason', public.org_text(p, 'reason'))));
END;
$$;

CREATE OR REPLACE FUNCTION public.withdraw_proposal(p_id UUID, p_reason TEXT, p_note TEXT DEFAULT NULL)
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
  IF public.proposal_is_terminal(v.status) THEN
    RAISE EXCEPTION 'This proposal is already closed' USING ERRCODE = 'check_violation';
  END IF;
  IF nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Choose why the proposal is withdrawn' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.proposal_set_note(p_note);
  UPDATE public.proposals SET status = 'withdrawn', withdrawn_reason = btrim(p_reason),
    withdrawn_note = nullif(left(btrim(coalesce(p_note, '')), 2000), ''), updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('proposal.withdrawn', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'from', v.status, 'reason', btrim(p_reason)));
END;
$$;

CREATE OR REPLACE FUNCTION public.assign_proposal_owner(p_id UUID, p_owner UUID, p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.proposal_lock(p_id);
  IF NOT public.is_admin() AND v.owner_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only the owner or an administrator can hand this proposal over' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_owner IS NULL THEN
    RAISE EXCEPTION 'Choose the new owner' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.proposal_set_note(p_note);
  UPDATE public.proposals SET owner_id = p_owner, updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.write_audit_log('proposal.owner_changed', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'from', v.owner_id, 'to', p_owner));
END;
$$;

CREATE OR REPLACE FUNCTION public.archive_proposal(p_id UUID, p_reason TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  IF char_length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason for archiving' USING ERRCODE = 'check_violation';
  END IF;
  v := public.proposal_lock(p_id);
  IF v.status = 'accepted' THEN
    RAISE EXCEPTION 'An accepted proposal stays on record; revoke the acceptance first if it was a mistake'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.proposals SET archived_at = now(), archived_by = auth.uid(), archive_reason = left(btrim(p_reason), 500),
    updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.write_audit_log('proposal.archived', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'reason', left(btrim(p_reason), 500)));
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_proposal(p_id UUID, p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  SELECT * INTO v FROM public.proposals WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Proposal not found' USING ERRCODE = 'no_data_found'; END IF;
  IF v.archived_at IS NULL THEN
    RAISE EXCEPTION 'This proposal is not archived' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.proposal_set_note(p_note);
  UPDATE public.proposals SET archived_at = NULL, archived_by = NULL, archive_reason = NULL, updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('proposal.restored', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference));
END;
$$;

-- 4. Downloads and the navigation count -------------------------------------------------------

-- Called by the PDF route before it renders; refuses anyone who may not read the
-- version, and audits the download (R11).
CREATE OR REPLACE FUNCTION public.record_proposal_download(p_id UUID, p_version INTEGER)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
  ver public.proposal_versions%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.proposals WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proposal not found' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO ver FROM public.proposal_versions WHERE proposal_id = p_id AND version = p_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proposal version not found' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (public.is_staff() OR public.proposal_version_visible_to_finance(ver.id)) THEN
    RAISE EXCEPTION 'You cannot download this proposal' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.write_audit_log('proposal.pdf_downloaded', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'version', p_version, 'approved', ver.approved_at IS NOT NULL));
END;
$$;

-- Admin: proposals awaiting approval. Everyone (admin and staff): own sent
-- proposals whose price expires within 7 days or has expired.
CREATE OR REPLACE FUNCTION public.proposal_attention_count()
RETURNS INTEGER
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE WHEN NOT public.is_staff() THEN 0 ELSE (
    (SELECT count(*) FROM public.proposals p WHERE public.is_admin() AND p.status = 'in_review' AND p.archived_at IS NULL)
    + (SELECT count(*) FROM public.proposals p JOIN public.proposal_versions v
         ON v.proposal_id = p.id AND v.version = p.current_version
       WHERE p.owner_id = auth.uid() AND p.status = 'sent' AND p.archived_at IS NULL
         AND v.valid_until <= public.proposal_today() + 7)
  )::int END
$$;

-- 5. Grants ----------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.proposal_lock(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_set_note(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_is_editor(public.proposals) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_assert_editor(public.proposals) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_assert_status(public.proposals, TEXT[], TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_version_row(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_compute_totals(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_assert_ready(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_write_items(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proposal_today() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.proposal_today() TO authenticated;

REVOKE ALL ON FUNCTION public.create_proposal(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_proposal(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.replace_proposal_items(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.copy_package_into_proposal(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.submit_proposal(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.return_proposal(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.approve_proposal(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_proposal_sent(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.revise_proposal(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_proposal_response(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.withdraw_proposal(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assign_proposal_owner(UUID, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_proposal(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.restore_proposal(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_proposal_download(UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.proposal_attention_count() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_proposal(JSONB), public.save_proposal(UUID, JSONB),
  public.replace_proposal_items(UUID, JSONB), public.copy_package_into_proposal(UUID, UUID),
  public.submit_proposal(UUID, TEXT), public.return_proposal(UUID, TEXT), public.approve_proposal(UUID, TEXT),
  public.record_proposal_sent(UUID, JSONB), public.revise_proposal(UUID, TEXT), public.record_proposal_response(UUID, JSONB),
  public.withdraw_proposal(UUID, TEXT, TEXT), public.assign_proposal_owner(UUID, UUID, TEXT),
  public.archive_proposal(UUID, TEXT), public.restore_proposal(UUID, TEXT),
  public.record_proposal_download(UUID, INTEGER), public.proposal_attention_count()
  TO authenticated;

COMMIT;
