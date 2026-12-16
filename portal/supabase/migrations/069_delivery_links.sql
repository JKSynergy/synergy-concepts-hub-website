-- ============================================================================
-- Migration 069: Links from delivery records to the pipeline, and the handover
-- (Client Acquisition, Phase 6)
-- SCH Portal / Synergy Concepts Hub
--
--   bookings.opportunity_id               a booking (and so its Capture Films
--                                         quotations) belongs to an opportunity (R22)
--   projects.opportunity_id, .proposal_id what a win became
--   service_agreements.opportunity_id, .proposal_id
--   invoices                              unchanged: a draft invoice made by the
--                                         handover is linked through project_id (R17)
--
-- The new columns are nullable and can only be set by the functions below
-- (never changed once set), and are checked against the client account's
-- organisation. A won opportunity cannot be reopened while a project or
-- agreement links to it or it has an accepted proposal (R21); this is a trigger,
-- so Phase 3's reopen_opportunity is not replaced.
--
-- Administrator only:
--   start_delivery_from_proposal  the handover (§10): draft project and/or draft
--                                 agreement and/or draft invoice from an accepted
--                                 proposal, for an EXISTING client account (R15),
--                                 in one transaction. It never creates an account,
--                                 sends a message, issues an invoice, activates an
--                                 agreement or changes organization_businesses.
--   revoke_proposal_acceptance    accepted → sent, only before any handover (R20)
-- Staff:
--   set_booking_opportunity       link or unlink a booking and an opportunity
--
-- Reversed by down/069_delivery_links.down.sql, which refuses while any link is set.
-- ============================================================================

BEGIN;

