-- ============================================================================
-- Migration 057: Opportunities (Client Acquisition, Phase 3: sales pipeline)
-- SCH Portal / Synergy Concepts Hub
--
-- An opportunity is one Synergy business pursuing one qualified sales lead
-- (migration 054). A lead can produce at most one opportunity per business,
-- so up to four.
--
--   opportunity_stages             the 12 fixed stages; nobody can add, remove,
--                                  rename or reorder them
--   opportunity_stage_transitions  which moves between stages are permitted;
--                                  an administrator can switch the adjustable ones
--   opportunities                  one row per lead and business; OPP-YYYY-NNNN
--   opportunity_collaborators      colleagues helping the owner (no extra rights)
--   opportunity_history            append-only: creation, stage, value, owner,
--                                  expected close, reopening, collaborators
--
-- Each stage's entry criteria are CHECK constraints here, so no code path can
-- skip them. The transition rules are enforced by set_opportunity_stage (058).
-- Signed-in users can only read (admin and staff); every write goes through the
-- SECURITY DEFINER functions in migration 058. Finance and clients see nothing.
-- Nothing here creates a sign-in account, client, project, agreement, booking,
-- quotation, invoice or payment. Pipeline values are estimates, not revenue.
-- Reversed by down/057_opportunities.down.sql.
-- ============================================================================

BEGIN;

-- 1. Stages (fixed) ----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.opportunity_stages (
  code TEXT PRIMARY KEY CHECK (code ~ '^[a-z_]{3,30}$'),
  position SMALLINT NOT NULL UNIQUE CHECK (position BETWEEN 1 AND 12),
  label TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('open', 'won', 'lost', 'closed')),
  is_terminal BOOLEAN GENERATED ALWAYS AS (outcome <> 'open') STORED
);

INSERT INTO public.opportunity_stages (code, position, label, description, outcome) VALUES
  ('opened', 1, 'Opened', 'Created from a qualified lead; not yet worked.', 'open'),
  ('discovery', 2, 'Discovery', 'Conversations to understand the situation, the people and the constraints.', 'open'),
  ('needs_confirmed', 3, 'Needs confirmed', 'The prospect has agreed what they need, the scope and rough timing.', 'open'),
  ('solution', 4, 'Solution development', 'Shaping the approach, team and rough cost.', 'open'),
  ('proposal_preparation', 5, 'Proposal preparation', 'Writing the proposal or quotation.', 'open'),
  ('proposal_submitted', 6, 'Proposal submitted', 'The proposal is with the prospect.', 'open'),
  ('follow_up', 7, 'Follow-up', 'Chasing a response and answering questions.', 'open'),
  ('negotiation', 8, 'Negotiation', 'Agreeing price, scope or terms.', 'open'),
  ('decision_pending', 9, 'Decision pending', 'Everything is with the prospect for a decision.', 'open'),
  ('won', 10, 'Won', 'The prospect accepted.', 'won'),
  ('lost', 11, 'Lost', 'The prospect chose not to proceed with us.', 'lost'),
  ('closed', 12, 'Closed without decision', 'The pursuit ended without a win or a loss.', 'closed')
ON CONFLICT (code) DO NOTHING;

CREATE OR REPLACE FUNCTION public.reject_opportunity_stage_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'The pipeline stages are fixed and cannot be added, removed or changed'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS opportunity_stages_fixed ON public.opportunity_stages;
CREATE TRIGGER opportunity_stages_fixed BEFORE INSERT OR UPDATE OR DELETE ON public.opportunity_stages
  FOR EACH ROW EXECUTE FUNCTION public.reject_opportunity_stage_change();
DROP TRIGGER IF EXISTS opportunity_stages_no_truncate ON public.opportunity_stages;
CREATE TRIGGER opportunity_stages_no_truncate BEFORE TRUNCATE ON public.opportunity_stages
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_opportunity_stage_change();

