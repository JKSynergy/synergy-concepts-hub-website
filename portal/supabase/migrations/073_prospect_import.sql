-- 073: prospect import and outreach events (CLIENT-ACQUISITION-PROSPECT-IMPORT-PLAN.md, decisions 16 Dec 2026)
--
-- Additive only. No table is created, no row is changed, nothing is dropped except the sector check, which is
-- replaced by the same list plus 'finance'.
--
--   1. organizations.sector may be 'finance' (SACCOs, microfinance, banks).
--   2. external_ref on organizations, sales_leads and activities: a reference from outside the portal
--      ('sheet:SCH-HOT-002', 'gmail:<message id>'), unique where set and never changed once set.
--      activities.external_thread keeps the mail thread, so a reply finds the lead its first email belongs to.
--   3. Do not contact, on organisations and contacts: when, why and who. Staff can set it; only an
--      administrator can clear it.
--   4. sales_leads.priority, 1 (low) to 5 (high), for the research priority.
--   5. record_outreach_event: records one sent email, bounce or reply as the portal's own activities, through the
--      existing functions, exactly once per mail message. Used by the one-off import and by the
--      outreach-events endpoint. Never creates an opportunity.
--
-- Reversed by down/073_prospect_import.down.sql, which refuses while any of the new values is in use.
BEGIN;

-- 1. Finance sector ------------------------------------------------------------------------------------------------
ALTER TABLE public.organizations DROP CONSTRAINT IF EXISTS organizations_sector_check;
ALTER TABLE public.organizations ADD CONSTRAINT organizations_sector_check CHECK (sector IN (
  'hospitality', 'real_estate', 'education', 'healthcare', 'religious',
  'corporate', 'ngo', 'government', 'media', 'retail', 'manufacturing', 'finance', 'other'));

-- 2. External references -------------------------------------------------------------------------------------------
-- Format: a lower-case source, a colon, then the source's own id.
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS external_ref TEXT NULL
  CONSTRAINT organizations_external_ref_format CHECK (external_ref ~ '^[a-z][a-z0-9_]{1,30}:[A-Za-z0-9._@+-]{1,200}$');
ALTER TABLE public.sales_leads ADD COLUMN IF NOT EXISTS external_ref TEXT NULL
  CONSTRAINT sales_leads_external_ref_format CHECK (external_ref ~ '^[a-z][a-z0-9_]{1,30}:[A-Za-z0-9._@+-]{1,200}$');
ALTER TABLE public.activities ADD COLUMN IF NOT EXISTS external_ref TEXT NULL
  CONSTRAINT activities_external_ref_format CHECK (external_ref ~ '^[a-z][a-z0-9_]{1,30}:[A-Za-z0-9._@+-]{1,200}$');
ALTER TABLE public.activities ADD COLUMN IF NOT EXISTS external_thread TEXT NULL
  CONSTRAINT activities_external_thread_format CHECK (external_thread ~ '^[a-z][a-z0-9_]{1,30}:[A-Za-z0-9._@+-]{1,200}$');

