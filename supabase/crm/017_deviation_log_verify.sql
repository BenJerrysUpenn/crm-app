-- Verify crm/017: the deviation log exists with row security on and no policy,
-- its two one-row-per-fingerprint indexes are unique on fingerprint with their
-- WHERE, kind allows the eight kinds and lasting comes from deviation_kind_lasts, true for exactly the three lasting ones, its
-- view reads with the caller's rights, and anon and authenticated can reach
-- none of the table, view, sequence or functions. Read only; raises on the
-- first gap.
--
-- Then it drives the log the way a source and the Queues page do, in a
-- transaction it rolls back: nothing it writes is kept (the id sequence moves
-- on by a few numbers). Its rows use a queue and fingerprints made up for the
-- run, so they never meet a real one. It checks that a lasting condition seen
-- again stays one row, that a late sighting moves neither end of it and an
-- earlier one moves its start back, that a cleared condition that recurs opens
-- a new row, that a clear takes the time passed but never before the last
-- sighting and closes nothing dated before the row started, that imports and
-- live sources keep to their own fingerprints, that a moment is written once,
-- what a source and deviation triage are refused, and what deviation_queues
-- counts.
BEGIN READ ONLY;
DO $$
DECLARE r text;
BEGIN
  IF to_regclass('public.deviations') IS NULL THEN
    RAISE EXCEPTION 'public.deviations is missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.deviations'::regclass) THEN
    RAISE EXCEPTION 'row security is off on deviations';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'deviations') THEN
    RAISE EXCEPTION 'deviations has a policy; it should have none';
  END IF;
  FOREACH r IN ARRAY ARRAY['public.deviations', 'public.deviation_queues'] LOOP
    IF to_regclass(r) IS NULL THEN
      RAISE EXCEPTION '% is missing', r;
    END IF;
    -- A comma list is true when the role holds any one of them.
    IF has_table_privilege('anon', r, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_table_privilege('authenticated', r, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'anon or authenticated can reach %', r;
    END IF;
  END LOOP;
  IF NOT coalesce((SELECT 'security_invoker=true' = ANY (reloptions)
                     FROM pg_class WHERE oid = 'public.deviation_queues'::regclass), false) THEN
    RAISE EXCEPTION 'deviation_queues does not read with the caller''s rights';
  END IF;
  IF has_sequence_privilege('anon', 'public.deviations_id_seq', 'USAGE,SELECT,UPDATE')
     OR has_sequence_privilege('authenticated', 'public.deviations_id_seq', 'USAGE,SELECT,UPDATE') THEN
    RAISE EXCEPTION 'anon or authenticated can use deviations_id_seq';
  END IF;
  FOREACH r IN ARRAY ARRAY[
    'public.deviation_kind_lasts(text)',
    'public.deviation_report(text,text,text,text,text,text,text,jsonb,text,text,timestamptz)',
    'public.deviation_cleared(text,timestamptz)'] LOOP
    IF to_regprocedure(r) IS NULL THEN
      RAISE EXCEPTION '% is missing', r;
    END IF;
    IF has_function_privilege('anon', r, 'EXECUTE')
       OR has_function_privilege('authenticated', r, 'EXECUTE') THEN
      RAISE EXCEPTION 'anon or authenticated can run %', r;
    END IF;
  END LOOP;
  -- The two indexes are the one-row rules, so their column and their WHERE
  -- are checked whole: one_open without its WHERE would fold a recurrence into
  -- the cleared row, and one_moment on more columns would let a moment repeat.
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public'
                    AND indexname = 'deviations_one_open'
                    AND indexdef = 'CREATE UNIQUE INDEX deviations_one_open ON public.deviations USING btree (fingerprint) WHERE (lasting AND (cleared_at IS NULL))') THEN
    RAISE EXCEPTION 'unique index deviations_one_open is missing or not one open row per fingerprint';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public'
                    AND indexname = 'deviations_one_moment'
                    AND indexdef = 'CREATE UNIQUE INDEX deviations_one_moment ON public.deviations USING btree (fingerprint) WHERE (NOT lasting)') THEN
    RAISE EXCEPTION 'unique index deviations_one_moment is missing or not one row per moment fingerprint';
  END IF;
  -- The kind check's quoted literals, sorted, must be the eight kinds and no
  -- more; lasting must be generated from exactly the three lasting kinds.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.deviations'::regclass AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%kind = ANY%'
       AND pg_get_constraintdef(c.oid) NOT LIKE '%source_kind%'
       AND (SELECT array_agg(m[1] ORDER BY m[1])
              FROM regexp_matches(pg_get_constraintdef(c.oid), '''([^'']*)''', 'g') AS m)
           = ARRAY['below_target', 'branch', 'error', 'hand_edit', 'report',
                   'stopped', 'stuck', 'trip_up']) THEN
    RAISE EXCEPTION 'deviations.kind does not allow exactly the eight kinds';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute a JOIN pg_attrdef d
        ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = 'public.deviations'::regclass AND a.attname = 'lasting'
       AND a.attgenerated = 's'
       AND pg_get_expr(d.adbin, d.adrelid) = 'deviation_kind_lasts(kind)') THEN
    RAISE EXCEPTION 'deviations.lasting is not generated from deviation_kind_lasts(kind)';
  END IF;
  IF (SELECT array_agg(k ORDER BY k) FROM unnest(ARRAY['below_target','branch','error',
        'hand_edit','report','stopped','stuck','trip_up']) AS k
       WHERE public.deviation_kind_lasts(k)) IS DISTINCT FROM ARRAY['below_target','stopped','stuck'] THEN
    RAISE EXCEPTION 'deviation_kind_lasts is not true for exactly stuck, stopped and below_target';
  END IF;
