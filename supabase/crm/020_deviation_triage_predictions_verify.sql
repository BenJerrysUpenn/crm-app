-- Verify crm/020: both tables exist with row security on and no policy, and
-- anon and authenticated can reach none of the tables or their sequences.
-- Read only; raises on the first gap.
--
-- Then it stores a run the way deviations/triage.py's `store` does, in a
-- transaction it rolls back: nothing it writes is kept (the id sequences move
-- on by a few numbers). Its deviation uses a queue and fingerprint made up for
-- the run. It checks that a prediction is stored beside the deviation without
-- touching the deviation's own triage columns, that one deviation holds one
-- prediction per run and a second run adds another, that every outcome, bar,
-- reproduced answer and deciding step is stored (over the bar too, when it is
-- attached) in a live run, and what a prediction or a run is refused, each by
-- the check that guards it.
BEGIN READ ONLY;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['deviation_triage_runs','deviation_triage_predictions'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE EXCEPTION 'public.% is missing', t;
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION 'row security is off on %', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t) THEN
      RAISE EXCEPTION '% has a policy; it should have none', t;
    END IF;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_table_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'anon or authenticated can reach %', t;
    END IF;
    IF has_sequence_privilege('anon', 'public.' || t || '_id_seq', 'USAGE,SELECT,UPDATE')
       OR has_sequence_privilege('authenticated', 'public.' || t || '_id_seq', 'USAGE,SELECT,UPDATE') THEN
      RAISE EXCEPTION 'anon or authenticated can use %_id_seq', t;
    END IF;
  END LOOP;
END $$;
ROLLBACK;

BEGIN;
DO $$
DECLARE
  q   text := 'verify_' || replace(gen_random_uuid()::text, '-', '_');
  t0  timestamptz := date_trunc('second', now()) - interval '1 hour';
  dev bigint; run1 bigint; run2 bigint; run3 bigint; run4 bigint; n integer; d record; ok record;
  bad text[];
  stmt text;
