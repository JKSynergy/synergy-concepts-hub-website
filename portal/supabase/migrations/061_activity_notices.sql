-- ============================================================================
-- Migration 061: In-app activity notices (Client Acquisition, Phase 4)
-- SCH Portal / Synergy Concepts Hub
--
--   activity_notices                one row per person told, inside the app, that
--                                   someone else assigned, rescheduled, completed,
--                                   cancelled or reopened their work (decision A11)
--   staff_notification_preferences  which of those notices a person wants
--
-- Notices are written by the functions in 062, in the same transaction as the
-- change they describe, and only when someone other than the recipient acted.
-- dedupe_key is unique, so one change can never produce two notices.
-- A person reads only their own notices; the only change is marking them read.
-- Nothing here sends email or any other message (the staff digest, decision A10,
-- is deferred: there is no delivery table, route or schedule).
-- Due-today and overdue lists are not stored: they are worked out on page load.
-- Reversed by down/061_activity_notices.down.sql.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.activity_notices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  activity_id UUID NOT NULL REFERENCES public.activities(id) ON DELETE RESTRICT,
  history_id UUID NULL REFERENCES public.activity_history(id) ON DELETE RESTRICT,
  event TEXT NOT NULL CHECK (event IN ('assigned', 'rescheduled', 'completed', 'cancelled', 'reopened')),
  actor_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ NULL,
  CONSTRAINT activity_notices_not_self CHECK (actor_id IS DISTINCT FROM recipient_id)
);
CREATE INDEX IF NOT EXISTS activity_notices_recipient_idx ON public.activity_notices (recipient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS activity_notices_unread_idx ON public.activity_notices (recipient_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS activity_notices_activity_idx ON public.activity_notices (activity_id);

-- Only read_at may change, and only from empty to set. Never deleted.
CREATE OR REPLACE FUNCTION public.guard_activity_notice()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Notices are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id <> OLD.id OR NEW.recipient_id <> OLD.recipient_id OR NEW.activity_id <> OLD.activity_id
     OR NEW.history_id IS DISTINCT FROM OLD.history_id OR NEW.event <> OLD.event
     OR NEW.actor_id IS DISTINCT FROM OLD.actor_id OR NEW.dedupe_key <> OLD.dedupe_key
     OR NEW.created_at <> OLD.created_at OR OLD.read_at IS NOT NULL OR NEW.read_at IS NULL THEN
    RAISE EXCEPTION 'A notice can only be marked read' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS activity_notices_guard ON public.activity_notices;
CREATE TRIGGER activity_notices_guard BEFORE UPDATE OR DELETE ON public.activity_notices
  FOR EACH ROW EXECUTE FUNCTION public.guard_activity_notice();
DROP TRIGGER IF EXISTS activity_notices_no_truncate ON public.activity_notices;
CREATE TRIGGER activity_notices_no_truncate BEFORE TRUNCATE ON public.activity_notices
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_activity_notice();

-- In-app notice preferences. No row means every notice is wanted.
CREATE TABLE IF NOT EXISTS public.staff_notification_preferences (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE RESTRICT,
  notify_assigned BOOLEAN NOT NULL DEFAULT true,
  notify_rescheduled BOOLEAN NOT NULL DEFAULT true,
  notify_completed BOOLEAN NOT NULL DEFAULT true,
  notify_cancelled BOOLEAN NOT NULL DEFAULT true,
  notify_reopened BOOLEAN NOT NULL DEFAULT true,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS staff_notification_preferences_no_delete ON public.staff_notification_preferences;
CREATE TRIGGER staff_notification_preferences_no_delete BEFORE DELETE ON public.staff_notification_preferences
  FOR EACH ROW EXECUTE FUNCTION public.reject_activity_delete();

-- Access -------------------------------------------------------------------------------------------
ALTER TABLE public.activity_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_notification_preferences ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.activity_notices, public.staff_notification_preferences FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.activity_notices, public.staff_notification_preferences
  FROM authenticated;
GRANT SELECT ON public.activity_notices, public.staff_notification_preferences TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.activity_notices, public.staff_notification_preferences TO service_role;

-- Personal: each person sees only their own notices and preferences
-- (administrators included); admins may also read everyone's preferences.
DROP POLICY IF EXISTS activity_notices_select_own ON public.activity_notices;
CREATE POLICY activity_notices_select_own ON public.activity_notices
  FOR SELECT TO authenticated USING (public.is_staff() AND recipient_id = auth.uid());
DROP POLICY IF EXISTS staff_notification_preferences_select ON public.staff_notification_preferences;
CREATE POLICY staff_notification_preferences_select ON public.staff_notification_preferences
  FOR SELECT TO authenticated USING (public.is_staff() AND (user_id = auth.uid() OR public.is_admin()));

REVOKE ALL ON FUNCTION public.guard_activity_notice() FROM PUBLIC, anon, authenticated;

COMMIT;