-- 2. Permitted transitions ----------------------------------------------------------------
-- kind: forward  (to a later open stage; skipping is allowed by default)
--       backward (to an earlier open stage; a note is always required)
--       win      (to won; by default only from Proposal submitted onwards)
--       finish   (to lost or closed; always allowed, not adjustable)
-- Moves into "opened" and out of won/lost/closed have no row: they never happen
-- through a stage change (reopening is its own admin-only function).
CREATE TABLE IF NOT EXISTS public.opportunity_stage_transitions (
  from_stage TEXT NOT NULL REFERENCES public.opportunity_stages(code) ON DELETE RESTRICT,
  to_stage TEXT NOT NULL REFERENCES public.opportunity_stages(code) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('forward', 'backward', 'win', 'finish')),
  allowed BOOLEAN NOT NULL,
  note_required BOOLEAN NOT NULL DEFAULT false,
  adjustable BOOLEAN NOT NULL,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (from_stage, to_stage),
  CONSTRAINT opportunity_transitions_not_same CHECK (from_stage <> to_stage),
  CONSTRAINT opportunity_transitions_not_into_opened CHECK (to_stage <> 'opened'),
  CONSTRAINT opportunity_transitions_backward_note CHECK (kind <> 'backward' OR note_required),
  CONSTRAINT opportunity_transitions_finish_fixed CHECK (kind <> 'finish' OR (allowed AND NOT adjustable))
);

INSERT INTO public.opportunity_stage_transitions (from_stage, to_stage, kind, allowed, note_required, adjustable)
SELECT f.code, t.code,
  CASE WHEN t.outcome = 'won' THEN 'win'
       WHEN t.outcome IN ('lost', 'closed') THEN 'finish'
       WHEN t.position > f.position THEN 'forward'
       ELSE 'backward' END,
  CASE WHEN t.outcome = 'won' THEN f.position >= 6 ELSE true END,
  t.outcome = 'open' AND t.position < f.position,
  -- Fixed: lost/closed are always possible; winning straight from "opened" is never possible.
  NOT (t.outcome IN ('lost', 'closed') OR (t.outcome = 'won' AND f.code = 'opened'))
FROM public.opportunity_stages f
CROSS JOIN public.opportunity_stages t
WHERE f.outcome = 'open' AND t.code <> f.code AND t.code <> 'opened'
ON CONFLICT (from_stage, to_stage) DO NOTHING;

-- Only "allowed" and "note_required" of adjustable rows can change.
CREATE OR REPLACE FUNCTION public.guard_opportunity_transition_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Stage transitions cannot be added or removed, only switched on or off'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.from_stage <> OLD.from_stage OR NEW.to_stage <> OLD.to_stage OR NEW.kind <> OLD.kind
     OR NEW.adjustable <> OLD.adjustable THEN
    RAISE EXCEPTION 'Only whether a move is allowed, and whether it needs a note, can be changed'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT OLD.adjustable AND (NEW.allowed <> OLD.allowed OR NEW.note_required <> OLD.note_required) THEN
    RAISE EXCEPTION 'This move is a fixed rule and cannot be changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS opportunity_transitions_guard ON public.opportunity_stage_transitions;
CREATE TRIGGER opportunity_transitions_guard BEFORE INSERT OR UPDATE OR DELETE ON public.opportunity_stage_transitions
  FOR EACH ROW EXECUTE FUNCTION public.guard_opportunity_transition_change();
DROP TRIGGER IF EXISTS opportunity_transitions_no_truncate ON public.opportunity_stage_transitions;
CREATE TRIGGER opportunity_transitions_no_truncate BEFORE TRUNCATE ON public.opportunity_stage_transitions
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_opportunity_transition_change();

