-- ============================================================================
-- Migration 048: Client messages for deliveries
-- ============================================================================
-- Records which messages a delivery has sent, so none is sent twice:
--   client_notified_at       "Your gallery is ready" (on publish)
--   expiry_notice_7_at       "closes in 7 days" (daily job)
--   expiry_notice_1_at       "closes tomorrow" (daily job)
--   review_requested_at      "would you leave a review?" (daily job, after the first download)
--   more_time_requested_at   the client asked the studio for more time
-- Written by the server only (authenticated users can only read deliveries).

BEGIN;

ALTER TABLE public.deliveries
  ADD COLUMN client_notified_at timestamptz,
  ADD COLUMN expiry_notice_7_at timestamptz,
  ADD COLUMN expiry_notice_1_at timestamptz,
  ADD COLUMN review_requested_at timestamptz,
  ADD COLUMN more_time_requested_at timestamptz;

COMMIT;
