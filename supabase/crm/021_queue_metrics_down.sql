-- Undo crm/021: drop metric_queue_days. It holds no data; the Metrics page's
-- queue card goes back to saying it is not set up yet. Nothing else uses it.
BEGIN;
DROP FUNCTION IF EXISTS public.metric_queue_days(date);
COMMIT;
