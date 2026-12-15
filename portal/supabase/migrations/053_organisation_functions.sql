-- ============================================================================
-- Migration 053: Organisation and contact functions (Client Acquisition, Phase 1)
-- SCH Portal / Synergy Concepts Hub
--
-- Every write to organizations, organization_businesses, organization_contacts
-- and profiles.organization_id goes through these SECURITY DEFINER functions.
-- Each one checks the caller's role itself and writes the audit log in the
-- same transaction (public.write_audit_log, migration 010).
--
--   Admin and staff:
--     find_organization_duplicates   warnings before saving (read only)
--     save_organization              create / edit; refuses likely duplicates
--                                    unless the person confirms
--     set_organization_business      relationship with one Synergy business
--     save_organization_contact      create / edit a contact
--     archive_organization_contact   archive / restore a contact
--   Admin only:
--     remove_organization_business
--     archive_organization           archive / restore (never a hard delete)
--     merge_organizations            explicit merge, fully audited
--     link_client_to_organization    link one existing client account
--     unlink_client_from_organization
--     create_organization_from_clients   backfill: new organisation + links
--     client_organization_candidates     backfill review data (read only)
--
-- Nothing here runs automatically: no trigger or job links, merges or creates
-- records. No function creates a sign-in account.
-- Contact audit entries record which fields changed, not the personal values.
-- Reversed by down/053_organisation_functions.down.sql.
-- ============================================================================

BEGIN;

