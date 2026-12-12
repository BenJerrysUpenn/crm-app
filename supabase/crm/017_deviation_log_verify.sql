-- Verify crm/017: the deviation log exists with row security on and no policy,
-- its two one-row-per-fingerprint indexes are unique, its view reads with the
-- caller's rights, and anon and authenticated can reach none of the table,
-- view, sequence or functions. Read only; raises on the first gap.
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
    'public.deviation_seen(text,text,text,text,text,text,text,jsonb,text,text)',
    'public.deviation_cleared(text)',
    'public.deviation_happened(text,text,text,text,text,text,text,jsonb,text,text,timestamptz)'] LOOP
    IF to_regprocedure(r) IS NULL THEN
      RAISE EXCEPTION '% is missing', r;
    END IF;
    IF has_function_privilege('anon', r, 'EXECUTE')
       OR has_function_privilege('authenticated', r, 'EXECUTE') THEN
      RAISE EXCEPTION 'anon or authenticated can run %', r;
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['deviations_one_open', 'deviations_one_moment'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                    WHERE c.relname = r AND c.relnamespace = 'public'::regnamespace
                      AND i.indisunique) THEN
      RAISE EXCEPTION 'unique index % is missing', r;
    END IF;
  END LOOP;
END $$;
ROLLBACK;
