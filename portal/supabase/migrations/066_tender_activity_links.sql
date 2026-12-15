-- ============================================================================
-- Migration 066: Link Phase 4 activities to tenders (Client Acquisition, Phase 5)
-- SCH Portal / Synergy Concepts Hub
--
-- Decision T11: an activity (a logged interaction or a planned follow-up) can be
-- linked to a tender, as it already can to contacts, sales leads and
-- opportunities. A tender link belongs to the activity's organisation (the
-- issuer), like every other link.
--
--   * activity_links gains tender_id; exactly one target per link, as before.
--   * activity_history.link_kind accepts 'tender'.
--   * These Phase 4 functions are replaced with the same names, arguments and
--     results; only the tender handling is added, everything else is unchanged:
--       guard_activity, guard_activity_link, record_activity_link_history (060)
--       activity_create, set_activity_links, complete_activity,
--       activity_ids_for, activity_summaries (062)
--
-- No existing row changes. No follow-up is ever created automatically: the
-- tender page's "Plan follow-ups" helper only suggests them (plan §12.3).
-- Reversed by down/066_tender_activity_links.down.sql (refused while any
-- activity has ever been linked to a tender).
-- ============================================================================

BEGIN;

-- 1. Links and history -------------------------------------------------------------------------------
ALTER TABLE public.activity_links ADD COLUMN IF NOT EXISTS tender_id UUID NULL
  REFERENCES public.tenders(id) ON DELETE RESTRICT;
ALTER TABLE public.activity_links DROP CONSTRAINT IF EXISTS activity_links_one_target;
ALTER TABLE public.activity_links ADD CONSTRAINT activity_links_one_target
  CHECK (num_nonnulls(contact_id, sales_lead_id, opportunity_id, tender_id) = 1);
CREATE UNIQUE INDEX IF NOT EXISTS activity_links_tender_uq ON public.activity_links (activity_id, tender_id)
  WHERE tender_id IS NOT NULL AND removed_at IS NULL;
CREATE INDEX IF NOT EXISTS activity_links_tender_idx ON public.activity_links (tender_id) WHERE tender_id IS NOT NULL;

ALTER TABLE public.activity_history DROP CONSTRAINT IF EXISTS activity_history_link_kind_check;
ALTER TABLE public.activity_history ADD CONSTRAINT activity_history_link_kind_check
  CHECK (link_kind IN ('contact', 'sales_lead', 'opportunity', 'tender'));

-- 2. Triggers (060) -------------------------------------------------------------------------------------

-- As in 060; setting the organisation later also checks tender links.
CREATE OR REPLACE FUNCTION public.guard_activity()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.due_at := public.activity_due_at(NEW.due_on, NEW.due_time);
  IF TG_OP = 'UPDATE' THEN
    IF NEW.reference <> OLD.reference OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at <> OLD.created_at OR NEW.follows_activity_id IS DISTINCT FROM OLD.follows_activity_id
       OR NEW.kind <> OLD.kind THEN
      RAISE EXCEPTION 'The reference, kind, creator and follow-up chain of an activity cannot change'
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status <> 'planned' AND NEW.status = 'planned'
       AND coalesce(current_setting('app.activity_reopen', true), '') <> 'on' THEN
      RAISE EXCEPTION 'A completed or cancelled activity can only be reopened, with a reason'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (OLD.status = 'completed' AND NEW.status = 'cancelled') OR (OLD.status = 'cancelled' AND NEW.status = 'completed') THEN
      RAISE EXCEPTION 'A completed activity cannot be cancelled, and a cancelled one cannot be completed'
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.organization_id IS NOT NULL AND NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
      RAISE EXCEPTION 'The organisation of an activity cannot change once set' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.owner_id IS DISTINCT FROM OLD.owner_id) AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW.owner_id AND p.role IN ('admin', 'staff') AND p.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The owner must be an active Synergy team member' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.organization_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.organization_id IS DISTINCT FROM OLD.organization_id) THEN
    IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = NEW.organization_id AND o.archived_at IS NULL) THEN
      RAISE EXCEPTION 'Organisation not found or archived' USING ERRCODE = 'check_violation';
    END IF;
    -- Setting the organisation later (a lead that had none): existing links must fit it.
    IF TG_OP = 'UPDATE' AND EXISTS (
      SELECT 1 FROM public.activity_links k
      LEFT JOIN public.organization_contacts c ON c.id = k.contact_id
      LEFT JOIN public.sales_leads l ON l.id = k.sales_lead_id
      LEFT JOIN public.opportunities o ON o.id = k.opportunity_id
      LEFT JOIN public.tenders t ON t.id = k.tender_id
      WHERE k.activity_id = NEW.id AND k.removed_at IS NULL
        AND coalesce(c.organization_id, l.organization_id, o.organization_id, t.organization_id)
          IS DISTINCT FROM NEW.organization_id
    ) THEN
      RAISE EXCEPTION 'Every linked contact, lead and opportunity must belong to the activity''s organisation'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.follows_activity_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.activities a WHERE a.id = NEW.follows_activity_id
  ) THEN
    RAISE EXCEPTION 'The earlier activity was not found' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- As in 060, plus tenders: not archived, and issued by the activity's organisation.
