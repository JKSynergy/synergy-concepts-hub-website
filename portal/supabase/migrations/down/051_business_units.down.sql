-- Reverses 051_business_units.sql. Apply 052/053 down files first:
-- organization_businesses references business_units.
BEGIN;
DROP TABLE IF EXISTS public.business_units;
COMMIT;
