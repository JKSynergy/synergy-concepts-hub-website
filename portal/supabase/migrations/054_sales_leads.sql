-- ============================================================================
-- Migration 054: Sales leads (Client Acquisition, Phase 2: lead qualification)
-- SCH Portal / Synergy Concepts Hub
--
-- A sales lead is the unit of qualification: "this organisation may want these
-- services from these Synergy businesses". It covers every source: website
-- enquiries (linked to the original public.leads row, which is never changed),
-- referrals, direct outreach, social media, tenders/RFQs, existing clients,
-- research, events and walk-ins.
--
--   sales_leads            one row per lead; LD-YYYY-NNNN reference
--   sales_lead_businesses  the Synergy businesses involved, exactly one primary
--   sales_lead_history     append-only: creation, status changes, fit
--                          overrides, verification, archive/restore
--
-- The fit assessment is six criteria rated strong / partial / weak / unknown
-- and a rule-based band (public.sales_lead_fit_band). No numeric score.
-- Unknown is never counted against a prospect.
--
-- The rules that make a lead "qualified" are enforced here (CHECK constraint and
-- a deferred constraint trigger), so no code path can skip them.
-- Signed-in users can only read (admin and staff); every write goes through the
-- SECURITY DEFINER functions in migration 055. Finance and clients see nothing.
-- Nothing here creates a sign-in account, a client, an opportunity or a "won".
-- Reversed by down/054_sales_leads.down.sql.
-- ============================================================================

BEGIN;

-- 1. Fit band --------------------------------------------------------------------------
-- Ratings: strong | partial | weak | unknown. Bands, checked in this order:
--   weak          need or service fit is weak, or three or more criteria are weak
--   insufficient  fewer than three criteria assessed (not unknown)
--   strong        four or more strong and none weak
--   possible      everything else
-- lib/sales-leads/fit.ts mirrors this for the on-screen explanation; a test
-- checks that both agree on every combination.
CREATE OR REPLACE FUNCTION public.sales_lead_fit_band(
  p_need TEXT, p_service TEXT, p_budget TEXT, p_timing TEXT, p_access TEXT, p_value TEXT
) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  WITH r(v) AS (VALUES (p_need), (p_service), (p_budget), (p_timing), (p_access), (p_value)),
  c AS (
    SELECT count(*) FILTER (WHERE v = 'weak') AS weak,
           count(*) FILTER (WHERE v = 'strong') AS strong,
           count(*) FILTER (WHERE coalesce(v, 'unknown') <> 'unknown') AS assessed
    FROM r
  )
  SELECT CASE
    WHEN p_need = 'weak' OR p_service = 'weak' OR c.weak >= 3 THEN 'weak'
    WHEN c.assessed < 3 THEN 'insufficient'
    WHEN c.strong >= 4 AND c.weak = 0 THEN 'strong'
    ELSE 'possible'
  END
  FROM c
$$;

