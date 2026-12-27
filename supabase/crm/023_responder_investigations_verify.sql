-- Verify crm/023: the table exists with row security on and no policy, and
-- anon and authenticated can reach neither it nor its sequence. Read only;
-- raises on the first gap.
--
-- Then it claims and finishes an investigation the way the first responder
-- does, in a transaction it rolls back: nothing it writes is kept (the id
-- sequence moves on by a few numbers). It checks that an incident is claimed
-- once, that a finished one holds its verdict, that a failed one can be tried
-- again until it is given up, that every verdict, severity, reproduced answer
-- and mode is stored, and what a row is refused, each by the check that guards
-- it.
BEGIN READ ONLY;
DO $$
BEGIN
  IF to_regclass('public.responder_investigations') IS NULL THEN
    RAISE EXCEPTION 'public.responder_investigations is missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class
           WHERE oid = 'public.responder_investigations'::regclass) THEN
    RAISE EXCEPTION 'row security is off on responder_investigations';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'public' AND tablename = 'responder_investigations') THEN
    RAISE EXCEPTION 'responder_investigations has a policy; it should have none';
  END IF;
  IF has_table_privilege('anon', 'public.responder_investigations', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.responder_investigations', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'anon or authenticated can reach responder_investigations';
  END IF;
  IF has_sequence_privilege('anon', 'public.responder_investigations_id_seq', 'USAGE,SELECT,UPDATE')
     OR has_sequence_privilege('authenticated', 'public.responder_investigations_id_seq', 'USAGE,SELECT,UPDATE') THEN
    RAISE EXCEPTION 'anon or authenticated can use responder_investigations_id_seq';
  END IF;
END $$;
ROLLBACK;

BEGIN;
DO $$
DECLARE
  key text := 'verify/' || gen_random_uuid()::text;
  n integer; stmt text; bad text[]; col text; ok record;
  upd text := format('UPDATE public.responder_investigations SET %%s WHERE incident = %L', key);
  cols text := 'INSERT INTO public.responder_investigations '
            || '(incident, queue, kind, summary, deviation_ids, mode, status, machine, finished_at, finding, error) VALUES ';
BEGIN
  INSERT INTO public.responder_investigations
         (incident, queue, kind, summary, deviation_ids, mode, status, machine)
  VALUES (key, 'verify', 'error', 'x', '{1}', 'trial', 'running', 'dell');
  INSERT INTO public.responder_investigations
         (incident, queue, kind, summary, deviation_ids, mode, status, machine)
  VALUES (key, 'verify', 'error', 'x', '{1}', 'trial', 'running', 'surface')
  ON CONFLICT (incident) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN
    RAISE EXCEPTION 'one incident was claimed twice';
  END IF;
  IF (SELECT (tries, cost_usd) IS DISTINCT FROM (1, 0::numeric)
        FROM public.responder_investigations WHERE incident = key) THEN
    RAISE EXCEPTION 'a claimed incident is not on its first try at no cost yet';
  END IF;
  UPDATE public.responder_investigations
     SET status = 'done', finished_at = now(), cost_usd = 1.5,
         finding = '{"headline":"x","verdict":"real","severity":"over_bar","reproduced":"yes"}'
   WHERE incident = key AND status = 'running';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the claimed investigation could not be finished';
  END IF;
  -- The answer's columns are read from the finding, and only from it.
  IF (SELECT (verdict, severity, reproduced) IS DISTINCT FROM ('real'::text, 'over_bar'::text, 'yes'::text)
        FROM public.responder_investigations WHERE incident = key) THEN
    RAISE EXCEPTION 'the answer columns do not say what the finding says';
  END IF;
  BEGIN
    UPDATE public.responder_investigations SET verdict = 'transient' WHERE incident = key;
    RAISE EXCEPTION 'accepted a verdict beside the finding' USING ERRCODE = 'P0099';
  EXCEPTION WHEN generated_always THEN NULL;
  END;

  -- A queued one, as the backlog writes it, is claimed by its first try.
  INSERT INTO public.responder_investigations
         (incident, queue, kind, summary, deviation_ids, mode, status, tries, machine)
  VALUES (key || '/q', 'verify', 'error', 'x', '{1,2}', 'trial', 'queued', 0, 'dell');
  UPDATE public.responder_investigations SET status = 'running', tries = tries + 1
   WHERE incident = key || '/q' AND status = 'queued';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a queued incident could not be claimed';
  END IF;

  -- Its try fails, it is tried again, and then it is given up.
  UPDATE public.responder_investigations
     SET status = 'failed', finished_at = now(), error = 'timed out'
   WHERE incident = key || '/q';
  UPDATE public.responder_investigations
     SET status = 'running', finished_at = NULL, tries = tries + 1
   WHERE incident = key || '/q';
  UPDATE public.responder_investigations
     SET status = 'gave_up', finished_at = now(), error = 'timed out again'
   WHERE incident = key || '/q';
  IF NOT EXISTS (SELECT 1 FROM public.responder_investigations
                  WHERE incident = key || '/q' AND status = 'gave_up' AND tries = 2
                    AND error = 'timed out again') THEN
    RAISE EXCEPTION 'a failed investigation could not be tried again and given up';
  END IF;

  -- What a finished investigation may answer, in either mode.
  FOR ok IN SELECT * FROM (VALUES
      ('real',         'over_bar',  'yes',          'trial'),
      ('stale_alarm',  'under_bar', 'no',           'live'),
      ('transient',    'under_bar', 'not_possible', 'trial'),
      ('needs_person', 'over_bar',  NULL::text,     'live'),
      ('unclear',      NULL::text,  NULL,           'trial')
    ) AS v(verdict, severity, reproduced, mode) LOOP
    INSERT INTO public.responder_investigations
           (incident, queue, kind, summary, deviation_ids, mode, status, machine,
            finished_at, finding)
    VALUES (key || '/' || ok.verdict, 'verify', 'error', 'x', '{1}', ok.mode, 'done', 'dell',
            now(), jsonb_build_object('verdict', ok.verdict, 'severity', ok.severity,
                                      'reproduced', ok.reproduced));
  END LOOP;

  bad := ARRAY[
    -- finished but still running, and done with no finish time
    cols || $s$('b1','v','error','x','{1}','trial','running','dell',now(),'{}',NULL)$s$,
    cols || $s$('b2','v','error','x','{1}','trial','done','dell',NULL,'{"verdict":"real"}',NULL)$s$,
    -- a queued one that is finished, and one that was tried already
    replace(cols, 'finding, error)', 'finding, error, tries)')
         || $s$('b10','v','error','x','{1}','trial','queued','dell',now(),'{}',NULL,0)$s$,
    cols || $s$('b0','v','error','x','{1}','trial','queued','dell',NULL,'{}',NULL)$s$,
    -- done with no verdict; a failed try and a last try with no reason
    cols || $s$('b3','v','error','x','{1}','trial','done','dell',now(),'{}',NULL)$s$,
    cols || $s$('b4','v','error','x','{1}','trial','failed','dell',now(),'{}',NULL)$s$,
    cols || $s$('b5','v','error','x','{1}','trial','gave_up','dell',now(),'{}',NULL)$s$,
    -- a mode, a status or a verdict outside its set
    cols || $s$('b6','v','error','x','{1}','shadow','done','dell',now(),'{"verdict":"real"}',NULL)$s$,
    cols || $s$('b7','v','error','x','{1}','trial','parked','dell',now(),'{"verdict":"real"}',NULL)$s$,
    cols || $s$('b8','v','error','x','{1}','trial','done','dell',now(),'{"verdict":"maybe"}',NULL)$s$,
    -- no deviation, a blank incident
    cols || $s$('b9','v','error','x','{}','trial','done','dell',now(),'{"verdict":"real"}',NULL)$s$,
    cols || $s$(' ','v','error','x','{1}','trial','done','dell',now(),'{"verdict":"real"}',NULL)$s$,
    -- a finding that is not an object, on a failed try: a done one would be
    -- refused for having no verdict
    cols || $s$('b11','v','error','x','{1}','trial','failed','dell',now(),'[]','timed out')$s$,
    -- the finished investigation above, with one thing made wrong: a blank
    -- summary; a severity or a reproduced answer outside its set; a negative
    -- cost; no tries, or fewer than none
    format(upd, $s$summary = ' '$s$),
    format(upd, $s$finding = finding || '{"severity":"medium"}'$s$),
    format(upd, $s$finding = finding || '{"reproduced":"maybe"}'$s$),
    format(upd, $s$cost_usd = -0.01$s$),
    format(upd, $s$tries = 0$s$),
    format(upd, $s$tries = -1$s$)
  ];
  FOREACH stmt IN ARRAY bad LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'accepted: %', stmt USING ERRCODE = 'P0099';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;

  -- What a row may never be without: a check lets a missing value through, and
  -- a unique key lets any number of them through.
  FOREACH col IN ARRAY ARRAY['incident','queue','kind','summary','deviation_ids','mode',
                             'status','tries','machine','started_at','finding','cost_usd'] LOOP
    BEGIN
      EXECUTE format(upd, format('%I = NULL', col));
      RAISE EXCEPTION 'accepted a row with no %', col USING ERRCODE = 'P0099';
    EXCEPTION WHEN not_null_violation THEN NULL;
    END;
  END LOOP;
END $$;
ROLLBACK;
