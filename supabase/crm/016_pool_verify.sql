-- Verify crm/016: the machine pool's three tables exist with row security on
-- and no policy, the one-run-per-slot index is unique, the status list is the
-- six states, and anon and authenticated can reach none of them. Read only;
-- raises on the first gap.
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
    IF has_table_privilege('anon', 'public.' || t, 'SELECT')
       OR has_table_privilege('anon', 'public.' || t, 'INSERT')
       OR has_table_privilege('anon', 'public.' || t, 'UPDATE')
       OR has_table_privilege('anon', 'public.' || t, 'DELETE')
       OR has_table_privilege('authenticated', 'public.' || t, 'SELECT')
       OR has_table_privilege('authenticated', 'public.' || t, 'INSERT')
       OR has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
       OR has_table_privilege('authenticated', 'public.' || t, 'DELETE') THEN
      RAISE EXCEPTION 'anon or authenticated can reach %', t;
    END IF;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'pool_jobs'
       AND indexname = 'pool_jobs_one_per_slot' AND indexdef ILIKE 'CREATE UNIQUE INDEX%'
  ) THEN
    RAISE EXCEPTION 'the one-run-per-slot index is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.pool_jobs'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%wanted%queued%running%done%failed%lost%'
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