-- 2. sales_leads --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sales_leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT NOT NULL UNIQUE CHECK (reference ~ '^LD-[0-9]{4}-[0-9]{4,}$'),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 3 AND 160 AND public.check_no_secrets_in_text(title)),
  source TEXT NOT NULL CHECK (source IN (
    'website_enquiry', 'referral', 'direct_outreach', 'social_media', 'procurement_notice',
    'existing_client', 'research', 'event', 'walk_in', 'other')),
  source_detail TEXT NULL CHECK (char_length(source_detail) <= 300 AND public.check_no_secrets_in_text(source_detail)),
  -- The original website enquiry. One sales lead per enquiry; the enquiry is never deleted.
  enquiry_id UUID NULL UNIQUE REFERENCES public.leads(id) ON DELETE RESTRICT,

  organization_id UUID NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  contact_id UUID NULL REFERENCES public.organization_contacts(id) ON DELETE RESTRICT,
  owner_id UUID NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,

  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN (
    'new', 'assessing', 'awaiting_info', 'qualified', 'on_hold', 'disqualified')),
  status_reason TEXT NULL CHECK (status_reason IN (
    -- on hold
    'timing', 'budget_pending', 'awaiting_decision', 'capacity',
    -- disqualified
    'no_need', 'no_budget', 'not_a_fit', 'outside_service_area', 'unresponsive', 'duplicate',
    'chose_competitor', 'spam',
    -- either
    'other')),
  status_note TEXT NULL CHECK (char_length(status_note) <= 2000 AND public.check_no_secrets_in_text(status_note)),

  needs TEXT NULL CHECK (char_length(needs) <= 4000 AND public.check_no_secrets_in_text(needs)),

  budget_status TEXT NOT NULL DEFAULT 'unknown' CHECK (budget_status IN ('unknown', 'not_disclosed', 'estimated', 'confirmed')),
  budget_min NUMERIC(14, 2) NULL CHECK (budget_min >= 0),
  budget_max NUMERIC(14, 2) NULL CHECK (budget_max >= 0),
  currency TEXT NULL CHECK (currency IN ('UGX', 'USD')),

  timeline TEXT NOT NULL DEFAULT 'unknown' CHECK (timeline IN (
    'unknown', 'immediate', 'within_3_months', '3_to_6_months', '6_to_12_months', 'over_12_months', 'no_fixed_date')),
  decision_date DATE NULL,
  decision_status TEXT NOT NULL DEFAULT 'unknown' CHECK (decision_status IN (
    'unknown', 'not_identified', 'identified', 'engaged', 'confirmed')),
  decision_maker_contact_id UUID NULL REFERENCES public.organization_contacts(id) ON DELETE RESTRICT,

  fit_need TEXT NOT NULL DEFAULT 'unknown' CHECK (fit_need IN ('strong', 'partial', 'weak', 'unknown')),
  fit_service TEXT NOT NULL DEFAULT 'unknown' CHECK (fit_service IN ('strong', 'partial', 'weak', 'unknown')),
  fit_budget TEXT NOT NULL DEFAULT 'unknown' CHECK (fit_budget IN ('strong', 'partial', 'weak', 'unknown')),
  fit_timing TEXT NOT NULL DEFAULT 'unknown' CHECK (fit_timing IN ('strong', 'partial', 'weak', 'unknown')),
  fit_access TEXT NOT NULL DEFAULT 'unknown' CHECK (fit_access IN ('strong', 'partial', 'weak', 'unknown')),
  fit_value TEXT NOT NULL DEFAULT 'unknown' CHECK (fit_value IN ('strong', 'partial', 'weak', 'unknown')),
  fit_notes TEXT NULL CHECK (char_length(fit_notes) <= 4000 AND public.check_no_secrets_in_text(fit_notes)),
  fit_band TEXT GENERATED ALWAYS AS (
    public.sales_lead_fit_band(fit_need, fit_service, fit_budget, fit_timing, fit_access, fit_value)) STORED,
  fit_override TEXT NULL CHECK (fit_override IN ('strong', 'possible', 'weak')),
  fit_override_reason TEXT NULL CHECK (char_length(fit_override_reason) <= 1000 AND public.check_no_secrets_in_text(fit_override_reason)),
  -- What staff see and filter on: the override when there is one, otherwise the computed band.
  fit_band_effective TEXT GENERATED ALWAYS AS (coalesce(fit_override,
    public.sales_lead_fit_band(fit_need, fit_service, fit_budget, fit_timing, fit_access, fit_value))) STORED,

  next_action TEXT NULL CHECK (char_length(next_action) <= 300 AND public.check_no_secrets_in_text(next_action)),
  next_action_on DATE NULL,
  notes TEXT NULL CHECK (char_length(notes) <= 8000 AND public.check_no_secrets_in_text(notes)),

  -- Where the information came from. External and AI-suggested information
  -- stays unverified until a person confirms it, and blocks qualification until then.
  info_origin TEXT NOT NULL DEFAULT 'staff' CHECK (info_origin IN ('staff', 'enquiry_form', 'external_source', 'ai_suggested')),
  verified_at TIMESTAMPTZ NULL,
  verified_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,

  qualified_at TIMESTAMPTZ NULL,
  qualified_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  archived_at TIMESTAMPTZ NULL,
  archived_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT sales_leads_enquiry_is_website CHECK (enquiry_id IS NULL OR source = 'website_enquiry'),
  CONSTRAINT sales_leads_contact_needs_org CHECK (
    (contact_id IS NULL AND decision_maker_contact_id IS NULL) OR organization_id IS NOT NULL),
  -- A reason belongs to on hold / disqualified, and each has its own list.
  CONSTRAINT sales_leads_reason_matches_status CHECK (
    CASE status
      WHEN 'on_hold' THEN status_reason IN ('timing', 'budget_pending', 'awaiting_decision', 'capacity', 'other')
      WHEN 'disqualified' THEN status_reason IN ('no_need', 'no_budget', 'not_a_fit', 'outside_service_area',
        'unresponsive', 'duplicate', 'chose_competitor', 'spam', 'other')
      ELSE status_reason IS NULL
    END),
  CONSTRAINT sales_leads_awaiting_info_has_next_action CHECK (status <> 'awaiting_info' OR next_action IS NOT NULL),
  CONSTRAINT sales_leads_budget_amounts CHECK (
    (budget_status IN ('estimated', 'confirmed') OR (budget_min IS NULL AND budget_max IS NULL))
    AND (budget_min IS NULL OR budget_max IS NULL OR budget_min <= budget_max)
    AND ((budget_min IS NULL AND budget_max IS NULL) = (currency IS NULL))),
  CONSTRAINT sales_leads_override_has_reason CHECK (
    (fit_override IS NULL AND fit_override_reason IS NULL)
    OR (fit_override IS NOT NULL AND char_length(btrim(fit_override_reason)) >= 5)),
  -- The qualification gate (the businesses part is the deferred trigger below).
  CONSTRAINT sales_leads_qualified_gate CHECK (
    status <> 'qualified' OR (
      organization_id IS NOT NULL
      AND needs IS NOT NULL AND char_length(btrim(needs)) > 0
      AND owner_id IS NOT NULL
      AND next_action IS NOT NULL AND next_action_on IS NOT NULL
      AND fit_need <> 'unknown' AND fit_service <> 'unknown'
      AND (info_origin IN ('staff', 'enquiry_form') OR verified_at IS NOT NULL)))
);

