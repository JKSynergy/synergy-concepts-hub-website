-- ============================================================================
-- Migration 052: Organisations and contacts (Client Acquisition, Phase 1)
-- SCH Portal / Synergy Concepts Hub
--
-- Until now a "client" was only a sign-in account (profiles) with a free-text
-- company_name. This adds the business records that client acquisition needs,
-- WITHOUT creating sign-in accounts for prospects:
--
--   1. organizations: one master record per prospect or client. kind is
--      'organisation' or 'individual' (private clients such as wedding couples,
--      decision G.2-6). normalized_name and website_domain are generated
--      columns used for duplicate detection.
--   2. organization_businesses: the relationship with each Synergy business
--      (one organisation can be a Capture Films client and a Concepts Hub
--      prospect at the same time).
--   3. organization_contacts: people at an organisation. They are records,
--      not users; profile_id is set only if the person also has a client
--      account. consent_basis records where the details came from (Uganda
--      Data Protection and Privacy Act 2019).
--   4. profiles.organization_id: links an existing client account to its
--      organisation. NULL for every existing row: nothing is linked
--      automatically. Only an administrator (or a trusted server context) may
--      change it (trigger profiles_guard_organization).
--
-- Organisations are never hard-deleted: they are archived, or merged into
-- another organisation (merged_into_id). Foreign keys use RESTRICT.
--
-- Access: admin and staff read (public.is_staff()); finance and clients have
-- no access. Signed-in users cannot write these tables directly: every write
-- goes through the audited SECURITY DEFINER functions in migration 053.
-- Additive only: existing tables keep every row and column; profiles gains one
-- nullable column. Reversed by down/052_organisations_and_contacts.down.sql.
-- ============================================================================

BEGIN;

-- 1. Normalisation helpers (IMMUTABLE: used by generated columns) -------------

