-- Reverses 061_activity_notices.sql. Apply down/062 first.
-- WARNING: drops every in-app notice and notice preference. Activities stay.
BEGIN;
DROP TABLE IF EXISTS public.staff_notification_preferences;
DROP TABLE IF EXISTS public.activity_notices;
DROP FUNCTION IF EXISTS public.guard_activity_notice();
COMMIT;