CREATE INDEX IF NOT EXISTS sales_leads_status_idx ON public.sales_leads (status) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS sales_leads_org_idx ON public.sales_leads (organization_id) WHERE organization_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sales_leads_owner_idx ON public.sales_leads (owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sales_leads_next_action_idx ON public.sales_leads (next_action_on)
  WHERE next_action_on IS NOT NULL AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS sales_leads_created_idx ON public.sales_leads (created_at DESC);

DROP TRIGGER IF EXISTS set_sales_leads_updated_at ON public.sales_leads;
CREATE TRIGGER set_sales_leads_updated_at BEFORE UPDATE ON public.sales_leads
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Contacts must belong to the lead's organisation; the owner must be an active
-- admin or staff member (checked when the owner is set or changed).
CREATE OR REPLACE FUNCTION public.guard_sales_lead_links()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.organization_contacts c WHERE c.id = NEW.contact_id AND c.organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION 'The contact must belong to the lead''s organisation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.decision_maker_contact_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.organization_contacts c
    WHERE c.id = NEW.decision_maker_contact_id AND c.organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION 'The decision maker must be a contact of the lead''s organisation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.owner_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.owner_id IS DISTINCT FROM OLD.owner_id) AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW.owner_id AND p.role IN ('admin', 'staff') AND p.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The owner must be an active Synergy team member' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sales_leads_guard_links ON public.sales_leads;
CREATE TRIGGER sales_leads_guard_links BEFORE INSERT OR UPDATE ON public.sales_leads
  FOR EACH ROW EXECUTE FUNCTION public.guard_sales_lead_links();

-- 3. sales_lead_businesses ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sales_lead_businesses (
  sales_lead_id UUID NOT NULL REFERENCES public.sales_leads(id) ON DELETE CASCADE,
  business TEXT NOT NULL REFERENCES public.business_units(code) ON DELETE RESTRICT,
  services TEXT NULL CHECK (char_length(services) <= 1000 AND public.check_no_secrets_in_text(services)),
  is_primary BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (sales_lead_id, business)
);
CREATE UNIQUE INDEX IF NOT EXISTS sales_lead_businesses_one_primary
  ON public.sales_lead_businesses (sales_lead_id) WHERE is_primary;
CREATE INDEX IF NOT EXISTS sales_lead_businesses_business_idx ON public.sales_lead_businesses (business);

-- Checked at commit, so the businesses can be replaced inside one transaction:
-- a lead with businesses has exactly one primary, and a qualified lead has at
-- least one business.
CREATE OR REPLACE FUNCTION public.check_sales_lead_businesses()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row JSONB := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_lead UUID := (CASE WHEN TG_TABLE_NAME = 'sales_leads' THEN v_row->>'id' ELSE v_row->>'sales_lead_id' END)::uuid;
  v_status TEXT;
  v_total INT;
  v_primary INT;
BEGIN
  SELECT status INTO v_status FROM public.sales_leads WHERE id = v_lead;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*), count(*) FILTER (WHERE is_primary) INTO v_total, v_primary
  FROM public.sales_lead_businesses WHERE sales_lead_id = v_lead;
  IF v_total > 0 AND v_primary <> 1 THEN
    RAISE EXCEPTION 'Choose exactly one primary business' USING ERRCODE = 'check_violation';
  END IF;
  IF v_status = 'qualified' AND v_total = 0 THEN
    RAISE EXCEPTION 'A qualified lead needs at least one Synergy business' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS sales_lead_businesses_check ON public.sales_lead_businesses;
CREATE CONSTRAINT TRIGGER sales_lead_businesses_check AFTER INSERT OR UPDATE OR DELETE ON public.sales_lead_businesses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_sales_lead_businesses();
DROP TRIGGER IF EXISTS sales_leads_businesses_check ON public.sales_leads;
CREATE CONSTRAINT TRIGGER sales_leads_businesses_check AFTER INSERT OR UPDATE OF status ON public.sales_leads
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_sales_lead_businesses();

