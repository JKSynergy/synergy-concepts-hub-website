-- ============================================================================
-- Migration 062: Activity functions (Client Acquisition, Phase 4)
-- SCH Portal / Synergy Concepts Hub
--
-- Every write to the activity tables goes through these SECURITY DEFINER
-- functions. Each checks the caller's role and relationship to the activity
-- itself, writes the audit log and any in-app notice in the same transaction.
-- activity_history is written by trigger (060).
--
--   Admin and staff (who may act is checked per activity, decision A6):
--     save_activity                 create (logged or planned) or edit details;
--                                   optionally also set a lead's or opportunity's
--                                   next action through their own functions (A8)
--     set_activity_links            replace the linked contacts, leads, opportunities
--     assign_activity               admin: any planned activity; staff: hand over own
--     reschedule_activity           owner or admin
--     complete_activity             owner or admin; optionally schedule the next one
--     cancel_activity               owner, creator or admin; reason required
--     reopen_activity               owner or admin; reason required (A7)
--     mark_activity_notices_read    own notices only
--     save_notification_preferences own (admin: anyone's)
--     activity_ids_for              distinct activities for an organisation (with
--                                   merged sources, A14), contact, lead or opportunity
--     activity_summaries            next follow-up and last interaction per lead or
--                                   opportunity, for the lists
--   Admin only:
--     archive_activity              hide a mistaken record (never deleted, A4)
--
-- Completing an activity never changes an opportunity or a lead. Closing an
-- opportunity never touches its activities. Nothing here sends any message.
-- Reversed by down/062_activity_functions.down.sql.
-- ============================================================================

BEGIN;

-- 0. Helpers (not callable by users) -------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.activity_lock(p_id UUID)
RETURNS public.activities
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.activities%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.activities WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Activity not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This activity was archived and cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.activity_set_note(p_note TEXT)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$ SELECT set_config('app.activity_note', coalesce(left(btrim(p_note), 2000), ''), true) $$;

CREATE OR REPLACE FUNCTION public.activity_date(p JSONB, k TEXT)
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

CREATE OR REPLACE FUNCTION public.activity_time_of_day(p_value TEXT)
RETURNS TIME
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF nullif(btrim(p_value), '') IS NULL THEN RETURN NULL; END IF;
  RETURN btrim(p_value)::time;
EXCEPTION WHEN others THEN
  RAISE EXCEPTION 'Enter times as HH:MM' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

CREATE OR REPLACE FUNCTION public.activity_moment(p JSONB, k TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql STABLE
SET search_path = public
AS $$
DECLARE
  v TEXT := public.org_text(p, k);
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN
  RAISE EXCEPTION 'Enter date and time in a recognised format' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

CREATE OR REPLACE FUNCTION public.activity_uuid_array(p JSONB, k TEXT)
RETURNS UUID[]
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p IS NULL OR jsonb_typeof(p -> k) IS DISTINCT FROM 'array' THEN RETURN '{}'::uuid[]; END IF;
  RETURN coalesce(array(SELECT DISTINCT e::uuid FROM jsonb_array_elements_text(p -> k) e WHERE nullif(e, '') IS NOT NULL),
    '{}'::uuid[]);
EXCEPTION WHEN invalid_text_representation THEN
  RAISE EXCEPTION 'Invalid linked record' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

-- A follow-up is due today or later (Kampala), never in the past.
CREATE OR REPLACE FUNCTION public.activity_check_due(p_on DATE, p_time TIME)
RETURNS void
LANGUAGE plpgsql STABLE
SET search_path = public
AS $$
BEGIN
  IF p_on IS NULL THEN
    RAISE EXCEPTION 'Choose when the follow-up is due' USING ERRCODE = 'check_violation';
  END IF;
  IF p_on < public.kampala_date(now()) THEN
    RAISE EXCEPTION 'A follow-up cannot be due in the past' USING ERRCODE = 'check_violation';
  END IF;
  IF p_time IS NOT NULL AND public.activity_due_at(p_on, p_time) < now() THEN
    RAISE EXCEPTION 'That time has already passed today' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- What happened cannot be in the future.
CREATE OR REPLACE FUNCTION public.activity_check_occurred(p_at TIMESTAMPTZ)
RETURNS void
LANGUAGE plpgsql STABLE
SET search_path = public
AS $$
BEGIN
  IF p_at > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'When it happened cannot be in the future' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.activity_is_owner_or_admin(v public.activities)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$ SELECT public.is_admin() OR v.owner_id = auth.uid() $$;

-- Editing details and links: the creator, the owner, or an administrator.
CREATE OR REPLACE FUNCTION public.activity_assert_can_edit(v public.activities)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT (public.is_admin() OR v.owner_id = auth.uid() OR v.created_by = auth.uid()) THEN
    RAISE EXCEPTION 'Only the person who created or owns this activity, or an administrator, can change it'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.activity_assert_owner_or_admin(v public.activities)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.activity_is_owner_or_admin(v) THEN
    RAISE EXCEPTION 'Only the owner of this activity, or an administrator, can do this'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.activity_assert_planned(v public.activities)
RETURNS void
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF v.status <> 'planned' THEN
    RAISE EXCEPTION 'Only a planned activity can be changed this way; reopen it first'
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- An in-app notice for someone other than the person acting, if they want it.
-- One notice per change and recipient (dedupe_key), so a retry adds nothing.
CREATE OR REPLACE FUNCTION public.activity_notify(p_recipient UUID, p_activity UUID, p_event TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_history UUID;
  v_wanted BOOLEAN;
BEGIN
  IF p_recipient IS NULL OR p_recipient = auth.uid() THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_recipient AND role IN ('admin', 'staff') AND archived_at IS NULL) THEN
    RETURN;
  END IF;
  SELECT CASE p_event WHEN 'assigned' THEN notify_assigned WHEN 'rescheduled' THEN notify_rescheduled
           WHEN 'completed' THEN notify_completed WHEN 'cancelled' THEN notify_cancelled
           WHEN 'reopened' THEN notify_reopened END
  INTO v_wanted FROM public.staff_notification_preferences WHERE user_id = p_recipient;
  IF v_wanted IS FALSE THEN RETURN; END IF;
  SELECT id INTO v_history FROM public.activity_history
  WHERE activity_id = p_activity AND event = p_event ORDER BY created_at DESC, id DESC LIMIT 1;
  INSERT INTO public.activity_notices (recipient_id, activity_id, history_id, event, actor_id, dedupe_key)
  VALUES (p_recipient, p_activity, v_history, p_event, auth.uid(),
          p_event || ':' || p_activity || ':' || coalesce(v_history::text, '-') || ':' || p_recipient)
  ON CONFLICT (dedupe_key) DO NOTHING;
END;
$$;

-- Decision A8: only when the person asks, and only for a lead or opportunity
-- linked to the activity, through that record's own function (its own checks,
-- history and audit apply). Nothing else on the record changes.
CREATE OR REPLACE FUNCTION public.activity_apply_next_action(p_activity UUID, p_for JSONB, p_text TEXT, p_on DATE)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_opp UUID;
  v_lead UUID;
  v_row public.sales_leads%ROWTYPE;
BEGIN
  IF p_for IS NULL OR jsonb_typeof(p_for) <> 'object' THEN RETURN NULL; END IF;
  BEGIN
    v_opp := nullif(p_for ->> 'opportunity_id', '')::uuid;
    v_lead := nullif(p_for ->> 'sales_lead_id', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Invalid next action target' USING ERRCODE = 'invalid_parameter_value';
  END;
  IF num_nonnulls(v_opp, v_lead) <> 1 THEN
    RAISE EXCEPTION 'Choose one lead or opportunity for the next action' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.activity_links k WHERE k.activity_id = p_activity AND k.removed_at IS NULL
                 AND (k.opportunity_id = v_opp OR k.sales_lead_id = v_lead)) THEN
    RAISE EXCEPTION 'The next action can only be set on a lead or opportunity linked to this follow-up'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_opp IS NOT NULL THEN
    PERFORM public.save_opportunity(v_opp, jsonb_build_object('next_action', left(p_text, 300), 'next_action_on', p_on));
    RETURN 'opportunity';
  END IF;
  SELECT * INTO v_row FROM public.sales_leads WHERE id = v_lead;
  PERFORM public.save_sales_lead(v_lead,
    to_jsonb(v_row) || jsonb_build_object('next_action', left(p_text, 300), 'next_action_on', p_on), false);
  RETURN 'sales_lead';
END;
$$;

-- Creates one activity and its links. Used by save_activity and by
-- complete_activity (the next follow-up).
-- p: { status: planned|completed, kind, subject, details, direction, organization_id,
--      business, owner_id, priority, due_on, due_time, starts_at, ends_at, occurred_at,
--      outcome, contacts[], leads[], opportunities[], next_action_for{opportunity_id|sales_lead_id} }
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
        'opportunities', cardinality(v_opps)),
      'next_action_set_on', v_next_for));
  RETURN v_new.id;
