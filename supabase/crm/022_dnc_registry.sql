-- ============================================================================
-- Withers CRM — migration crm/022: the National Do Not Call Registry copy
--
-- Run once in the Supabase SQL editor, or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/022_dnc_registry.sql
-- then check it with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/022_dnc_registry_verify.sql
-- Undo: supabase/crm/022_dnc_registry_down.sql.
-- Idempotent: safe to re-run. Needs crm/003 (normalize_phone, call_desk_queue)
-- and crm/004. Apply it before or after the app deploys: until it is applied the
-- desk shows every number as not checked, and blocks and allows as it did.
--
-- WHY
-- ---
-- A number may be checked only against a registry copy no more than 31 days old
-- (16 C.F.R. §310.4(b)(3)(iv), 47 C.F.R. §64.1200(c)(2)(i)(D)). So the copy itself
-- is stored, and call_desk_queue looks every number up in it each time it is
-- read. The desk's list and the route that places a call both read that view, so
-- a contact added a minute ago is checked like any other.
--
-- Nothing is stamped on outreach_prospects. Its dnc_status also stops email
-- (Catering-Manager outreach/offer_lane.py), and a registry listing is about
-- telephone calls only.
--
-- WHAT THIS ADDS
-- --------------
-- dnc_registry_blocks   the listed numbers. One row per area code and exchange,
--                       holding 10,000 bits: bit N is 1 when line number N is
--                       listed. An area code is at most 1.25 MB, and a lookup is
--                       one primary-key read.
-- dnc_registry_imports  append-only log: which area code, the date the file was
--                       downloaded, who loaded it, how many numbers it held and
--                       how many of our contacts are on it. The newest row for an
--                       area code is the copy in force; the log is the record the
--                       31-day rule asks us to keep.
-- dnc_registry_check(phone)   the lookup: one row (registry_status, obtained_on).
--     listed       on the registry, however old the copy: a listing stands until
--                  a newer copy drops it
--     not_listed   checked against a copy no more than 31 days old
--     stale        the copy is older than 31 days, so not checked
--     not_covered  no copy for this area code, or not a ten-digit US number
-- dnc_registry_import(area_code, obtained_on, bits)   replaces one area code's
--     copy, in one transaction. Refuses a file older than 31 days or older than
--     the copy in force, and one that lost more than a tenth of its numbers (a cut-off
--     download would read as "not listed").
-- call_desk_queue gains registry_status and registry_obtained_on, last.
--
-- WHO MAY DO WHAT
-- ---------------
-- Managers only, by RLS, like the outreach tables. Everything is SECURITY
-- INVOKER. The registry may be used only to keep from calling the numbers on it.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.dnc_registry_blocks (
  area_code text  NOT NULL CHECK (area_code ~ '^[2-9][0-9]{2}$'),
  exchange  text  NOT NULL CHECK (exchange ~ '^[0-9]{3}$'),
  bits      bytea NOT NULL CHECK (length(bits) = 1250),
  PRIMARY KEY (area_code, exchange)
);

CREATE TABLE IF NOT EXISTS public.dnc_registry_imports (
  id          bigserial   PRIMARY KEY,
  area_code   text        NOT NULL CHECK (area_code ~ '^[2-9][0-9]{2}$'),
  obtained_on date        NOT NULL,
  numbers     integer     NOT NULL,
  our_matches integer     NOT NULL,
  imported_by text        NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dnc_registry_imports_latest
  ON public.dnc_registry_imports (area_code, id DESC);

COMMENT ON TABLE public.dnc_registry_blocks IS
  'National Do Not Call Registry, one bit per number: get_bit(bits, line number). '
  'Written only by dnc_registry_import. For keeping from calling these numbers, nothing else.';
COMMENT ON TABLE public.dnc_registry_imports IS
  'Append-only log of registry copies loaded. The newest row per area code is the copy in force; '
  'obtained_on is the day the file was downloaded and starts the 31-day clock.';

ALTER TABLE public.dnc_registry_blocks  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dnc_registry_imports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "managers full access to dnc_registry_blocks" ON public.dnc_registry_blocks;
CREATE POLICY "managers full access to dnc_registry_blocks"
  ON public.dnc_registry_blocks FOR ALL TO authenticated
  USING ((SELECT public.is_manager())) WITH CHECK ((SELECT public.is_manager()));

DROP POLICY IF EXISTS "managers read dnc_registry_imports" ON public.dnc_registry_imports;
CREATE POLICY "managers read dnc_registry_imports"
  ON public.dnc_registry_imports FOR SELECT TO authenticated
  USING ((SELECT public.is_manager()));
DROP POLICY IF EXISTS "managers add dnc_registry_imports" ON public.dnc_registry_imports;
CREATE POLICY "managers add dnc_registry_imports"
  ON public.dnc_registry_imports FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_manager()));

REVOKE ALL ON public.dnc_registry_blocks, public.dnc_registry_imports FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.dnc_registry_blocks TO authenticated;
GRANT SELECT, INSERT ON public.dnc_registry_imports TO authenticated;
REVOKE ALL ON SEQUENCE public.dnc_registry_imports_id_seq FROM PUBLIC, anon;
GRANT USAGE ON SEQUENCE public.dnc_registry_imports_id_seq TO authenticated;