CREATE OR REPLACE FUNCTION public.guard_activity_link()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID;
  v_target_org UUID;
  v_archived TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.activity_id <> OLD.activity_id OR NEW.contact_id IS DISTINCT FROM OLD.contact_id
       OR NEW.sales_lead_id IS DISTINCT FROM OLD.sales_lead_id OR NEW.opportunity_id IS DISTINCT FROM OLD.opportunity_id
       OR NEW.tender_id IS DISTINCT FROM OLD.tender_id
       OR NEW.created_at <> OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL THEN
      RAISE EXCEPTION 'A link can only be marked removed, once' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT organization_id INTO v_org FROM public.activities WHERE id = NEW.activity_id;
  IF NEW.contact_id IS NOT NULL THEN
    SELECT organization_id, archived_at INTO v_target_org, v_archived FROM public.organization_contacts WHERE id = NEW.contact_id;
  ELSIF NEW.sales_lead_id IS NOT NULL THEN
    SELECT organization_id, archived_at INTO v_target_org, v_archived FROM public.sales_leads WHERE id = NEW.sales_lead_id;
  ELSIF NEW.opportunity_id IS NOT NULL THEN
    SELECT organization_id, NULL INTO v_target_org, v_archived FROM public.opportunities WHERE id = NEW.opportunity_id;
  ELSE
    SELECT organization_id, archived_at INTO v_target_org, v_archived FROM public.tenders WHERE id = NEW.tender_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked record not found' USING ERRCODE = 'check_violation';
  END IF;
  IF v_archived IS NOT NULL THEN
    IF NEW.tender_id IS NOT NULL THEN
      RAISE EXCEPTION 'An archived tender cannot be linked to an activity' USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'An archived contact or lead cannot be linked to an activity' USING ERRCODE = 'check_violation';
  END IF;
  IF v_target_org IS DISTINCT FROM v_org THEN
    IF NEW.tender_id IS NOT NULL THEN
      RAISE EXCEPTION 'A linked tender must be issued by the activity''s organisation' USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'Every linked contact, lead and opportunity must belong to the activity''s organisation'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_activity_link_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.activity_history (activity_id, event, link_kind, link_id, actor_id)
  VALUES (NEW.activity_id,
    CASE WHEN TG_OP = 'INSERT' THEN 'link_added' ELSE 'link_removed' END,
    CASE WHEN NEW.contact_id IS NOT NULL THEN 'contact' WHEN NEW.sales_lead_id IS NOT NULL THEN 'sales_lead'
         WHEN NEW.opportunity_id IS NOT NULL THEN 'opportunity' ELSE 'tender' END,
    coalesce(NEW.contact_id, NEW.sales_lead_id, NEW.opportunity_id, NEW.tender_id), auth.uid());
  RETURN NEW;
END;
$$;

-- 3. Functions (062) ---------------------------------------------------------------------------------

