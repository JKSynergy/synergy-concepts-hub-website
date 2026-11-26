-- Rollback for migration 042 — removes client deliveries.
-- Run the delivery cleanup (or empty the R2 bucket) first: this drops the
-- records that point at the stored files.
BEGIN;

DROP FUNCTION IF EXISTS public.mark_delivery_deleted(uuid, uuid);
DROP FUNCTION IF EXISTS public.extend_delivery(uuid, uuid, integer);
DROP FUNCTION IF EXISTS public.set_delivery_visibility(uuid, uuid, boolean);
DROP TABLE IF EXISTS public.delivery_files;
DROP FUNCTION IF EXISTS public.guard_delivery_file_project();
DROP TABLE IF EXISTS public.deliveries;
DROP FUNCTION IF EXISTS public.client_can_see_delivery(uuid);

COMMIT;
