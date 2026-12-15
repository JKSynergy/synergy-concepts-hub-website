-- Reverses 052_organisations_and_contacts.sql. Apply down/053 first.
-- WARNING: this drops every organisation, contact and business relationship,
-- and unlinks client accounts from organisations. Client accounts themselves
-- (profiles rows), projects, agreements and finance records are untouched.
-- Take a backup first (docs/BACKUP-AND-RECOVERY.md).
BEGIN;
DROP TRIGGER IF EXISTS profiles_guard_organization ON public.profiles;
DROP FUNCTION IF EXISTS public.guard_profile_organization();
DROP INDEX IF EXISTS public.profiles_organization_idx;
ALTER TABLE public.profiles DROP COLUMN IF EXISTS organization_id;
DROP TABLE IF EXISTS public.organization_contacts;
DROP TABLE IF EXISTS public.organization_businesses;
DROP TABLE IF EXISTS public.organizations;
DROP FUNCTION IF EXISTS public.org_phone_key(TEXT);
DROP FUNCTION IF EXISTS public.org_website_domain(TEXT);
DROP FUNCTION IF EXISTS public.org_normalize_name(TEXT);
COMMIT;