-- 0. Small helpers --------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.org_text(p JSONB, k TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$ SELECT nullif(btrim(p->>k), '') $$;

-- Free webmail domains never identify an organisation.
CREATE OR REPLACE FUNCTION public.org_is_generic_email_domain(d TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT lower(coalesce(d, '')) IN ('gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com',
    'hotmail.com', 'outlook.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com',
    'protonmail.com', 'proton.me', 'mail.com', 'zoho.com', 'gmx.com', 'example.com', 'example.test')
$$;

CREATE OR REPLACE FUNCTION public.org_assert_staff()
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Only Synergy staff can manage organisations' USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.org_assert_admin()
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an administrator can do this' USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

-- An owner must be an active admin or staff member.
CREATE OR REPLACE FUNCTION public.org_assert_owner(p_owner UUID)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_owner IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = p_owner AND role IN ('admin', 'staff') AND archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The owner must be an active Synergy team member' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- 1. Duplicate detection ----------------------------------------------------------------
-- Reasons, strongest first: same_website, same_name, same_email, same_phone,
-- email_domain, similar_name. Only active (not archived) organisations.
CREATE OR REPLACE FUNCTION public.find_organization_duplicates(
  p_name TEXT, p_website TEXT DEFAULT NULL, p_phone TEXT DEFAULT NULL,
  p_email TEXT DEFAULT NULL, p_exclude UUID DEFAULT NULL
) RETURNS TABLE (id UUID, name TEXT, kind TEXT, lifecycle TEXT, district TEXT, reasons TEXT[])
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm TEXT := public.org_normalize_name(p_name);
  v_domain TEXT := public.org_website_domain(p_website);
  v_phone TEXT := public.org_phone_key(p_phone);
  v_email TEXT := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_email_domain TEXT := CASE WHEN v_email LIKE '%@%' AND NOT public.org_is_generic_email_domain(split_part(v_email, '@', 2))
                              THEN split_part(v_email, '@', 2) END;
BEGIN
  PERFORM public.org_assert_staff();
  RETURN QUERY
  SELECT o.id, o.name, o.kind, o.lifecycle, o.district, r.reasons
  FROM public.organizations o
  CROSS JOIN LATERAL (
    SELECT array_remove(ARRAY[
      CASE WHEN v_domain IS NOT NULL AND o.website_domain = v_domain THEN 'same_website' END,
      CASE WHEN v_norm IS NOT NULL AND o.normalized_name = v_norm THEN 'same_name' END,
      CASE WHEN v_email IS NOT NULL AND (lower(o.public_email) = v_email OR EXISTS (
             SELECT 1 FROM public.organization_contacts c
             WHERE c.organization_id = o.id AND c.archived_at IS NULL AND lower(c.email) = v_email)) THEN 'same_email' END,
      CASE WHEN v_phone IS NOT NULL AND public.org_phone_key(o.public_phone) = v_phone THEN 'same_phone' END,
      CASE WHEN v_email_domain IS NOT NULL AND o.website_domain = v_email_domain THEN 'email_domain' END,
      CASE WHEN v_norm IS NOT NULL AND length(v_norm) >= 4 AND length(o.normalized_name) >= 4
                AND o.normalized_name <> v_norm
                AND (position(v_norm IN o.normalized_name) > 0 OR position(o.normalized_name IN v_norm) > 0)
           THEN 'similar_name' END
    ], NULL) AS reasons
  ) r
  WHERE o.archived_at IS NULL
    AND (p_exclude IS NULL OR o.id <> p_exclude)
    AND cardinality(r.reasons) > 0
  ORDER BY
    CASE r.reasons[1] WHEN 'same_website' THEN 1 WHEN 'same_name' THEN 2 WHEN 'same_email' THEN 3
                      WHEN 'same_phone' THEN 4 WHEN 'email_domain' THEN 5 ELSE 6 END,
    o.name
  LIMIT 10;
END;
$$;

-- 2. Create / edit an organisation ------------------------------------------------------
-- p: { kind, name, sector, sub_sector, org_type, district, address, latitude,
--      longitude, website, social_links, public_phone, public_email,
--      description, potential_needs, lead_source, research_status, lifecycle,
--      owner_id }
-- Raises 'possible_duplicate' (P0001) when a likely duplicate exists and
-- p_confirm_duplicate is false. Returns the organisation id.
CREATE OR REPLACE FUNCTION public.save_organization(p_id UUID, p JSONB, p_confirm_duplicate BOOLEAN DEFAULT false)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.organizations%ROWTYPE;
  v_new public.organizations%ROWTYPE;
  v_id UUID;
  v_dups UUID[];
  v_owner UUID;
  v_social JSONB := coalesce(p->'social_links', '{}'::jsonb);
  v_key TEXT;
  v_val JSONB;
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid organisation details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF public.org_text(p, 'name') IS NULL OR char_length(public.org_text(p, 'name')) < 2 THEN
    RAISE EXCEPTION 'Enter the organisation''s name' USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_typeof(v_social) <> 'object' THEN
    RAISE EXCEPTION 'Social links must be a list of links' USING ERRCODE = 'check_violation';
  END IF;
  FOR v_key, v_val IN SELECT * FROM jsonb_each(v_social) LOOP
    IF jsonb_typeof(v_val) <> 'string' OR NOT (v_val #>> '{}') ~* '^https?://\S+$' OR char_length(v_val #>> '{}') > 300 THEN
      RAISE EXCEPTION 'Each social link must be a full web address' USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  v_owner := nullif(p->>'owner_id', '')::uuid;
  PERFORM public.org_assert_owner(v_owner);

  IF p_id IS NOT NULL THEN
    SELECT * INTO v_old FROM public.organizations WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Organisation not found' USING ERRCODE = 'no_data_found';
    END IF;
    IF v_old.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'This organisation is archived. Restore it before editing.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- A website identifies one active organisation.
  IF public.org_website_domain(public.org_text(p, 'website')) IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.organizations o
    WHERE o.archived_at IS NULL AND o.website_domain = public.org_website_domain(public.org_text(p, 'website'))
      AND (p_id IS NULL OR o.id <> p_id)
  ) THEN
    RAISE EXCEPTION 'Another organisation already uses this website' USING ERRCODE = 'unique_violation';
  END IF;

  -- Duplicate warning on create, and on edit when identifying details change.
  IF p_id IS NULL
     OR public.org_normalize_name(public.org_text(p, 'name')) IS DISTINCT FROM v_old.normalized_name
     OR public.org_phone_key(public.org_text(p, 'public_phone')) IS DISTINCT FROM public.org_phone_key(v_old.public_phone)
     OR lower(public.org_text(p, 'public_email')) IS DISTINCT FROM lower(v_old.public_email) THEN
    SELECT array_agg(d.id) INTO v_dups FROM public.find_organization_duplicates(
      public.org_text(p, 'name'), public.org_text(p, 'website'), public.org_text(p, 'public_phone'),
      public.org_text(p, 'public_email'), p_id) d;
    IF v_dups IS NOT NULL AND NOT coalesce(p_confirm_duplicate, false) THEN
      RAISE EXCEPTION 'possible_duplicate' USING ERRCODE = 'P0001',
        HINT = 'Review the possible duplicates, then confirm to save anyway.';
    END IF;
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.organizations (
      kind, name, sector, sub_sector, org_type, district, address, latitude, longitude, website, social_links,
      public_phone, public_email, description, potential_needs, lead_source, research_status, lifecycle,
      owner_id, created_by, updated_by)
    VALUES (
      coalesce(public.org_text(p, 'kind'), 'organisation'), public.org_text(p, 'name'), public.org_text(p, 'sector'),
      public.org_text(p, 'sub_sector'), public.org_text(p, 'org_type'), public.org_text(p, 'district'),
      public.org_text(p, 'address'), public.org_text(p, 'latitude')::numeric, public.org_text(p, 'longitude')::numeric,
      public.org_text(p, 'website'), v_social, public.org_text(p, 'public_phone'), lower(public.org_text(p, 'public_email')),
      public.org_text(p, 'description'), public.org_text(p, 'potential_needs'), public.org_text(p, 'lead_source'),
      coalesce(public.org_text(p, 'research_status'), 'unresearched'), coalesce(public.org_text(p, 'lifecycle'), 'prospect'),
      v_owner, auth.uid(), auth.uid())
    RETURNING * INTO v_new;
    PERFORM public.write_audit_log('organization.created', 'organizations', v_new.id, NULL, to_jsonb(v_new),
      CASE WHEN v_dups IS NOT NULL THEN jsonb_build_object('confirmed_possible_duplicates', to_jsonb(v_dups)) END);
  ELSE
    UPDATE public.organizations SET
      kind = coalesce(public.org_text(p, 'kind'), 'organisation'),
      name = public.org_text(p, 'name'),
      sector = public.org_text(p, 'sector'),
      sub_sector = public.org_text(p, 'sub_sector'),
      org_type = public.org_text(p, 'org_type'),
      district = public.org_text(p, 'district'),
      address = public.org_text(p, 'address'),
      latitude = public.org_text(p, 'latitude')::numeric,
      longitude = public.org_text(p, 'longitude')::numeric,
      website = public.org_text(p, 'website'),
      social_links = v_social,
      public_phone = public.org_text(p, 'public_phone'),
      public_email = lower(public.org_text(p, 'public_email')),
      description = public.org_text(p, 'description'),
      potential_needs = public.org_text(p, 'potential_needs'),
      lead_source = public.org_text(p, 'lead_source'),
      research_status = coalesce(public.org_text(p, 'research_status'), 'unresearched'),
      lifecycle = coalesce(public.org_text(p, 'lifecycle'), 'prospect'),
      owner_id = v_owner,
      updated_by = auth.uid()
    WHERE id = p_id
    RETURNING * INTO v_new;
    PERFORM public.write_audit_log('organization.updated', 'organizations', v_new.id, to_jsonb(v_old), to_jsonb(v_new),
      CASE WHEN v_dups IS NOT NULL THEN jsonb_build_object('confirmed_possible_duplicates', to_jsonb(v_dups)) END);
  END IF;
  RETURN v_new.id;
END;
$$;

-- 3. Archive / restore (admin) -----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.archive_organization(p_id UUID, p_archive BOOLEAN)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.organizations%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  SELECT * INTO v_old FROM public.organizations WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organisation not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_old.merged_into_id IS NOT NULL THEN
    RAISE EXCEPTION 'A merged organisation cannot be archived or restored' USING ERRCODE = 'check_violation';
  END IF;
  IF p_archive THEN
    IF v_old.archived_at IS NOT NULL THEN RETURN; END IF;
    UPDATE public.organizations SET archived_at = now(), archived_by = auth.uid(), updated_by = auth.uid() WHERE id = p_id;
  ELSE
    IF v_old.archived_at IS NULL THEN RETURN; END IF;
    IF v_old.website_domain IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.organizations o WHERE o.archived_at IS NULL AND o.website_domain = v_old.website_domain
    ) THEN
      RAISE EXCEPTION 'Another organisation already uses this website' USING ERRCODE = 'unique_violation';
    END IF;
    UPDATE public.organizations SET archived_at = NULL, archived_by = NULL, updated_by = auth.uid() WHERE id = p_id;
  END IF;
  PERFORM public.write_audit_log(CASE WHEN p_archive THEN 'organization.archived' ELSE 'organization.restored' END,
    'organizations', p_id, jsonb_build_object('archived_at', v_old.archived_at), NULL, NULL);
END;
$$;

-- 4. Relationship with a Synergy business --------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_organization_business(
  p_org UUID, p_business TEXT, p_status TEXT, p_owner UUID DEFAULT NULL, p_notes TEXT DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.organization_businesses%ROWTYPE;
  v_new public.organization_businesses%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  PERFORM public.org_assert_owner(p_owner);
  IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_org AND archived_at IS NULL) THEN
    RAISE EXCEPTION 'Organisation not found or archived' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT * INTO v_old FROM public.organization_businesses
  WHERE organization_id = p_org AND business_code = p_business FOR UPDATE;
  INSERT INTO public.organization_businesses (organization_id, business_code, relationship_status, account_owner_id, notes, created_by)
  VALUES (p_org, p_business, coalesce(p_status, 'prospect'), p_owner, nullif(btrim(coalesce(p_notes, '')), ''), auth.uid())
  ON CONFLICT (organization_id, business_code) DO UPDATE SET
    relationship_status = EXCLUDED.relationship_status,
    account_owner_id = EXCLUDED.account_owner_id,
    notes = EXCLUDED.notes
  RETURNING * INTO v_new;
  PERFORM public.write_audit_log('organization.business_set', 'organizations', p_org,
    CASE WHEN v_old.organization_id IS NOT NULL THEN to_jsonb(v_old) END, to_jsonb(v_new), NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_organization_business(p_org UUID, p_business TEXT)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.organization_businesses%ROWTYPE;
BEGIN
  PERFORM public.org_assert_admin();
  DELETE FROM public.organization_businesses WHERE organization_id = p_org AND business_code = p_business
  RETURNING * INTO v_old;
  IF v_old.organization_id IS NULL THEN
    RAISE EXCEPTION 'Relationship not found' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM public.write_audit_log('organization.business_removed', 'organizations', p_org, to_jsonb(v_old), NULL, NULL);
END;
$$;

-- 5. Contacts -------------------------------------------------------------------------------
-- p: { full_name, job_title, department, phone, email, contact_role,
--      preferred_channel, notes, source, consent_basis }
CREATE OR REPLACE FUNCTION public.save_organization_contact(p_id UUID, p_org UUID, p JSONB)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.organization_contacts%ROWTYPE;
  v_new public.organization_contacts%ROWTYPE;
  v_org UUID := p_org;
  v_email TEXT := lower(public.org_text(p, 'email'));
  v_changed TEXT[];
BEGIN
  PERFORM public.org_assert_staff();
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
    RAISE EXCEPTION 'Invalid contact details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF public.org_text(p, 'full_name') IS NULL OR char_length(public.org_text(p, 'full_name')) < 2 THEN
    RAISE EXCEPTION 'Enter the contact''s name' USING ERRCODE = 'check_violation';
  END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO v_old FROM public.organization_contacts WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Contact not found' USING ERRCODE = 'no_data_found';
    END IF;
    IF v_old.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'This contact is archived. Restore it before editing.' USING ERRCODE = 'check_violation';
    END IF;
    v_org := v_old.organization_id; -- a contact moves between organisations only by a merge
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = v_org AND archived_at IS NULL) THEN
    RAISE EXCEPTION 'Organisation not found or archived' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_email IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.organization_contacts c
    WHERE c.organization_id = v_org AND c.archived_at IS NULL AND lower(c.email) = v_email AND (p_id IS NULL OR c.id <> p_id)
  ) THEN
    RAISE EXCEPTION 'This organisation already has a contact with that email' USING ERRCODE = 'unique_violation';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.organization_contacts (
      organization_id, full_name, job_title, department, phone, email, contact_role, preferred_channel,
      notes, source, consent_basis, created_by, updated_by)
    VALUES (
      v_org, public.org_text(p, 'full_name'), public.org_text(p, 'job_title'), public.org_text(p, 'department'),
      public.org_text(p, 'phone'), v_email, coalesce(public.org_text(p, 'contact_role'), 'other'),
      public.org_text(p, 'preferred_channel'), public.org_text(p, 'notes'), public.org_text(p, 'source'),
      public.org_text(p, 'consent_basis'), auth.uid(), auth.uid())
    RETURNING * INTO v_new;
    PERFORM public.write_audit_log('organization.contact_created', 'organization_contacts', v_new.id, NULL, NULL,
      jsonb_build_object('organization_id', v_org));
  ELSE
    UPDATE public.organization_contacts SET
      full_name = public.org_text(p, 'full_name'),
      job_title = public.org_text(p, 'job_title'),
      department = public.org_text(p, 'department'),
      phone = public.org_text(p, 'phone'),
      email = v_email,
      contact_role = coalesce(public.org_text(p, 'contact_role'), 'other'),
      preferred_channel = public.org_text(p, 'preferred_channel'),
      notes = public.org_text(p, 'notes'),
      source = public.org_text(p, 'source'),
      consent_basis = public.org_text(p, 'consent_basis'),
      updated_by = auth.uid()
    WHERE id = p_id
    RETURNING * INTO v_new;
    SELECT array_agg(k ORDER BY k) INTO v_changed
    FROM jsonb_each(to_jsonb(v_new)) n(k, v)
    WHERE k NOT IN ('updated_at', 'updated_by') AND v IS DISTINCT FROM to_jsonb(v_old)->k;
    PERFORM public.write_audit_log('organization.contact_updated', 'organization_contacts', v_new.id, NULL, NULL,
      jsonb_build_object('organization_id', v_org, 'changed_fields', to_jsonb(coalesce(v_changed, '{}'::text[]))));
  END IF;
  RETURN v_new.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.archive_organization_contact(p_id UUID, p_archive BOOLEAN)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.organization_contacts%ROWTYPE;
