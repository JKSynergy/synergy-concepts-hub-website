BEGIN;
ALTER TABLE public.deliveries
  DROP COLUMN IF EXISTS more_time_requested_at,
  DROP COLUMN IF EXISTS review_requested_at,
  DROP COLUMN IF EXISTS expiry_notice_1_at,
  DROP COLUMN IF EXISTS expiry_notice_7_at,
  DROP COLUMN IF EXISTS client_notified_at;
COMMIT;
