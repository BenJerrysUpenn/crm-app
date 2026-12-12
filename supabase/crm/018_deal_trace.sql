-- ============================================================================
-- Withers CRM — migration crm/018: the change trace on deals
--
-- Run once in the Supabase SQL editor, or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/018_deal_trace.sql
-- then check it with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/018_deal_trace_verify.sql
-- Undo: supabase/crm/018_deal_trace_down.sql (stops the trace; see its header
-- for what it keeps and what it drops).
-- Idempotent: safe to re-run. Needs time-app migration 25 (public.row_audit)
-- applied first; it is on the live database. Nothing in crm-app reads the new
-- rows yet; apply it whenever.
--
-- WHY
-- ---
-- withers-ventures-home #874, part of #134 (decision 24). Shifts, time entries
-- and payroll rulings have kept a who-changed-what, before-and-after trace in
-- public.row_audit since time-app migration 25. Deals had none: a change made
-- straight in the database left no trace, and deal_events only holds the
-- changes whose code chose to log them. #875 (hand edits become deviation
-- rows) reads this trace to find a person changing what an automation wrote,
-- so the trace has to say who wrote each change as well as the database can
-- tell.
--
-- WHAT THIS ADDS
-- --------------
-- 1. Two columns on public.row_audit, null on every row written before this
--    migration and on every row from the other audited tables:
--      app_name   the connection's application_name.
--      actor_tag  who the writer says it is, when it says (below).
-- 2. audit_deal_change(), the trigger function for deals, SECURITY DEFINER.
-- 3. deals_audit, AFTER INSERT OR UPDATE OR DELETE, FOR EACH ROW.
--
-- WHAT A DEAL ROW HOLDS
-- ---------------------
-- INSERT  after_image is the whole new row; before_image is null.
-- DELETE  before_image is the whole row as it was; after_image is null. The
--         delete cascades to deal_events, quote_versions and the rest; this
--         row is what is left of the deal.
-- UPDATE  before_image and after_image hold only the columns that changed,
--         plus id. A deal row is ~3.4 kB as jsonb (120 columns, up to 18 kB),
--         and nearly every write changes one to four of them, so whole images
--         would be ~7 kB a row for a few bytes of change. The INSERT image
--         followed by every change rebuilds the deal at any moment.
--         An UPDATE that changes nothing, or only updated_at, writes no row:
--         the catering helpers stamp updated_at on every call, and this row's
--         own `at` already says when the write happened.
--
-- WHO
-- ---
-- Every deal row carries all of these. Which of them name the writer depends
-- on how it reached the database (PR for #874, "Actor findings"):
--   actor_uid   the JWT's sub: the signed-in person, for crm-app and time-app
--               writes made with the person's own session (drawer, board,
--               calendar, COI button).
--   actor_role  the JWT's role claim: authenticated, service_role, or null
--               when the write did not come through PostgREST.
--   db_role     the role the statement ran as: the SET ROLE in force
--               (authenticated, service_role under PostgREST), else the login
--               role (postgres for the catering automations, psql and the SQL
--               editor). Migration 25's function records current_user, which
--               inside its own SECURITY DEFINER body is always the owner
--               (postgres): every live row for the other tables says postgres.
--               This one reads the caller's role instead.
--   app_name    application_name. PostgREST sends 'postgrest'. The Supabase
--               pooler (Supavisor) replaces whatever the client sent with
--               'Supavisor', so every pooled connection — the catering
--               automations and a person's psql alike — looks the same.
--   actor_tag   a name the writer gives itself, from either
--                 - the transaction setting bj.actor, set with
--                   select set_config('bj.actor', 'sweep', true)
--                   inside the writing transaction (transaction-local: it ends
--                   with the transaction and never leaks through the pooler;
--                   never a session SET), or
--                 - the request header X-Bj-Actor on a PostgREST request made
--                   with the service-role key (crm-app's server routes). The
--                   header is ignored on any other request: a signed-in person
--                   is named by actor_uid, and could otherwise send any name.
--               Nothing sets either yet. Until the catering helpers and the
--               crm-app server routes do, their writes are told apart from a
--               person's raw SQL only by db_role and actor_role, which is not
--               at all for the automations (they and psql are both postgres
--               over Supavisor). A tag is a claim, not proof: anyone with the
--               database password can set any tag.
--
-- APPEND-ONLY, AS FAR AS MIGRATION 25 MADE IT. No new policy: managers read
-- deal rows through migration 25's SELECT policy, the same managers who have
-- full access to deals. Nothing reaching PostgREST as anon or authenticated can
-- write row_audit. (service_role bypasses row security on Supabase, so the
-- service-role key can; that is true of migration 25's rows today and is not
-- changed here.)
--
-- COST
-- ----
-- Time: 0.12–0.33 ms of server time per deal row written, no-op writes
-- included (the diff is what costs), measured on throwaway Postgres 14 (Mac)
-- and 17 (the Dell) with the live deals columns and 10,000 deals larger than
-- the live average. The live deal writes take 0.2–16 ms of server time each
-- (pg_stat_statements) plus a network round trip of milliseconds, and write
-- one row at a time. A backfill of every deal in one statement goes from
-- ~0.1 s to 1.2–2.4 s.
--
-- Space: ~300–350 bytes per UPDATE row, ~1.7 kB per INSERT or DELETE row
-- (the whole row, compressed).
--
-- Volume: deals saw ~10,100 inserts, ~59,600 updates and 202 deletes from
-- 2026-05-22 to 2026-12-12 (pg_stat_user_tables), much of it the SQLite import
-- and one-off backfills (flavors/toppings/extras, Salesforce ids). Today:
-- ~6 new deals a week; deal_events, the catering helpers' own log of real
-- changes, ran 110–390 field changes a week over the last eight weeks; the
-- unlogged writers (last_outbound_at, notes, extra_thread_ids, the Salesforce
-- mirror's columns, crm-app's PostgREST writes) add a few hundred more. Expect
-- ~300–900 trace rows a week, 0.1–0.3 MB. The ceiling, if every update of the
-- last 29 weeks' average were a real change, is ~2,100 rows and ~0.7 MB a week,
-- against an 89 MB database. A backfill touching every deal writes one row per
-- deal it actually changes (~10,000 rows, ~3 MB), which is the trace doing its
-- job.
--
-- RETENTION. None, as for migration 25.
-- ============================================================================

BEGIN;

ALTER TABLE public.row_audit ADD COLUMN IF NOT EXISTS app_name text;
ALTER TABLE public.row_audit ADD COLUMN IF NOT EXISTS actor_tag text;

COMMENT ON COLUMN public.row_audit.app_name IS
  'application_name of the writing connection (crm/018). postgrest for PostgREST; Supavisor for anything through the Supabase pooler.';
COMMENT ON COLUMN public.row_audit.actor_tag IS
  'Name the writer gave itself (crm/018): the transaction setting bj.actor, or the X-Bj-Actor header on a service-role PostgREST request. A claim, not proof.';

-- SECURITY DEFINER so it can write row_audit, which the caller cannot, with a
-- fixed search_path so nothing a caller sets can shadow what it names.
--
-- It never raises. A failed audit insert would roll back the deal write that
-- fired it — a quote, a payment, a stage move — and a lost write is worse than
-- a missing trace row.
CREATE OR REPLACE FUNCTION public.audit_deal_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  claims   jsonb;
  headers  jsonb;
  uid      uuid;
  jwt_role text;
  run_as   text;
  tag      text;
  was      jsonb;
  now_is   jsonb;
BEGIN
  BEGIN
    claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
    uid := nullif(claims ->> 'sub', '')::uuid;
    jwt_role := nullif(claims ->> 'role', '');
  EXCEPTION WHEN others THEN
    uid := null;
    jwt_role := null;
  END;

  BEGIN
    -- current_user here is this function's owner; the caller's role is the
    -- SET ROLE in force (PostgREST sets one per request), else the login.
    run_as := coalesce(nullif(current_setting('role', true), 'none'), session_user);

    tag := nullif(btrim(current_setting('bj.actor', true)), '');
    IF tag IS NULL AND jwt_role = 'service_role' THEN
      headers := nullif(current_setting('request.headers', true), '')::jsonb;
      tag := nullif(btrim(headers ->> 'x-bj-actor'), '');
    END IF;
    tag := left(tag, 200);
  EXCEPTION WHEN others THEN
    run_as := coalesce(run_as, session_user);
    tag := null;
  END;

  BEGIN
    IF tg_op = 'UPDATE' THEN
      -- Only what changed, plus id. No row when nothing but updated_at moved.
      SELECT jsonb_object_agg(o.key, o.value), jsonb_object_agg(n.key, n.value)
        INTO was, now_is
        FROM jsonb_each(to_jsonb(old)) o
        JOIN jsonb_each(to_jsonb(new)) n USING (key)
       WHERE o.value IS DISTINCT FROM n.value;
      IF was IS NULL OR (was - 'updated_at') = '{}'::jsonb THEN
        RETURN new;
      END IF;
      was := jsonb_build_object('id', old.id) || was;
      now_is := jsonb_build_object('id', new.id) || now_is;
    ELSIF tg_op = 'INSERT' THEN
      now_is := to_jsonb(new);
    ELSE
      was := to_jsonb(old);
    END IF;

    INSERT INTO public.row_audit (
      table_name, row_id, op, actor_uid, actor_role, db_role,
      app_name, actor_tag, before_image, after_image
    )
    VALUES (
      tg_table_name,
      CASE WHEN tg_op = 'DELETE' THEN old.id ELSE new.id END,
      tg_op,
      uid,
      jwt_role,
      run_as,
      nullif(current_setting('application_name', true), ''),
      tag,
      was,
      now_is
    );
  EXCEPTION WHEN others THEN
    NULL; -- never break the deal write being traced
  END;

  RETURN CASE WHEN tg_op = 'DELETE' THEN old ELSE new END;
END;
$$;

-- Trigger-only: off /rest/v1/rpc. A trigger does not check EXECUTE.
REVOKE EXECUTE ON FUNCTION public.audit_deal_change() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS deals_audit ON public.deals;
CREATE TRIGGER deals_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.audit_deal_change();

COMMIT;
