-- Verify crm/018: deals are traced in row_audit, and each trace row names its
-- writer as far as the database can tell.
--
-- Unlike most verify files this one WRITES, because a trigger can only be
-- checked by firing it: it inserts a deal, edits it as the catering helpers and
-- as a signed-in manager would, and deletes it. Everything runs in one
-- transaction that ends in ROLLBACK, so the deal and its trace rows never
-- survive (the deals id sequence does move on by one, leaving a gap). Every
-- setting it makes is transaction-local (set_config(..., true), SET LOCAL
-- ROLE) and ends with the ROLLBACK: nothing is left on a pooled connection.
-- Needs one profiles row with role manager or owner. Raises on the first gap;
-- a clean run ends with "crm/018 verified".
--
-- Checked:
--   1. The columns, the trigger (AFTER, FOR EACH ROW, insert/update/delete,
--      enabled), and the function (SECURITY DEFINER, executable by no API
--      role).
--   2. INSERT: the whole new row in after_image, no before_image, row_id set.
--   3. An UPDATE that changes nothing, or only updated_at, writes no row.
--   4. UPDATE: only the changed columns and id, before and after.
--   5. A tag set with set_config('bj.actor', ..., true) lands in actor_tag,
--      and app_name is the application_name in force (set here, transaction-
--      local, to verify-018).
--   6. A signed-in manager through PostgREST (role authenticated, JWT claims):
--      actor_uid is the person, actor_role and db_role are authenticated, and
--      an X-Bj-Actor header is ignored.
--   7. A service-role PostgREST request: actor_role and db_role are
--      service_role, no actor_uid, and the X-Bj-Actor header is the tag.
--   8. DELETE: the whole row as it was in before_image, no after_image.
BEGIN;

DO $$
DECLARE
  fn oid := to_regprocedure('public.audit_deal_change()');
  r  text;
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'row_audit'
         AND column_name IN ('app_name', 'actor_tag')) <> 2 THEN
    RAISE EXCEPTION 'row_audit lacks app_name or actor_tag';
  END IF;
  IF fn IS NULL THEN
    RAISE EXCEPTION 'public.audit_deal_change() is missing';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = fn) THEN
    RAISE EXCEPTION 'audit_deal_change() is not SECURITY DEFINER';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(r, fn, 'EXECUTE') THEN
      RAISE EXCEPTION '% can execute audit_deal_change(); it must be trigger-only', r;
    END IF;
  END LOOP;
  -- tgtype bits: 1 row, 2 before, 4 insert, 8 delete, 16 update.
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'public.deals'::regclass AND tgname = 'deals_audit'
       AND tgfoid = fn AND tgenabled = 'O'
       AND tgtype & 1 = 1 AND tgtype & 2 = 0
       AND tgtype & (4 | 8 | 16) = (4 | 8 | 16)
  ) THEN
    RAISE EXCEPTION 'deals_audit is missing, disabled, or not AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW';
  END IF;
END $$;

-- The deal the rest of the file writes and the manager it acts as travel in
-- two transaction-local settings, which every role below can read.
DO $$ BEGIN
  PERFORM set_config('verify_018.manager',
                     coalesce((SELECT id::text FROM public.profiles
                                WHERE role IN ('manager', 'owner') ORDER BY id LIMIT 1), ''),
                     true);
END $$;

DO $$
DECLARE
  d   bigint;
  rec public.row_audit%ROWTYPE;
  n   integer;
BEGIN
  IF current_setting('verify_018.manager') = '' THEN
    RAISE EXCEPTION 'no manager or owner in profiles: seed one before running this file';
  END IF;

  -- 2. INSERT -----------------------------------------------------------------
  INSERT INTO public.deals (created_at, updated_at, stage, contact_first_name, notes)
  VALUES ('2026-01-01T00:00:00', '2026-01-01T00:00:00', 'Open', 'Verify018', 'first')
  RETURNING id INTO d;
  PERFORM set_config('verify_018.deal', d::text, true);

  SELECT * INTO rec FROM public.row_audit WHERE table_name = 'deals' AND row_id = d AND op = 'INSERT';
  IF rec.id IS NULL THEN RAISE EXCEPTION 'INSERT on deals was not traced'; END IF;
  IF rec.before_image IS NOT NULL THEN RAISE EXCEPTION 'INSERT row has a before_image'; END IF;
  IF rec.after_image ->> 'contact_first_name' IS DISTINCT FROM 'Verify018'
     OR NOT rec.after_image ? 'payment_status' THEN
    RAISE EXCEPTION 'INSERT after_image is not the whole new row: %', rec.after_image;
  END IF;

  -- 3. no-op and updated_at-only writes leave nothing ---------------------------
  UPDATE public.deals SET notes = notes WHERE id = d;
  UPDATE public.deals SET updated_at = '2026-01-02T00:00:00' WHERE id = d;
  SELECT count(*) INTO n FROM public.row_audit WHERE table_name = 'deals' AND row_id = d AND op = 'UPDATE';
  IF n <> 0 THEN RAISE EXCEPTION 'a write that changed nothing but updated_at was traced (% rows)', n; END IF;

  -- 4 and 5. a catering-helper style write, tagged --------------------------------
  PERFORM set_config('bj.actor', 'verify-018', true);
  PERFORM set_config('application_name', 'verify-018', true);
  UPDATE public.deals
     SET stage = 'Quote Review', notes = 'second', updated_at = '2026-01-03T00:00:00', guest_count = NULL
   WHERE id = d;
  PERFORM set_config('bj.actor', '', true);

  SELECT * INTO rec FROM public.row_audit WHERE table_name = 'deals' AND row_id = d AND op = 'UPDATE';
  IF rec.id IS NULL THEN RAISE EXCEPTION 'UPDATE on deals was not traced'; END IF;
  IF rec.before_image <> jsonb_build_object('id', d, 'stage', 'Open', 'notes', 'first',
                                            'updated_at', '2026-01-02T00:00:00')
     OR rec.after_image <> jsonb_build_object('id', d, 'stage', 'Quote Review', 'notes', 'second',
                                              'updated_at', '2026-01-03T00:00:00') THEN
    RAISE EXCEPTION 'UPDATE images are not exactly the changed columns: % -> %',
      rec.before_image, rec.after_image;
  END IF;
  IF rec.actor_tag IS DISTINCT FROM 'verify-018' THEN
    RAISE EXCEPTION 'bj.actor was not recorded (actor_tag %)', rec.actor_tag;
  END IF;
  IF rec.app_name IS DISTINCT FROM 'verify-018' THEN
    RAISE EXCEPTION 'app_name % is not the application_name in force, verify-018', rec.app_name;
  END IF;
  IF rec.actor_uid IS NOT NULL OR rec.actor_role IS NOT NULL THEN
    RAISE EXCEPTION 'a write with no JWT named a person: % %', rec.actor_uid, rec.actor_role;
  END IF;
  IF rec.db_role IS DISTINCT FROM session_user::text THEN
    RAISE EXCEPTION 'db_role % is not the login role %', rec.db_role, session_user;
  END IF;
