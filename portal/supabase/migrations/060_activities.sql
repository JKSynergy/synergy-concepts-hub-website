-- ============================================================================
-- Migration 060: Activities and follow-ups (Client Acquisition, Phase 4)
-- SCH Portal / Synergy Concepts Hub
--
-- One entity (decision A1): an activity is either
--   * logged    something that happened (call, meeting, email, note, task, other),
--               created as "completed" with when it happened; or
--   * planned   a follow-up somebody has committed to (owner, due date), later
--               completed (with outcome), rescheduled or cancelled.
--
--   activities         one row per activity; ACT-YYYY-NNNN
--   activity_links     typed links to contacts, sales leads and opportunities
--                      (decision A2); a link is removed by marking it, never deleted
--   activity_history   append-only: every meaningful change (decision A5)
--
-- The organisation is required, except while the only linked lead has none yet
-- (decision A3). Every link must belong to the activity's organisation.
-- Nothing is ever deleted (decision A4): no DELETE grant, and triggers refuse
-- DELETE and TRUNCATE. Mistakes are archived by an administrator (062).
-- Dates people choose are Africa/Kampala calendar dates; due_at is the moment a
-- planned activity becomes overdue, computed here in Africa/Kampala whatever the
-- session time zone.
-- Signed-in admin and staff can only read; every write goes through the
-- SECURITY DEFINER functions in migration 062. Finance and clients see nothing.
-- Nothing here changes an organisation, contact, lead or opportunity.
-- Reversed by down/060_activities.down.sql.
-- ============================================================================

BEGIN;

-- 0. Kampala time helpers ------------------------------------------------------------------------

-- The Kampala calendar date of a moment.
CREATE OR REPLACE FUNCTION public.kampala_date(p_at TIMESTAMPTZ)
RETURNS DATE
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = public
AS $$ SELECT (p_at AT TIME ZONE 'Africa/Kampala')::date $$;

-- The moment a follow-up becomes overdue: its time on its date in Kampala, or the
-- end of that day (23:59:59) when no time was given.
CREATE OR REPLACE FUNCTION public.activity_due_at(p_on DATE, p_time TIME)
RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT CASE WHEN p_on IS NULL THEN NULL
    ELSE ((p_on + coalesce(p_time, TIME '23:59:59'))::timestamp AT TIME ZONE 'Africa/Kampala') END
$$;

-- 1. activities ----------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT NOT NULL UNIQUE CHECK (reference ~ '^ACT-[0-9]{4}-[0-9]{4,}$'),
  kind TEXT NOT NULL CHECK (kind IN ('call', 'meeting', 'email', 'note', 'task', 'other')),
  direction TEXT NULL CHECK (direction IN ('inbound', 'outbound')),
  status TEXT NOT NULL CHECK (status IN ('planned', 'completed', 'cancelled')),
  subject TEXT NOT NULL CHECK (char_length(btrim(subject)) BETWEEN 3 AND 200 AND public.check_no_secrets_in_text(subject)),
  details TEXT NULL CHECK (char_length(details) <= 8000 AND public.check_no_secrets_in_text(details)),

  organization_id UUID NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  business TEXT NULL REFERENCES public.business_units(code) ON DELETE RESTRICT,
  owner_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),

  due_on DATE NULL,
  due_time TIME NULL,
  due_at TIMESTAMPTZ NULL,
  starts_at TIMESTAMPTZ NULL,
  ends_at TIMESTAMPTZ NULL,
  occurred_at TIMESTAMPTZ NULL,
  outcome TEXT NULL CHECK (char_length(outcome) <= 4000 AND public.check_no_secrets_in_text(outcome)),

  completed_at TIMESTAMPTZ NULL,
  completed_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  cancelled_at TIMESTAMPTZ NULL,
  cancelled_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  cancel_reason TEXT NULL CHECK (char_length(cancel_reason) <= 2000 AND public.check_no_secrets_in_text(cancel_reason)),
  reschedule_count INTEGER NOT NULL DEFAULT 0 CHECK (reschedule_count >= 0),
  follows_activity_id UUID NULL REFERENCES public.activities(id) ON DELETE RESTRICT,

  archived_at TIMESTAMPTZ NULL,
  archived_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  archive_reason TEXT NULL CHECK (char_length(archive_reason) <= 2000 AND public.check_no_secrets_in_text(archive_reason)),

  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Direction only means something for calls and emails (decision A17).
  CONSTRAINT activities_direction_kind CHECK (direction IS NULL OR kind IN ('call', 'email')),
  -- A note is a record, never a commitment.
  CONSTRAINT activities_note_not_planned CHECK (kind <> 'note' OR status <> 'planned'),
  -- Planned: a due date (and its moment), nothing completed or cancelled.
  CONSTRAINT activities_planned_rules CHECK (status <> 'planned' OR (
    due_on IS NOT NULL AND due_at IS NOT NULL AND completed_at IS NULL AND cancelled_at IS NULL)),
  -- Completed: when it happened and when it was recorded as done; never cancelled.
  CONSTRAINT activities_completed_rules CHECK (status <> 'completed' OR (
    occurred_at IS NOT NULL AND completed_at IS NOT NULL AND cancelled_at IS NULL)),
  -- Completed calls and meetings record what came of them (decision A16).
  CONSTRAINT activities_outcome_required CHECK (status <> 'completed' OR kind NOT IN ('call', 'meeting')
    OR char_length(btrim(coalesce(outcome, ''))) >= 2),
  -- Cancelled: a reason; never completed.
  CONSTRAINT activities_cancelled_rules CHECK (status <> 'cancelled' OR (
    cancelled_at IS NOT NULL AND completed_at IS NULL AND char_length(btrim(coalesce(cancel_reason, ''))) >= 5)),
  CONSTRAINT activities_time_needs_date CHECK (due_time IS NULL OR due_on IS NOT NULL),
  CONSTRAINT activities_ends_after_start CHECK (ends_at IS NULL OR (starts_at IS NOT NULL AND ends_at >= starts_at)),
  CONSTRAINT activities_archive_reason CHECK ((archived_at IS NULL) = (archive_reason IS NULL)),
  CONSTRAINT activities_not_own_follow_up CHECK (follows_activity_id IS DISTINCT FROM id)
);