END;
$$;

-- 1. Create and edit ----------------------------------------------------------------------------

-- Create: p_id NULL (see activity_create for p).
-- Edit: only the keys present change, among subject, details, direction, business,
-- priority, starts_at, ends_at, organization_id (only while empty), and outcome and
-- occurred_at of a completed activity. Owner, dates and status have their own functions.
CREATE OR REPLACE FUNCTION public.save_activity(p_id UUID, p JSONB)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.activities%ROWTYPE;
  v_new public.activities%ROWTYPE;
  v_changed TEXT[];
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid activity details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_id IS NULL THEN
    RETURN public.activity_create(p, NULL);
  END IF;

  v_old := public.activity_lock(p_id);
  PERFORM public.activity_assert_can_edit(v_old);
  IF p ?| ARRAY['status', 'owner_id', 'due_on', 'due_time', 'kind', 'contacts', 'leads', 'opportunities'] THEN
    RAISE EXCEPTION 'Use complete, reschedule, assign or links to change those' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p ? 'subject' AND char_length(coalesce(public.org_text(p, 'subject'), '')) < 3 THEN
    RAISE EXCEPTION 'Describe the activity in a few words' USING ERRCODE = 'check_violation';
  END IF;
  IF (p ? 'outcome' OR p ? 'occurred_at') AND v_old.status <> 'completed' THEN
    RAISE EXCEPTION 'Outcome and when it happened belong to a completed activity' USING ERRCODE = 'check_violation';
  END IF;
  IF p ? 'occurred_at' THEN
    PERFORM public.activity_check_occurred(public.activity_moment(p, 'occurred_at'));
  END IF;
  IF p ? 'organization_id' AND v_old.organization_id IS NOT NULL
     AND nullif(p ->> 'organization_id', '')::uuid IS DISTINCT FROM v_old.organization_id THEN
    RAISE EXCEPTION 'The organisation of an activity cannot change once set' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.activity_set_note(NULL);

  UPDATE public.activities SET
    subject = CASE WHEN p ? 'subject' THEN public.org_text(p, 'subject') ELSE subject END,
    details = CASE WHEN p ? 'details' THEN public.org_text(p, 'details') ELSE details END,
    direction = CASE WHEN p ? 'direction' THEN public.org_text(p, 'direction') ELSE direction END,
    business = CASE WHEN p ? 'business' THEN public.org_text(p, 'business') ELSE business END,
    priority = CASE WHEN p ? 'priority' THEN coalesce(public.org_text(p, 'priority'), 'normal') ELSE priority END,
    starts_at = CASE WHEN p ? 'starts_at' THEN public.activity_moment(p, 'starts_at') ELSE starts_at END,
    ends_at = CASE WHEN p ? 'ends_at' THEN public.activity_moment(p, 'ends_at') ELSE ends_at END,
    organization_id = CASE WHEN p ? 'organization_id' THEN coalesce(nullif(p ->> 'organization_id', '')::uuid, organization_id)
                           ELSE organization_id END,
    outcome = CASE WHEN p ? 'outcome' THEN public.org_text(p, 'outcome') ELSE outcome END,
    occurred_at = CASE WHEN p ? 'occurred_at' THEN coalesce(public.activity_moment(p, 'occurred_at'), occurred_at)
                       ELSE occurred_at END,
    updated_by = auth.uid()
  WHERE id = p_id
  RETURNING * INTO v_new;

  SELECT array_agg(k ORDER BY k) INTO v_changed
  FROM jsonb_each(to_jsonb(v_new)) n(k, v)
  WHERE k NOT IN ('updated_at', 'updated_by', 'due_at') AND v IS DISTINCT FROM to_jsonb(v_old) -> k;
  IF v_changed IS NOT NULL THEN
    PERFORM public.write_audit_log('activity.updated', 'activities', p_id, NULL, NULL,
      jsonb_build_object('reference', v_old.reference, 'changed', to_jsonb(v_changed)));
  END IF;
  RETURN p_id;