-- As in 062, plus p.tenders[]; the organisation also follows from a linked tender.
CREATE OR REPLACE FUNCTION public.activity_create(p JSONB, p_follows UUID)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status TEXT := coalesce(public.org_text(p, 'status'), 'planned');
  v_kind TEXT := public.org_text(p, 'kind');
  v_contacts UUID[] := public.activity_uuid_array(p, 'contacts');
  v_leads UUID[] := public.activity_uuid_array(p, 'leads');
  v_opps UUID[] := public.activity_uuid_array(p, 'opportunities');
  v_tenders UUID[] := public.activity_uuid_array(p, 'tenders');
  v_org UUID;
  v_business TEXT := public.org_text(p, 'business');
  v_owner UUID;
  v_due_on DATE;
  v_due_time TIME;
  v_occurred TIMESTAMPTZ;
  v_new public.activities%ROWTYPE;
  v_next_for TEXT;
BEGIN
  IF v_status NOT IN ('planned', 'completed') THEN
    RAISE EXCEPTION 'Record what happened, or plan a follow-up' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('call', 'meeting', 'email', 'note', 'task', 'other') THEN
    RAISE EXCEPTION 'Choose the kind of activity' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_kind = 'note' AND v_status = 'planned' THEN
    RAISE EXCEPTION 'A note records something; plan a task or call instead' USING ERRCODE = 'check_violation';
  END IF;
  IF char_length(coalesce(public.org_text(p, 'subject'), '')) < 3 THEN
    RAISE EXCEPTION 'Describe the activity in a few words' USING ERRCODE = 'check_violation';
  END IF;
  BEGIN
    v_org := nullif(p ->> 'organization_id', '')::uuid;
    v_owner := coalesce(nullif(p ->> 'owner_id', '')::uuid, auth.uid());
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Invalid organisation or owner' USING ERRCODE = 'invalid_parameter_value';
  END;
  -- The organisation follows from the linked records when not given.
  IF v_org IS NULL THEN
    SELECT organization_id INTO v_org FROM public.tenders WHERE id = ANY (v_tenders) LIMIT 1;
  END IF;
  IF v_org IS NULL THEN
    SELECT organization_id INTO v_org FROM public.opportunities WHERE id = ANY (v_opps) LIMIT 1;
  END IF;
  IF v_org IS NULL THEN
    SELECT organization_id INTO v_org FROM public.sales_leads WHERE id = ANY (v_leads) AND organization_id IS NOT NULL LIMIT 1;
  END IF;
  IF v_org IS NULL THEN
    SELECT organization_id INTO v_org FROM public.organization_contacts WHERE id = ANY (v_contacts) LIMIT 1;
  END IF;
  IF v_business IS NULL AND cardinality(v_opps) = 1 THEN
    SELECT business INTO v_business FROM public.opportunities WHERE id = v_opps[1];
  END IF;
  IF v_business IS NULL AND cardinality(v_opps) = 0 AND cardinality(v_tenders) = 1 THEN
    SELECT business INTO v_business FROM public.tender_businesses
    WHERE tender_id = v_tenders[1] AND is_lead AND removed_at IS NULL;
  END IF;
  PERFORM public.org_assert_owner(v_owner);

  IF v_status = 'planned' THEN
    v_due_on := public.activity_date(p, 'due_on');
    v_due_time := public.activity_time_of_day(p ->> 'due_time');
    PERFORM public.activity_check_due(v_due_on, v_due_time);
  ELSE
    v_occurred := coalesce(public.activity_moment(p, 'occurred_at'), now());
    PERFORM public.activity_check_occurred(v_occurred);
  END IF;

  PERFORM public.activity_set_note(NULL);
  INSERT INTO public.activities (
    reference, kind, direction, status, subject, details, organization_id, business, owner_id, priority,
    due_on, due_time, starts_at, ends_at, occurred_at, outcome, completed_at, completed_by,
    follows_activity_id, created_by, updated_by)
  VALUES (
    public.next_document_number('activity', 'ACT'), v_kind, public.org_text(p, 'direction'), v_status,
    public.org_text(p, 'subject'), public.org_text(p, 'details'), v_org, v_business, v_owner,
    coalesce(public.org_text(p, 'priority'), 'normal'),
    v_due_on, v_due_time, public.activity_moment(p, 'starts_at'), public.activity_moment(p, 'ends_at'),
    v_occurred, public.org_text(p, 'outcome'),
    CASE WHEN v_status = 'completed' THEN now() END, CASE WHEN v_status = 'completed' THEN auth.uid() END,
    p_follows, auth.uid(), auth.uid())
  RETURNING * INTO v_new;

  INSERT INTO public.activity_links (activity_id, contact_id, created_by) SELECT v_new.id, x, auth.uid() FROM unnest(v_contacts) x;
  INSERT INTO public.activity_links (activity_id, sales_lead_id, created_by) SELECT v_new.id, x, auth.uid() FROM unnest(v_leads) x;
  INSERT INTO public.activity_links (activity_id, opportunity_id, created_by) SELECT v_new.id, x, auth.uid() FROM unnest(v_opps) x;
  INSERT INTO public.activity_links (activity_id, tender_id, created_by) SELECT v_new.id, x, auth.uid() FROM unnest(v_tenders) x;

  IF p ? 'next_action_for' AND jsonb_typeof(p -> 'next_action_for') = 'object' THEN
    IF v_status <> 'planned' THEN
      RAISE EXCEPTION 'Only a planned follow-up can become the next action' USING ERRCODE = 'check_violation';
    END IF;
    v_next_for := public.activity_apply_next_action(v_new.id, p -> 'next_action_for', v_new.subject, v_due_on);
  END IF;

  IF v_owner <> auth.uid() AND v_status = 'planned' THEN
    PERFORM public.activity_notify(v_owner, v_new.id, 'assigned');
  END IF;
  PERFORM public.write_audit_log('activity.created', 'activities', v_new.id, NULL, NULL,
    jsonb_build_object('reference', v_new.reference, 'kind', v_kind, 'status', v_status, 'owner', v_owner,
      'organization_id', v_org, 'follows', p_follows,
      'links', jsonb_build_object('contacts', cardinality(v_contacts), 'leads', cardinality(v_leads),
        'opportunities', cardinality(v_opps), 'tenders', cardinality(v_tenders)),
      'next_action_set_on', v_next_for));
  RETURN v_new.id;