-- 3. opportunities ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.opportunities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT NOT NULL UNIQUE CHECK (reference ~ '^OPP-[0-9]{4}-[0-9]{4,}$'),
  sales_lead_id UUID NOT NULL REFERENCES public.sales_leads(id) ON DELETE RESTRICT,
  business TEXT NOT NULL REFERENCES public.business_units(code) ON DELETE RESTRICT,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  contact_id UUID NULL REFERENCES public.organization_contacts(id) ON DELETE RESTRICT,

  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 3 AND 160 AND public.check_no_secrets_in_text(title)),
  description TEXT NULL CHECK (char_length(description) <= 4000 AND public.check_no_secrets_in_text(description)),
  owner_id UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,

  stage TEXT NOT NULL DEFAULT 'opened' REFERENCES public.opportunity_stages(code) ON DELETE RESTRICT,
  outcome TEXT GENERATED ALWAYS AS (CASE stage WHEN 'won' THEN 'won' WHEN 'lost' THEN 'lost'
    WHEN 'closed' THEN 'closed' ELSE 'open' END) STORED,
  outcome_reason TEXT NULL,
  outcome_note TEXT NULL CHECK (char_length(outcome_note) <= 2000 AND public.check_no_secrets_in_text(outcome_note)),
  -- The note of the latest stage change or reopening (copied into the history).
  stage_note TEXT NULL CHECK (char_length(stage_note) <= 2000 AND public.check_no_secrets_in_text(stage_note)),

  value_status TEXT NOT NULL DEFAULT 'unknown' CHECK (value_status IN ('unknown', 'estimated', 'confirmed')),
  estimated_value NUMERIC(14, 2) NULL CHECK (estimated_value >= 0),
  confirmed_value NUMERIC(14, 2) NULL CHECK (confirmed_value >= 0),
  currency TEXT NULL CHECK (currency IN ('UGX', 'USD')),

  expected_close_on DATE NULL,
  actual_close_on DATE NULL,
  next_action TEXT NULL CHECK (char_length(next_action) <= 300 AND public.check_no_secrets_in_text(next_action)),
  next_action_on DATE NULL,
  notes TEXT NULL CHECK (char_length(notes) <= 8000 AND public.check_no_secrets_in_text(notes)),

  closed_at TIMESTAMPTZ NULL,
  closed_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- One opportunity per lead and business.
  CONSTRAINT opportunities_one_per_lead_business UNIQUE (sales_lead_id, business),
  CONSTRAINT opportunities_contact_needs_org CHECK (contact_id IS NULL OR organization_id IS NOT NULL),

  -- Value: unknown has no amounts; estimated has an estimate; confirmed has an agreed amount.
  CONSTRAINT opportunities_value_rules CHECK (
    CASE value_status
      WHEN 'unknown' THEN estimated_value IS NULL AND confirmed_value IS NULL AND currency IS NULL
      WHEN 'estimated' THEN estimated_value IS NOT NULL AND confirmed_value IS NULL AND currency IS NOT NULL
      WHEN 'confirmed' THEN confirmed_value IS NOT NULL AND currency IS NOT NULL
    END),

  -- Outcome fields belong to won, lost and closed, each with its own reasons.
  CONSTRAINT opportunities_outcome_reason CHECK (
    CASE stage
      WHEN 'won' THEN outcome_reason IN ('price', 'quality', 'relationship', 'referral', 'availability', 'scope_fit', 'other')
      WHEN 'lost' THEN outcome_reason IN ('competitor', 'price', 'no_budget', 'timing', 'scope_changed', 'in_house',
        'unresponsive', 'other')
      WHEN 'closed' THEN outcome_reason IN ('withdrawn', 'cancelled', 'no_response', 'created_in_error', 'duplicate', 'other')
      ELSE outcome_reason IS NULL AND outcome_note IS NULL
    END),
  CONSTRAINT opportunities_other_needs_note CHECK (
    outcome_reason IS DISTINCT FROM 'other' OR char_length(btrim(coalesce(outcome_note, ''))) >= 5),
  CONSTRAINT opportunities_close_dates CHECK (
    (stage IN ('won', 'lost', 'closed')) = (actual_close_on IS NOT NULL AND closed_at IS NOT NULL)),

  -- Entry criteria (also listed by opportunity_stage_gaps in 058).
  -- After "opened": an owner, and a next action with a date, while open.
  CONSTRAINT opportunities_worked_stage CHECK (
    stage NOT IN ('discovery', 'needs_confirmed', 'solution', 'proposal_preparation', 'proposal_submitted',
      'follow_up', 'negotiation', 'decision_pending')
    OR (owner_id IS NOT NULL AND next_action IS NOT NULL AND next_action_on IS NOT NULL)),
  -- From "needs confirmed": a meaningful description (20 characters or more).
  CONSTRAINT opportunities_needs_described CHECK (
    stage NOT IN ('needs_confirmed', 'solution', 'proposal_preparation', 'proposal_submitted',
      'follow_up', 'negotiation', 'decision_pending')
    OR char_length(btrim(coalesce(description, ''))) >= 20),
  -- From "proposal submitted": a value (estimated or confirmed) and an expected close date.
  CONSTRAINT opportunities_proposal_valued CHECK (
    stage NOT IN ('proposal_submitted', 'follow_up', 'negotiation', 'decision_pending')
    OR (value_status <> 'unknown' AND expected_close_on IS NOT NULL)),
  -- Won: an agreed value in a currency, a close date and a reason (reason and date above).
  CONSTRAINT opportunities_won_confirmed CHECK (stage <> 'won' OR value_status = 'confirmed')
);

