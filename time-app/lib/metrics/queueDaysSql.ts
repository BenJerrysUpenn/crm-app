// The one query behind the queue tiles (withers-ventures-home #881). It is the
// body of public.metric_queue_days(p_from date), crm-app migration
// supabase/crm/020_queue_metrics.sql, word for word: queueDaysSql.test.ts
// checks the two match. The local preview (queueQualityPreview.ts) runs this
// text itself, read-only, because production does not have the function yet.
//
// Three kinds of row, all from p_from ($1) on, days in New York time:
//   misses    name = a deviation log queue; n = the deviations first seen
//             that day, leaving out the ones deviation triage called noise.
//   items     name = an item source (a QUEUE_DEFS items.source in
//             queueQuality.ts); n = the items that went through that
//             process that day.
//   over_bar  name = a queue; day null; n = its deviations over the severity
//             bar still open (the deviation_queues view's own rule).
//
// Text timestamps in the Catering-Manager tables are UTC, written with a Z or
// with none (README "Timestamps"); event dates are New York wall-clock.

export const QUEUE_DAYS_SQL = `
WITH stamps AS (
  SELECT 'quote_jobs'::text AS name, id::text AS key, created_at AS at_text, NULL::timestamptz AS at, NULL::date AS day
    FROM public.quote_jobs WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
  UNION ALL
  SELECT 'calendar_actions', id::text, NULL, enqueued_at AT TIME ZONE 'UTC', NULL
    FROM public.pending_calendar_actions
  UNION ALL
  SELECT 'events_done', id::text, NULL, NULL, left(event_date, 10)::date
    FROM public.deals
   WHERE stage = 'Event Complete' AND archived = 0
     AND event_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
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
 WHERE q.over_bar_open > 0
`.trim();