BEGIN
  PERFORM public.org_assert_staff();
  SELECT * INTO v_old FROM public.organization_contacts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contact not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_archive THEN
    IF v_old.archived_at IS NOT NULL THEN RETURN; END IF;
    UPDATE public.organization_contacts SET archived_at = now(), archived_by = auth.uid(), updated_by = auth.uid() WHERE id = p_id;
  ELSE
    IF v_old.archived_at IS NULL THEN RETURN; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = v_old.organization_id AND archived_at IS NULL) THEN
      RAISE EXCEPTION 'Restore the organisation first' USING ERRCODE = 'check_violation';
    END IF;
    IF v_old.email IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.organization_contacts c WHERE c.organization_id = v_old.organization_id
        AND c.archived_at IS NULL AND lower(c.email) = lower(v_old.email)
    ) THEN
      RAISE EXCEPTION 'This organisation already has an active contact with that email' USING ERRCODE = 'unique_violation';
    END IF;
    IF v_old.profile_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.organization_contacts c WHERE c.profile_id = v_old.profile_id AND c.archived_at IS NULL
    ) THEN
      RAISE EXCEPTION 'That client account is already an active contact' USING ERRCODE = 'unique_violation';
    END IF;
    UPDATE public.organization_contacts SET archived_at = NULL, archived_by = NULL, updated_by = auth.uid() WHERE id = p_id;
  END IF;
  PERFORM public.write_audit_log(CASE WHEN p_archive THEN 'organization.contact_archived' ELSE 'organization.contact_restored' END,
    'organization_contacts', p_id, NULL, NULL, jsonb_build_object('organization_id', v_old.organization_id));
