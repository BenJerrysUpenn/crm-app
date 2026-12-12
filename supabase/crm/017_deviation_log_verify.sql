-- Verify crm/017: the deviation log exists with row security on and no policy,
-- its two one-row-per-fingerprint indexes are unique on fingerprint with their
-- WHERE, kind allows the eight kinds and lasting comes from deviation_kind_lasts, true for exactly the three lasting ones, its
-- view reads with the caller's rights, and anon and authenticated can reach
-- none of the table, view, sequence or functions. Read only; raises on the
-- first gap.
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
    'public.deviation_cleared(text)'] LOOP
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
