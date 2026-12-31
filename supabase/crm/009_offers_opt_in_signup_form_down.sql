-- ============================================================================
-- Withers CRM — rollback for migration crm/009 (a signup_form opt-in is
-- already explicit)
--
-- Puts back crm/007's outreach_offers_opt_in, body and comment word for word:
-- only a stored 'explicit_yes' counts as "already opted in", so a signup_form
-- person who presses "Yes, send me offers" is rewritten to 'explicit_yes'
-- dated now.
--
-- DATA LOST: none. crm/009 replaces one function and changes no table. People
-- who pressed the button while 009 was live keep the rows it wrote, and those
-- are valid under both versions.
--
-- The app needs no matching rollback: app/offers/[token]/route.ts works with
-- either version, because every opt-in on file carries a date.
--
-- Run in the Supabase SQL editor, or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/009_offers_opt_in_signup_form_down.sql
-- Safe to re-run.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.outreach_offers_opt_in(
  p_prospect_id  bigint,
  p_consent_text text,
  p_page_version text,
  p_ip           text DEFAULT NULL,
  p_user_agent   text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_email       text;
  v_status      text;
  v_opt_in_at   timestamptz;
  v_explicit    boolean;
  v_touched     boolean;
  v_supp        public.outreach_suppression%ROWTYPE;
  v_has_supp    boolean;
  v_phone_kept  boolean := false;
  v_new_status  text;
  v_lifted      jsonb;
  v_consent_id  bigint;
BEGIN
  -- Lock the row: the checks and the write below must see the same
  -- prospect, and a concurrent press must wait for this one.
  SELECT nullif(lower(btrim(p.email)), ''), p.status, p.opt_in_at,
         (p.marketing_opt_in AND p.opt_in_source IS NOT DISTINCT FROM 'explicit_yes'),
         p.last_outreach_at IS NOT NULL
    INTO v_email, v_status, v_opt_in_at, v_explicit, v_touched
    FROM public.outreach_prospects p
   WHERE p.id = p_prospect_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'outreach_offers_opt_in: prospect % not found', p_prospect_id;
  END IF;

  IF v_email IS NULL THEN
    RETURN jsonb_build_object('opted_in', false, 'already', false,
                              'refused', NULL, 'email_present', false,
                              'lifted', false, 'opted_in_at', NULL);
  END IF;

  -- A test or invalid row. The only refusal left (owners' ruling
  -- 2026-09-27): a suppressed address is no longer refused, see below.
  IF v_status = 'dead' THEN
    RETURN jsonb_build_object('opted_in', false, 'already', false,
                              'refused', 'dead', 'email_present', true,
                              'lifted', false, 'opted_in_at', NULL);
  END IF;

  SELECT s.* INTO v_supp
    FROM public.outreach_suppression s
   WHERE s.email = v_email
     FOR UPDATE;
  v_has_supp := FOUND;

  -- Already said yes here, and nothing has opted them out since.
  IF v_explicit AND NOT v_has_supp AND v_status <> 'suppressed' THEN
    RETURN jsonb_build_object('opted_in', false, 'already', true,
                              'refused', NULL, 'email_present', true,
                              'lifted', false, 'opted_in_at', v_opt_in_at);
  END IF;

  -- The yes overrides the earlier opt-out: lift it, and keep what it was.
  IF v_has_supp THEN
    IF v_supp.channel = 'both' AND v_supp.phone IS NOT NULL THEN
      -- A call-desk "do not call or email". The yes is to email only, so the
      -- phone half stays.
      UPDATE public.outreach_suppression
         SET email = NULL, channel = 'phone'
       WHERE id = v_supp.id;
      v_phone_kept := true;
    ELSE
      DELETE FROM public.outreach_suppression WHERE id = v_supp.id;
    END IF;
  END IF;

  -- Out of 'suppressed', and never back into the warm queue: 'sequenced'
  -- fails outreach_warm_eligible's status test, and that view excludes every
  -- explicit opt-in anyway (Catering-Manager outreach/migrations/009).
  v_new_status := CASE
                    WHEN v_status <> 'suppressed' THEN v_status
                    WHEN v_touched THEN 'sequenced'
                    ELSE 'raw'
                  END;

  IF v_has_supp OR v_status = 'suppressed' THEN
    v_lifted := jsonb_strip_nulls(jsonb_build_object(
      'id',            CASE WHEN v_has_supp THEN v_supp.id END,
      'reason',        CASE WHEN v_has_supp THEN v_supp.reason END,
      'source',        CASE WHEN v_has_supp THEN v_supp.source END,
      'suppressed_at', CASE WHEN v_has_supp THEN v_supp.suppressed_at END,
      'channel',       CASE WHEN v_has_supp THEN v_supp.channel END,
      'phone_kept',    CASE WHEN v_has_supp THEN v_phone_kept END,
      'status_before', CASE WHEN v_status = 'suppressed' THEN v_status END,
      'status_after',  CASE WHEN v_status = 'suppressed' THEN v_new_status END));
  END IF;

  UPDATE public.outreach_prospects
     SET marketing_opt_in = true,
         opt_in_source    = 'explicit_yes',
         opt_in_at        = now(),
         status           = v_new_status,
         updated_at       = now()
   WHERE id = p_prospect_id;

  INSERT INTO public.outreach_offer_consents
         (prospect_id, email, method, consent_text, page_version, ip,
          user_agent, lifted_suppression)
  VALUES (p_prospect_id, v_email, 'offers_button', p_consent_text,
          p_page_version, p_ip, p_user_agent, v_lifted)
  RETURNING id INTO v_consent_id;

  INSERT INTO public.outreach_events (prospect_id, event, occurred_at, detail)
  VALUES (p_prospect_id, 'opted_in', now(),
          jsonb_strip_nulls(jsonb_build_object(
                             'source', 'explicit_yes',
                             'via', 'offers_button',
                             'consent_id', v_consent_id,
                             'page_version', p_page_version,
                             'endpoint', 'crm-app /offers/[token]',
                             'lifted_suppression', v_lifted)));

  RETURN jsonb_build_object('opted_in', true, 'already', false,
                            'refused', NULL, 'email_present', true,
                            'lifted', v_lifted IS NOT NULL,
                            'opted_in_at', now());
END;
$$;

COMMENT ON FUNCTION public.outreach_offers_opt_in(bigint, text, text, text, text) IS
  '"Yes, send me offers" write (bj-finance #425), called by crm-app '
  '/offers/[token] after it has verified the token HMAC. Consent row + '
  'marketing_opt_in/opt_in_source=explicit_yes/opt_in_at + ''opted_in'' event '
  'in one transaction. A yes after an opt-out lifts the suppression in the '
  'same transaction and records it (lifted_suppression). Refuses only a '
  '''dead'' prospect; writes nothing on a repeat. Returns {opted_in, already, '
  'refused, email_present, lifted, opted_in_at}.';

REVOKE EXECUTE ON FUNCTION public.outreach_offers_opt_in(bigint, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outreach_offers_opt_in(bigint, text, text, text, text) TO service_role;

COMMIT;
