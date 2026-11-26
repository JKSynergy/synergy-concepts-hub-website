BEGIN;
ALTER TABLE public.delivery_albums DROP COLUMN IF EXISTS section;
COMMIT;
