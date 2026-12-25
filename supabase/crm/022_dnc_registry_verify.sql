-- Verify crm/022: the two tables with RLS on and nothing for anon, the two
-- functions closed to anon and PUBLIC, the view carrying the lookup under the
-- caller's own rights, and a number in an area code that cannot exist answering
-- not_covered. Read only; raises on the first gap.
BEGIN READ ONLY;
DO $$
DECLARE
  t text; f oid; s text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dnc_registry_blocks', 'dnc_registry_imports'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN RAISE EXCEPTION '% is missing', t; END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t)) THEN
      RAISE EXCEPTION '% has row level security off', t;
    END IF;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE') THEN
      RAISE EXCEPTION 'anon can reach %', t;
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'public.dnc_registry_imports', 'UPDATE, DELETE') THEN
    RAISE EXCEPTION 'the import log is not append-only';
  END IF;
  FOREACH t IN ARRAY ARRAY['public.dnc_registry_check(text)', 'public.dnc_registry_import(text,date,text)'] LOOP
    f := to_regprocedure(t);
    IF f IS NULL THEN RAISE EXCEPTION '% is missing', t; END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'authenticated cannot execute %', t;
    END IF;
    IF has_function_privilege('anon', f, 'EXECUTE') THEN RAISE EXCEPTION 'anon can execute %', t; END IF;
  END LOOP;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'call_desk_queue'
         AND column_name IN ('registry_status', 'registry_obtained_on')) <> 2 THEN
    RAISE EXCEPTION 'call_desk_queue lacks the registry columns';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.call_desk_queue'::regclass
                  AND reloptions @> ARRAY['security_invoker=true']) THEN
    RAISE EXCEPTION 'call_desk_queue is not security_invoker';
  END IF;
  SELECT registry_status INTO s FROM public.dnc_registry_check('(000) 555-0100');
  IF s IS DISTINCT FROM 'not_covered' THEN RAISE EXCEPTION 'an uncovered number reads %', s; END IF;
  RAISE NOTICE 'crm/022 verified';
END $$;
ROLLBACK;