END;
$$;

-- As in 062, plus p.tenders[] (still at most 20 links in all).
CREATE OR REPLACE FUNCTION public.set_activity_links(p_id UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.activities%ROWTYPE;
  v_contacts UUID[] := public.activity_uuid_array(p, 'contacts');
  v_leads UUID[] := public.activity_uuid_array(p, 'leads');
  v_opps UUID[] := public.activity_uuid_array(p, 'opportunities');
  v_tenders UUID[] := public.activity_uuid_array(p, 'tenders');
  v_added INT := 0;
  v_removed INT := 0;
  n INT;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.activity_lock(p_id);
  PERFORM public.activity_assert_can_edit(v);
  IF cardinality(v_contacts) + cardinality(v_leads) + cardinality(v_opps) + cardinality(v_tenders) > 20 THEN
    RAISE EXCEPTION 'Link at most 20 records' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.activity_links SET removed_at = now(), removed_by = auth.uid()
  WHERE activity_id = p_id AND removed_at IS NULL
    AND NOT (coalesce(contact_id = ANY (v_contacts), false) OR coalesce(sales_lead_id = ANY (v_leads), false)
             OR coalesce(opportunity_id = ANY (v_opps), false) OR coalesce(tender_id = ANY (v_tenders), false));
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  INSERT INTO public.activity_links (activity_id, contact_id, created_by)
  SELECT p_id, x, auth.uid() FROM unnest(v_contacts) x
  WHERE NOT EXISTS (SELECT 1 FROM public.activity_links k WHERE k.activity_id = p_id AND k.contact_id = x AND k.removed_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added + n;
  INSERT INTO public.activity_links (activity_id, sales_lead_id, created_by)
  SELECT p_id, x, auth.uid() FROM unnest(v_leads) x
  WHERE NOT EXISTS (SELECT 1 FROM public.activity_links k WHERE k.activity_id = p_id AND k.sales_lead_id = x AND k.removed_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added + n;
  INSERT INTO public.activity_links (activity_id, opportunity_id, created_by)
  SELECT p_id, x, auth.uid() FROM unnest(v_opps) x
  WHERE NOT EXISTS (SELECT 1 FROM public.activity_links k WHERE k.activity_id = p_id AND k.opportunity_id = x AND k.removed_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added + n;
  INSERT INTO public.activity_links (activity_id, tender_id, created_by)
  SELECT p_id, x, auth.uid() FROM unnest(v_tenders) x
  WHERE NOT EXISTS (SELECT 1 FROM public.activity_links k WHERE k.activity_id = p_id AND k.tender_id = x AND k.removed_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added + n;
  IF v_added + v_removed > 0 THEN
    PERFORM public.write_audit_log('activity.links_changed', 'activities', p_id, NULL, NULL,
      jsonb_build_object('reference', v.reference, 'added', v_added, 'removed', v_removed));
  END IF;
END;
$$;

-- As in 062; the next follow-up also keeps the tender links.
CREATE OR REPLACE FUNCTION public.complete_activity(p_id UUID, p JSONB)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.activities%ROWTYPE;
  v_occurred TIMESTAMPTZ := coalesce(public.activity_moment(p, 'occurred_at'), now());
  v_next JSONB;
  v_next_id UUID;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.activity_lock(p_id);
  PERFORM public.activity_assert_owner_or_admin(v);
  PERFORM public.activity_assert_planned(v);
  PERFORM public.activity_check_occurred(v_occurred);
  IF v.kind IN ('call', 'meeting') AND char_length(coalesce(public.org_text(p, 'outcome'), '')) < 2 THEN
    RAISE EXCEPTION 'Record the outcome of the call or meeting' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.activity_set_note(NULL);
  UPDATE public.activities SET status = 'completed', outcome = coalesce(public.org_text(p, 'outcome'), outcome),
    occurred_at = v_occurred, completed_at = now(), completed_by = auth.uid(), updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.activity_notify(v.owner_id, p_id, 'completed');
  IF v.created_by IS DISTINCT FROM v.owner_id THEN
    PERFORM public.activity_notify(v.created_by, p_id, 'completed');
  END IF;

  IF jsonb_typeof(p -> 'next') = 'object' THEN
    v_next := (p -> 'next') || jsonb_build_object(
      'status', 'planned',
      'kind', coalesce(public.org_text(p -> 'next', 'kind'), v.kind),
      'organization_id', v.organization_id,
      'business', coalesce(public.org_text(p -> 'next', 'business'), v.business),
      'contacts', coalesce((SELECT jsonb_agg(contact_id) FROM public.activity_links WHERE activity_id = p_id AND contact_id IS NOT NULL AND removed_at IS NULL), '[]'::jsonb),
      'leads', coalesce((SELECT jsonb_agg(sales_lead_id) FROM public.activity_links WHERE activity_id = p_id AND sales_lead_id IS NOT NULL AND removed_at IS NULL), '[]'::jsonb),
      'opportunities', coalesce((SELECT jsonb_agg(opportunity_id) FROM public.activity_links WHERE activity_id = p_id AND opportunity_id IS NOT NULL AND removed_at IS NULL), '[]'::jsonb),
      'tenders', coalesce((SELECT jsonb_agg(k.tender_id) FROM public.activity_links k JOIN public.tenders t ON t.id = k.tender_id
        WHERE k.activity_id = p_id AND k.removed_at IS NULL AND t.archived_at IS NULL), '[]'::jsonb));
    v_next_id := public.activity_create(v_next, p_id);
  END IF;

  PERFORM public.write_audit_log('activity.completed', 'activities', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'kind', v.kind, 'next', v_next_id));
  RETURN v_next_id;
END;
$$;

-- As in 062, plus kind 'tender' (activities linked to the tender). The
-- organisation timeline already includes tender-linked activities, which carry
-- the issuer as their organisation.
CREATE OR REPLACE FUNCTION public.activity_ids_for(p_kind TEXT, p_id UUID)
RETURNS UUID[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_orgs UUID[];
  v UUID[];
BEGIN
  PERFORM public.org_assert_staff();
  IF p_kind = 'organization' THEN
    v_orgs := array(SELECT p_id UNION SELECT id FROM public.organizations WHERE merged_into_id = p_id);
    SELECT array_agg(DISTINCT x) INTO v FROM (
      SELECT a.id x FROM public.activities a WHERE a.organization_id = ANY (v_orgs)
      UNION
      SELECT k.activity_id FROM public.activity_links k
      LEFT JOIN public.organization_contacts c ON c.id = k.contact_id
      LEFT JOIN public.sales_leads l ON l.id = k.sales_lead_id
      LEFT JOIN public.opportunities o ON o.id = k.opportunity_id
      LEFT JOIN public.tenders t ON t.id = k.tender_id
      WHERE k.removed_at IS NULL
        AND (c.organization_id = ANY (v_orgs) OR l.organization_id = ANY (v_orgs) OR o.organization_id = ANY (v_orgs)
             OR t.organization_id = ANY (v_orgs))
    ) s;
  ELSIF p_kind = 'contact' THEN
    SELECT array_agg(DISTINCT activity_id) INTO v FROM public.activity_links WHERE contact_id = p_id AND removed_at IS NULL;
  ELSIF p_kind = 'sales_lead' THEN
    SELECT array_agg(DISTINCT k.activity_id) INTO v FROM public.activity_links k
    WHERE k.removed_at IS NULL AND (k.sales_lead_id = p_id
      OR k.opportunity_id IN (SELECT id FROM public.opportunities WHERE sales_lead_id = p_id));
  ELSIF p_kind = 'opportunity' THEN
    SELECT array_agg(DISTINCT activity_id) INTO v FROM public.activity_links WHERE opportunity_id = p_id AND removed_at IS NULL;
  ELSIF p_kind = 'tender' THEN
    SELECT array_agg(DISTINCT activity_id) INTO v FROM public.activity_links WHERE tender_id = p_id AND removed_at IS NULL;
  ELSE
    RAISE EXCEPTION 'Unknown record kind' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN coalesce(v, '{}'::uuid[]);
END;
$$;

-- As in 062, plus kind 'tender' for the tender list's follow-up columns.
CREATE OR REPLACE FUNCTION public.activity_summaries(p_kind TEXT, p_ids UUID[])
RETURNS TABLE (record_id UUID, next_activity_id UUID, next_subject TEXT, next_due_at TIMESTAMPTZ, next_due_on DATE,
  next_owner UUID, open_count INTEGER, overdue_count INTEGER, last_activity_id UUID, last_kind TEXT,
  last_occurred_at TIMESTAMPTZ)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.org_assert_staff();
  IF p_kind NOT IN ('opportunity', 'sales_lead', 'tender') THEN
    RAISE EXCEPTION 'Unknown record kind' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  WITH targets AS (SELECT DISTINCT unnest(coalesce(p_ids, '{}'::uuid[])) AS rid),
  linked AS (
    SELECT DISTINCT t.rid, a.* FROM targets t
    JOIN public.activity_links k ON k.removed_at IS NULL AND (
      (p_kind = 'opportunity' AND k.opportunity_id = t.rid)
      OR (p_kind = 'tender' AND k.tender_id = t.rid)
      OR (p_kind = 'sales_lead' AND (k.sales_lead_id = t.rid
          OR k.opportunity_id IN (SELECT o.id FROM public.opportunities o WHERE o.sales_lead_id = t.rid))))
    JOIN public.activities a ON a.id = k.activity_id AND a.archived_at IS NULL
  )
  SELECT t.rid,
    n.id, n.subject, n.due_at, n.due_on, n.owner_id,
    (SELECT count(*)::int FROM linked x WHERE x.rid = t.rid AND x.status = 'planned'),
    (SELECT count(*)::int FROM linked x WHERE x.rid = t.rid AND x.status = 'planned' AND x.due_at < now()),
    l.id, l.kind, l.occurred_at
  FROM targets t
  LEFT JOIN LATERAL (SELECT x.id, x.subject, x.due_at, x.due_on, x.owner_id FROM linked x
                     WHERE x.rid = t.rid AND x.status = 'planned' ORDER BY x.due_at, x.id LIMIT 1) n ON true
  LEFT JOIN LATERAL (SELECT x.id, x.kind, x.occurred_at FROM linked x
                     WHERE x.rid = t.rid AND x.status = 'completed' ORDER BY x.occurred_at DESC, x.id LIMIT 1) l ON true;
END;
$$;

-- Execute rights are kept by CREATE OR REPLACE; restated here for clarity.
REVOKE ALL ON FUNCTION public.guard_activity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_activity_link() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_activity_link_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_create(JSONB, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_activity_links(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.complete_activity(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.activity_ids_for(TEXT, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.activity_summaries(TEXT, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_activity_links(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_activity(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.activity_ids_for(TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.activity_summaries(TEXT, UUID[]) TO authenticated;

COMMIT;