END;
$$;

-- p: { contacts[], leads[], opportunities[] } — the complete new set. Links no
-- longer wanted are marked removed (kept on record); new ones are added.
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
  v_added INT := 0;
  v_removed INT := 0;
  n INT;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.activity_lock(p_id);
  PERFORM public.activity_assert_can_edit(v);
  IF cardinality(v_contacts) + cardinality(v_leads) + cardinality(v_opps) > 20 THEN
    RAISE EXCEPTION 'Link at most 20 records' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.activity_links SET removed_at = now(), removed_by = auth.uid()
  WHERE activity_id = p_id AND removed_at IS NULL
    AND NOT (coalesce(contact_id = ANY (v_contacts), false) OR coalesce(sales_lead_id = ANY (v_leads), false)
             OR coalesce(opportunity_id = ANY (v_opps), false));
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
  IF v_added + v_removed > 0 THEN
    PERFORM public.write_audit_log('activity.links_changed', 'activities', p_id, NULL, NULL,
      jsonb_build_object('reference', v.reference, 'added', v_added, 'removed', v_removed));
  END IF;
END;
$$;

-- 2. Ownership ------------------------------------------------------------------------------------

-- Admin: reassign any planned activity. Staff: hand over a planned activity they
-- own; they cannot take one owned by someone else.
CREATE OR REPLACE FUNCTION public.assign_activity(p_id UUID, p_owner UUID, p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.activities%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.activity_lock(p_id);
  IF NOT public.is_admin() AND v.owner_id <> auth.uid() THEN
    RAISE EXCEPTION 'Only an administrator can take or reassign an activity someone else owns'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.activity_assert_planned(v);
  IF p_owner IS NULL THEN
    RAISE EXCEPTION 'Choose who will own it' USING ERRCODE = 'check_violation';
  END IF;
  IF p_owner = v.owner_id THEN RETURN; END IF;
  PERFORM public.org_assert_owner(p_owner);
  PERFORM public.activity_set_note(p_note);
  UPDATE public.activities SET owner_id = p_owner, updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.activity_set_note(NULL);
  PERFORM public.activity_notify(p_owner, p_id, 'assigned');
  PERFORM public.write_audit_log('activity.assigned', 'activities', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'from_owner', v.owner_id, 'to_owner', p_owner,
      'handover', v.owner_id = auth.uid()));