CREATE INDEX IF NOT EXISTS activities_owner_due_idx ON public.activities (owner_id, status, due_at);
CREATE INDEX IF NOT EXISTS activities_planned_due_idx ON public.activities (due_at) WHERE status = 'planned';
CREATE INDEX IF NOT EXISTS activities_org_idx ON public.activities (organization_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS activities_follows_idx ON public.activities (follows_activity_id);
CREATE INDEX IF NOT EXISTS activities_created_idx ON public.activities (created_at DESC);
CREATE INDEX IF NOT EXISTS activities_created_by_idx ON public.activities (created_by);

DROP TRIGGER IF EXISTS set_activities_updated_at ON public.activities;
CREATE TRIGGER set_activities_updated_at BEFORE UPDATE ON public.activities
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Integrity on every write, whatever the caller:
--   * reference, creator, creation time and the follow-up chain never change;
--   * due_at always matches due_on/due_time in Kampala;
--   * a completed or cancelled activity becomes planned again only through
--     reopen_activity (062), which sets app.activity_reopen for its transaction;
--   * completed and cancelled never turn into each other;
--   * the owner is an active admin or staff member;
--   * the organisation is not archived when set, and links stay with it.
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
      WHERE k.activity_id = NEW.id AND k.removed_at IS NULL
        AND coalesce(c.organization_id, l.organization_id, o.organization_id) IS DISTINCT FROM NEW.organization_id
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
DROP TRIGGER IF EXISTS activities_guard ON public.activities;
CREATE TRIGGER activities_guard BEFORE INSERT OR UPDATE ON public.activities
  FOR EACH ROW EXECUTE FUNCTION public.guard_activity();

CREATE OR REPLACE FUNCTION public.reject_activity_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Activities and their links are never deleted; an administrator can archive a mistaken record'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS activities_no_delete ON public.activities;
CREATE TRIGGER activities_no_delete BEFORE DELETE ON public.activities
  FOR EACH ROW EXECUTE FUNCTION public.reject_activity_delete();
DROP TRIGGER IF EXISTS activities_no_truncate ON public.activities;
CREATE TRIGGER activities_no_truncate BEFORE TRUNCATE ON public.activities
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_delete();

-- 2. activity_links ------------------------------------------------------------------------------
-- Exactly one target per row, each a real foreign key. A link that no longer
-- applies is marked removed (removed_at), so the record of it is kept.
CREATE TABLE IF NOT EXISTS public.activity_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id UUID NOT NULL REFERENCES public.activities(id) ON DELETE RESTRICT,
  contact_id UUID NULL REFERENCES public.organization_contacts(id) ON DELETE RESTRICT,
  sales_lead_id UUID NULL REFERENCES public.sales_leads(id) ON DELETE RESTRICT,
  opportunity_id UUID NULL REFERENCES public.opportunities(id) ON DELETE RESTRICT,
  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ NULL,
  removed_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT activity_links_one_target CHECK (num_nonnulls(contact_id, sales_lead_id, opportunity_id) = 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS activity_links_contact_uq ON public.activity_links (activity_id, contact_id)
  WHERE contact_id IS NOT NULL AND removed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS activity_links_lead_uq ON public.activity_links (activity_id, sales_lead_id)
  WHERE sales_lead_id IS NOT NULL AND removed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS activity_links_opportunity_uq ON public.activity_links (activity_id, opportunity_id)
  WHERE opportunity_id IS NOT NULL AND removed_at IS NULL;
CREATE INDEX IF NOT EXISTS activity_links_activity_idx ON public.activity_links (activity_id);
CREATE INDEX IF NOT EXISTS activity_links_contact_idx ON public.activity_links (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS activity_links_lead_idx ON public.activity_links (sales_lead_id) WHERE sales_lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS activity_links_opportunity_idx ON public.activity_links (opportunity_id) WHERE opportunity_id IS NOT NULL;

-- New links: the target exists, is not archived, and belongs to the activity's
-- organisation (a lead without an organisation fits an activity without one).
-- Only removed_at/removed_by may change afterwards, once.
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
  ELSE
    SELECT organization_id, NULL INTO v_target_org, v_archived FROM public.opportunities WHERE id = NEW.opportunity_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked record not found' USING ERRCODE = 'check_violation';
  END IF;
  IF v_archived IS NOT NULL THEN
    RAISE EXCEPTION 'An archived contact or lead cannot be linked to an activity' USING ERRCODE = 'check_violation';
  END IF;
  IF v_target_org IS DISTINCT FROM v_org THEN
    RAISE EXCEPTION 'Every linked contact, lead and opportunity must belong to the activity''s organisation'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS activity_links_guard ON public.activity_links;
CREATE TRIGGER activity_links_guard BEFORE INSERT OR UPDATE ON public.activity_links
  FOR EACH ROW EXECUTE FUNCTION public.guard_activity_link();
DROP TRIGGER IF EXISTS activity_links_no_delete ON public.activity_links;
CREATE TRIGGER activity_links_no_delete BEFORE DELETE ON public.activity_links
  FOR EACH ROW EXECUTE FUNCTION public.reject_activity_delete();
DROP TRIGGER IF EXISTS activity_links_no_truncate ON public.activity_links;
CREATE TRIGGER activity_links_no_truncate BEFORE TRUNCATE ON public.activity_links
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_delete();

-- Decision A3, checked when the transaction commits (after the links are written):
-- an activity has an organisation, or a linked lead that has none yet.
CREATE OR REPLACE FUNCTION public.check_activity_has_subject()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID := CASE WHEN TG_TABLE_NAME = 'activities' THEN NEW.id ELSE (to_jsonb(NEW) ->> 'activity_id')::uuid END;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.activities a
    WHERE a.id = v_id AND a.organization_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.activity_links k
                      WHERE k.activity_id = a.id AND k.sales_lead_id IS NOT NULL AND k.removed_at IS NULL)
  ) THEN
    RAISE EXCEPTION 'Choose the organisation, or the lead, this activity is about' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS activities_has_subject ON public.activities;
CREATE CONSTRAINT TRIGGER activities_has_subject AFTER INSERT OR UPDATE ON public.activities
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_activity_has_subject();
DROP TRIGGER IF EXISTS activity_links_has_subject ON public.activity_links;
CREATE CONSTRAINT TRIGGER activity_links_has_subject AFTER UPDATE ON public.activity_links
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_activity_has_subject();

-- 3. activity_history (append-only) -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activity_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id UUID NOT NULL REFERENCES public.activities(id) ON DELETE RESTRICT,
  event TEXT NOT NULL CHECK (event IN (
    'created', 'updated', 'assigned', 'rescheduled', 'completed', 'cancelled', 'reopened', 'archived',
    'link_added', 'link_removed')),
  from_status TEXT NULL,
  to_status TEXT NULL,
  from_owner UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  to_owner UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  from_due_at TIMESTAMPTZ NULL,
  to_due_at TIMESTAMPTZ NULL,
  link_kind TEXT NULL CHECK (link_kind IN ('contact', 'sales_lead', 'opportunity')),
  link_id UUID NULL,
  reason TEXT NULL CHECK (char_length(reason) <= 2000),
  changes JSONB NULL,
  actor_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS activity_history_activity_idx ON public.activity_history (activity_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.reject_activity_history_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Activity history cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS activity_history_append_only ON public.activity_history;
CREATE TRIGGER activity_history_append_only BEFORE UPDATE OR DELETE ON public.activity_history
  FOR EACH ROW EXECUTE FUNCTION public.reject_activity_history_change();
DROP TRIGGER IF EXISTS activity_history_no_truncate ON public.activity_history;
CREATE TRIGGER activity_history_no_truncate BEFORE TRUNCATE ON public.activity_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_activity_history_change();

-- Written by trigger, so no code path can change an activity without a record.
-- The functions in 062 pass the reason or note through app.activity_note.
CREATE OR REPLACE FUNCTION public.record_activity_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_note TEXT := nullif(current_setting('app.activity_note', true), '');
  v_changes JSONB;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.activity_history (activity_id, event, to_status, to_owner, to_due_at, reason, actor_id)
    VALUES (NEW.id, 'created', NEW.status, NEW.owner_id, NEW.due_at, v_note, auth.uid());
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.activity_history (activity_id, event, from_status, to_status, from_due_at, to_due_at, reason,
      changes, actor_id)
    VALUES (NEW.id,
      CASE NEW.status WHEN 'completed' THEN 'completed' WHEN 'cancelled' THEN 'cancelled' ELSE 'reopened' END,
      OLD.status, NEW.status, OLD.due_at, NEW.due_at,
      CASE NEW.status WHEN 'cancelled' THEN NEW.cancel_reason ELSE v_note END,
      CASE WHEN NEW.status = 'planned' THEN jsonb_build_object('outcome', OLD.outcome, 'occurred_at', OLD.occurred_at,
             'completed_at', OLD.completed_at, 'cancel_reason', OLD.cancel_reason)
           WHEN NEW.status = 'completed' THEN jsonb_build_object('outcome', NEW.outcome, 'occurred_at', NEW.occurred_at) END,
      auth.uid());
  ELSIF NEW.due_at IS DISTINCT FROM OLD.due_at THEN
    INSERT INTO public.activity_history (activity_id, event, from_due_at, to_due_at, reason, actor_id)
    VALUES (NEW.id, 'rescheduled', OLD.due_at, NEW.due_at, v_note, auth.uid());
  END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    INSERT INTO public.activity_history (activity_id, event, from_owner, to_owner, reason, actor_id)
    VALUES (NEW.id, 'assigned', OLD.owner_id, NEW.owner_id, v_note, auth.uid());
  END IF;
  IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN
    INSERT INTO public.activity_history (activity_id, event, reason, actor_id)
    VALUES (NEW.id, 'archived', NEW.archive_reason, auth.uid());
  END IF;
  -- Field edits (old and new values), outside the status change itself.
  SELECT jsonb_object_agg(k, jsonb_build_object('from', to_jsonb(OLD) -> k, 'to', to_jsonb(NEW) -> k)) INTO v_changes
  FROM unnest(ARRAY['subject', 'details', 'direction', 'business', 'priority', 'starts_at', 'ends_at',
                    'organization_id'] ||
              CASE WHEN NEW.status = OLD.status THEN ARRAY['outcome', 'occurred_at'] ELSE ARRAY[]::text[] END) k
  WHERE to_jsonb(OLD) -> k IS DISTINCT FROM to_jsonb(NEW) -> k;
  IF v_changes IS NOT NULL THEN
    INSERT INTO public.activity_history (activity_id, event, changes, actor_id)
    VALUES (NEW.id, 'updated', v_changes, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS activities_history ON public.activities;
CREATE TRIGGER activities_history AFTER INSERT OR UPDATE ON public.activities
  FOR EACH ROW EXECUTE FUNCTION public.record_activity_history();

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
         ELSE 'opportunity' END,
    coalesce(NEW.contact_id, NEW.sales_lead_id, NEW.opportunity_id), auth.uid());
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS activity_links_history ON public.activity_links;
CREATE TRIGGER activity_links_history AFTER INSERT OR UPDATE ON public.activity_links
  FOR EACH ROW EXECUTE FUNCTION public.record_activity_link_history();

-- 4. Access ---------------------------------------------------------------------------------------------
ALTER TABLE public.activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.activities, public.activity_links, public.activity_history FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.activities, public.activity_links, public.activity_history
  FROM authenticated;
GRANT SELECT ON public.activities, public.activity_links, public.activity_history TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.activities, public.activity_links TO service_role;
GRANT SELECT, INSERT ON public.activity_history TO service_role;

DROP POLICY IF EXISTS activities_select_staff ON public.activities;
CREATE POLICY activities_select_staff ON public.activities
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS activity_links_select_staff ON public.activity_links;
CREATE POLICY activity_links_select_staff ON public.activity_links
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS activity_history_select_staff ON public.activity_history;
CREATE POLICY activity_history_select_staff ON public.activity_history
  FOR SELECT TO authenticated USING (public.is_staff());

REVOKE ALL ON FUNCTION public.guard_activity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reject_activity_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_activity_link() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_activity_has_subject() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reject_activity_history_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_activity_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_activity_link_history() FROM PUBLIC, anon, authenticated;
-- Internal: used by the triggers here and the functions in 062 (which run as their owner).
REVOKE ALL ON FUNCTION public.kampala_date(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_due_at(DATE, TIME) FROM PUBLIC, anon, authenticated;

COMMIT;