-- The lookup. Plain SQL with no SET clause, so the planner folds it into the view.
CREATE OR REPLACE FUNCTION public.dnc_registry_check(p_phone text)
RETURNS TABLE (registry_status text, obtained_on date)
LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT CASE
           WHEN coalesce(get_bit(b.bits, right(n.d, 4)::int), 0) = 1 THEN 'listed'
           WHEN c.obtained_on IS NULL                               THEN 'not_covered'
           WHEN (now() AT TIME ZONE 'America/New_York')::date - c.obtained_on > 31 THEN 'stale'
           ELSE 'not_listed'
         END,
         c.obtained_on
    FROM (SELECT CASE WHEN length(public.normalize_phone(p_phone)) = 10
                      THEN public.normalize_phone(p_phone) END AS d) n
    LEFT JOIN LATERAL (
      SELECT i.obtained_on FROM public.dnc_registry_imports i
       WHERE i.area_code = left(n.d, 3) ORDER BY i.id DESC LIMIT 1) c ON true
    LEFT JOIN public.dnc_registry_blocks b
      ON b.area_code = left(n.d, 3) AND b.exchange = substr(n.d, 4, 3)
$$;

-- p_bits: base64 of 1,250,000 bytes, bit N (get_bit's numbering) for the seven
-- digits N after the area code. lib/callDesk/registryFile.ts builds it.
CREATE OR REPLACE FUNCTION public.dnc_registry_import(
  p_area_code text, p_obtained_on date, p_bits text)
RETURNS TABLE (numbers integer, our_matches integer)
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_bits    bytea := decode(p_bits, 'base64');
  v_today   date  := (now() AT TIME ZONE 'America/New_York')::date;
  v_last    public.dnc_registry_imports;
  v_numbers integer;
  v_matches integer;
BEGIN
  IF NOT coalesce(public.is_manager(), false) THEN
    RAISE EXCEPTION 'Loading the registry is for managers' USING ERRCODE = '42501';
  END IF;
  IF p_area_code IS NULL OR p_area_code !~ '^[2-9][0-9]{2}$' THEN
    RAISE EXCEPTION 'Not an area code: %', p_area_code USING ERRCODE = '22023';
  END IF;
  IF v_bits IS NULL OR length(v_bits) <> 1250000 THEN
    RAISE EXCEPTION 'The numbers for % arrived incomplete. Load the file again.', p_area_code
      USING ERRCODE = '22023';
  END IF;
  IF p_obtained_on IS NULL OR p_obtained_on > v_today THEN
    RAISE EXCEPTION 'The file for % has no usable download date', p_area_code USING ERRCODE = '22023';
  END IF;
  IF v_today - p_obtained_on > 31 THEN
    RAISE EXCEPTION 'The file for % is from %, more than 31 days ago. Download a new one.',
      p_area_code, p_obtained_on USING ERRCODE = '22023';
  END IF;

  -- One load of an area code at a time.
  PERFORM pg_advisory_xact_lock(hashtext('dnc_registry'), p_area_code::int);

  SELECT * INTO v_last FROM public.dnc_registry_imports i
   WHERE i.area_code = p_area_code ORDER BY i.id DESC LIMIT 1;
  v_numbers := bit_count(v_bits);
  IF v_last.obtained_on > p_obtained_on THEN
    RAISE EXCEPTION 'The file for % is from %, older than the copy already loaded (%)',
      p_area_code, p_obtained_on, v_last.obtained_on USING ERRCODE = '22023';
  END IF;
  IF v_numbers = 0 OR v_numbers < v_last.numbers * 0.9 THEN
    RAISE EXCEPTION 'The file for % has % numbers and the copy already loaded has %. It looks cut off. Download it again.',
      p_area_code, v_numbers, coalesce(v_last.numbers, 0) USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.dnc_registry_blocks b WHERE b.area_code = p_area_code;
  INSERT INTO public.dnc_registry_blocks (area_code, exchange, bits)
  SELECT p_area_code, lpad(x::text, 3, '0'), s.part
    FROM generate_series(0, 999) x
    CROSS JOIN LATERAL (SELECT substring(v_bits FROM x * 1250 + 1 FOR 1250) AS part) s
   WHERE bit_count(s.part) > 0;

  SELECT count(DISTINCT public.normalize_phone(p.phone)) INTO v_matches
    FROM public.outreach_prospects p
   WHERE length(public.normalize_phone(p.phone)) = 10
     AND left(public.normalize_phone(p.phone), 3) = p_area_code
     AND get_bit(v_bits, right(public.normalize_phone(p.phone), 7)::int) = 1;

  INSERT INTO public.dnc_registry_imports (area_code, obtained_on, numbers, our_matches, imported_by)
  VALUES (p_area_code, p_obtained_on, v_numbers, v_matches,
          coalesce(auth.jwt() ->> 'email', 'unknown'));

  RETURN QUERY SELECT v_numbers, v_matches;
END;
$$;

REVOKE ALL ON FUNCTION public.dnc_registry_check(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dnc_registry_import(text, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dnc_registry_check(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dnc_registry_import(text, date, text) TO authenticated;

-- The view as crm/003 defines it, with the two registry columns added last.
CREATE OR REPLACE VIEW public.call_desk_queue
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
       ) AS ebr_active,
       r.registry_status,
       r.obtained_on AS registry_obtained_on
  FROM windows w
  LEFT JOIN LATERAL public.dnc_registry_check(w.phone_digits) r ON true
 ORDER BY w.last_outreach_at DESC NULLS LAST, w.prospect_id;

COMMENT ON VIEW public.call_desk_queue IS
  'Call desk queue: warm-outreach prospects with a phone that is not on the internal do-not-call list, '
  'the relationship window (12 months from the last booking, 90 days from the last inbound reply), and '
  'the National Do Not Call Registry lookup, made afresh on every read. Defined by crm-app '
  'supabase/crm/022_dnc_registry.sql, superseding 003.';

COMMIT;
