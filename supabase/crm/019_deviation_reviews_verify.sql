-- Verify crm/019: the verdicts table exists with row security on and no
-- policy, and anon and authenticated can reach none of the table, its sequence
-- or its function. Read only; raises on the first gap.
--
-- Then it records verdicts the way the deviation review tab does, in a
-- transaction it rolls back: nothing it writes is kept (the id sequences move
-- on by a few numbers). Its deviations use a queue and fingerprints made up for
-- the run. It checks that a verdict that it went right adds no deviation; that
-- one that disagrees becomes a report from a person in the queue it is about,
-- pointing at the reviewed deviation, with fingerprint 'review:<id>', over the
-- moment it was recorded; that a deviation can be reviewed again; and what a
-- verdict is refused.
BEGIN READ ONLY;
DO $$
BEGIN
  IF to_regclass('public.deviation_reviews') IS NULL THEN
    RAISE EXCEPTION 'public.deviation_reviews is missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.deviation_reviews'::regclass) THEN
    RAISE EXCEPTION 'row security is off on deviation_reviews';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'deviation_reviews') THEN
    RAISE EXCEPTION 'deviation_reviews has a policy; it should have none';
  END IF;
  IF has_table_privilege('anon', 'public.deviation_reviews', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.deviation_reviews', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'anon or authenticated can reach deviation_reviews';
  END IF;
  IF has_sequence_privilege('anon', 'public.deviation_reviews_id_seq', 'USAGE,SELECT,UPDATE')
     OR has_sequence_privilege('authenticated', 'public.deviation_reviews_id_seq', 'USAGE,SELECT,UPDATE') THEN
    RAISE EXCEPTION 'anon or authenticated can use deviation_reviews_id_seq';
  END IF;
  IF to_regprocedure('public.deviation_review_record(bigint,text,text,text,text,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'deviation_review_record is missing';
  END IF;
  IF has_function_privilege('anon', 'public.deviation_review_record(bigint,text,text,text,text,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.deviation_review_record(bigint,text,text,text,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon or authenticated can run deviation_review_record';
  END IF;
END $$;
ROLLBACK;

BEGIN;
DO $$
DECLARE
  q  text := 'verify_' || replace(gen_random_uuid()::text, '-', '_');
  t0 timestamptz := date_trunc('second', now()) - interval '1 hour';
  dev bigint; rv1 bigint; rv2 bigint; rv3 bigint; r record; n integer;
BEGIN
  -- A deviation triage fixed with issue 871, as the tab would show it.
  dev := public.deviation_report(q || ':stuck', q, '42', 'error', 'verify', 'process',
                                 'a quote job errored', '{}', NULL, NULL, t0);
  UPDATE public.deviations SET severity = 'over_bar', outcome = 'fixed', issue = 871,
         triaged_at = t0 WHERE id = dev;

  -- It went right: one verdict row, no new deviation. Counts look only at
  -- deviations pointing at this one, so a source writing to the live log
  -- meanwhile cannot fail the check.
  SELECT count(*) INTO n FROM public.deviations WHERE item_id = dev::text;
  rv1 := public.deviation_review_record(dev, 'went_right', NULL, NULL, ' owner@example.com ', t0);
  SELECT * INTO r FROM public.deviation_reviews WHERE id = rv1;
  IF (r.deviation_id, r.verdict, r.note, r.about, r.reviewer, r.reviewed_at)
     IS DISTINCT FROM (dev, 'went_right', NULL::text, NULL::text, 'owner@example.com', t0) THEN
    RAISE EXCEPTION 'a went-right verdict reads %', r;
  END IF;
  IF (SELECT count(*) FROM public.deviations WHERE item_id = dev::text) <> n THEN
    RAISE EXCEPTION 'a went-right verdict added a deviation';
  END IF;

  -- It should have been something else, about deviation triage: a report from
  -- the reviewer in the deviation_triage queue, pointing at the deviation.
  rv2 := public.deviation_review_record(dev, 'should_have_been', '  under the bar, not a fix  ',
                                        'deviation_triage', 'owner@example.com', t0 + interval '5 minutes');
  SELECT * INTO r FROM public.deviations WHERE fingerprint = 'review:' || rv2;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a disagreeing verdict did not become a deviation';
  END IF;
  IF (r.queue, r.item_id, r.kind, r.source, r.source_kind, r.summary, r.first_seen_at,
      r.cleared_at, r.outcome)
     IS DISTINCT FROM ('deviation_triage', dev::text, 'report', 'owner@example.com', 'person',
                       'Deviation ' || dev || ' should have been: under the bar, not a fix',
                       t0 + interval '5 minutes', t0 + interval '5 minutes', NULL::text) THEN
    RAISE EXCEPTION 'the deviation a verdict became reads %', r;
  END IF;
  IF r.detail IS DISTINCT FROM jsonb_build_object(
       'review_id', rv2, 'deviation_id', dev, 'reviewed_queue', q, 'reviewed_kind', 'error',
       'triage_outcome', 'fixed', 'triage_severity', 'over_bar', 'issue', 871) THEN
    RAISE EXCEPTION 'the deviation a verdict became carries detail %', r.detail;
  END IF;
  IF (SELECT note FROM public.deviation_reviews WHERE id = rv2) IS DISTINCT FROM 'under the bar, not a fix' THEN
    RAISE EXCEPTION 'a verdict note was not trimmed';
  END IF;

  -- About the fix: the afk_fix queue. The same deviation reviewed a third
  -- time is a third row, and each disagreement its own deviation.
  rv3 := public.deviation_review_record(dev, 'should_have_been', 'the fix broke the picklist',
                                        'afk_fix', 'owner@example.com', t0 + interval '10 minutes');
  IF (SELECT queue FROM public.deviations WHERE fingerprint = 'review:' || rv3) IS DISTINCT FROM 'afk_fix' THEN
    RAISE EXCEPTION 'a verdict about the fix was not filed against afk_fix';
  END IF;
  IF (SELECT count(*) FROM public.deviation_reviews WHERE deviation_id = dev) <> 3 THEN
    RAISE EXCEPTION 'a deviation reviewed three times does not have three verdicts';
  END IF;
  IF (SELECT id FROM public.deviation_reviews WHERE deviation_id = dev
       ORDER BY reviewed_at DESC, id DESC LIMIT 1) IS DISTINCT FROM rv3 THEN
    RAISE EXCEPTION 'the newest verdict is not the last one recorded';
  END IF;

  -- Refused: a disagreement with no note, a blank note or no step it is
  -- about; a went-right verdict with a note or a step; a verdict outside the
  -- two; a step outside the two queues; a blank reviewer; a deviation that
  -- does not exist. A refused verdict writes no deviation.
  SELECT count(*) INTO n FROM public.deviations WHERE item_id IN (dev::text, '-1');
  BEGIN
    PERFORM public.deviation_review_record(dev, 'should_have_been', NULL, 'deviation_triage', 'o@example.com');
    RAISE EXCEPTION 'a disagreement with no note was recorded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_review_record(dev, 'should_have_been', '   ', 'deviation_triage', 'o@example.com');
    RAISE EXCEPTION 'a disagreement with a blank note was recorded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_review_record(dev, 'should_have_been', 'x', NULL, 'o@example.com');
    RAISE EXCEPTION 'a disagreement about no step was recorded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_review_record(dev, 'went_right', 'x', NULL, 'o@example.com');
    RAISE EXCEPTION 'a went-right verdict with a note was recorded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_review_record(dev, 'went_right', NULL, 'afk_fix', 'o@example.com');
    RAISE EXCEPTION 'a went-right verdict about a step was recorded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_review_record(dev, 'maybe', NULL, NULL, 'o@example.com');
    RAISE EXCEPTION 'the verdict maybe was recorded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_review_record(dev, 'should_have_been', 'x', 'catering', 'o@example.com');
    RAISE EXCEPTION 'a disagreement about the queue catering was recorded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_review_record(dev, 'went_right', NULL, NULL, ' ');
    RAISE EXCEPTION 'a verdict with a blank reviewer was recorded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_review_record(-1, 'went_right', NULL, NULL, 'o@example.com');
    RAISE EXCEPTION 'a verdict on a deviation that does not exist was recorded';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  IF (SELECT count(*) FROM public.deviations WHERE item_id IN (dev::text, '-1')) <> n THEN
    RAISE EXCEPTION 'a refused verdict wrote a deviation';
  END IF;
END $$;
ROLLBACK;
