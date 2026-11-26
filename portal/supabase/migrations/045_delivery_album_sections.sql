-- ============================================================================
-- Migration 045: Photos and Films sections for delivery albums
-- ============================================================================
-- A gallery now has two parts: Photos (Ceremony, Reception, Portraits…) and
-- Films (Highlights, Feature film, Full video…). Each album belongs to one
-- part. Existing albums stay in Photos.
--
-- Requires migration 044.

BEGIN;

ALTER TABLE public.delivery_albums
  ADD COLUMN section text NOT NULL DEFAULT 'photos'
    CONSTRAINT delivery_albums_section_check CHECK (section IN ('photos', 'films'));

COMMIT;
