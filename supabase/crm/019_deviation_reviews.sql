-- ============================================================================
-- Withers CRM — migration crm/019: verdicts on the deviation review tab
--
-- Run once in the Supabase SQL editor, or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/019_deviation_reviews.sql
-- then check it with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/019_deviation_reviews_verify.sql
-- Undo: supabase/crm/019_deviation_reviews_down.sql (drops the table and its
-- function, with every verdict in it).
-- Idempotent: safe to re-run. Needs crm/017 (the deviation log) first.
--
-- WHY
-- ---
-- withers-ventures-home #871, a child of #134 [MAP] Bug reporting & triage for
-- the software factory; its words are in that repo's GLOSSARY.md. The deviation
-- review tab on the Queues page (queues.withers-ventures.com) shows one card per
-- deviation with its deviation triage and its deviation fix, and on each card
-- the human records a verdict: it went right, or what it should have been.
-- Verdicts live here, in the database, never in a browser (crm-app #115: a
-- staffer's work kept in localStorage was lost).
--
-- A verdict that disagrees is itself a deviation (decision 47 on #134): a
-- report from a person, against deviation triage, or against the AFK Manager's
-- fix when it is the fix that was wrong. deviation_review_record() writes both
-- in one transaction, the new deviation through deviation_report() like every
-- other source, so it is triaged and grouped like everything else.
--
-- WHAT THIS ADDS
-- --------------
-- deviation_reviews   one row per verdict; a deviation can be reviewed again
--                     later, so the newest row is the current verdict. Rows
--                     are never changed or deleted.
--   verdict           went_right | should_have_been.
--   note              what should have happened; only on should_have_been,
--                     where it is required.
--   about             the queue a disagreement is filed against:
--                     deviation_triage, or afk_fix when the fix was wrong.
--                     Only on should_have_been, where it is required.
--   reviewer          who recorded it (the signed-in email on the Queues page).
-- deviation_review_record()  records a verdict; on should_have_been also
--                     reports the new deviation: kind report, source_kind
--                     person, source the reviewer, queue = about, item_id the
--                     reviewed deviation's id, fingerprint 'review:<review id>'.
--                     That fingerprint is how a verdict finds the deviation it
--                     became, and item_id the deviation it was about, so the
--                     new deviation's detail holds only what the verdict saw
--                     (the reviewed queue and kind, triage's outcome and
--                     severity, the issue). Review ids never repeat a
--                     'review:<n>' already in the log: the up starts them past
--                     the highest one (019 down keeps those deviations), and
--                     the function raises rather than file a verdict under a
--                     fingerprint some other verdict already holds.
--
-- WHO MAY DO WHAT
-- ---------------
-- As crm/017: row security on, no policy, every privilege revoked from anon
-- and authenticated, the function not executable by them. The Queues page
-- connects as the database owner over the pooler.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.deviation_reviews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deviation_id bigint NOT NULL REFERENCES public.deviations (id),
  verdict text NOT NULL CHECK (verdict IN ('went_right','should_have_been')),
  note text,
  about text CHECK (about IN ('deviation_triage','afk_fix')),
  reviewer text NOT NULL CHECK (btrim(reviewer) <> ''),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  -- A disagreement says what should have happened and which step it is
  -- about; a verdict that it went right carries neither.
  CHECK ((verdict = 'should_have_been')
         = (note IS NOT NULL AND btrim(note) <> '' AND about IS NOT NULL)),
  CHECK (verdict = 'should_have_been' OR (note IS NULL AND about IS NULL))
);

-- A card's verdicts, newest first.
CREATE INDEX IF NOT EXISTS deviation_reviews_deviation
  ON public.deviation_reviews (deviation_id, reviewed_at DESC, id DESC);

CREATE OR REPLACE FUNCTION public.deviation_review_record(
  p_deviation_id bigint, p_verdict text, p_note text, p_about text,
  p_reviewer text, p_at timestamptz DEFAULT now()
) RETURNS bigint
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_id bigint;
  v_dev public.deviations%ROWTYPE;
BEGIN
  INSERT INTO public.deviation_reviews
         (deviation_id, verdict, note, about, reviewer, reviewed_at)
  VALUES (p_deviation_id, p_verdict, nullif(btrim(p_note), ''), p_about,
          btrim(p_reviewer), p_at)
  RETURNING id INTO v_id;
  IF p_verdict = 'should_have_been' THEN
    IF EXISTS (SELECT 1 FROM public.deviations WHERE fingerprint = 'review:' || v_id) THEN
      RAISE EXCEPTION 'review:% is already in the deviation log; deviation_reviews_id_seq is behind it', v_id
        USING ERRCODE = 'unique_violation';
    END IF;
    SELECT * INTO v_dev FROM public.deviations WHERE id = p_deviation_id;
    PERFORM public.deviation_report(
      'review:' || v_id, p_about, p_deviation_id::text, 'report',
      btrim(p_reviewer), 'person',
      'Deviation ' || p_deviation_id || ' should have been: ' || btrim(p_note),
      jsonb_build_object('reviewed_queue', v_dev.queue,
                         'reviewed_kind', v_dev.kind,
                         'triage_outcome', v_dev.outcome,
                         'triage_severity', v_dev.severity,
                         'issue', v_dev.issue),
      NULL, NULL, p_at);
  END IF;
  RETURN v_id;
END $$;

-- Review ids start past every 'review:<n>' already in the log and every
-- review already here, so a reinstall never reuses a fingerprint.
DO $$
DECLARE v_top bigint;
BEGIN
  SELECT greatest(
           (SELECT max(substring(fingerprint FROM '^review:([0-9]+)$')::bigint)
              FROM public.deviations WHERE fingerprint ~ '^review:[0-9]+$'),
           (SELECT max(id) FROM public.deviation_reviews))
    INTO v_top;
  IF v_top IS NOT NULL THEN
    PERFORM setval('public.deviation_reviews_id_seq', v_top, true);
  END IF;
END $$;

ALTER TABLE public.deviation_reviews ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.deviation_reviews FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.deviation_reviews_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.deviation_review_record(bigint,text,text,text,text,timestamptz)
  FROM PUBLIC, anon, authenticated;
COMMIT;
