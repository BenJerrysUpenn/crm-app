-- Verify crm/021: metric_queue_days(date) exists, runs as its owner with a
-- fixed search_path, returns (part, name, day, n), refuses a caller who is not a
-- manager, and only authenticated may execute it (anon and PUBLIC may not).
-- Read only; raises on the first gap.
BEGIN READ ONLY;
DO $$
DECLARE f oid := to_regprocedure('public.metric_queue_days(date)');
BEGIN
  IF f IS NULL THEN
    RAISE EXCEPTION 'public.metric_queue_days(date) is missing';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = f) THEN
    RAISE EXCEPTION 'metric_queue_days is not SECURITY DEFINER';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = f
                  AND proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION 'metric_queue_days has no fixed search_path';
  END IF;
  IF pg_get_function_result(f) <> 'TABLE(part text, name text, day date, n integer)' THEN
    RAISE EXCEPTION 'metric_queue_days returns %', pg_get_function_result(f);
  END IF;
  IF position('is_manager()' IN (SELECT prosrc FROM pg_proc WHERE oid = f)) = 0 THEN
    RAISE EXCEPTION 'metric_queue_days does not check is_manager()';
  END IF;
  IF NOT has_function_privilege('authenticated', f, 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated cannot execute metric_queue_days';
  END IF;
  IF has_function_privilege('anon', f, 'EXECUTE') THEN
    RAISE EXCEPTION 'anon can execute metric_queue_days';
  END IF;
  IF EXISTS (SELECT 1 FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = f)) a
              WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
    RAISE EXCEPTION 'PUBLIC can execute metric_queue_days';
  END IF;
  RAISE NOTICE 'crm/021 verified';
END $$;
ROLLBACK;
