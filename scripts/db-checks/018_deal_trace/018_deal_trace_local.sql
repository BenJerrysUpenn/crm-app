-- Local-only checks for crm/018, run by verify_018.sh after the up and the
-- verify file. These are the promises 018_deal_trace_verify.sql cannot check
-- on the live database without DDL on a shared table:
--   1. The trace never breaks a deal write: with every deal insert into
--      row_audit refused, the deal UPDATE still lands and no trace row is
--      written.
--   2. actor_tag is trimmed and capped at 200 characters.
--   3. JWT claims or request headers the trigger cannot read never break the
--      deal write, and the write is still traced as the role it ran as.
-- Then it COMMITS a short history, as a pooled automation would write it, so
-- verify_018.sh can check the down keeps those rows.

BEGIN;
CREATE FUNCTION public.local_018_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'row_audit refuses this insert';
END $$;
CREATE TRIGGER local_018_refuse BEFORE INSERT ON public.row_audit
  FOR EACH ROW WHEN (new.table_name = 'deals') EXECUTE FUNCTION public.local_018_refuse();

DO $$
DECLARE d bigint;
BEGIN
  INSERT INTO public.deals (stage, notes) VALUES ('Open', 'before') RETURNING id INTO d;
  UPDATE public.deals SET notes = 'after' WHERE id = d;
  IF (SELECT notes FROM public.deals WHERE id = d) IS DISTINCT FROM 'after' THEN
    RAISE EXCEPTION 'a failing trace insert stopped the deal write';
  END IF;
  IF EXISTS (SELECT 1 FROM public.row_audit WHERE table_name = 'deals' AND row_id = d) THEN
    RAISE EXCEPTION 'the refusing trigger did not refuse; this check proves nothing';
  END IF;
END $$;
ROLLBACK;

BEGIN;
DO $$
DECLARE d bigint; got text;
BEGIN
  INSERT INTO public.deals (stage) VALUES ('Open') RETURNING id INTO d;
  PERFORM set_config('bj.actor', '  sweep  ', true);
  UPDATE public.deals SET stage = 'Quote Review' WHERE id = d;
  PERFORM set_config('bj.actor', repeat('x', 250), true);
  UPDATE public.deals SET stage = 'Sent Quote' WHERE id = d;
  SELECT actor_tag INTO got FROM public.row_audit
   WHERE table_name = 'deals' AND row_id = d AND after_image ->> 'stage' = 'Quote Review';
  IF got IS DISTINCT FROM 'sweep' THEN
    RAISE EXCEPTION 'bj.actor was not trimmed: %', quote_literal(got);
  END IF;
  SELECT actor_tag INTO got FROM public.row_audit
   WHERE table_name = 'deals' AND row_id = d AND after_image ->> 'stage' = 'Sent Quote';
  IF got IS DISTINCT FROM repeat('x', 200) THEN
    RAISE EXCEPTION 'bj.actor was not capped at 200 characters (got %)', length(got);
  END IF;
END $$;
ROLLBACK;

-- 3. A JWT whose sub is not a uuid, then headers that are not JSON on a
--    service-role request: both writes land and both are traced.
BEGIN;
INSERT INTO public.deals (id, stage) VALUES (900019, 'Open');
SELECT set_config('request.jwt.claims', '{"sub":"not-a-uuid","role":"authenticated"}', true);
UPDATE public.deals SET stage = 'Quote Review' WHERE id = 900019;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.headers', '{not json', true);
SET LOCAL ROLE service_role;
UPDATE public.deals SET stage = 'Sent Quote' WHERE id = 900019;
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.headers', '', true);

DO $$
DECLARE rec public.row_audit%ROWTYPE;
BEGIN
  IF (SELECT stage FROM public.deals WHERE id = 900019) IS DISTINCT FROM 'Sent Quote' THEN
    RAISE EXCEPTION 'a deal write under unreadable claims or headers did not land';
  END IF;
  SELECT * INTO rec FROM public.row_audit
   WHERE table_name = 'deals' AND row_id = 900019 AND after_image ->> 'stage' = 'Quote Review';
  IF rec.id IS NULL THEN
    RAISE EXCEPTION 'a write whose JWT sub is not a uuid was not traced';
  END IF;
  IF rec.actor_uid IS NOT NULL OR rec.db_role IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'unreadable JWT write recorded as uid % db_role %', rec.actor_uid, rec.db_role;
  END IF;
  SELECT * INTO rec FROM public.row_audit
   WHERE table_name = 'deals' AND row_id = 900019 AND after_image ->> 'stage' = 'Sent Quote';
  IF rec.id IS NULL THEN
    RAISE EXCEPTION 'a service-role write with unparseable headers was not traced';
  END IF;
  IF rec.actor_tag IS NOT NULL OR rec.db_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'unparseable-headers write recorded as tag % db_role %', rec.actor_tag, rec.db_role;
  END IF;
END $$;
ROLLBACK;

-- Committed: one INSERT and one tagged UPDATE trace row; the updated_at-only
-- write leaves none.
BEGIN;
INSERT INTO public.deals (id, updated_at, stage) VALUES (900018, '2026-12-12T00:00:00', 'Open');
SELECT set_config('bj.actor', 'sweep', true);
UPDATE public.deals SET stage = 'Quote Review' WHERE id = 900018;
UPDATE public.deals SET updated_at = '2026-12-13T00:00:00' WHERE id = 900018;
COMMIT;

DO $$ BEGIN
  IF (SELECT count(*) FROM public.row_audit WHERE table_name = 'deals' AND row_id = 900018) <> 2 THEN
    RAISE EXCEPTION 'expected 2 committed trace rows for deal 900018';
  END IF;
  RAISE NOTICE 'crm/018 local checks passed';
END $$;