END;
$$;

-- 6. Client accounts (admin) ------------------------------------------------------------
-- Links one existing client account. With p_create_contact the person is also
-- recorded as a contact (or an existing contact with the same email is linked).
-- Refuses an account already linked elsewhere: unlink it first.
CREATE OR REPLACE FUNCTION public.link_client_to_organization(p_profile UUID, p_org UUID, p_create_contact BOOLEAN DEFAULT true)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_contact UUID;
BEGIN
  PERFORM public.org_assert_admin();
  SELECT * INTO v_profile FROM public.profiles WHERE id = p_profile FOR UPDATE;
  IF NOT FOUND OR v_profile.role <> 'client' THEN
    RAISE EXCEPTION 'Client account not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_org AND archived_at IS NULL) THEN
    RAISE EXCEPTION 'Organisation not found or archived' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_profile.organization_id = p_org THEN
    RETURN;
  END IF;
  IF v_profile.organization_id IS NOT NULL THEN
    RAISE EXCEPTION 'This client account is already linked to another organisation. Unlink it first.'
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.profiles SET organization_id = p_org WHERE id = p_profile;

  IF coalesce(p_create_contact, true) AND NOT EXISTS (
    SELECT 1 FROM public.organization_contacts WHERE profile_id = p_profile AND archived_at IS NULL
  ) THEN
    SELECT id INTO v_contact FROM public.organization_contacts
    WHERE organization_id = p_org AND archived_at IS NULL AND profile_id IS NULL
      AND v_profile.email IS NOT NULL AND lower(email) = lower(v_profile.email)
    LIMIT 1;
    IF v_contact IS NOT NULL THEN
      UPDATE public.organization_contacts SET profile_id = p_profile, updated_by = auth.uid() WHERE id = v_contact;
    ELSE
      INSERT INTO public.organization_contacts (organization_id, full_name, phone, email, contact_role, source,
                                                consent_basis, profile_id, created_by, updated_by)
      VALUES (p_org, left(coalesce(nullif(btrim(v_profile.full_name), ''), v_profile.email), 160), v_profile.phone,
              lower(v_profile.email), 'other', 'Client account', 'existing_relationship', p_profile, auth.uid(), auth.uid())
      RETURNING id INTO v_contact;
    END IF;
  END IF;

  PERFORM public.write_audit_log('organization.client_linked', 'profiles', p_profile,
    jsonb_build_object('organization_id', NULL), jsonb_build_object('organization_id', p_org),
    jsonb_build_object('contact_id', v_contact));