END;
$$;

-- 3. Lifecycle ------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reschedule_activity(p_id UUID, p_due_on DATE, p_due_time TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.activities%ROWTYPE;
  v_time TIME := public.activity_time_of_day(p_due_time);
BEGIN
  PERFORM public.org_assert_staff();
  v := public.activity_lock(p_id);
  PERFORM public.activity_assert_owner_or_admin(v);
  PERFORM public.activity_assert_planned(v);
  PERFORM public.activity_check_due(p_due_on, v_time);
  IF p_due_on = v.due_on AND v_time IS NOT DISTINCT FROM v.due_time THEN RETURN; END IF;
  PERFORM public.activity_set_note(p_note);
  UPDATE public.activities SET due_on = p_due_on, due_time = v_time, reschedule_count = reschedule_count + 1,
    updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.activity_set_note(NULL);
  PERFORM public.activity_notify(v.owner_id, p_id, 'rescheduled');
  PERFORM public.write_audit_log('activity.rescheduled', 'activities', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'from', v.due_at, 'to', public.activity_due_at(p_due_on, v_time),
      'count', v.reschedule_count + 1));
END;
$$;

-- p: { outcome, occurred_at, next: { kind, subject, due_on, due_time, owner_id, priority, details,
--      next_action_for } }. The next follow-up keeps the organisation, business and links.
-- Returns the next follow-up's id, if one was scheduled.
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
      'opportunities', coalesce((SELECT jsonb_agg(opportunity_id) FROM public.activity_links WHERE activity_id = p_id AND opportunity_id IS NOT NULL AND removed_at IS NULL), '[]'::jsonb));
    v_next_id := public.activity_create(v_next, p_id);
  END IF;

  PERFORM public.write_audit_log('activity.completed', 'activities', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'kind', v.kind, 'next', v_next_id));
  RETURN v_next_id;
END;
$$;

-- The owner, the person who created it, or an administrator; a reason is required.
CREATE OR REPLACE FUNCTION public.cancel_activity(p_id UUID, p_reason TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.activities%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  v := public.activity_lock(p_id);
  IF NOT (public.is_admin() OR v.owner_id = auth.uid() OR v.created_by = auth.uid()) THEN
    RAISE EXCEPTION 'Only the owner, the person who created it, or an administrator can cancel this'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.activity_assert_planned(v);
  IF char_length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason for cancelling (at least 5 characters)' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.activity_set_note(NULL);
  UPDATE public.activities SET status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(),
    cancel_reason = btrim(p_reason), updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.activity_notify(v.owner_id, p_id, 'cancelled');
  PERFORM public.write_audit_log('activity.cancelled', 'activities', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'reason', btrim(p_reason)));
