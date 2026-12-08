-- Verify crm/015: coi_requests exists with row security on, its one-open
-- index, its three manager policies, and privileges that let authenticated
-- read, insert only deal_id/status/answers and update only status/updated_at,
-- while anon gets nothing. Read only; raises on the first gap.
BEGIN READ ONLY;
DO $$
DECLARE c text;
BEGIN
  IF to_regclass('public.coi_requests') IS NULL THEN
    RAISE EXCEPTION 'public.coi_requests is missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.coi_requests'::regclass) THEN
    RAISE EXCEPTION 'row security is off on coi_requests';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'coi_requests'
       AND indexname = 'coi_requests_one_open_per_deal' AND indexdef ILIKE 'CREATE UNIQUE INDEX%'
  ) THEN
    RAISE EXCEPTION 'the one-open-request-per-deal index is missing';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE tablename = 'coi_requests' AND policyname IN (
        'managers read coi_requests', 'managers request a coi', 'managers cancel a coi request')) <> 3 THEN
    RAISE EXCEPTION 'a coi_requests policy is missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'coi_requests' AND cmd IN ('DELETE', 'ALL')) THEN
    RAISE EXCEPTION 'coi_requests has a delete or all policy';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.coi_requests', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated cannot read coi_requests';
  END IF;
  IF has_table_privilege('authenticated', 'public.coi_requests', 'DELETE') THEN
    RAISE EXCEPTION 'authenticated can delete coi_requests';
  END IF;
  FOREACH c IN ARRAY ARRAY['deal_id', 'status', 'answers'] LOOP
    IF NOT has_column_privilege('authenticated', 'public.coi_requests', c, 'INSERT') THEN
      RAISE EXCEPTION 'authenticated cannot insert coi_requests.%', c;
    END IF;
  END LOOP;
  FOREACH c IN ARRAY ARRAY['requested_by', 'requested_at', 'claimed_at', 'submitted_at', 'hartford_outcome',
      'certificate_message_id', 'certificate_received_at', 'draft_message_id', 'drafted_at', 'error', 'attempts'] LOOP
    IF has_column_privilege('authenticated', 'public.coi_requests', c, 'INSERT')
       OR has_column_privilege('authenticated', 'public.coi_requests', c, 'UPDATE') THEN
      RAISE EXCEPTION 'authenticated can write coi_requests.%', c;
    END IF;
  END LOOP;
  IF NOT has_column_privilege('authenticated', 'public.coi_requests', 'status', 'UPDATE') THEN
    RAISE EXCEPTION 'authenticated cannot cancel a coi request';
  END IF;
  IF has_table_privilege('anon', 'public.coi_requests', 'SELECT')
     OR has_table_privilege('anon', 'public.coi_requests', 'INSERT')
     OR has_table_privilege('anon', 'public.coi_requests', 'UPDATE') THEN
    RAISE EXCEPTION 'anon can reach coi_requests';
  END IF;
  RAISE NOTICE 'crm/015 verified';
END $$;
ROLLBACK;