CREATE UNIQUE INDEX IF NOT EXISTS organizations_external_ref_key ON public.organizations (external_ref) WHERE external_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sales_leads_external_ref_key ON public.sales_leads (external_ref) WHERE external_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS activities_external_ref_key ON public.activities (external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS activities_external_thread_idx ON public.activities (external_thread) WHERE external_thread IS NOT NULL;

-- Once set, a reference never changes (whatever the caller).
CREATE OR REPLACE FUNCTION public.guard_external_ref()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.external_ref IS NOT NULL AND NEW.external_ref IS DISTINCT FROM OLD.external_ref THEN
    RAISE EXCEPTION 'An outside reference cannot change once set' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
-- Activities also keep the mail thread, which is set once too.
CREATE OR REPLACE FUNCTION public.guard_activity_external_ref()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF (OLD.external_ref IS NOT NULL AND NEW.external_ref IS DISTINCT FROM OLD.external_ref)
     OR (OLD.external_thread IS NOT NULL AND NEW.external_thread IS DISTINCT FROM OLD.external_thread) THEN
    RAISE EXCEPTION 'An outside reference cannot change once set' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS guard_organizations_external_ref ON public.organizations;
CREATE TRIGGER guard_organizations_external_ref BEFORE UPDATE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.guard_external_ref();
DROP TRIGGER IF EXISTS guard_sales_leads_external_ref ON public.sales_leads;
CREATE TRIGGER guard_sales_leads_external_ref BEFORE UPDATE ON public.sales_leads
  FOR EACH ROW EXECUTE FUNCTION public.guard_external_ref();
DROP TRIGGER IF EXISTS guard_activities_external_ref ON public.activities;
CREATE TRIGGER guard_activities_external_ref BEFORE UPDATE ON public.activities
  FOR EACH ROW EXECUTE FUNCTION public.guard_activity_external_ref();

-- 3. Do not contact ------------------------------------------------------------------------------------------------
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS do_not_contact_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS do_not_contact_reason TEXT NULL
    CHECK (char_length(do_not_contact_reason) <= 500 AND public.check_no_secrets_in_text(do_not_contact_reason)),
  ADD COLUMN IF NOT EXISTS do_not_contact_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.organizations DROP CONSTRAINT IF EXISTS organizations_do_not_contact_reason;
ALTER TABLE public.organizations ADD CONSTRAINT organizations_do_not_contact_reason CHECK (
  (do_not_contact_at IS NULL) = (do_not_contact_reason IS NULL)
  AND (do_not_contact_reason IS NULL OR char_length(btrim(do_not_contact_reason)) >= 5));

ALTER TABLE public.organization_contacts
  ADD COLUMN IF NOT EXISTS do_not_contact_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS do_not_contact_reason TEXT NULL
    CHECK (char_length(do_not_contact_reason) <= 500 AND public.check_no_secrets_in_text(do_not_contact_reason)),
  ADD COLUMN IF NOT EXISTS do_not_contact_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.organization_contacts DROP CONSTRAINT IF EXISTS organization_contacts_do_not_contact_reason;
ALTER TABLE public.organization_contacts ADD CONSTRAINT organization_contacts_do_not_contact_reason CHECK (
  (do_not_contact_at IS NULL) = (do_not_contact_reason IS NULL)
  AND (do_not_contact_reason IS NULL OR char_length(btrim(do_not_contact_reason)) >= 5));

-- 4. Lead priority -------------------------------------------------------------------------------------------------
ALTER TABLE public.sales_leads ADD COLUMN IF NOT EXISTS priority SMALLINT NULL
  CONSTRAINT sales_leads_priority_range CHECK (priority BETWEEN 1 AND 5);

-- 5. Functions -----------------------------------------------------------------------------------------------------

-- Sets an outside reference once. Staff. Setting the same value again does nothing.
-- p_kind: organization | sales_lead | activity. p_thread: activities only.
CREATE OR REPLACE FUNCTION public.set_external_ref(p_kind TEXT, p_id UUID, p_ref TEXT, p_thread TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old TEXT;
  v_old_thread TEXT;
  v_table TEXT;
BEGIN
  PERFORM public.org_assert_staff();
  IF p_ref IS NULL OR p_ref !~ '^[a-z][a-z0-9_]{1,30}:[A-Za-z0-9._@+-]{1,200}$' THEN
    RAISE EXCEPTION 'Invalid outside reference' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_thread IS NOT NULL AND (p_kind <> 'activity' OR p_thread !~ '^[a-z][a-z0-9_]{1,30}:[A-Za-z0-9._@+-]{1,200}$') THEN
    RAISE EXCEPTION 'Invalid thread reference' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_kind = 'organization' THEN
    SELECT external_ref INTO v_old FROM public.organizations WHERE id = p_id FOR UPDATE;
    v_table := 'organizations';
  ELSIF p_kind = 'sales_lead' THEN
    SELECT external_ref INTO v_old FROM public.sales_leads WHERE id = p_id FOR UPDATE;
    v_table := 'sales_leads';
  ELSIF p_kind = 'activity' THEN
    SELECT external_ref, external_thread INTO v_old, v_old_thread FROM public.activities WHERE id = p_id FOR UPDATE;
    v_table := 'activities';
  ELSE
    RAISE EXCEPTION 'Unknown record kind' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Record not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_old IS NOT NULL AND v_old <> p_ref THEN
    RAISE EXCEPTION 'This record already has a different outside reference' USING ERRCODE = 'check_violation';
  END IF;
  IF v_old = p_ref AND (p_thread IS NULL OR p_thread IS NOT DISTINCT FROM v_old_thread) THEN
    RETURN;
  END IF;
  IF p_kind = 'organization' THEN
    UPDATE public.organizations SET external_ref = p_ref WHERE id = p_id;
  ELSIF p_kind = 'sales_lead' THEN
    UPDATE public.sales_leads SET external_ref = p_ref WHERE id = p_id;
  ELSE
    UPDATE public.activities SET external_ref = p_ref, external_thread = coalesce(p_thread, external_thread) WHERE id = p_id;
  END IF;
  PERFORM public.write_audit_log('external_ref.set', v_table, p_id, NULL, NULL,
    jsonb_build_object('external_ref', p_ref, 'external_thread', p_thread));
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'Another record already has this outside reference' USING ERRCODE = 'unique_violation';
END;
$$;

-- Do not contact. Staff can set it (with a reason); only an administrator can clear it.
-- p_kind: organization | contact.
CREATE OR REPLACE FUNCTION public.set_do_not_contact(p_kind TEXT, p_id UUID, p_on BOOLEAN, p_reason TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_at TIMESTAMPTZ;
  v_reason TEXT := nullif(btrim(coalesce(p_reason, '')), '');
  v_table TEXT;
BEGIN
  PERFORM public.org_assert_staff();
  IF p_kind = 'organization' THEN
    SELECT do_not_contact_at INTO v_at FROM public.organizations WHERE id = p_id FOR UPDATE;
    v_table := 'organizations';
  ELSIF p_kind = 'contact' THEN
    SELECT do_not_contact_at INTO v_at FROM public.organization_contacts WHERE id = p_id FOR UPDATE;
    v_table := 'organization_contacts';
  ELSE
    RAISE EXCEPTION 'Unknown record kind' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Record not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF coalesce(p_on, false) THEN
    IF v_reason IS NULL OR char_length(v_reason) < 5 THEN
      RAISE EXCEPTION 'Give the reason (at least 5 characters)' USING ERRCODE = 'check_violation';
    END IF;
    IF v_at IS NOT NULL THEN RETURN; END IF;
    IF p_kind = 'organization' THEN
      UPDATE public.organizations SET do_not_contact_at = now(), do_not_contact_reason = left(v_reason, 500),
        do_not_contact_by = auth.uid(), updated_by = auth.uid() WHERE id = p_id;
    ELSE
      UPDATE public.organization_contacts SET do_not_contact_at = now(), do_not_contact_reason = left(v_reason, 500),
        do_not_contact_by = auth.uid(), updated_by = auth.uid() WHERE id = p_id;
    END IF;
    PERFORM public.write_audit_log('do_not_contact.set', v_table, p_id, NULL, NULL, jsonb_build_object('reason', left(v_reason, 500)));
  ELSE
    IF NOT public.is_admin() THEN
      RAISE EXCEPTION 'Only an administrator can allow contact again' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_at IS NULL THEN RETURN; END IF;
    IF v_reason IS NULL OR char_length(v_reason) < 5 THEN
      RAISE EXCEPTION 'Give the reason (at least 5 characters)' USING ERRCODE = 'check_violation';
    END IF;
    IF p_kind = 'organization' THEN
      UPDATE public.organizations SET do_not_contact_at = NULL, do_not_contact_reason = NULL, do_not_contact_by = NULL,
        updated_by = auth.uid() WHERE id = p_id;
    ELSE
      UPDATE public.organization_contacts SET do_not_contact_at = NULL, do_not_contact_reason = NULL, do_not_contact_by = NULL,
        updated_by = auth.uid() WHERE id = p_id;
    END IF;
    PERFORM public.write_audit_log('do_not_contact.cleared', v_table, p_id, NULL, NULL, jsonb_build_object('reason', left(v_reason, 500)));
  END IF;
END;
$$;

-- Lead priority, 1–5 or NULL. Staff.
CREATE OR REPLACE FUNCTION public.set_sales_lead_priority(p_id UUID, p_priority INTEGER)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old SMALLINT;
BEGIN
  PERFORM public.org_assert_staff();
  IF p_priority IS NOT NULL AND (p_priority < 1 OR p_priority > 5) THEN
    RAISE EXCEPTION 'Priority runs from 1 (low) to 5 (high)' USING ERRCODE = 'check_violation';
  END IF;
  SELECT priority INTO v_old FROM public.sales_leads WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lead not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_old IS NOT DISTINCT FROM p_priority THEN RETURN; END IF;
  UPDATE public.sales_leads SET priority = p_priority, updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.write_audit_log('sales_lead.priority_set', 'sales_leads', p_id, NULL, NULL,
    jsonb_build_object('from', v_old, 'to', p_priority));
END;
$$;

-- The next working day (Monday to Friday) after a Kampala date.
CREATE OR REPLACE FUNCTION public.outreach_next_working_day(p_from DATE)
RETURNS DATE
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE extract(isodow FROM p_from)::int WHEN 5 THEN p_from + 3 WHEN 6 THEN p_from + 2 ELSE p_from + 1 END;
$$;

-- Cancels the open follow-up tasks this module planned for a lead, with a reason. Internal.
CREATE OR REPLACE FUNCTION public.outreach_cancel_follow_ups(p_lead UUID, p_reason TEXT)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v RECORD;
  n INTEGER := 0;
BEGIN
  FOR v IN
    SELECT a.id, a.reference FROM public.activities a
    JOIN public.activity_links k ON k.activity_id = a.id AND k.removed_at IS NULL AND k.sales_lead_id = p_lead
    WHERE a.status = 'planned' AND a.archived_at IS NULL AND a.external_ref LIKE 'followup:%'
    FOR UPDATE OF a
  LOOP
    PERFORM public.activity_set_note(NULL);
    UPDATE public.activities SET status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(),
      cancel_reason = p_reason, updated_by = auth.uid()
    WHERE id = v.id;
    PERFORM public.write_audit_log('activity.cancelled', 'activities', v.id, NULL, NULL,
      jsonb_build_object('reference', v.reference, 'reason', p_reason, 'by', 'outreach_event'));
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;

-- Records one outreach event, exactly once per mail message. Staff.
-- p: {
--   event: sent | bounced | replied,
--   message_id: the mail message id (required; the activity's reference is 'gmail:<message_id>'),
--   thread_id: the mail thread id (required for sent; lets a later reply find the lead),
--   occurred_at: when it happened (ISO 8601; not in the future),
--   subject, summary: what to show on the activity,
--   to_lead: one of { lead_id } | { prospect_ref } (sheet id, e.g. SCH-HOT-002) | found from thread_id
--   counterpart_email: the other side's address (sent: recipient; replied: sender) — last-resort match by domain,
--   for a first 'sent' with no lead yet: business, lead_title, needs, priority (1–5), source_detail,
--   for replied: from_name (creates or reuses a contact), opt_out (true = asked not to be contacted)
-- }
-- Returns { status: created | duplicate | unmatched, ... }. 'unmatched' writes nothing.
CREATE OR REPLACE FUNCTION public.record_outreach_event(p JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event TEXT := public.org_text(p, 'event');
  v_msg TEXT := public.org_text(p, 'message_id');
  v_thread TEXT := public.org_text(p, 'thread_id');
  v_ref TEXT;
  v_thread_ref TEXT;
  v_at TIMESTAMPTZ;
  v_day DATE;
  v_subject TEXT := left(coalesce(public.org_text(p, 'subject'), ''), 180);
  v_summary TEXT := left(coalesce(public.org_text(p, 'summary'), ''), 6000);
  v_counterpart TEXT := lower(public.org_text(p, 'counterpart_email'));
  v_existing public.activities%ROWTYPE;
  v_lead public.sales_leads%ROWTYPE;
  v_org public.organizations%ROWTYPE;
  v_lead_id UUID;
  v_org_id UUID;
  v_business TEXT;
  v_owner UUID;
  v_prospect TEXT := public.org_text(p, 'prospect_ref');
  v_contact UUID;
  v_activity UUID;
  v_task UUID;
  v_cancelled INTEGER := 0;
  v_created_lead BOOLEAN := false;
  v_warnings TEXT[] := '{}';
  v_name TEXT := public.org_text(p, 'from_name');
  v_opt_out BOOLEAN := coalesce((p ->> 'opt_out')::boolean, false);
  v_details TEXT;
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid outreach event' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_event IS NULL OR v_event NOT IN ('sent', 'bounced', 'replied') THEN
    RAISE EXCEPTION 'The event must be sent, bounced or replied' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_msg IS NULL OR v_msg !~ '^[A-Za-z0-9._@+-]{1,200}$' THEN
    RAISE EXCEPTION 'A mail message id is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_thread IS NOT NULL AND v_thread !~ '^[A-Za-z0-9._@+-]{1,200}$' THEN
    RAISE EXCEPTION 'Invalid mail thread id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_event = 'sent' AND v_thread IS NULL THEN
    RAISE EXCEPTION 'A sent email needs its thread id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_prospect IS NOT NULL AND v_prospect !~ '^[A-Za-z0-9._-]{1,60}$' THEN
    RAISE EXCEPTION 'Invalid prospect reference' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_ref := 'gmail:' || v_msg;
  v_thread_ref := CASE WHEN v_thread IS NOT NULL THEN 'gmail:' || v_thread END;
  BEGIN
    v_at := coalesce((p ->> 'occurred_at')::timestamptz, now());
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Enter when it happened as a date and time' USING ERRCODE = 'invalid_parameter_value';
  END;
  IF v_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'When it happened cannot be in the future' USING ERRCODE = 'check_violation';
  END IF;
  IF char_length(btrim(v_subject)) < 3 THEN
    v_subject := CASE v_event WHEN 'sent' THEN 'Outreach email' WHEN 'bounced' THEN 'Email bounced' ELSE 'Reply received' END;
  END IF;

  -- Exactly once per message, even when two calls arrive together.
  PERFORM pg_advisory_xact_lock(hashtextextended('outreach:' || v_ref, 0));
  SELECT * INTO v_existing FROM public.activities WHERE external_ref = v_ref;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'duplicate', 'activity_id', v_existing.id, 'activity_reference', v_existing.reference);
  END IF;

  -- Which lead: given, by the thread's first email, by prospect reference, then by the other side's domain.
  v_lead_id := nullif(p ->> 'lead_id', '')::uuid;
  IF v_lead_id IS NULL AND v_thread_ref IS NOT NULL THEN
    SELECT k.sales_lead_id INTO v_lead_id FROM public.activities a
    JOIN public.activity_links k ON k.activity_id = a.id AND k.removed_at IS NULL AND k.sales_lead_id IS NOT NULL
    WHERE a.external_thread = v_thread_ref ORDER BY a.created_at LIMIT 1;
  END IF;
  IF v_lead_id IS NULL AND v_prospect IS NOT NULL THEN
    SELECT id INTO v_lead_id FROM public.sales_leads WHERE external_ref = 'sheet:' || v_prospect;
    IF v_lead_id IS NULL THEN
      SELECT id INTO v_org_id FROM public.organizations WHERE external_ref = 'sheet:' || v_prospect AND archived_at IS NULL;
    END IF;
  END IF;
  IF v_lead_id IS NULL AND v_org_id IS NULL AND v_counterpart ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    SELECT o.id INTO v_org_id FROM public.organizations o
    WHERE o.archived_at IS NULL AND (lower(o.public_email) = v_counterpart
      OR o.website_domain = split_part(v_counterpart, '@', 2)
      OR EXISTS (SELECT 1 FROM public.organization_contacts c WHERE c.organization_id = o.id AND lower(c.email) = v_counterpart))
    LIMIT 2;
    IF (SELECT count(*) FROM public.organizations o WHERE o.archived_at IS NULL AND (lower(o.public_email) = v_counterpart
        OR o.website_domain = split_part(v_counterpart, '@', 2)
        OR EXISTS (SELECT 1 FROM public.organization_contacts c WHERE c.organization_id = o.id AND lower(c.email) = v_counterpart))) <> 1 THEN
      v_org_id := NULL;
    END IF;
  END IF;
  IF v_lead_id IS NULL AND v_org_id IS NOT NULL THEN
    SELECT l.id INTO v_lead_id FROM public.sales_leads l
    WHERE l.organization_id = v_org_id AND l.archived_at IS NULL AND l.status <> 'disqualified'
    ORDER BY l.created_at DESC LIMIT 1;
  END IF;

  -- A first email to a prospect with no lead yet opens one (decision 1: leads for contacted prospects).
  IF v_lead_id IS NULL AND v_event = 'sent' AND v_org_id IS NOT NULL THEN
    SELECT * INTO v_org FROM public.organizations WHERE id = v_org_id;
    v_business := public.org_text(p, 'business');
    IF v_business IS NULL THEN
      SELECT min(business_code) INTO v_business FROM public.organization_businesses
      WHERE organization_id = v_org_id AND relationship_status = 'prospect'
      HAVING count(*) = 1;
    END IF;
    IF v_business IS NULL THEN
      RAISE EXCEPTION 'Say which business this outreach is for' USING ERRCODE = 'check_violation';
    END IF;
    v_owner := v_org.owner_id;
    IF v_owner IS NULL THEN
      RAISE EXCEPTION 'The organisation has no owner to follow up' USING ERRCODE = 'check_violation';
    END IF;
    v_lead_id := public.save_sales_lead(NULL, jsonb_build_object(
      'title', left(coalesce(public.org_text(p, 'lead_title'), 'Outreach: ' || v_org.name), 160),
      'source', 'direct_outreach',
      'source_detail', left(coalesce(public.org_text(p, 'source_detail'), 'Outreach email'), 300),
      'organization_id', v_org_id,
      'owner_id', v_owner,
      'needs', public.org_text(p, 'needs'),
      'info_origin', 'ai_suggested',
      'businesses', jsonb_build_array(jsonb_build_object('business', v_business, 'is_primary', true))), true);
    IF v_prospect IS NOT NULL THEN
      UPDATE public.sales_leads SET external_ref = 'sheet:' || v_prospect WHERE id = v_lead_id AND external_ref IS NULL;
    END IF;
    IF (p ->> 'priority') IS NOT NULL THEN
      PERFORM public.set_sales_lead_priority(v_lead_id, (p ->> 'priority')::int);
    END IF;
    v_created_lead := true;
  END IF;

  IF v_lead_id IS NULL THEN
    RETURN jsonb_build_object('status', 'unmatched',
      'message', 'No lead or prospect matches this message; nothing was recorded.');
  END IF;

  SELECT * INTO v_lead FROM public.sales_leads WHERE id = v_lead_id;
  IF NOT FOUND OR v_lead.archived_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'unmatched', 'message', 'The lead is archived or missing; nothing was recorded.');
  END IF;
  SELECT * INTO v_org FROM public.organizations WHERE id = v_lead.organization_id;
  SELECT business INTO v_business FROM public.sales_lead_businesses WHERE sales_lead_id = v_lead.id
    ORDER BY is_primary DESC, business LIMIT 1;
  v_owner := coalesce(v_lead.owner_id, v_org.owner_id, auth.uid());
  v_day := public.kampala_date(now());
  IF v_org.do_not_contact_at IS NOT NULL AND v_event = 'sent' THEN
    v_warnings := array_append(v_warnings, 'This organisation asked not to be contacted.');
  END IF;

  v_details := concat_ws(E'\n\n', nullif(v_summary, ''), 'Mail message ' || v_msg ||
    CASE WHEN v_thread IS NOT NULL THEN ', thread ' || v_thread ELSE '' END || '.');

  IF v_event = 'sent' THEN
    v_activity := public.save_activity(NULL, jsonb_build_object(
      'status', 'completed', 'kind', 'email', 'direction', 'outbound', 'subject', v_subject, 'details', v_details,
      'organization_id', v_lead.organization_id, 'business', v_business, 'owner_id', v_owner,
      'occurred_at', v_at, 'leads', jsonb_build_array(v_lead.id)));
    UPDATE public.activities SET external_ref = v_ref, external_thread = v_thread_ref WHERE id = v_activity;
    IF v_lead.status = 'new' THEN
      PERFORM public.set_sales_lead_status(v_lead.id, 'assessing', NULL, 'Outreach email sent.');
    END IF;
    -- One open follow-up per lead: the newest email replaces an earlier open one.
    v_cancelled := public.outreach_cancel_follow_ups(v_lead.id, 'Replaced by the follow-up for a later email.');
    v_task := public.save_activity(NULL, jsonb_build_object(
      'status', 'planned', 'kind', 'task', 'subject', left('Follow up if no reply: ' || v_subject, 200),
      'details', 'Planned automatically when the outreach email was sent.',
      'organization_id', v_lead.organization_id, 'business', v_business, 'owner_id', v_owner,
      'due_on', greatest(public.kampala_date(v_at) + 7, v_day), 'leads', jsonb_build_array(v_lead.id),
      'next_action_for', jsonb_build_object('sales_lead_id', v_lead.id)));
    UPDATE public.activities SET external_ref = 'followup:' || v_msg WHERE id = v_task;

  ELSIF v_event = 'bounced' THEN
    v_activity := public.save_activity(NULL, jsonb_build_object(
      'status', 'completed', 'kind', 'note', 'subject', left('Email bounced: ' || v_subject, 200), 'details', v_details,
      'organization_id', v_lead.organization_id, 'business', v_business, 'owner_id', v_owner,
      'occurred_at', v_at, 'leads', jsonb_build_array(v_lead.id)));
    UPDATE public.activities SET external_ref = v_ref, external_thread = v_thread_ref WHERE id = v_activity;
    v_cancelled := public.outreach_cancel_follow_ups(v_lead.id, 'The email bounced.');
    v_task := public.save_activity(NULL, jsonb_build_object(
      'status', 'planned', 'kind', 'task', 'subject', 'Find a working email address',
      'details', 'The outreach email bounced. Find a working address or another way in.',
      'organization_id', v_lead.organization_id, 'business', v_business, 'owner_id', v_owner,
      'due_on', public.outreach_next_working_day(v_day), 'leads', jsonb_build_array(v_lead.id),
      'next_action_for', jsonb_build_object('sales_lead_id', v_lead.id)));
    UPDATE public.activities SET external_ref = 'task:' || v_msg WHERE id = v_task;
    IF v_lead.status IN ('new', 'assessing') THEN
      PERFORM public.set_sales_lead_status(v_lead.id, 'awaiting_info', NULL, 'Outreach email bounced.');
    END IF;

  ELSE -- replied
    IF v_counterpart ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      SELECT id INTO v_contact FROM public.organization_contacts
      WHERE organization_id = v_lead.organization_id AND lower(email) = v_counterpart AND archived_at IS NULL;
      IF v_contact IS NULL AND char_length(btrim(coalesce(v_name, ''))) >= 2 THEN
        v_contact := public.save_organization_contact(NULL, v_lead.organization_id, jsonb_build_object(
          'full_name', left(btrim(v_name), 160), 'email', v_counterpart, 'consent_basis', 'provided_by_contact',
          'source', left('Replied to outreach on ' || to_char(public.kampala_date(v_at), 'DD Mon YYYY'), 200),
          'preferred_channel', 'email'));
      END IF;
    END IF;
    v_activity := public.save_activity(NULL, jsonb_build_object(
      'status', 'completed', 'kind', 'email', 'direction', 'inbound', 'subject', v_subject, 'details', v_details,
      'organization_id', v_lead.organization_id, 'business', v_business, 'owner_id', v_owner,
      'occurred_at', v_at, 'leads', jsonb_build_array(v_lead.id),
      'contacts', CASE WHEN v_contact IS NOT NULL THEN jsonb_build_array(v_contact) ELSE '[]'::jsonb END));
    UPDATE public.activities SET external_ref = v_ref, external_thread = v_thread_ref WHERE id = v_activity;
    v_cancelled := public.outreach_cancel_follow_ups(v_lead.id,
      'They replied on ' || to_char(public.kampala_date(v_at), 'DD Mon YYYY') || '.');
    IF v_opt_out THEN
      PERFORM public.set_do_not_contact('organization', v_lead.organization_id, true,
        'Asked not to be contacted (reply on ' || to_char(public.kampala_date(v_at), 'DD Mon YYYY') || ')');
      IF v_contact IS NOT NULL THEN
        PERFORM public.set_do_not_contact('contact', v_contact, true, 'Asked not to be contacted');
      END IF;
    END IF;
    v_task := public.save_activity(NULL, jsonb_build_object(
      'status', 'planned', 'kind', 'task', 'priority', 'high',
      'subject', left(CASE WHEN v_opt_out THEN 'Confirm removal and close the lead: '
        ELSE 'Answer ' END || coalesce(nullif(btrim(v_name), ''), v_org.name), 200),
      'details', CASE WHEN v_opt_out THEN 'They asked not to be contacted. Do not email them again; close the lead.'
        ELSE 'They replied to the outreach email. Read the reply and answer.' END,
      'organization_id', v_lead.organization_id, 'business', v_business, 'owner_id', v_owner,
      'due_on', public.outreach_next_working_day(v_day), 'leads', jsonb_build_array(v_lead.id),
      'contacts', CASE WHEN v_contact IS NOT NULL THEN jsonb_build_array(v_contact) ELSE '[]'::jsonb END,
      'next_action_for', jsonb_build_object('sales_lead_id', v_lead.id)));
    UPDATE public.activities SET external_ref = 'task:' || v_msg WHERE id = v_task;
  END IF;

  PERFORM public.write_audit_log('outreach.recorded', 'sales_leads', v_lead.id, NULL, NULL,
    jsonb_build_object('event', v_event, 'external_ref', v_ref, 'activity_id', v_activity, 'task_id', v_task,
      'lead_created', v_created_lead, 'follow_ups_cancelled', v_cancelled, 'opt_out', v_opt_out));
  RETURN jsonb_build_object('status', 'created', 'event', v_event,
    'lead_id', v_lead.id, 'lead_reference', v_lead.reference, 'lead_created', v_created_lead,
    'activity_id', v_activity, 'activity_reference', (SELECT reference FROM public.activities WHERE id = v_activity),
    'task_reference', (SELECT reference FROM public.activities WHERE id = v_task),
    'follow_ups_cancelled', v_cancelled, 'contact_id', v_contact, 'warnings', to_jsonb(v_warnings));
END;
$$;

REVOKE ALL ON FUNCTION public.guard_external_ref() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_activity_external_ref() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outreach_next_working_day(DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.outreach_cancel_follow_ups(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_external_ref(TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_do_not_contact(TEXT, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_sales_lead_priority(UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_outreach_event(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_external_ref(TEXT, UUID, TEXT, TEXT), public.set_do_not_contact(TEXT, UUID, BOOLEAN, TEXT),
  public.set_sales_lead_priority(UUID, INTEGER), public.record_outreach_event(JSONB) TO authenticated;

COMMIT;