-- "The Serena Hotels Company (U) Ltd." -> "serena hotels". Lower-case,
-- punctuation to spaces, then common legal/filler words dropped. If nothing
-- but filler is left, the cleaned name is kept. Used only for matching.
CREATE OR REPLACE FUNCTION public.org_normalize_name(p TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT nullif(coalesce(
    (SELECT string_agg(w, ' ' ORDER BY n)
       FROM regexp_split_to_table(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', ' ', 'g'), ' ')
            WITH ORDINALITY AS t(w, n)
      WHERE w <> '' AND w NOT IN ('the', 'ltd', 'limited', 'co', 'company', 'plc', 'inc', 'llc',
                                  'smc', 'u', 'uganda', 'group', 'and')),
    btrim(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', ' ', 'g'))), '')
$$;

-- "https://www.Serena.co.ug/about" -> "serena.co.ug"
CREATE OR REPLACE FUNCTION public.org_website_domain(p TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT nullif(
    split_part(split_part(split_part(split_part(
      regexp_replace(regexp_replace(lower(btrim(coalesce(p, ''))), '^[a-z][a-z0-9+.-]*://', ''), '^www\.', ''),
    '/', 1), '?', 1), '#', 1), ':', 1),
  '')
$$;

-- Last nine digits of a phone number ("+256 772 123456" and "0772123456" match).
CREATE OR REPLACE FUNCTION public.org_phone_key(p TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT CASE WHEN length(regexp_replace(coalesce(p, ''), '\D', '', 'g')) >= 9
    THEN right(regexp_replace(p, '\D', '', 'g'), 9) END
$$;

-- 2. organizations ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL DEFAULT 'organisation' CHECK (kind IN ('organisation', 'individual')),
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 200 AND public.check_no_secrets_in_text(name)),
  normalized_name TEXT GENERATED ALWAYS AS (public.org_normalize_name(name)) STORED,
  sector TEXT NULL CHECK (sector IN (
    'hospitality', 'real_estate', 'education', 'healthcare', 'religious',
    'corporate', 'ngo', 'government', 'media', 'retail', 'manufacturing', 'other')),
  sub_sector TEXT NULL CHECK (char_length(sub_sector) <= 120),
  org_type TEXT NULL CHECK (char_length(org_type) <= 120),
  district TEXT NULL CHECK (char_length(district) <= 80),
  address TEXT NULL CHECK (char_length(address) <= 500 AND public.check_no_secrets_in_text(address)),
  latitude NUMERIC(9, 6) NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude NUMERIC(9, 6) NULL CHECK (longitude BETWEEN -180 AND 180),
  website TEXT NULL CHECK (char_length(website) <= 300 AND website ~* '^https?://[^\s/]+\.[^\s]+$'),
  website_domain TEXT GENERATED ALWAYS AS (public.org_website_domain(website)) STORED,
  social_links JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(social_links) = 'object'
    AND public.check_no_secrets_in_text(social_links::text)),
  public_phone TEXT NULL CHECK (char_length(public_phone) <= 40),
  public_email TEXT NULL CHECK (char_length(public_email) <= 254 AND public_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  description TEXT NULL CHECK (char_length(description) <= 4000 AND public.check_no_secrets_in_text(description)),
  potential_needs TEXT NULL CHECK (char_length(potential_needs) <= 4000 AND public.check_no_secrets_in_text(potential_needs)),
  lead_source TEXT NULL CHECK (lead_source IN (
    'website_enquiry', 'referral', 'research', 'event', 'social_media', 'walk_in',
    'existing_client', 'procurement_notice', 'other')),
  research_status TEXT NOT NULL DEFAULT 'unresearched'
    CHECK (research_status IN ('unresearched', 'researching', 'verified', 'needs_update')),
  lifecycle TEXT NOT NULL DEFAULT 'prospect' CHECK (lifecycle IN ('prospect', 'client', 'former_client', 'partner')),
  owner_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  merged_into_id UUID NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  archived_at TIMESTAMPTZ NULL,
  archived_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT organizations_not_merged_into_self CHECK (merged_into_id IS NULL OR merged_into_id <> id),
  CONSTRAINT organizations_merged_is_archived CHECK (merged_into_id IS NULL OR archived_at IS NOT NULL)
);

-- One active organisation per website domain. Names only warn (two branches
-- of one group can share a name); see find_organization_duplicates().
CREATE UNIQUE INDEX IF NOT EXISTS organizations_active_domain_key
  ON public.organizations (website_domain) WHERE website_domain IS NOT NULL AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS organizations_normalized_name_idx ON public.organizations (normalized_name);
CREATE INDEX IF NOT EXISTS organizations_lifecycle_idx ON public.organizations (lifecycle) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS organizations_owner_idx ON public.organizations (owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS organizations_merged_into_idx ON public.organizations (merged_into_id) WHERE merged_into_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS organizations_phone_key_idx ON public.organizations (public.org_phone_key(public_phone))
  WHERE public_phone IS NOT NULL;

DROP TRIGGER IF EXISTS set_organizations_updated_at ON public.organizations;
CREATE TRIGGER set_organizations_updated_at BEFORE UPDATE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 3. organization_businesses ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.organization_businesses (
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  business_code TEXT NOT NULL REFERENCES public.business_units(code) ON DELETE RESTRICT,
  relationship_status TEXT NOT NULL DEFAULT 'prospect' CHECK (relationship_status IN (
    'prospect', 'active_client', 'former_client', 'partner', 'not_a_fit')),
  account_owner_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  notes TEXT NULL CHECK (char_length(notes) <= 2000 AND public.check_no_secrets_in_text(notes)),
  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, business_code)
);
CREATE INDEX IF NOT EXISTS organization_businesses_code_idx
  ON public.organization_businesses (business_code, relationship_status);

DROP TRIGGER IF EXISTS set_organization_businesses_updated_at ON public.organization_businesses;
CREATE TRIGGER set_organization_businesses_updated_at BEFORE UPDATE ON public.organization_businesses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. organization_contacts ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.organization_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  full_name TEXT NOT NULL CHECK (char_length(btrim(full_name)) BETWEEN 2 AND 160 AND public.check_no_secrets_in_text(full_name)),
  job_title TEXT NULL CHECK (char_length(job_title) <= 120),
  department TEXT NULL CHECK (char_length(department) <= 120),
  phone TEXT NULL CHECK (char_length(phone) <= 40),
  email TEXT NULL CHECK (char_length(email) <= 254 AND email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  contact_role TEXT NOT NULL DEFAULT 'other' CHECK (contact_role IN (
    'decision_maker', 'management', 'marketing', 'procurement', 'finance', 'technical', 'other')),
  preferred_channel TEXT NULL CHECK (preferred_channel IN ('phone', 'email', 'whatsapp', 'visit')),
  notes TEXT NULL CHECK (char_length(notes) <= 4000 AND public.check_no_secrets_in_text(notes)),
  source TEXT NULL CHECK (char_length(source) <= 200 AND public.check_no_secrets_in_text(source)),
  consent_basis TEXT NULL CHECK (consent_basis IN (
    'published_business_contact', 'provided_by_contact', 'referral', 'existing_relationship', 'other')),
  profile_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  archived_at TIMESTAMPTZ NULL,
  archived_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS organization_contacts_org_idx ON public.organization_contacts (organization_id);
-- The same email once per organisation among active contacts.
CREATE UNIQUE INDEX IF NOT EXISTS organization_contacts_org_email_key
  ON public.organization_contacts (organization_id, lower(email)) WHERE email IS NOT NULL AND archived_at IS NULL;
-- A client account is at most one active contact.
CREATE UNIQUE INDEX IF NOT EXISTS organization_contacts_profile_key
  ON public.organization_contacts (profile_id) WHERE profile_id IS NOT NULL AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS organization_contacts_email_idx
  ON public.organization_contacts (lower(email)) WHERE email IS NOT NULL;

DROP TRIGGER IF EXISTS set_organization_contacts_updated_at ON public.organization_contacts;
CREATE TRIGGER set_organization_contacts_updated_at BEFORE UPDATE ON public.organization_contacts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 5. Client accounts -> organisation ------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS organization_id UUID NULL REFERENCES public.organizations(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS profiles_organization_idx ON public.profiles (organization_id) WHERE organization_id IS NOT NULL;

-- Column guard, separate from guard_profile_update (migration 010, unchanged):
-- clients and staff may update parts of a profile, but only an administrator
-- or a trusted server context (auth.uid() IS NULL) may change its organisation.
CREATE OR REPLACE FUNCTION public.guard_profile_organization()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
     AND auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an administrator can link a client account to an organisation'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS profiles_guard_organization ON public.profiles;
CREATE TRIGGER profiles_guard_organization BEFORE UPDATE OF organization_id ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_organization();

-- 6. Access ------------------------------------------------------------------------
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_contacts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.organizations, public.organization_businesses, public.organization_contacts FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.organizations, public.organization_businesses, public.organization_contacts FROM authenticated;
GRANT SELECT ON public.organizations, public.organization_businesses, public.organization_contacts TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.organizations, public.organization_businesses, public.organization_contacts TO service_role;

DROP POLICY IF EXISTS organizations_select_staff ON public.organizations;
CREATE POLICY organizations_select_staff ON public.organizations
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS organization_businesses_select_staff ON public.organization_businesses;
CREATE POLICY organization_businesses_select_staff ON public.organization_businesses
  FOR SELECT TO authenticated USING (public.is_staff());
DROP POLICY IF EXISTS organization_contacts_select_staff ON public.organization_contacts;
CREATE POLICY organization_contacts_select_staff ON public.organization_contacts
  FOR SELECT TO authenticated USING (public.is_staff());

COMMIT;