-- 1. Columns ---------------------------------------------------------------------------------
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS opportunity_id UUID NULL REFERENCES public.opportunities(id) ON DELETE RESTRICT;
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS opportunity_id UUID NULL REFERENCES public.opportunities(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS proposal_id UUID NULL REFERENCES public.proposals(id) ON DELETE RESTRICT;
ALTER TABLE public.service_agreements
  ADD COLUMN IF NOT EXISTS opportunity_id UUID NULL REFERENCES public.opportunities(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS proposal_id UUID NULL REFERENCES public.proposals(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS bookings_opportunity_idx ON public.bookings (opportunity_id) WHERE opportunity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS projects_opportunity_idx ON public.projects (opportunity_id) WHERE opportunity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS projects_proposal_idx ON public.projects (proposal_id) WHERE proposal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS service_agreements_opportunity_idx ON public.service_agreements (opportunity_id)
  WHERE opportunity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS service_agreements_proposal_idx ON public.service_agreements (proposal_id)
  WHERE proposal_id IS NOT NULL;

-- 2. Guards on the new columns ----------------------------------------------------------------

-- Projects and agreements: the links are written only by the handover (setting
-- app.delivery_link), never changed once set, and must match the client account.
CREATE OR REPLACE FUNCTION public.guard_delivery_links()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allowed BOOLEAN := coalesce(current_setting('app.delivery_link', true), '') = 'on';
  v_client_org UUID;
  v_prop public.proposals%ROWTYPE;
  v_opp_org UUID;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.opportunity_id IS NOT DISTINCT FROM OLD.opportunity_id AND NEW.proposal_id IS NOT DISTINCT FROM OLD.proposal_id
       AND NEW.client_id IS NOT DISTINCT FROM OLD.client_id THEN
      RETURN NEW;
    END IF;
    IF (OLD.opportunity_id IS NOT NULL AND NEW.opportunity_id IS DISTINCT FROM OLD.opportunity_id)
       OR (OLD.proposal_id IS NOT NULL AND NEW.proposal_id IS DISTINCT FROM OLD.proposal_id) THEN
      RAISE EXCEPTION 'The opportunity and proposal a record came from cannot change' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.opportunity_id IS NOT NULL OR NEW.proposal_id IS NOT NULL) AND NEW.client_id IS DISTINCT FROM OLD.client_id THEN
      RAISE EXCEPTION 'The client of a record that came from a proposal cannot change' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.opportunity_id IS NULL AND NEW.proposal_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Links to opportunities and proposals are set by the handover only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT organization_id INTO v_client_org FROM public.profiles WHERE id = NEW.client_id;
  IF NEW.proposal_id IS NOT NULL THEN
    SELECT * INTO v_prop FROM public.proposals WHERE id = NEW.proposal_id;
    IF NOT FOUND OR v_prop.status <> 'accepted' THEN
      RAISE EXCEPTION 'Only an accepted proposal can lead to a project or agreement' USING ERRCODE = 'check_violation';
    END IF;
    IF v_client_org IS DISTINCT FROM v_prop.organization_id THEN
      RAISE EXCEPTION 'The client account must belong to the proposal''s organisation' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.opportunity_id IS DISTINCT FROM v_prop.opportunity_id THEN
      RAISE EXCEPTION 'The opportunity must be the proposal''s opportunity' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.opportunity_id IS NOT NULL THEN
    SELECT organization_id INTO v_opp_org FROM public.opportunities WHERE id = NEW.opportunity_id;
    IF v_client_org IS DISTINCT FROM v_opp_org THEN
      RAISE EXCEPTION 'The client account must belong to the opportunity''s organisation' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS projects_guard_delivery_links ON public.projects;
CREATE TRIGGER projects_guard_delivery_links BEFORE INSERT OR UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.guard_delivery_links();
DROP TRIGGER IF EXISTS service_agreements_guard_delivery_links ON public.service_agreements;
CREATE TRIGGER service_agreements_guard_delivery_links BEFORE INSERT OR UPDATE ON public.service_agreements
  FOR EACH ROW EXECUTE FUNCTION public.guard_delivery_links();

-- Bookings: the opportunity link is set only through set_booking_opportunity.
CREATE OR REPLACE FUNCTION public.guard_booking_opportunity()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.opportunity_id IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.opportunity_id IS DISTINCT FROM OLD.opportunity_id) THEN
    IF coalesce(current_setting('app.booking_link', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Link a booking to an opportunity from the opportunity page' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS bookings_guard_opportunity ON public.bookings;
CREATE TRIGGER bookings_guard_opportunity BEFORE INSERT OR UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.guard_booking_opportunity();

-- R21: a won opportunity stays won while delivery records or an accepted proposal
-- refer to it. Checked on the row, so every path (reopen_opportunity included) obeys.
CREATE OR REPLACE FUNCTION public.guard_opportunity_delivery()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.stage = 'won' AND NEW.stage IS DISTINCT FROM 'won' AND (
    EXISTS (SELECT 1 FROM public.projects WHERE opportunity_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.service_agreements WHERE opportunity_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.proposals WHERE opportunity_id = OLD.id AND status = 'accepted')
  ) THEN
    RAISE EXCEPTION 'delivery_started' USING ERRCODE = 'check_violation',
      HINT = 'Delivery records or an accepted proposal refer to this won opportunity, so it cannot be reopened.';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS opportunities_guard_delivery ON public.opportunities;
CREATE TRIGGER opportunities_guard_delivery BEFORE UPDATE OF stage ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION public.guard_opportunity_delivery();

-- 3. Functions ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_booking_opportunity(p_booking UUID, p_opportunity UUID)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  b public.bookings%ROWTYPE;
  v_opp public.opportunities%ROWTYPE;
  v_client_org UUID;
BEGIN
  PERFORM public.org_assert_staff();
  SELECT * INTO b FROM public.bookings WHERE id = p_booking FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'no_data_found'; END IF;
  IF p_opportunity IS NOT NULL THEN
    SELECT * INTO v_opp FROM public.opportunities WHERE id = p_opportunity;
    IF NOT FOUND THEN RAISE EXCEPTION 'Opportunity not found' USING ERRCODE = 'no_data_found'; END IF;
    IF b.client_id IS NOT NULL THEN
      SELECT organization_id INTO v_client_org FROM public.profiles WHERE id = b.client_id;
      IF v_client_org IS NOT NULL AND v_client_org <> v_opp.organization_id THEN
        RAISE EXCEPTION 'The booking''s client belongs to another organisation' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  IF b.opportunity_id IS NOT DISTINCT FROM p_opportunity THEN
    RETURN;
  END IF;
  PERFORM set_config('app.booking_link', 'on', true);
  UPDATE public.bookings SET opportunity_id = p_opportunity WHERE id = p_booking;
  PERFORM set_config('app.booking_link', '', true);
  PERFORM public.write_audit_log('booking.opportunity_linked', 'bookings', p_booking,
    jsonb_build_object('opportunity_id', b.opportunity_id), jsonb_build_object('opportunity_id', p_opportunity), NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_proposal_acceptance(p_id UUID, p_reason TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  IF char_length(btrim(coalesce(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Give a reason of at least 10 characters' USING ERRCODE = 'check_violation';
  END IF;
  v := public.proposal_lock(p_id);
  IF v.status <> 'accepted' THEN
    RAISE EXCEPTION 'This proposal is not accepted' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.projects WHERE proposal_id = p_id)
     OR EXISTS (SELECT 1 FROM public.service_agreements WHERE proposal_id = p_id)
     OR EXISTS (SELECT 1 FROM public.proposal_history WHERE proposal_id = p_id AND event = 'handover') THEN
    RAISE EXCEPTION 'Delivery records were created from this proposal, so its acceptance stands'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.proposal_set_note(p_reason);
  PERFORM set_config('app.proposal_revoke', 'on', true);
  UPDATE public.proposals SET status = 'sent', accepted_version = NULL, accepted_at = NULL, accepted_by_name = NULL,
    accepted_by_title = NULL, acceptance_note = NULL, status_note = left(btrim(p_reason), 2000), updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM set_config('app.proposal_revoke', '', true);
  PERFORM public.write_audit_log('proposal.acceptance_revoked', 'proposals', p_id,
    jsonb_build_object('accepted_version', v.accepted_version, 'accepted_at', v.accepted_at,
      'accepted_by_name', v.accepted_by_name), NULL,
    jsonb_build_object('reference', v.reference, 'reason', left(btrim(p_reason), 500)));
END;
$$;

-- The handover (§10). p: {
--   link_organization: bool,                       link an unlinked client account (R16)
--   project:   {title?, description?, start_date?, target_date?}   or absent
--   agreement: {name?, start_date, billing_cycle?}                 or absent
--   invoice:   {due_date?}                                         or absent (needs a project)
-- }
CREATE OR REPLACE FUNCTION public.start_delivery_from_proposal(p_id UUID, p_client UUID, p JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.proposals%ROWTYPE;
  ver public.proposal_versions%ROWTYPE;
  prof public.profiles%ROWTYPE;
  v_items JSONB;
  v_net NUMERIC(16, 2);
  v_project UUID;
  v_agreement UUID;
  v_charge UUID;
  v_invoice UUID;
  v_invoice_number TEXT;
  v_cycle TEXT;
  v_start DATE;
  v_result JSONB := '{}'::jsonb;
  v_created TEXT[] := ARRAY[]::TEXT[];
BEGIN
  PERFORM public.org_assert_admin();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid handover details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT (p ? 'project' OR p ? 'agreement' OR p ? 'invoice') THEN
    RAISE EXCEPTION 'Choose at least one record to create' USING ERRCODE = 'check_violation';
  END IF;
  v := public.proposal_lock(p_id);
  IF v.status <> 'accepted' THEN
    RAISE EXCEPTION 'Only an accepted proposal can be handed over to delivery' USING ERRCODE = 'check_violation';
  END IF;
  ver := public.proposal_version_row(p_id, v.accepted_version);

  -- The client account must already exist (R15). Nothing here creates one.
  SELECT * INTO prof FROM public.profiles WHERE id = p_client FOR UPDATE;
  IF NOT FOUND OR prof.role <> 'client' OR prof.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Choose an existing, active client account' USING ERRCODE = 'check_violation';
  END IF;
  IF prof.organization_id IS NULL THEN
    IF NOT coalesce(public.tender_bool(p, 'link_organization'), false) THEN
      RAISE EXCEPTION 'link_needed' USING ERRCODE = 'check_violation',
        HINT = 'This client account is not linked to the organisation. Tick the option to link it, or choose another account.';
    END IF;
    PERFORM public.link_client_to_organization(p_client, v.organization_id, false);
    v_created := array_append(v_created, 'organisation link');
  ELSIF prof.organization_id <> v.organization_id THEN
    RAISE EXCEPTION 'This client account belongs to another organisation' USING ERRCODE = 'check_violation';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('section', i.section, 'description', i.description, 'detail', i.detail,
           'quantity', i.quantity, 'unit', i.unit, 'unit_price', i.unit_price, 'kind', i.kind) ORDER BY i.position), '[]')
  INTO v_items FROM public.proposal_items i WHERE i.version_id = ver.id;
  v_net := ver.subtotal - ver.discount_total;

  PERFORM set_config('app.delivery_link', 'on', true);

  IF p ? 'project' THEN
    IF EXISTS (SELECT 1 FROM public.projects WHERE proposal_id = p_id) THEN
      RAISE EXCEPTION 'A project was already created from this proposal' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO public.projects (client_id, title, description, status, start_date, target_date, opportunity_id, proposal_id)
    VALUES (p_client, coalesce(public.org_text(p -> 'project', 'title'), v.title),
      coalesce(public.org_text(p -> 'project', 'description'), ver.summary), 'quoted',
      public.tender_date(p -> 'project', 'start_date'), public.tender_date(p -> 'project', 'target_date'),
      v.opportunity_id, p_id)
    RETURNING id INTO v_project;
    v_result := v_result || jsonb_build_object('project_id', v_project);
    v_created := array_append(v_created, 'project');
  END IF;

  IF p ? 'agreement' THEN
    IF EXISTS (SELECT 1 FROM public.service_agreements WHERE proposal_id = p_id) THEN
      RAISE EXCEPTION 'An agreement was already created from this proposal' USING ERRCODE = 'check_violation';
    END IF;
    v_start := public.tender_date(p -> 'agreement', 'start_date');
    IF v_start IS NULL THEN
      RAISE EXCEPTION 'Choose the agreement''s start date' USING ERRCODE = 'check_violation';
    END IF;
    v_cycle := coalesce(public.org_text(p -> 'agreement', 'billing_cycle'), 'monthly');
    IF v_cycle NOT IN ('monthly', 'quarterly', 'semi_annual', 'annual') THEN
      RAISE EXCEPTION 'Choose a billing cycle' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO public.service_agreements (client_id, name, service_type, status, start_date, billing_cycle,
      payment_timing, contract_reference, scope_included, scope_excluded, opportunity_id, proposal_id)
    VALUES (p_client, coalesce(public.org_text(p -> 'agreement', 'name'), v.title), 'custom', 'draft', v_start, v_cycle,
      'month_end', v.reference || ' Rev ' || v.accepted_version, ver.scope_included, ver.scope_excluded,
      v.opportunity_id, p_id)
    RETURNING id INTO v_agreement;
    INSERT INTO public.recurring_charges (agreement_id, name, description, amount, currency, billing_cycle, payment_timing,
      start_date)
    VALUES (v_agreement, coalesce(public.org_text(p -> 'agreement', 'name'), v.title),
      'From ' || v.reference || ' Rev ' || v.accepted_version, v_net, v.currency, v_cycle, 'month_end', v_start)
    RETURNING id INTO v_charge;
    PERFORM public.replace_recurring_charge_items(v_charge, v_items, NULL);
    v_result := v_result || jsonb_build_object('agreement_id', v_agreement);
    v_created := array_append(v_created, 'agreement');
  END IF;

  IF p ? 'invoice' THEN
    v_project := coalesce(v_project, (SELECT id FROM public.projects WHERE proposal_id = p_id));
    IF v_project IS NULL THEN
      RAISE EXCEPTION 'A draft invoice needs the project created from this proposal' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.proposal_history WHERE proposal_id = p_id AND event = 'delivery_record_created'
               AND new_value ->> 'kind' = 'invoice') THEN
      RAISE EXCEPTION 'A draft invoice was already created from this proposal' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO public.invoices (client_id, project_id, status, currency, tax_rate, due_date, notes, document_style)
    VALUES (p_client, v_project, 'draft', v.currency, ver.tax_rate, public.tender_date(p -> 'invoice', 'due_date'),
      'Prepared from accepted proposal ' || v.reference || ' Rev ' || v.accepted_version || '.', 'standard')
    RETURNING id, invoice_number INTO v_invoice, v_invoice_number;
    INSERT INTO public.invoice_line_items (invoice_id, description, quantity, unit_price, section, detail, unit, position, kind)
    SELECT v_invoice, e ->> 'description', (e ->> 'quantity')::numeric, (e ->> 'unit_price')::numeric,
      e ->> 'section', e ->> 'detail', e ->> 'unit', (o - 1)::int, e ->> 'kind'
    FROM jsonb_array_elements(v_items) WITH ORDINALITY AS x(e, o);
    v_result := v_result || jsonb_build_object('invoice_id', v_invoice, 'invoice_number', v_invoice_number);
    v_created := array_append(v_created, 'draft invoice');
  END IF;

  PERFORM set_config('app.delivery_link', '', true);

  INSERT INTO public.proposal_history (proposal_id, version, event, new_value, actor_id)
  VALUES (p_id, v.accepted_version, 'handover', jsonb_build_object('client_id', p_client,
    'created', to_jsonb(v_created)) || v_result, auth.uid());
  IF v_project IS NOT NULL AND p ? 'project' THEN
    INSERT INTO public.proposal_history (proposal_id, version, event, new_value, actor_id)
    VALUES (p_id, v.accepted_version, 'delivery_record_created', jsonb_build_object('kind', 'project', 'id', v_project),
      auth.uid());
  END IF;
  IF v_agreement IS NOT NULL THEN
    INSERT INTO public.proposal_history (proposal_id, version, event, new_value, actor_id)
    VALUES (p_id, v.accepted_version, 'delivery_record_created', jsonb_build_object('kind', 'agreement', 'id', v_agreement),
      auth.uid());
  END IF;
  IF v_invoice IS NOT NULL THEN
    INSERT INTO public.proposal_history (proposal_id, version, event, new_value, actor_id)
    VALUES (p_id, v.accepted_version, 'delivery_record_created', jsonb_build_object('kind', 'invoice', 'id', v_invoice,
      'number', v_invoice_number), auth.uid());
  END IF;

  PERFORM public.write_audit_log('proposal.handover', 'proposals', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'version', v.accepted_version, 'client_id', p_client,
      'created', to_jsonb(v_created)) || v_result);
  RETURN v_result;
END;
$$;

-- 4. Grants ----------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.guard_delivery_links() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_booking_opportunity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_opportunity_delivery() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_booking_opportunity(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.revoke_proposal_acceptance(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.start_delivery_from_proposal(UUID, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_booking_opportunity(UUID, UUID), public.revoke_proposal_acceptance(UUID, TEXT),
  public.start_delivery_from_proposal(UUID, UUID, JSONB) TO authenticated;

COMMIT;
