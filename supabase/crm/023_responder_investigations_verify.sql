-- Verify crm/023: the table exists with row security on and no policy, and
-- anon and authenticated can reach neither it nor its sequence. Read only;
-- raises on the first gap.
--
-- Then it claims and finishes an investigation the way the first responder
-- does, in a transaction it rolls back: nothing it writes is kept (the id
-- sequence moves on by a few numbers). It checks that an incident is claimed
-- once, that a finished one holds its verdict, and what a row is refused, each
-- by the check that guards it.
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
  n integer; stmt text; bad text[];
  cols text := 'INSERT INTO public.responder_investigations '
            || '(incident, queue, kind, summary, deviation_ids, mode, status, machine, finished_at, verdict, error) VALUES ';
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
  UPDATE public.responder_investigations
     SET status = 'done', finished_at = now(), verdict = 'real', severity = 'over_bar',
         reproduced = 'yes', finding = '{"headline":"x"}', cost_usd = 1.5
   WHERE incident = key AND status = 'running';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the claimed investigation could not be finished';
  END IF;

  -- A queued one, as the backlog writes it, is claimed by its first try.
  INSERT INTO public.responder_investigations
         (incident, queue, kind, summary, deviation_ids, mode, status, tries, machine)
  VALUES (key || '/q', 'verify', 'error', 'x', '{1,2}', 'trial', 'queued', 0, 'dell');
  UPDATE public.responder_investigations SET status = 'running', tries = tries + 1
   WHERE incident = key || '/q' AND status = 'queued';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a queued incident could not be claimed';
  END IF;

  bad := ARRAY[
    -- finished but still running, and done with no finish time
    cols || $s$('b1','v','error','x','{1}','trial','running','dell',now(),NULL,NULL)$s$,
    cols || $s$('b2','v','error','x','{1}','trial','done','dell',NULL,'real',NULL)$s$,
    -- a queued one that was tried already
    cols || $s$('b0','v','error','x','{1}','trial','queued','dell',NULL,NULL,NULL)$s$,
    -- done with no verdict; a failed try and a last try with no reason
    cols || $s$('b3','v','error','x','{1}','trial','done','dell',now(),NULL,NULL)$s$,
    cols || $s$('b4','v','error','x','{1}','trial','failed','dell',now(),NULL,NULL)$s$,
    cols || $s$('b5','v','error','x','{1}','trial','gave_up','dell',now(),NULL,NULL)$s$,
    -- a mode, a status or a verdict outside its set
    cols || $s$('b6','v','error','x','{1}','shadow','done','dell',now(),'real',NULL)$s$,
    cols || $s$('b7','v','error','x','{1}','trial','parked','dell',now(),'real',NULL)$s$,
    cols || $s$('b8','v','error','x','{1}','trial','done','dell',now(),'maybe',NULL)$s$,
    -- no deviation, a blank incident
    cols || $s$('b9','v','error','x','{}','trial','done','dell',now(),'real',NULL)$s$,
    cols || $s$(' ','v','error','x','{1}','trial','done','dell',now(),'real',NULL)$s$
  ];
  FOREACH stmt IN ARRAY bad LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'accepted: %', stmt USING ERRCODE = 'P0099';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
END $$;
ROLLBACK;