BEGIN
  dev := public.deviation_report(q || ':err', q, '42', 'error', 'verify', 'process',
                                 'a quote job errored', '{}', NULL, NULL, t0);
  INSERT INTO public.deviation_triage_runs (mode, started_at, finished_at, transport, models, cost_usd)
  VALUES ('backtest', t0, t0 + interval '5 minutes', 'cli',
          '{"severity":"claude-haiku-5-5","reproduce":"claude-opus-5-5"}', 0.25)
  RETURNING id INTO run1;
  INSERT INTO public.deviation_triage_predictions
         (run_id, deviation_id, severity, bar, severity_reason, outcome, reproduced, how,
          lenses, note, decided_by, cost_usd, actual, agrees)
  VALUES (run1, dev, 'over_bar', 'money', 'payment status wrong', 'fixed', 'yes', 'the rows show it',
          '[{"lens":"step","members":[1,2],"cause":"Square ingest"}]', 'Goes to a fix.',
          'severity', 0.1, '{"outcome":"fixed"}', '{"outcome":true,"severity":null}');

  -- The deviation's own triage columns are untouched.
  SELECT * INTO d FROM public.deviations WHERE id = dev;
  IF (d.severity, d.outcome, d.issue, d.triaged_at) IS DISTINCT FROM
     (NULL::text, NULL::text, NULL::integer, NULL::timestamptz) THEN
    RAISE EXCEPTION 'storing a prediction changed the deviation: %', d;
  END IF;

  -- A second run adds a second prediction for the same deviation.
  INSERT INTO public.deviation_triage_runs (mode, started_at, transport)
  VALUES ('backtest', t0 + interval '1 minute', 'api') RETURNING id INTO run2;
  INSERT INTO public.deviation_triage_predictions
         (run_id, deviation_id, outcome, attached_to, note, decided_by)
  VALUES (run2, dev, 'attached', 'withers-ventures-home#866', 'Matches #866.', 'fingerprint');
  SELECT count(*) INTO n FROM public.deviation_triage_predictions WHERE deviation_id = dev;
  IF n <> 2 THEN
    RAISE EXCEPTION 'expected two predictions for the deviation, found %', n;
  END IF;

  -- What a prediction may be: each of the five outcomes, every bar, every
  -- reproduced answer and deciding step, and over the bar when it was
  -- attached, all in a live run. Each on a deviation of its own.
  INSERT INTO public.deviation_triage_runs (mode, started_at, transport)
  VALUES ('live', t0 + interval '3 minutes', 'cli') RETURNING id INTO run4;
  FOR ok IN SELECT * FROM (VALUES
      ('over_bar',  'money',         'fixed',    NULL::text,                  'yes',     'reproduce'),
      ('over_bar',  'filing',        'attached', 'crm-app#194',               NULL,      'severity'),
      ('over_bar',  'payroll',       'fixed',    NULL,                        'unclear', 'severity'),
      ('under_bar', 'tax',           'noise',    NULL,                        'no',      'reproduce'),
      ('under_bar', 'customer_sees', 'waiting',  NULL,                        'unclear', 'severity'),
      ('under_bar', 'lost_data',     'question', NULL,                        'no',      'reproduce'),
      ('over_bar',  'fully_blocked', 'attached', 'withers-ventures-home#880', 'yes',     'reproduce'),
      ('under_bar', 'none',          'attached', 'bj-finance#1',              NULL,      'fingerprint')
    ) AS v(severity, bar, outcome, attached_to, reproduced, decided_by) LOOP
    INSERT INTO public.deviation_triage_predictions
           (run_id, deviation_id, severity, bar, outcome, attached_to, reproduced, note, decided_by)
    VALUES (run4,
            public.deviation_report(q || ':ok:' || ok.bar, q, ok.bar, 'error', 'verify', 'process',
                                    'a quote job errored', '{}', NULL, NULL, t0),
            ok.severity, ok.bar, ok.outcome, ok.attached_to, ok.reproduced, 'x', ok.decided_by);
  END LOOP;

  -- The same deviation twice in one run is refused.
  BEGIN
    INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, note, decided_by)
    VALUES (run1, dev, 'under_bar', 'noise', 'again', 'reproduce');
    RAISE EXCEPTION 'accepted a second prediction for one deviation in one run' USING ERRCODE = 'P0099';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- What a prediction is refused, each in its own subtransaction, against a
  -- run that holds no prediction yet, so only the check under test can fire.
  INSERT INTO public.deviation_triage_runs (mode, started_at, transport)
  VALUES ('backtest', t0 + interval '2 minutes', 'api') RETURNING id INTO run3;
  bad := ARRAY[
    -- attached with no known issue
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, outcome, note, decided_by)
              VALUES (%s, %s, 'attached', 'x', 'fingerprint')$s$, run3, dev),
    -- a known issue on an outcome that is not attached
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, attached_to, note, decided_by)
              VALUES (%s, %s, 'under_bar', 'noise', 'crm-app#1', 'x', 'reproduce')$s$, run3, dev),
    -- over the bar but not sent to a fix
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, note, decided_by)
              VALUES (%s, %s, 'over_bar', 'waiting', 'x', 'reproduce')$s$, run3, dev),
    -- no severity, but not settled by the fingerprint
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, outcome, note, decided_by)
              VALUES (%s, %s, 'noise', 'x', 'reproduce')$s$, run3, dev),
    -- an outcome outside the five
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, note, decided_by)
              VALUES (%s, %s, 'under_bar', 'ignored', 'x', 'reproduce')$s$, run3, dev),
    -- an empty note
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, note, decided_by)
              VALUES (%s, %s, 'under_bar', 'noise', '  ', 'reproduce')$s$, run3, dev),
    -- a known issue that is not <repo>#<n>
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, outcome, attached_to, note, decided_by)
              VALUES (%s, %s, 'attached', 'issue 866', 'x', 'fingerprint')$s$, run3, dev),
    -- lenses that are not a list
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, lenses, note, decided_by)
              VALUES (%s, %s, 'under_bar', 'noise', '{}', 'x', 'reproduce')$s$, run3, dev),
    -- a severity, a bar, a reproduced or a deciding step outside its set
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, note, decided_by)
              VALUES (%s, %s, 'medium', 'noise', 'x', 'reproduce')$s$, run3, dev),
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, bar, outcome, note, decided_by)
              VALUES (%s, %s, 'under_bar', 'vibes', 'noise', 'x', 'reproduce')$s$, run3, dev),
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, reproduced, outcome, note, decided_by)
              VALUES (%s, %s, 'under_bar', 'maybe', 'noise', 'x', 'reproduce')$s$, run3, dev),
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, note, decided_by)
              VALUES (%s, %s, 'under_bar', 'noise', 'x', 'a guess')$s$, run3, dev),
    -- a negative cost
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, note, decided_by, cost_usd)
              VALUES (%s, %s, 'under_bar', 'noise', 'x', 'reproduce', -0.01)$s$, run3, dev),
    -- a run that does not exist
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, note, decided_by)
              VALUES (-1, %s, 'under_bar', 'noise', 'x', 'reproduce')$s$, dev),
    -- a deviation that is not in the log
    format($s$INSERT INTO public.deviation_triage_predictions (run_id, deviation_id, severity, outcome, note, decided_by)
              VALUES (%s, -1, 'under_bar', 'noise', 'x', 'reproduce')$s$, run3),
    -- a run with an unknown mode, transport, or a negative cost
    $s$INSERT INTO public.deviation_triage_runs (mode, started_at, transport) VALUES ('shadow', now(), 'api')$s$,
    $s$INSERT INTO public.deviation_triage_runs (mode, started_at, transport) VALUES ('live', now(), 'email')$s$,
    $s$INSERT INTO public.deviation_triage_runs (mode, started_at, transport, cost_usd) VALUES ('live', now(), 'api', -1)$s$,
    -- a run that finished before it started
    $s$INSERT INTO public.deviation_triage_runs (mode, started_at, finished_at, transport) VALUES ('live', now(), now() - interval '1 hour', 'api')$s$
  ];
  FOREACH stmt IN ARRAY bad LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'accepted: %', stmt USING ERRCODE = 'P0099';
    EXCEPTION
      WHEN check_violation OR foreign_key_violation THEN NULL;
    END;
  END LOOP;
END $$;
ROLLBACK;