END;
$$;

-- Decision A7: the owner or an administrator, with a reason (10+ characters) and a
-- new due date. What it was before (outcome, cancellation) stays in the history.
CREATE OR REPLACE FUNCTION public.reopen_activity(p_id UUID, p_due_on DATE, p_due_time TEXT, p_reason TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.activities%ROWTYPE;
  v_time TIME := public.activity_time_of_day(p_due_time);
BEGIN
  PERFORM public.org_assert_staff();
  v := public.activity_lock(p_id);
  PERFORM public.activity_assert_owner_or_admin(v);
  IF v.status = 'planned' THEN
    RAISE EXCEPTION 'This activity is already planned' USING ERRCODE = 'check_violation';
  END IF;
  IF v.kind = 'note' THEN
    RAISE EXCEPTION 'A note cannot be reopened as a follow-up' USING ERRCODE = 'check_violation';
  END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'Give a reason for reopening (at least 10 characters)' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM public.activity_check_due(p_due_on, v_time);
  PERFORM public.activity_set_note(p_reason);
  PERFORM set_config('app.activity_reopen', 'on', true);
  UPDATE public.activities SET status = 'planned', due_on = p_due_on, due_time = v_time,
    completed_at = NULL, completed_by = NULL, occurred_at = NULL,
    cancelled_at = NULL, cancelled_by = NULL, cancel_reason = NULL, updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM set_config('app.activity_reopen', '', true);
  PERFORM public.activity_set_note(NULL);
  PERFORM public.activity_notify(v.owner_id, p_id, 'reopened');
  PERFORM public.write_audit_log('activity.reopened', 'activities', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'from_status', v.status, 'reason', btrim(p_reason)));
END;
$$;