CREATE INDEX IF NOT EXISTS opportunities_business_stage_idx ON public.opportunities (business, stage);
CREATE INDEX IF NOT EXISTS opportunities_owner_idx ON public.opportunities (owner_id, next_action_on);
CREATE INDEX IF NOT EXISTS opportunities_org_idx ON public.opportunities (organization_id);
CREATE INDEX IF NOT EXISTS opportunities_lead_idx ON public.opportunities (sales_lead_id);
CREATE INDEX IF NOT EXISTS opportunities_stage_close_idx ON public.opportunities (stage, expected_close_on);
CREATE INDEX IF NOT EXISTS opportunities_created_idx ON public.opportunities (created_at DESC);

DROP TRIGGER IF EXISTS set_opportunities_updated_at ON public.opportunities;
CREATE TRIGGER set_opportunities_updated_at BEFORE UPDATE ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- The organisation is the lead's and never changes; so are the lead and the business.
-- The contact belongs to the organisation; the owner is an active admin or staff member.
CREATE OR REPLACE FUNCTION public.guard_opportunity_links()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.sales_lead_id <> OLD.sales_lead_id OR NEW.business <> OLD.business
      OR NEW.organization_id <> OLD.organization_id OR NEW.reference <> OLD.reference) THEN
    RAISE EXCEPTION 'The lead, business, organisation and reference of an opportunity cannot change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (
    SELECT 1 FROM public.sales_leads l WHERE l.id = NEW.sales_lead_id AND l.organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION 'The organisation must be the lead''s organisation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.contact_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.contact_id IS DISTINCT FROM OLD.contact_id) AND NOT EXISTS (
    SELECT 1 FROM public.organization_contacts c WHERE c.id = NEW.contact_id AND c.organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION 'The contact must belong to the opportunity''s organisation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.owner_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.owner_id IS DISTINCT FROM OLD.owner_id) AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW.owner_id AND p.role IN ('admin', 'staff') AND p.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The owner must be an active Synergy team member' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS opportunities_guard_links ON public.opportunities;
CREATE TRIGGER opportunities_guard_links BEFORE INSERT OR UPDATE ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION public.guard_opportunity_links();

-- 4. Collaborators ---------------------------------------------------------------------------
-- People helping the owner. Being a collaborator grants no permission: admin and
-- staff can already work on every opportunity, finance and clients on none.
CREATE TABLE IF NOT EXISTS public.opportunity_collaborators (
  opportunity_id UUID NOT NULL REFERENCES public.opportunities(id) ON DELETE RESTRICT,
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  added_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (opportunity_id, profile_id)
);
CREATE INDEX IF NOT EXISTS opportunity_collaborators_profile_idx ON public.opportunity_collaborators (profile_id);

