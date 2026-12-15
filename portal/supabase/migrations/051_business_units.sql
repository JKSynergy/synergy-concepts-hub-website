-- ============================================================================
-- Migration 051: Business units (Client Acquisition, Phase 0)
-- SCH Portal / Synergy Concepts Hub
--
-- The four Synergy businesses as one closed reference table, so records can
-- say which business they belong to with a foreign key instead of repeating
-- free text or per-table CHECK lists:
--
--   concepts_hub   Synergy Concepts Hub        (technology, systems, automation)
--   capture_films  Synergy Capture Films       (photography, video, events)
--   creative_hub   Synergy Creative Hub        (design, branding, social media)
--   academy        Synergy Multimedia Academy  (training, institutional partners)
--
-- The codes are a closed vocabulary (CHECK): adding a business needs a
-- migration, not configuration. 'capture_films' matches the existing
-- quote_catalogs.business / quote_requests.business values (migration 040),
-- which are left unchanged here.
--
-- Read access: admin and staff (public.is_staff()). Finance has no
-- Business Development access in this release (decision G.2-1).
-- No write path for signed-in users; rows change only through migrations.
-- Additive only. Reversed by down/051_business_units.down.sql.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.business_units (
  code TEXT PRIMARY KEY CHECK (code IN ('concepts_hub', 'capture_films', 'creative_hub', 'academy')),
  name TEXT NOT NULL UNIQUE CHECK (char_length(btrim(name)) BETWEEN 2 AND 80),
  short_name TEXT NOT NULL UNIQUE CHECK (char_length(btrim(short_name)) BETWEEN 2 AND 40),
  position SMALLINT NOT NULL UNIQUE CHECK (position BETWEEN 1 AND 99),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.business_units (code, name, short_name, position) VALUES
  ('concepts_hub', 'Synergy Concepts Hub', 'Concepts Hub', 1),
  ('capture_films', 'Synergy Capture Films', 'Capture Films', 2),
  ('creative_hub', 'Synergy Creative Hub', 'Creative Hub', 3),
  ('academy', 'Synergy Multimedia Academy', 'Multimedia Academy', 4)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE public.business_units ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.business_units FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.business_units FROM authenticated;
GRANT SELECT ON public.business_units TO authenticated;
GRANT SELECT ON public.business_units TO service_role;

DROP POLICY IF EXISTS business_units_select_staff ON public.business_units;
CREATE POLICY business_units_select_staff ON public.business_units
  FOR SELECT TO authenticated USING (public.is_staff());

COMMIT;
