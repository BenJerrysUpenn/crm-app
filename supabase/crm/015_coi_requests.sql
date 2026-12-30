-- ============================================================================
-- Withers CRM — migration crm/015: coi_requests, the queue behind the deal
-- page's Certificate of Insurance button
--
-- Run once in the Supabase SQL editor, or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/015_coi_requests.sql
-- then check it with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/015_coi_requests_verify.sql
-- Undo: supabase/crm/015_coi_requests_down.sql (drops the table and every
-- request in it; deals.coi_sent_at is not touched).
-- Idempotent: safe to re-run. Needs public.deals, public.is_manager() and
-- auth.jwt(). Apply AFTER the crm-app commit that reads this table shows
-- Vercel success on main: until then the popup says requesting is not
-- switched on yet, and Mark COI sent works as before.
--
-- WHY
-- ---
-- withers-ventures-home #795. Alina, 2026-12-08: the COI in the CRM is a
-- request button, so a manager requests the certificate from the CRM and the
-- office computer (the Dell) submits it in Hartford's Business Service Center,
-- picks the certificate up from the mail sent to admin@, and drafts the reply
-- on the deal's thread with the PDF attached. Nothing is sent to the customer
-- until a human sends the draft and presses Mark COI sent.
--
-- One row per request. `answers` is Hartford's form as the popup filled it
-- (shape in crm-app lib/coi.ts, CoiAnswers). Status runs
--   pending -> submitting -> waiting_certificate -> drafted
-- or ends in failed or cancelled. At most one request per deal is open
-- (pending, submitting or waiting_certificate) at a time.
--
-- WHO MAY DO WHAT
-- ---------------
-- Managers (is_manager(), owners included), signed in, as `authenticated`:
--   SELECT  every request.
--   INSERT  a new request: only deal_id, status and answers may be given,
--           status must be 'pending', and every worker column must be null
--           or zero. requested_by defaults to the signed-in email.
--   UPDATE  only status (and updated_at), only from pending or
--           waiting_certificate, and only to cancelled.
--   No DELETE.
-- anon: nothing.
-- The Dell coi-worker connects as the database owner, bypasses row security,
-- and writes every other column and status.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.coi_requests (
  id bigserial PRIMARY KEY,
  deal_id bigint NOT NULL REFERENCES public.deals(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','submitting','waiting_certificate','drafted','failed','cancelled')),
  answers jsonb NOT NULL,
  requested_by text DEFAULT nullif(auth.jwt() ->> 'email', ''),
  requested_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  submitted_at timestamptz,
  hartford_outcome text CHECK (hartford_outcome IN ('instant','review')),
  certificate_message_id text,
  certificate_received_at timestamptz,
  draft_message_id text,
  drafted_at timestamptz,
  error text,
  attempts integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- A table made before this default existed gets it too.
ALTER TABLE public.coi_requests
  ALTER COLUMN requested_by SET DEFAULT nullif(auth.jwt() ->> 'email', '');

-- at most one open request per deal
CREATE UNIQUE INDEX IF NOT EXISTS coi_requests_one_open_per_deal
  ON public.coi_requests (deal_id) WHERE status IN ('pending','submitting','waiting_certificate');

-- the popup reads a deal's newest request
CREATE INDEX IF NOT EXISTS coi_requests_deal_id ON public.coi_requests (deal_id, id DESC);

ALTER TABLE public.coi_requests ENABLE ROW LEVEL SECURITY;

-- --- privileges: column by column, on top of the policies --------------------

REVOKE ALL ON public.coi_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.coi_requests_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.coi_requests TO authenticated;
GRANT INSERT (deal_id, status, answers) ON public.coi_requests TO authenticated;
GRANT UPDATE (status, updated_at) ON public.coi_requests TO authenticated;
GRANT USAGE ON SEQUENCE public.coi_requests_id_seq TO authenticated;

-- --- policies ------------------------------------------------------------------

DROP POLICY IF EXISTS "managers read coi_requests" ON public.coi_requests;
CREATE POLICY "managers read coi_requests" ON public.coi_requests
  FOR SELECT TO authenticated
  USING ((select public.is_manager()));

DROP POLICY IF EXISTS "managers request a coi" ON public.coi_requests;
CREATE POLICY "managers request a coi" ON public.coi_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    (select public.is_manager())
    AND status = 'pending'
    AND claimed_at IS NULL
    AND submitted_at IS NULL
    AND hartford_outcome IS NULL
    AND certificate_message_id IS NULL
    AND certificate_received_at IS NULL
    AND draft_message_id IS NULL
    AND drafted_at IS NULL
    AND error IS NULL
    AND attempts = 0
  );

DROP POLICY IF EXISTS "managers cancel a coi request" ON public.coi_requests;
CREATE POLICY "managers cancel a coi request" ON public.coi_requests
  FOR UPDATE TO authenticated
  USING ((select public.is_manager()) AND status IN ('pending','waiting_certificate'))
  WITH CHECK ((select public.is_manager()) AND status = 'cancelled');

COMMIT;
