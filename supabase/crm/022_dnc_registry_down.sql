-- Undo crm/022: put call_desk_queue back as crm/003 defines it and drop the
-- registry copy, its log and its functions. The log is the record of which copies
-- were checked and when, so save it first if any call relied on it:
--   \copy public.dnc_registry_imports TO 'dnc_registry_imports.csv' CSV HEADER
BEGIN;
DROP VIEW IF EXISTS public.call_desk_queue;
CREATE VIEW public.call_desk_queue
WITH (security_invoker = true) AS
WITH last_call AS (
  SELECT DISTINCT ON (e.prospect_id)
         e.prospect_id,
         e.id           AS last_call_event_id,
         e.occurred_at  AS last_call_at,
         e.detail->>'disposition' AS last_disposition,
         e.detail->>'by'          AS last_call_by
    FROM public.outreach_events e
   WHERE e.event = 'called'
   ORDER BY e.prospect_id, e.occurred_at DESC, e.id DESC
),
call_counts AS (
  SELECT prospect_id, count(*) AS calls_count
    FROM public.outreach_events
   WHERE event = 'called'
   GROUP BY prospect_id
),
last_reply AS (
  SELECT prospect_id, max(occurred_at) AS last_reply_at
    FROM public.outreach_events
   WHERE event IN ('replied', 'interested')
   GROUP BY prospect_id
),
last_deal AS (
  SELECT DISTINCT ON (lower(btrim(d.contact_email)))
         lower(btrim(d.contact_email)) AS email,
         d.id          AS last_deal_id,
         d.stage       AS last_deal_stage,
         d.event_type  AS last_event_type,
         d.event_date  AS last_deal_event_date
    FROM public.deals d
   WHERE (d.archived = 0 OR d.legacy_sf_id IS NOT NULL)
     AND d.contact_email IS NOT NULL AND btrim(d.contact_email) <> ''
   ORDER BY lower(btrim(d.contact_email)), d.event_date DESC NULLS LAST, d.id DESC
),
last_booked AS (
  SELECT DISTINCT ON (lower(btrim(d.contact_email)))
         lower(btrim(d.contact_email)) AS email,
         d.package_name AS booked_package_name,
         d.event_type   AS booked_event_type,
         d.guest_count  AS booked_guest_count
    FROM public.deals d
   WHERE (d.archived = 0 OR d.legacy_sf_id IS NOT NULL)
     AND d.contact_email IS NOT NULL AND btrim(d.contact_email) <> ''
     AND (d.stage IN ('Booked Unpaid', 'Booked Paid', 'Event Complete')
          OR coalesce(d.payment_status, 'None') <> 'None'
          OR coalesce(d.amount_paid, 0) > 0)
   ORDER BY lower(btrim(d.contact_email)), d.event_date DESC NULLS LAST, d.id DESC
),
last_paid AS (
  SELECT lower(btrim(d.contact_email)) AS email,
         max(left(d.event_date, 10)::date) AS last_paid_event_date
    FROM public.deals d
   WHERE (d.archived = 0 OR d.legacy_sf_id IS NOT NULL)
     AND d.contact_email IS NOT NULL AND btrim(d.contact_email) <> ''
     AND d.event_date IS NOT NULL
     AND left(d.event_date, 10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     AND (d.stage IN ('Booked Unpaid', 'Booked Paid', 'Event Complete')
          OR coalesce(d.amount_paid, 0) > 0)
   GROUP BY lower(btrim(d.contact_email))
),
base AS (
  SELECT p.id                 AS prospect_id,
         p.name,
         p.company,
         p.title,
         p.phone,
         p.email,
         p.city,
         p.category,
         p.status,
         p.last_outreach_at,
         p.ever_booked,
         p.deal_count,
         p.lifetime_value,
         p.last_event_date,
         p.notes,
         CASE
           WHEN lc.last_call_at IS NOT NULL
                AND lc.last_call_at >= coalesce(p.last_outreach_at, '-infinity'::timestamptz)
                AND lc.last_call_at >= coalesce(lr.last_reply_at,   '-infinity'::timestamptz)
             THEN 'call'
           WHEN lr.last_reply_at IS NOT NULL
                AND lr.last_reply_at >= coalesce(p.last_outreach_at, '-infinity'::timestamptz)
             THEN 'reply'
           WHEN p.last_outreach_at IS NOT NULL THEN 'email'
           ELSE NULL
         END                  AS last_contact_type,
         greatest(p.last_outreach_at, lc.last_call_at, lr.last_reply_at) AS last_contact_at,
         lc.last_call_event_id,
         lc.last_call_at,
         lc.last_disposition,
         lc.last_call_by,
         CASE WHEN lc.last_call_event_id IS NOT NULL AND lc.last_disposition IS NULL
              THEN lc.last_call_event_id END AS pending_disposition_event_id,
         coalesce(cc.calls_count, 0) AS calls_count,
         ld.last_deal_id,
         ld.last_deal_stage,
         ld.last_event_type,
         ld.last_deal_event_date,
         lb.booked_package_name AS party_type_booked,
         lb.booked_event_type,
         lb.booked_guest_count,
         lp.last_paid_event_date,
         lr.last_reply_at AS last_inquiry_at,
         public.normalize_phone(p.phone) AS phone_digits,
         (sp.phone IS NOT NULL)          AS phone_suppressed,
         p.dnc_status,
         p.dnc_checked_at
    FROM public.outreach_prospects p
    LEFT JOIN public.outreach_suppression s
           ON s.email = lower(btrim(p.email))
    LEFT JOIN public.outreach_suppression sp
           ON sp.phone = public.normalize_phone(p.phone)
    LEFT JOIN last_call   lc ON lc.prospect_id = p.id
    LEFT JOIN call_counts cc ON cc.prospect_id = p.id
    LEFT JOIN last_reply  lr ON lr.prospect_id = p.id
    LEFT JOIN last_deal   ld ON ld.email = lower(btrim(p.email))
    LEFT JOIN last_booked lb ON lb.email = lower(btrim(p.email))
    LEFT JOIN last_paid   lp ON lp.email = lower(btrim(p.email))
   WHERE p.status IN ('sequenced', 'called_lost')
     AND s.email IS NULL
     AND sp.phone IS NULL
     AND p.phone IS NOT NULL AND btrim(p.phone) <> ''
),
windows AS (
  SELECT b.*,
         (b.last_paid_event_date + interval '12 months')::date       AS purchase_expires_on,
         ((b.last_inquiry_at AT TIME ZONE 'America/New_York')::date
            + 90)                                                    AS inquiry_expires_on
    FROM base b
)
SELECT w.*,
       CASE
         WHEN w.purchase_expires_on IS NULL AND w.inquiry_expires_on IS NULL THEN NULL
         WHEN w.inquiry_expires_on  IS NULL THEN 'purchase'
         WHEN w.purchase_expires_on IS NULL THEN 'inquiry'
         WHEN w.purchase_expires_on >= w.inquiry_expires_on THEN 'purchase'
         ELSE 'inquiry'
       END AS ebr_basis,
       greatest(w.purchase_expires_on, w.inquiry_expires_on) AS ebr_expires_on,
       coalesce(
         greatest(w.purchase_expires_on, w.inquiry_expires_on)
           >= (now() AT TIME ZONE 'America/New_York')::date,
         false
       ) AS ebr_active
  FROM windows w
 ORDER BY w.last_outreach_at DESC NULLS LAST, w.prospect_id;
GRANT SELECT ON public.call_desk_queue TO authenticated;
DROP FUNCTION IF EXISTS public.dnc_registry_import(text, date, text);
DROP FUNCTION IF EXISTS public.dnc_registry_check(text);
DROP TABLE IF EXISTS public.dnc_registry_imports;
DROP TABLE IF EXISTS public.dnc_registry_blocks;
COMMIT;