CREATE OR REPLACE FUNCTION public.guard_opportunity_collaborator()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW.profile_id AND p.role IN ('admin', 'staff') AND p.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Collaborators must be active Synergy team members' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS opportunity_collaborators_guard ON public.opportunity_collaborators;
CREATE TRIGGER opportunity_collaborators_guard BEFORE INSERT ON public.opportunity_collaborators
  FOR EACH ROW EXECUTE FUNCTION public.guard_opportunity_collaborator();

-- 5. opportunity_history (append-only) ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.opportunity_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  opportunity_id UUID NOT NULL REFERENCES public.opportunities(id) ON DELETE RESTRICT,
  event TEXT NOT NULL CHECK (event IN (
    'created', 'stage_changed', 'reopened', 'value_changed', 'owner_changed', 'close_date_changed',
    'collaborator_added', 'collaborator_removed')),
  from_stage TEXT NULL,
  to_stage TEXT NULL,
  reason TEXT NULL,
  note TEXT NULL CHECK (char_length(note) <= 2000),
  from_value_status TEXT NULL,
  to_value_status TEXT NULL,
  from_estimated NUMERIC(14, 2) NULL,
  to_estimated NUMERIC(14, 2) NULL,
  from_confirmed NUMERIC(14, 2) NULL,
  to_confirmed NUMERIC(14, 2) NULL,
  from_currency TEXT NULL,
  to_currency TEXT NULL,
  from_owner UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  to_owner UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  from_date DATE NULL,
  to_date DATE NULL,
  collaborator_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS opportunity_history_opp_idx ON public.opportunity_history (opportunity_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.reject_opportunity_history_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Opportunity history cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS opportunity_history_append_only ON public.opportunity_history;
CREATE TRIGGER opportunity_history_append_only BEFORE UPDATE OR DELETE ON public.opportunity_history
  FOR EACH ROW EXECUTE FUNCTION public.reject_opportunity_history_change();
DROP TRIGGER IF EXISTS opportunity_history_no_truncate ON public.opportunity_history;
CREATE TRIGGER opportunity_history_no_truncate BEFORE TRUNCATE ON public.opportunity_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_opportunity_history_change();

-- Written by trigger, so no code path can change a stage, value, owner or
-- expected close date without leaving a record. The functions in 058 pass the
-- note for a value or owner change through the transaction-local setting
-- app.opportunity_note.
CREATE OR REPLACE FUNCTION public.record_opportunity_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_note TEXT := nullif(current_setting('app.opportunity_note', true), '');
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.opportunity_history (opportunity_id, event, to_stage, to_value_status, to_estimated,
      to_confirmed, to_currency, to_owner, to_date, actor_id)
    VALUES (NEW.id, 'created', NEW.stage, NEW.value_status, NEW.estimated_value, NEW.confirmed_value,
      NEW.currency, NEW.owner_id, NEW.expected_close_on, auth.uid());
    RETURN NEW;
  END IF;
  IF NEW.stage IS DISTINCT FROM OLD.stage THEN
    INSERT INTO public.opportunity_history (opportunity_id, event, from_stage, to_stage, reason, note, actor_id)
    VALUES (NEW.id,
      CASE WHEN OLD.outcome <> 'open' AND NEW.outcome = 'open' THEN 'reopened' ELSE 'stage_changed' END,
      OLD.stage, NEW.stage,
      CASE WHEN NEW.outcome <> 'open' THEN NEW.outcome_reason END,
      CASE WHEN NEW.outcome <> 'open' THEN coalesce(NEW.outcome_note, NEW.stage_note) ELSE NEW.stage_note END,
      auth.uid());
  END IF;
  IF NEW.value_status IS DISTINCT FROM OLD.value_status OR NEW.estimated_value IS DISTINCT FROM OLD.estimated_value
     OR NEW.confirmed_value IS DISTINCT FROM OLD.confirmed_value OR NEW.currency IS DISTINCT FROM OLD.currency THEN
    INSERT INTO public.opportunity_history (opportunity_id, event, note, from_value_status, to_value_status,
      from_estimated, to_estimated, from_confirmed, to_confirmed, from_currency, to_currency, actor_id)
    VALUES (NEW.id, 'value_changed', v_note, OLD.value_status, NEW.value_status, OLD.estimated_value,
      NEW.estimated_value, OLD.confirmed_value, NEW.confirmed_value, OLD.currency, NEW.currency, auth.uid());
  END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    INSERT INTO public.opportunity_history (opportunity_id, event, note, from_owner, to_owner, actor_id)
    VALUES (NEW.id, 'owner_changed', v_note, OLD.owner_id, NEW.owner_id, auth.uid());
  END IF;
  IF NEW.expected_close_on IS DISTINCT FROM OLD.expected_close_on THEN
    INSERT INTO public.opportunity_history (opportunity_id, event, from_date, to_date, actor_id)
    VALUES (NEW.id, 'close_date_changed', OLD.expected_close_on, NEW.expected_close_on, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS opportunities_history ON public.opportunities;
CREATE TRIGGER opportunities_history AFTER INSERT OR UPDATE ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION public.record_opportunity_history();

CREATE OR REPLACE FUNCTION public.record_opportunity_collaborator_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.opportunity_history (opportunity_id, event, collaborator_id, actor_id)
    VALUES (NEW.opportunity_id, 'collaborator_added', NEW.profile_id, auth.uid());
    RETURN NEW;
  END IF;
  INSERT INTO public.opportunity_history (opportunity_id, event, collaborator_id, actor_id)
  VALUES (OLD.opportunity_id, 'collaborator_removed', OLD.profile_id, auth.uid());
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS opportunity_collaborators_history ON public.opportunity_collaborators;
CREATE TRIGGER opportunity_collaborators_history AFTER INSERT OR DELETE ON public.opportunity_collaborators
  FOR EACH ROW EXECUTE FUNCTION public.record_opportunity_collaborator_history();

-- 6. Access ------------------------------------------------------------------------------------
ALTER TABLE public.opportunity_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunity_stage_transitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunity_collaborators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunity_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.opportunity_stages, public.opportunity_stage_transitions, public.opportunities,
  public.opportunity_collaborators, public.opportunity_history FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.opportunity_stages, public.opportunity_stage_transitions,
  public.opportunities, public.opportunity_collaborators, public.opportunity_history FROM authenticated;
GRANT SELECT ON public.opportunity_stages, public.opportunity_stage_transitions, public.opportunities,
  public.opportunity_collaborators, public.opportunity_history TO authenticated;
GRANT SELECT ON public.opportunity_stages TO service_role;
GRANT SELECT, UPDATE ON public.opportunity_stage_transitions TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.opportunities TO service_role;
GRANT SELECT, INSERT, DELETE ON public.opportunity_collaborators TO service_role;
GRANT SELECT, INSERT ON public.opportunity_history TO service_role;

DROP POLICY IF EXISTS opportunity_stages_select_staff ON public.opportunity_stages;
CREATE POLICY opportunity_stages_select_staff ON public.opportunity_stages
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS opportunity_transitions_select_staff ON public.opportunity_stage_transitions;
CREATE POLICY opportunity_transitions_select_staff ON public.opportunity_stage_transitions
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS opportunities_select_staff ON public.opportunities;
CREATE POLICY opportunities_select_staff ON public.opportunities
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS opportunity_collaborators_select_staff ON public.opportunity_collaborators;
CREATE POLICY opportunity_collaborators_select_staff ON public.opportunity_collaborators
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS opportunity_history_select_staff ON public.opportunity_history;
CREATE POLICY opportunity_history_select_staff ON public.opportunity_history
  FOR SELECT TO authenticated USING (public.is_staff());

REVOKE ALL ON FUNCTION public.reject_opportunity_stage_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_opportunity_transition_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_opportunity_links() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_opportunity_collaborator() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reject_opportunity_history_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_opportunity_history() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_opportunity_collaborator_history() FROM PUBLIC, anon, authenticated;

COMMIT;
