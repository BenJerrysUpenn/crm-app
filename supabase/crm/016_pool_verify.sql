-- Verify crm/016: the machine pool's three tables exist with row security on
-- and no policy, the one-run-per-slot index is unique, the status list is the
-- six states, and anon and authenticated can reach none of them nor the id
-- sequence. Read only; raises on the first gap.
BEGIN READ ONLY;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pool_machines', 'pool_jobs', 'pool_job_days'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE EXCEPTION 'public.% is missing', t;
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION 'row security is off on %', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t) THEN
      RAISE EXCEPTION '% has a policy; it should have none', t;
    END IF;
    -- A comma list is true when the role holds any one of them.
    IF has_table_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_table_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'anon or authenticated can reach %', t;
    END IF;
  END LOOP;
  IF has_sequence_privilege('anon', 'public.pool_jobs_id_seq', 'USAGE,SELECT,UPDATE')
     OR has_sequence_privilege('authenticated', 'public.pool_jobs_id_seq', 'USAGE,SELECT,UPDATE') THEN
    RAISE EXCEPTION 'anon or authenticated can use pool_jobs_id_seq';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'pool_jobs'
       AND indexname = 'pool_jobs_one_per_slot' AND indexdef ILIKE 'CREATE UNIQUE INDEX%'
  ) THEN
    RAISE EXCEPTION 'the one-run-per-slot index is missing';
  END IF;
  -- The status check's quoted literals, sorted, must be the six states and no
  -- more: a seventh state, or one missing, fails.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.pool_jobs'::regclass AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%status = ANY%'
       AND (SELECT array_agg(m[1] ORDER BY m[1])
              FROM regexp_matches(pg_get_constraintdef(c.oid), '''([^'']*)''', 'g') AS m)
           = ARRAY['done', 'failed', 'lost', 'queued', 'running', 'wanted']
  ) THEN
    RAISE EXCEPTION 'pool_jobs.status does not allow exactly the six states';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'pool_jobs'
         AND column_name IN ('job', 'machine', 'started_at', 'finished_at', 'exit_code', 'peak_mem_mb')) <> 6 THEN
    RAISE EXCEPTION 'pool_jobs lacks a history column (job, machine, start, end, result, peak memory)';
  END IF;
  RAISE NOTICE 'crm/016 verified';
END $$;
ROLLBACK;