END $$;

-- 6. a signed-in manager through PostgREST ------------------------------------
DO $$ BEGIN
  PERFORM set_config('request.jwt.claims',
                     json_build_object('sub', current_setting('verify_018.manager'),
                                       'role', 'authenticated')::text, true);
  PERFORM set_config('request.headers', '{"x-bj-actor":"spoofed"}', true);
END $$;
SET LOCAL ROLE authenticated;
UPDATE public.deals SET stage = 'Sent Quote' WHERE id = current_setting('verify_018.deal')::bigint;
RESET ROLE;

DO $$
DECLARE
  d   bigint := current_setting('verify_018.deal')::bigint;
  who uuid := current_setting('verify_018.manager')::uuid;
  rec public.row_audit%ROWTYPE;
BEGIN
  SELECT * INTO rec FROM public.row_audit
   WHERE table_name = 'deals' AND row_id = d AND op = 'UPDATE'
     AND after_image ->> 'stage' = 'Sent Quote';
  IF rec.id IS NULL THEN
    RAISE EXCEPTION 'the manager''s UPDATE was not traced (RLS refused it, or the trigger did not fire)';
  END IF;
  IF rec.actor_uid IS DISTINCT FROM who OR rec.actor_role IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION 'the manager''s write is not attributed to them: % %', rec.actor_uid, rec.actor_role;
  END IF;
  IF rec.db_role IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION 'db_role % is not the PostgREST role authenticated', rec.db_role;
  END IF;
  IF rec.actor_tag IS NOT NULL THEN
    RAISE EXCEPTION 'a signed-in request''s X-Bj-Actor header became the tag %', rec.actor_tag;
  END IF;
END $$;

-- 7. a crm-app server route on the service-role key ---------------------------
DO $$ BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.headers', '{"x-bj-actor":"crm:verify@example.com"}', true);
END $$;
SET LOCAL ROLE service_role;
UPDATE public.deals SET stage = 'Booked Unpaid' WHERE id = current_setting('verify_018.deal')::bigint;
RESET ROLE;
DO $$ BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.headers', '', true);
END $$;

DO $$
DECLARE
  d   bigint := current_setting('verify_018.deal')::bigint;
  rec public.row_audit%ROWTYPE;
BEGIN
  SELECT * INTO rec FROM public.row_audit
   WHERE table_name = 'deals' AND row_id = d AND op = 'UPDATE'
     AND after_image ->> 'stage' = 'Booked Unpaid';
  IF rec.id IS NULL THEN RAISE EXCEPTION 'the service-role UPDATE was not traced'; END IF;
  IF rec.actor_uid IS NOT NULL OR rec.actor_role IS DISTINCT FROM 'service_role'
     OR rec.db_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service-role write recorded as uid % role % db_role %',
      rec.actor_uid, rec.actor_role, rec.db_role;
  END IF;
  IF rec.actor_tag IS DISTINCT FROM 'crm:verify@example.com' THEN
    RAISE EXCEPTION 'the service-role X-Bj-Actor header was not the tag (got %)', rec.actor_tag;
  END IF;

  -- 8. DELETE -----------------------------------------------------------------
  DELETE FROM public.deals WHERE id = d;
  SELECT * INTO rec FROM public.row_audit WHERE table_name = 'deals' AND row_id = d AND op = 'DELETE';
  IF rec.id IS NULL THEN RAISE EXCEPTION 'DELETE on deals was not traced'; END IF;
  IF rec.after_image IS NOT NULL THEN RAISE EXCEPTION 'DELETE row has an after_image'; END IF;
  IF rec.before_image ->> 'stage' IS DISTINCT FROM 'Booked Unpaid'
     OR rec.before_image ->> 'contact_first_name' IS DISTINCT FROM 'Verify018' THEN
    RAISE EXCEPTION 'DELETE before_image is not the whole last row: %', rec.before_image;
  END IF;

  RAISE NOTICE 'crm/018 verified: % trace rows written and rolled back',
    (SELECT count(*) FROM public.row_audit WHERE table_name = 'deals' AND row_id = d);
END $$;

ROLLBACK;