END;
$$;

CREATE OR REPLACE FUNCTION public.unlink_client_from_organization(p_profile UUID)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID;
BEGIN
  PERFORM public.org_assert_admin();
  SELECT organization_id INTO v_org FROM public.profiles WHERE id = p_profile AND role = 'client' FOR UPDATE;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'This client account is not linked to an organisation' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE public.profiles SET organization_id = NULL WHERE id = p_profile;
  -- The person stays a contact of the organisation; only the account link is removed.
  UPDATE public.organization_contacts SET profile_id = NULL, updated_by = auth.uid()
  WHERE profile_id = p_profile AND organization_id = v_org;
  PERFORM public.write_audit_log('organization.client_unlinked', 'profiles', p_profile,
    jsonb_build_object('organization_id', v_org), jsonb_build_object('organization_id', NULL), NULL);
END;
$$;

-- Backfill: one new organisation for the chosen client accounts, in one step.
CREATE OR REPLACE FUNCTION public.create_organization_from_clients(
  p_profiles UUID[], p JSONB, p_confirm_duplicate BOOLEAN DEFAULT false
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID;
  v_profile UUID;
BEGIN
  PERFORM public.org_assert_admin();
  IF p_profiles IS NULL OR cardinality(p_profiles) = 0 THEN
    RAISE EXCEPTION 'Choose at least one client account' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(p_profiles) x(id)
    LEFT JOIN public.profiles pr ON pr.id = x.id
    WHERE pr.id IS NULL OR pr.role <> 'client' OR pr.organization_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Every account must be an unlinked client account' USING ERRCODE = 'check_violation';
  END IF;
  v_org := public.save_organization(NULL,
    jsonb_build_object('lifecycle', 'client', 'lead_source', 'existing_client') || coalesce(p, '{}'::jsonb),
    p_confirm_duplicate);
  FOREACH v_profile IN ARRAY p_profiles LOOP
    PERFORM public.link_client_to_organization(v_profile, v_org, true);
  END LOOP;
  RETURN v_org;
END;
$$;

-- Backfill review data: every client account not yet linked, grouped by its
-- normalised company name (or on its own), with at most one suggested
-- existing organisation. Suggestions are never applied automatically.
CREATE OR REPLACE FUNCTION public.client_organization_candidates()
RETURNS TABLE (
  profile_id UUID, email TEXT, full_name TEXT, company_name TEXT, phone TEXT, archived BOOLEAN,
  created_at TIMESTAMPTZ, group_key TEXT, suggested_org_id UUID, suggested_org_name TEXT, suggestion_reason TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.org_assert_admin();
  RETURN QUERY
  SELECT pr.id, pr.email, pr.full_name, pr.company_name, pr.phone, pr.archived_at IS NOT NULL, pr.created_at,
         coalesce('org:' || public.org_normalize_name(pr.company_name), 'person:' || pr.id::text),
         s.id, s.name, s.reason
  FROM public.profiles pr
  LEFT JOIN LATERAL (
    SELECT o.id, o.name, x.reason
    FROM public.organizations o
    CROSS JOIN LATERAL (SELECT CASE
      WHEN public.org_normalize_name(pr.company_name) IS NOT NULL
           AND o.normalized_name = public.org_normalize_name(pr.company_name) THEN 'same_name'
      WHEN pr.email LIKE '%@%' AND NOT public.org_is_generic_email_domain(split_part(lower(pr.email), '@', 2))
           AND o.website_domain = split_part(lower(pr.email), '@', 2) THEN 'email_domain'
      WHEN EXISTS (SELECT 1 FROM public.organization_contacts c WHERE c.organization_id = o.id
                   AND c.archived_at IS NULL AND lower(c.email) = lower(pr.email)) THEN 'contact_email'
    END AS reason) x
    WHERE o.archived_at IS NULL AND x.reason IS NOT NULL
    ORDER BY CASE x.reason WHEN 'same_name' THEN 1 WHEN 'email_domain' THEN 2 ELSE 3 END, o.created_at
    LIMIT 1
  ) s ON true
  WHERE pr.role = 'client' AND pr.organization_id IS NULL
  ORDER BY 8, pr.created_at;
END;
$$;

-- 7. Merge (admin) ------------------------------------------------------------------------
-- Moves everything from p_source into p_target, archives p_source with
-- merged_into_id, and audits the whole operation. The target keeps its own
-- values; only empty target fields are filled from the source. Contacts whose
-- email already exists on the target are moved but archived, never deleted.
CREATE OR REPLACE FUNCTION public.merge_organizations(p_source UUID, p_target UUID, p_reason TEXT)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_src public.organizations%ROWTYPE;
  v_tgt public.organizations%ROWTYPE;
  v_archived_contacts UUID[];
  v_moved_contacts UUID[];
  v_moved_businesses TEXT[];
  v_kept_businesses JSONB;
  v_profiles UUID[];
  v_rank_src INT;
  v_rank_tgt INT;
BEGIN
  PERFORM public.org_assert_admin();
  IF p_source IS NULL OR p_target IS NULL OR p_source = p_target THEN
    RAISE EXCEPTION 'Choose two different organisations' USING ERRCODE = 'check_violation';
  END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Give a reason for the merge' USING ERRCODE = 'check_violation';
  END IF;
  -- Lock both rows in a fixed order.
  PERFORM 1 FROM public.organizations WHERE id IN (p_source, p_target) ORDER BY id FOR UPDATE;
  SELECT * INTO v_src FROM public.organizations WHERE id = p_source;
  SELECT * INTO v_tgt FROM public.organizations WHERE id = p_target;
  IF v_src.id IS NULL OR v_tgt.id IS NULL THEN
    RAISE EXCEPTION 'Organisation not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_src.archived_at IS NOT NULL OR v_tgt.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Both organisations must be active to merge' USING ERRCODE = 'check_violation';
  END IF;

  -- 1. Retire the source first (frees its website for the target).
  UPDATE public.organizations
  SET archived_at = now(), archived_by = auth.uid(), merged_into_id = p_target, updated_by = auth.uid()
  WHERE id = p_source;
  UPDATE public.organizations SET merged_into_id = p_target WHERE merged_into_id = p_source;

  -- 2. Contacts.
  WITH dup AS (
    UPDATE public.organization_contacts s
    SET archived_at = now(), archived_by = auth.uid(), updated_by = auth.uid()
    WHERE s.organization_id = p_source AND s.archived_at IS NULL AND s.email IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.organization_contacts t WHERE t.organization_id = p_target
                  AND t.archived_at IS NULL AND lower(t.email) = lower(s.email))
    RETURNING s.id
  ) SELECT array_agg(id) INTO v_archived_contacts FROM dup;
  WITH mv AS (
    UPDATE public.organization_contacts SET organization_id = p_target, updated_by = auth.uid()
    WHERE organization_id = p_source RETURNING id
  ) SELECT array_agg(id) INTO v_moved_contacts FROM mv;

  -- 3. Business relationships: the target's own rows win.
  SELECT jsonb_agg(to_jsonb(b)) INTO v_kept_businesses
  FROM public.organization_businesses b
  WHERE b.organization_id = p_source
    AND EXISTS (SELECT 1 FROM public.organization_businesses t WHERE t.organization_id = p_target AND t.business_code = b.business_code);
  WITH ins AS (
    INSERT INTO public.organization_businesses (organization_id, business_code, relationship_status, account_owner_id, notes, created_by, created_at)
    SELECT p_target, b.business_code, b.relationship_status, b.account_owner_id, b.notes, b.created_by, b.created_at
    FROM public.organization_businesses b
    WHERE b.organization_id = p_source
    ON CONFLICT (organization_id, business_code) DO NOTHING
    RETURNING business_code
  ) SELECT array_agg(business_code) INTO v_moved_businesses FROM ins;
  DELETE FROM public.organization_businesses WHERE organization_id = p_source;

  -- 4. Client accounts.
  WITH lk AS (
    UPDATE public.profiles SET organization_id = p_target WHERE organization_id = p_source RETURNING id
  ) SELECT array_agg(id) INTO v_profiles FROM lk;

  -- 5. Fill only empty target fields; keep the stronger lifecycle.
  v_rank_src := CASE v_src.lifecycle WHEN 'client' THEN 4 WHEN 'partner' THEN 3 WHEN 'former_client' THEN 2 ELSE 1 END;
  v_rank_tgt := CASE v_tgt.lifecycle WHEN 'client' THEN 4 WHEN 'partner' THEN 3 WHEN 'former_client' THEN 2 ELSE 1 END;
  UPDATE public.organizations SET
    sector = coalesce(sector, v_src.sector),
    sub_sector = coalesce(sub_sector, v_src.sub_sector),
    org_type = coalesce(org_type, v_src.org_type),
    district = coalesce(district, v_src.district),
    address = coalesce(address, v_src.address),
    latitude = coalesce(latitude, v_src.latitude),
    longitude = coalesce(longitude, v_src.longitude),
    website = coalesce(website, v_src.website),
    social_links = v_src.social_links || social_links,
    public_phone = coalesce(public_phone, v_src.public_phone),
    public_email = coalesce(public_email, v_src.public_email),
    description = coalesce(description, v_src.description),
    potential_needs = coalesce(potential_needs, v_src.potential_needs),
    lead_source = coalesce(lead_source, v_src.lead_source),
    owner_id = coalesce(owner_id, v_src.owner_id),
    lifecycle = CASE WHEN v_rank_src > v_rank_tgt THEN v_src.lifecycle ELSE lifecycle END,
    updated_by = auth.uid()
  WHERE id = p_target;

  PERFORM public.write_audit_log('organization.merged', 'organizations', p_target, to_jsonb(v_tgt),
    (SELECT to_jsonb(o) FROM public.organizations o WHERE o.id = p_target),
    jsonb_build_object(
      'reason', btrim(p_reason),
      'source', to_jsonb(v_src),
      'moved_contact_ids', to_jsonb(coalesce(v_moved_contacts, '{}'::uuid[])),
      'archived_duplicate_contact_ids', to_jsonb(coalesce(v_archived_contacts, '{}'::uuid[])),
      'moved_businesses', to_jsonb(coalesce(v_moved_businesses, '{}'::text[])),
      'kept_target_businesses_over_source', coalesce(v_kept_businesses, '[]'::jsonb),
      'relinked_client_accounts', to_jsonb(coalesce(v_profiles, '{}'::uuid[]))));
  PERFORM public.write_audit_log('organization.merged_away', 'organizations', p_source, NULL, NULL,
    jsonb_build_object('merged_into_id', p_target, 'reason', btrim(p_reason)));
  RETURN p_target;
END;
$$;

-- 8. Execute rights ------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.org_assert_staff() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_assert_admin() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_assert_owner(UUID) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.find_organization_duplicates(TEXT, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_organization(UUID, JSONB, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_organization(UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_organization_business(UUID, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_organization_business(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_organization_contact(UUID, UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_organization_contact(UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.link_client_to_organization(UUID, UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.unlink_client_from_organization(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_organization_from_clients(UUID[], JSONB, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.client_organization_candidates() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.merge_organizations(UUID, UUID, TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.find_organization_duplicates(TEXT, TEXT, TEXT, TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_organization(UUID, JSONB, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_organization(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_organization_business(UUID, TEXT, TEXT, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_organization_business(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_organization_contact(UUID, UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_organization_contact(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.link_client_to_organization(UUID, UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unlink_client_from_organization(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_organization_from_clients(UUID[], JSONB, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.client_organization_candidates() TO authenticated;
GRANT EXECUTE ON FUNCTION public.merge_organizations(UUID, UUID, TEXT) TO authenticated;

COMMIT;