END $$;
ROLLBACK;

BEGIN;
DO $$
DECLARE
  q  text := 'verify_' || replace(gen_random_uuid()::text, '-', '_');
  fl text := q || ':lasting';
  fm text := q || ':moment';
  t0 timestamptz := date_trunc('second', now()) - interval '1 hour';
  id1 bigint; id2 bigint; id3 bigint; idi1 bigint; idi2 bigint; idm bigint; r record;
BEGIN
  -- A lasting condition seen twice is one row: the newer summary and detail,
  -- the count, and the revision and machine it was first seen on when the
  -- second sighting names none.
  id1 := public.deviation_report(fl, q, '42', 'stuck', 'verify', 'check', 's1',
                                 '{"n": 1}', 'r1', 'm1', t0);
  id2 := public.deviation_report(fl, q, '42', 'stuck', 'verify', 'check', 's2',
                                 '{"n": 2}', NULL, NULL, t0 + interval '10 minutes');
  IF id1 IS NULL OR id2 IS DISTINCT FROM id1 THEN
    RAISE EXCEPTION 'a lasting condition seen again got a new row (% then %)', id1, id2;
  END IF;
  SELECT * INTO r FROM public.deviations WHERE id = id1;
  IF (r.seen_count, r.summary, r.detail, r.revision, r.machine, r.first_seen_at,
      r.last_seen_at, r.cleared_at)
     IS DISTINCT FROM (2, 's2', '{"n": 2}'::jsonb, 'r1', 'm1', t0,
                       t0 + interval '10 minutes', NULL::timestamptz) THEN
    RAISE EXCEPTION 'a lasting condition seen twice reads %', r;
  END IF;
  -- A sighting that arrives late, between the first and the last, counts but
  -- moves neither end: last_seen_at does not go back, first_seen_at not forward.
  PERFORM public.deviation_report(fl, q, '42', 'stuck', 'verify', 'check', 's3',
                                  '{}', NULL, NULL, t0 + interval '5 minutes');
  SELECT * INTO r FROM public.deviations WHERE id = id1;
  IF (r.seen_count, r.first_seen_at, r.last_seen_at)
     IS DISTINCT FROM (3, t0, t0 + interval '10 minutes') THEN
    RAISE EXCEPTION 'a late sighting left seen_count %, first_seen_at %, last_seen_at %',
                    r.seen_count, r.first_seen_at, r.last_seen_at;
  END IF;
  -- Clearing closes the open row once; a second clear finds nothing open.
  IF public.deviation_cleared(fl) IS DISTINCT FROM id1 THEN
    RAISE EXCEPTION 'deviation_cleared did not clear the open row %', id1;
  END IF;
  IF (SELECT cleared_at FROM public.deviations WHERE id = id1) IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'a cleared condition was not cleared at the time it was reported gone';
  END IF;
  IF public.deviation_cleared(fl) IS NOT NULL THEN
    RAISE EXCEPTION 'a second deviation_cleared cleared something';
  END IF;
  -- The same condition again is a recurrence: a new open row, counted afresh,
  -- and the cleared row keeps its count.
  id3 := public.deviation_report(fl, q, '42', 'stuck', 'verify', 'check', 's4',
                                 '{}', NULL, NULL, t0 + interval '30 minutes');
  IF id3 IS NULL OR id3 = id1
     OR (SELECT seen_count FROM public.deviations WHERE id = id3) IS DISTINCT FROM 1
     OR (SELECT seen_count FROM public.deviations WHERE id = id1) IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'a recurrence did not open a new row of its own (% after %)', id3, id1;
  END IF;
  -- An import clears at the past time it passes, never before the last
  -- sighting: replayed history does not stay open until the import runs. Its
  -- own queue, so the deviation_queues counts below stay as they are.
  idi1 := public.deviation_report('import:' || q, q || '_import', '7', 'stuck', 'verify',
                                 'import', 'i1', '{}', NULL, NULL, t0);
  -- A sighting older than the open row's first moves its start back.
  PERFORM public.deviation_report('import:' || q, q || '_import', '7', 'stuck', 'verify',
                                  'import', 'i0', '{}', NULL, NULL, t0 - interval '10 minutes');
  IF (SELECT (first_seen_at, last_seen_at) FROM public.deviations WHERE id = idi1)
     IS DISTINCT FROM (t0 - interval '10 minutes', t0) THEN
    RAISE EXCEPTION 'an earlier sighting did not move first_seen_at back on %', idi1;
  END IF;
  -- Clear first, read after: one statement would not see its own update.
  IF public.deviation_cleared('import:' || q, t0 + interval '15 minutes') IS DISTINCT FROM idi1 THEN
    RAISE EXCEPTION 'deviation_cleared did not clear the imported row %', idi1;
  END IF;
  IF (SELECT cleared_at FROM public.deviations WHERE id = idi1)
     IS DISTINCT FROM t0 + interval '15 minutes' THEN
    RAISE EXCEPTION 'deviation_cleared did not clear % at the time passed', idi1;
  END IF;
  -- Seen at 20 and 25 minutes, then a clear dated 22: between its first and
  -- last sighting, so it is the last sighting that holds it open.
  idi2 := public.deviation_report('import:' || q, q || '_import', '7', 'stuck', 'verify',
                                 'import', 'i2', '{}', NULL, NULL, t0 + interval '20 minutes');
  PERFORM public.deviation_report('import:' || q, q || '_import', '7', 'stuck', 'verify',
                                  'import', 'i3', '{}', NULL, NULL, t0 + interval '25 minutes');
  IF public.deviation_cleared('import:' || q, t0 + interval '22 minutes') IS DISTINCT FROM idi2 THEN
    RAISE EXCEPTION 'deviation_cleared did not clear the imported row %', idi2;
  END IF;
  IF (SELECT cleared_at FROM public.deviations WHERE id = idi2)
     IS DISTINCT FROM t0 + interval '25 minutes' THEN
    RAISE EXCEPTION 'a clear dated before the last sighting moved cleared_at before it on %', idi2;
  END IF;
  -- An import keeps to 'import:' fingerprints, and a live source may not use
  -- one: a replayed episode can never merge into a live open row.
  BEGIN
    PERFORM public.deviation_report(fl, q, '42', 'stuck', 'verify', 'import', 'x');
    RAISE EXCEPTION 'an import wrote to the live fingerprint %', fl;
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_report('import:' || q || ':live', q, '42', 'stuck', 'verify', 'check', 'x');
    RAISE EXCEPTION 'a live check wrote to an import: fingerprint';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- A clear dated before the open row started closes nothing.
  PERFORM public.deviation_report('import:' || q || ':late', q || '_import', '8', 'stuck', 'verify',
                                  'import', 'l1', '{}', NULL, NULL, t0 + interval '30 minutes');
  IF public.deviation_cleared('import:' || q || ':late', t0) IS NOT NULL THEN
    RAISE EXCEPTION 'a clear dated before its row started closed it';
  END IF;
  IF public.deviation_cleared('import:' || q || ':late', t0 + interval '35 minutes') IS NULL THEN
    RAISE EXCEPTION 'a clear inside the episode did not close it';
  END IF;
  -- A moment is written once and is over when it happens: the source reading
  -- it again gets the same row back, unchanged, and there is nothing to clear.
  -- A source that sends no detail gets an empty one.
  idm := public.deviation_report(fm, q, NULL, 'error', 'verify', 'process', 'e1',
                                 NULL, NULL, NULL, t0);
  IF idm IS NULL OR public.deviation_report(fm, q, NULL, 'error', 'verify', 'process', 'e2',
                        '{}', NULL, NULL, t0 + interval '20 minutes') IS DISTINCT FROM idm THEN
    RAISE EXCEPTION 'a moment read again did not return its one row %', idm;
  END IF;
  SELECT * INTO r FROM public.deviations WHERE id = idm;
  IF (SELECT count(*) FROM public.deviations WHERE fingerprint = fm) <> 1
     OR (r.summary, r.detail, r.seen_count, r.cleared_at, r.last_seen_at)
        IS DISTINCT FROM ('e1', '{}'::jsonb, 1, t0, t0) THEN
    RAISE EXCEPTION 'a moment read twice reads %', r;
  END IF;
  IF public.deviation_cleared(fm) IS NOT NULL THEN
    RAISE EXCEPTION 'deviation_cleared cleared a moment';
  END IF;
  -- A kind outside the eight is refused.
  BEGIN
    PERFORM public.deviation_report(q || ':bogus', q, NULL, 'bogus', 'verify', 'check', 'x');
    RAISE EXCEPTION 'deviation_report accepted the kind bogus';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- A source is refused a queue label that is not a lower-case name, a blank
  -- fingerprint or summary, and a source kind outside the five.
  BEGIN
    PERFORM public.deviation_report(q || ':badq', 'Bad-Queue', NULL, 'error', 'verify', 'check', 'x');
    RAISE EXCEPTION 'deviation_report accepted the queue label Bad-Queue';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_report(' ', q, NULL, 'error', 'verify', 'check', 'x');
    RAISE EXCEPTION 'deviation_report accepted a blank fingerprint';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_report(q || ':blank', q, NULL, 'error', 'verify', 'check', ' ');
    RAISE EXCEPTION 'deviation_report accepted a blank summary';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.deviation_report(q || ':sk', q, NULL, 'error', 'verify', 'robot', 'x');
    RAISE EXCEPTION 'deviation_report accepted the source kind robot';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- Triage writes on the row and is refused a half-recorded decision: an
  -- outcome without its time, fixed or attached with no issue, an issue that
  -- is not a number above 0, or an outcome or severity outside its list. A
  -- moment cannot be reopened.
  BEGIN
    UPDATE public.deviations SET outcome = 'noise' WHERE id = idm;
    RAISE EXCEPTION 'triage recorded an outcome with no triaged_at';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.deviations SET outcome = 'fixed', triaged_at = now() WHERE id = idm;
    RAISE EXCEPTION 'triage recorded fixed with no issue';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.deviations SET outcome = 'attached', triaged_at = now() WHERE id = idm;
    RAISE EXCEPTION 'triage recorded attached with no issue';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.deviations SET outcome = 'fixed', triaged_at = now(), issue = 0 WHERE id = idm;
    RAISE EXCEPTION 'triage recorded issue 0';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.deviations SET outcome = 'ignored', triaged_at = now() WHERE id = idm;
    RAISE EXCEPTION 'triage recorded the outcome ignored';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.deviations SET severity = 'critical' WHERE id = idm;
    RAISE EXCEPTION 'triage recorded the severity critical';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.deviations SET cleared_at = NULL WHERE id = idm;
    RAISE EXCEPTION 'a moment was reopened';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- What the Queues page reads. A second condition opens after the cleared
  -- one and before the recurrence, so it is the oldest open. Triage: the
  -- recurrence fixed (still over the bar while it holds), one moment over the
  -- bar called noise, one over the bar waiting, one over the bar put as a
  -- question; the first moment, the cleared row and the second condition
  -- untriaged. Two old moments called noise, 20 and 30 days ago: only the
  -- first is in the last 28 days.
  PERFORM public.deviation_report(q || ':below', q, NULL, 'below_target', 'verify', 'check', 'b',
                                  '{}', NULL, NULL, t0 + interval '20 minutes');
  UPDATE public.deviations SET severity = 'over_bar', outcome = 'fixed', issue = 1,
         triaged_at = now() WHERE id = id3;
  PERFORM public.deviation_report(q || ':noise', q, NULL, 'report', 'verify', 'person', 'n',
                                  '{}', NULL, NULL, t0 + interval '15 minutes');
  UPDATE public.deviations SET severity = 'over_bar', outcome = 'noise', triaged_at = now()
   WHERE fingerprint = q || ':noise';
  PERFORM public.deviation_report(q || ':waiting', q, NULL, 'trip_up', 'verify', 'agent', 'w',
                                  '{}', NULL, NULL, t0 + interval '15 minutes');
  UPDATE public.deviations SET severity = 'over_bar', outcome = 'waiting', triaged_at = now()
   WHERE fingerprint = q || ':waiting';
  PERFORM public.deviation_report(q || ':question', q, NULL, 'branch', 'verify', 'process', 'qn',
                                  '{}', NULL, NULL, t0 + interval '15 minutes');
  UPDATE public.deviations SET severity = 'over_bar', outcome = 'question', triaged_at = now()
   WHERE fingerprint = q || ':question';
  PERFORM public.deviation_report(q || ':old20', q, NULL, 'hand_edit', 'verify', 'person', 'o20',
                                  '{}', NULL, NULL, now() - interval '20 days');
  PERFORM public.deviation_report(q || ':old30', q, NULL, 'hand_edit', 'verify', 'person', 'o30',
                                  '{}', NULL, NULL, now() - interval '30 days');
  UPDATE public.deviations SET severity = 'under_bar', outcome = 'noise', triaged_at = now()
   WHERE fingerprint IN (q || ':old20', q || ':old30');
  SELECT * INTO r FROM public.deviation_queues WHERE queue = q;
  IF (r.open, r.oldest_open_at, r.untriaged, r.over_bar_open, r.last_28_days, r.last_seen_at)
     IS DISTINCT FROM (2::bigint, t0 + interval '20 minutes', 3::bigint, 3::bigint, 8::bigint,
                       t0 + interval '30 minutes') THEN
    RAISE EXCEPTION 'deviation_queues reads % for the verify queue', r;
  END IF;
END $$;
ROLLBACK;
