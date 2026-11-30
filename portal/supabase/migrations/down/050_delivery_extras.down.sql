BEGIN;
DROP TABLE IF EXISTS public.delivery_comments;
DROP FUNCTION IF EXISTS public.guard_delivery_comment();
ALTER TABLE public.delivery_shares DROP COLUMN IF EXISTS expires_at, DROP COLUMN IF EXISTS passcode_hash;
ALTER TABLE public.deliveries DROP COLUMN IF EXISTS cover_style, DROP COLUMN IF EXISTS guest_downloads;
COMMIT;
