-- ============================================================================
-- Withers CRM — migration crm/021: what the queue tiles on the Metrics page read
--
-- Run once in the Supabase SQL editor, or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/021_queue_metrics.sql
-- then check it with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/021_queue_metrics_verify.sql
-- Undo: supabase/crm/021_queue_metrics_down.sql (drops the function; no table,
-- no row and no data goes with it).
-- Idempotent: safe to re-run. Needs nothing from crm/020 (deviation triage
-- predictions, withers-ventures-home #879). Needs crm/017 (the deviation log), the time
-- app's migration 42 (is_manager() true for owners) and the working tables it
-- counts, all already in production. Apply it whenever: until it is applied the
-- Metrics page's queue card says it is not set up yet.
--
-- WHY
-- ---
-- withers-ventures-home #881, a child of #134 [MAP] Bug reporting & triage for
-- the software factory (decisions 10 and 29). The Metrics page (time app,
-- finance.withers-ventures.com/metrics) draws one tile per queue: of the items
-- that went through it, the share with no deviation, against the queue's own
-- target. The deviation log is closed to the app's signed-in users (crm/017:
-- no policy, no grant), and that should stay so: the tiles need counts per day,
-- never the rows. This function hands a manager exactly those counts.
--
-- WHAT THIS ADDS
-- --------------
-- metric_queue_days(p_from date)  rows (part, name, day, n), from p_from on,
--   days in New York time:
--     misses    name = a queue; n = deviations first seen that day, leaving
--               out the ones deviation triage called noise.
--     items     name = an item source; n = distinct items that went through
--               it that day: quote_jobs, calendar_actions, deals_completed
--               (deals moved to Event Complete), deals_booked (deals moved
--               to Booked Paid), invoices_sent, availability_digests,
--               shift_digests, coi_requests, payroll_sheets,
--               cash_count_reminders (posted), deals_changed (deals with any
--               traced change; a deal counts once a day), and pool:<job> (pool runs due that day).
--     over_bar  name = a queue; day null; n = deviations over the severity
--               bar still open, by the deviation_queues view's rule.
--   Which queue is measured against which item source is the app's
--   (time-app/lib/metrics/queueQuality.ts). The query is word for word
--   time-app/lib/metrics/queueDaysSql.ts; a test there checks they match.
--
-- WHO MAY DO WHAT
-- ---------------
-- SECURITY DEFINER with a fixed search_path, so it reads the log as its owner.
-- It refuses anyone who is not a manager or an owner (is_manager()), with
-- 42501. Executable by authenticated only; anon and PUBLIC cannot call it. It
-- only reads.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.metric_queue_days(p_from date)
RETURNS TABLE (part text, name text, day date, n integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $fn$
#variable_conflict use_column
-- The returned columns share names with the query's own (name, day): the
-- query's columns win.
BEGIN
  IF NOT coalesce(public.is_manager(), false) THEN
    RAISE EXCEPTION 'metric_queue_days is for managers' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'metric_queue_days needs a first day' USING ERRCODE = '22004';
  END IF;
  RETURN QUERY
    WITH stamps AS (
      SELECT 'quote_jobs'::text AS name, id::text AS key, created_at AS at_text, NULL::timestamptz AS at, NULL::date AS day
        FROM public.quote_jobs WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      UNION ALL
      SELECT 'calendar_actions', id::text, NULL, enqueued_at AT TIME ZONE 'UTC', NULL
        FROM public.pending_calendar_actions
      UNION ALL
      SELECT 'deals_completed', deal_id::text, at, NULL, NULL
        FROM public.deal_events
       WHERE field = 'stage' AND new_value = 'Event Complete'
         AND at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      UNION ALL
      SELECT 'deals_booked', deal_id::text, at, NULL, NULL
        FROM public.deal_events
       WHERE field = 'stage' AND new_value = 'Booked Paid'
         AND at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      UNION ALL
      SELECT 'invoices_sent', id::text, sent_at, NULL, NULL
        FROM public.invoices WHERE sent_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      UNION ALL
      SELECT 'availability_digests', digest_day::text, NULL, NULL, digest_day FROM public.availability_digests
      UNION ALL
      SELECT 'shift_digests', employee_id::text, NULL, NULL, digest_day FROM public.shift_digests
      UNION ALL
      SELECT 'coi_requests', id::text, NULL, requested_at, NULL FROM public.coi_requests
      UNION ALL
      SELECT 'payroll_sheets', id::text, NULL, requested_at, NULL FROM public.payroll_sheets
      UNION ALL
      SELECT 'cash_count_reminders', id::text, NULL, NULL, store_date
        FROM public.cash_count_reminders WHERE posted_at IS NOT NULL
      UNION ALL
      SELECT 'deals_changed', deal_id::text, at, NULL, NULL
        FROM public.deal_events
       WHERE at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      UNION ALL
      SELECT 'pool:' || job, id::text, NULL, due_at, NULL
        FROM public.pool_jobs WHERE due_at <= now()
    ),
    items AS (
      SELECT name, key,
             coalesce(day,
                      (coalesce(at,
                                CASE WHEN at_text ~ '(Z|[+-][0-9]{2}(:?[0-9]{2})?)$'
                                     THEN at_text::timestamptz
                                     ELSE at_text::timestamp AT TIME ZONE 'UTC' END)
                       AT TIME ZONE 'America/New_York')::date) AS day
        FROM stamps
    )
    SELECT 'misses'::text, d.queue, (d.first_seen_at AT TIME ZONE 'America/New_York')::date, count(*)::integer
      FROM public.deviations d
     WHERE d.first_seen_at >= ($1::date - 1)::timestamptz
       AND (d.first_seen_at AT TIME ZONE 'America/New_York')::date >= $1::date
       AND d.outcome IS DISTINCT FROM 'noise'
     GROUP BY 2, 3
    UNION ALL
    SELECT 'items', i.name, i.day, count(DISTINCT i.key)::integer
      FROM items i
     WHERE i.day >= $1::date
     GROUP BY 2, 3
    UNION ALL
    SELECT 'over_bar', q.queue, NULL::date, q.over_bar_open::integer
      FROM public.deviation_queues q
     WHERE q.over_bar_open > 0;
END $fn$;

REVOKE ALL ON FUNCTION public.metric_queue_days(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.metric_queue_days(date) TO authenticated;
COMMIT;