-- 4. sales_lead_history (append-only) ------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sales_lead_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_lead_id UUID NOT NULL REFERENCES public.sales_leads(id) ON DELETE RESTRICT,
  event TEXT NOT NULL CHECK (event IN (
    'created', 'status_changed', 'fit_overridden', 'fit_override_removed', 'verified', 'archived', 'restored')),
  from_status TEXT NULL,
  to_status TEXT NULL,
  reason TEXT NULL,
  note TEXT NULL CHECK (char_length(note) <= 2000),
  fit_band TEXT NULL,       -- the computed band at the time
  fit_override TEXT NULL,   -- the override at the time
  actor_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sales_lead_history_lead_idx ON public.sales_lead_history (sales_lead_id, created_at);

CREATE OR REPLACE FUNCTION public.reject_sales_lead_history_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Sales lead history cannot be changed or deleted' USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS sales_lead_history_append_only ON public.sales_lead_history;
CREATE TRIGGER sales_lead_history_append_only BEFORE UPDATE OR DELETE ON public.sales_lead_history
  FOR EACH ROW EXECUTE FUNCTION public.reject_sales_lead_history_change();
DROP TRIGGER IF EXISTS sales_lead_history_no_truncate ON public.sales_lead_history;
CREATE TRIGGER sales_lead_history_no_truncate BEFORE TRUNCATE ON public.sales_lead_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_sales_lead_history_change();

-- History is written by trigger, so no code path can change a status, override
-- the fit band, verify or archive without leaving a record.
CREATE OR REPLACE FUNCTION public.record_sales_lead_history()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.sales_lead_history (sales_lead_id, event, to_status, fit_band, actor_id)
    VALUES (NEW.id, 'created', NEW.status, NEW.fit_band, auth.uid());
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.sales_lead_history (sales_lead_id, event, from_status, to_status, reason, note, fit_band, fit_override, actor_id)
    VALUES (NEW.id, 'status_changed', OLD.status, NEW.status, NEW.status_reason, NEW.status_note, NEW.fit_band, NEW.fit_override, auth.uid());
  END IF;
  IF NEW.fit_override IS DISTINCT FROM OLD.fit_override
     OR (NEW.fit_override IS NOT NULL AND NEW.fit_override_reason IS DISTINCT FROM OLD.fit_override_reason) THEN
    INSERT INTO public.sales_lead_history (sales_lead_id, event, note, fit_band, fit_override, actor_id)
    VALUES (NEW.id, CASE WHEN NEW.fit_override IS NULL THEN 'fit_override_removed' ELSE 'fit_overridden' END,
      CASE WHEN NEW.fit_override IS NULL THEN NULL ELSE NEW.fit_override_reason END,
      NEW.fit_band, NEW.fit_override, auth.uid());
  END IF;
  IF NEW.verified_at IS NOT NULL AND OLD.verified_at IS NULL THEN
    INSERT INTO public.sales_lead_history (sales_lead_id, event, fit_band, actor_id)
    VALUES (NEW.id, 'verified', NEW.fit_band, auth.uid());
  END IF;
  IF (NEW.archived_at IS NULL) <> (OLD.archived_at IS NULL) THEN
    INSERT INTO public.sales_lead_history (sales_lead_id, event, fit_band, actor_id)
    VALUES (NEW.id, CASE WHEN NEW.archived_at IS NULL THEN 'restored' ELSE 'archived' END, NEW.fit_band, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sales_leads_history ON public.sales_leads;
CREATE TRIGGER sales_leads_history AFTER INSERT OR UPDATE ON public.sales_leads
  FOR EACH ROW EXECUTE FUNCTION public.record_sales_lead_history();

-- 5. Access ---------------------------------------------------------------------------------
ALTER TABLE public.sales_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_lead_businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_lead_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.sales_leads, public.sales_lead_businesses, public.sales_lead_history FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.sales_leads, public.sales_lead_businesses, public.sales_lead_history FROM authenticated;
GRANT SELECT ON public.sales_leads, public.sales_lead_businesses, public.sales_lead_history TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.sales_leads, public.sales_lead_businesses TO service_role;
GRANT SELECT, INSERT ON public.sales_lead_history TO service_role;

DROP POLICY IF EXISTS sales_leads_select_staff ON public.sales_leads;
CREATE POLICY sales_leads_select_staff ON public.sales_leads
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS sales_lead_businesses_select_staff ON public.sales_lead_businesses;
CREATE POLICY sales_lead_businesses_select_staff ON public.sales_lead_businesses
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS sales_lead_history_select_staff ON public.sales_lead_history;
CREATE POLICY sales_lead_history_select_staff ON public.sales_lead_history
  FOR SELECT TO authenticated USING (public.is_staff());

COMMIT;