-- Decision A4: administrators archive a record entered by mistake. Never deleted.
CREATE OR REPLACE FUNCTION public.archive_activity(p_id UUID, p_reason TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v public.activities%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  v := public.activity_lock(p_id);
  IF char_length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason for archiving (at least 5 characters)' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.activities SET archived_at = now(), archived_by = auth.uid(), archive_reason = btrim(p_reason),
    updated_by = auth.uid()
  WHERE id = p_id;
  PERFORM public.write_audit_log('activity.archived', 'activities', p_id, NULL, NULL,
    jsonb_build_object('reference', v.reference, 'reason', btrim(p_reason)));
END;
$$;

-- 4. Notices and preferences -------------------------------------------------------------------------

-- Marks the caller's own notices read (all unread ones when p_ids is NULL).
CREATE OR REPLACE FUNCTION public.mark_activity_notices_read(p_ids UUID[] DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n INTEGER;
BEGIN
  PERFORM public.org_assert_staff();
  UPDATE public.activity_notices SET read_at = now()
  WHERE recipient_id = auth.uid() AND read_at IS NULL AND (p_ids IS NULL OR id = ANY (p_ids));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- p: { notify_assigned, notify_rescheduled, notify_completed, notify_cancelled, notify_reopened }
-- p_user NULL = the caller. Changing someone else's is admin only.
CREATE OR REPLACE FUNCTION public.save_notification_preferences(p_user UUID, p JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID := coalesce(p_user, auth.uid());
  v_old public.staff_notification_preferences%ROWTYPE;
  v_new public.staff_notification_preferences%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  IF v_user <> auth.uid() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an administrator can change someone else''s notices' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid preferences' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_user AND role IN ('admin', 'staff')) THEN
    RAISE EXCEPTION 'Notices are only for Synergy team members' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_old FROM public.staff_notification_preferences WHERE user_id = v_user FOR UPDATE;
  INSERT INTO public.staff_notification_preferences AS s (user_id, notify_assigned, notify_rescheduled,
    notify_completed, notify_cancelled, notify_reopened, updated_by, updated_at)
  VALUES (v_user,
    coalesce((p ->> 'notify_assigned')::boolean, v_old.notify_assigned, true),
    coalesce((p ->> 'notify_rescheduled')::boolean, v_old.notify_rescheduled, true),
    coalesce((p ->> 'notify_completed')::boolean, v_old.notify_completed, true),
    coalesce((p ->> 'notify_cancelled')::boolean, v_old.notify_cancelled, true),
    coalesce((p ->> 'notify_reopened')::boolean, v_old.notify_reopened, true),
    auth.uid(), now())
  ON CONFLICT (user_id) DO UPDATE SET
    notify_assigned = EXCLUDED.notify_assigned, notify_rescheduled = EXCLUDED.notify_rescheduled,
    notify_completed = EXCLUDED.notify_completed, notify_cancelled = EXCLUDED.notify_cancelled,
    notify_reopened = EXCLUDED.notify_reopened, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at
  RETURNING * INTO v_new;
  PERFORM public.write_audit_log('activity.notice_preferences_changed', 'staff_notification_preferences', v_user,
    to_jsonb(v_old) - 'updated_at' - 'updated_by', to_jsonb(v_new) - 'updated_at' - 'updated_by', NULL);
EXCEPTION WHEN invalid_text_representation THEN
  RAISE EXCEPTION 'Preferences are on or off' USING ERRCODE = 'invalid_parameter_value';
END;
$$;

-- 5. Reading timelines and summaries -------------------------------------------------------------------

-- Distinct activity ids for a record, so an activity linked several ways appears once.
--   organization  on the organisation or any organisation merged into it (A14), or
--                 linked to its contacts, leads or opportunities (including those still
--                 on a merged source)
--   contact       linked to the contact
--   sales_lead    linked to the lead or to any of its opportunities
--   opportunity   linked to the opportunity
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
      WHERE k.removed_at IS NULL
        AND (c.organization_id = ANY (v_orgs) OR l.organization_id = ANY (v_orgs) OR o.organization_id = ANY (v_orgs))
    ) s;
  ELSIF p_kind = 'contact' THEN
    SELECT array_agg(DISTINCT activity_id) INTO v FROM public.activity_links WHERE contact_id = p_id AND removed_at IS NULL;
  ELSIF p_kind = 'sales_lead' THEN
    SELECT array_agg(DISTINCT k.activity_id) INTO v FROM public.activity_links k
    WHERE k.removed_at IS NULL AND (k.sales_lead_id = p_id
      OR k.opportunity_id IN (SELECT id FROM public.opportunities WHERE sales_lead_id = p_id));
  ELSIF p_kind = 'opportunity' THEN
    SELECT array_agg(DISTINCT activity_id) INTO v FROM public.activity_links WHERE opportunity_id = p_id AND removed_at IS NULL;
  ELSE
    RAISE EXCEPTION 'Unknown record kind' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN coalesce(v, '{}'::uuid[]);
END;
$$;

-- For the pipeline and lead lists: per record, the earliest planned activity, the
-- number planned and overdue, and the latest completed interaction (archived excluded).
CREATE OR REPLACE FUNCTION public.activity_summaries(p_kind TEXT, p_ids UUID[])
RETURNS TABLE (record_id UUID, next_activity_id UUID, next_subject TEXT, next_due_at TIMESTAMPTZ, next_due_on DATE,
  next_owner UUID, open_count INTEGER, overdue_count INTEGER, last_activity_id UUID, last_kind TEXT,
  last_occurred_at TIMESTAMPTZ)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.org_assert_staff();
  IF p_kind NOT IN ('opportunity', 'sales_lead') THEN
    RAISE EXCEPTION 'Unknown record kind' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  WITH targets AS (SELECT DISTINCT unnest(coalesce(p_ids, '{}'::uuid[])) AS rid),
  linked AS (
    SELECT DISTINCT t.rid, a.* FROM targets t
    JOIN public.activity_links k ON k.removed_at IS NULL AND (
      (p_kind = 'opportunity' AND k.opportunity_id = t.rid)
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

-- 6. Execute rights -------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.activity_lock(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_set_note(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_date(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_time_of_day(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_moment(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_uuid_array(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_check_due(DATE, TIME) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_check_occurred(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_is_owner_or_admin(public.activities) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_assert_can_edit(public.activities) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_assert_owner_or_admin(public.activities) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_assert_planned(public.activities) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_notify(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_apply_next_action(UUID, JSONB, TEXT, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_create(JSONB, UUID) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.save_activity(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_activity_links(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assign_activity(UUID, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reschedule_activity(UUID, DATE, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.complete_activity(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_activity(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reopen_activity(UUID, DATE, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_activity(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mark_activity_notices_read(UUID[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_notification_preferences(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.activity_ids_for(TEXT, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.activity_summaries(TEXT, UUID[]) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.save_activity(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_activity_links(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assign_activity(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reschedule_activity(UUID, DATE, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_activity(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_activity(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_activity(UUID, DATE, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_activity(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_activity_notices_read(UUID[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_notification_preferences(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.activity_ids_for(TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.activity_summaries(TEXT, UUID[]) TO authenticated;

COMMIT;
