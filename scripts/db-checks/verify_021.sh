#!/usr/bin/env bash
# Runs crm/021 (the queue tiles' counts, withers-ventures-home #881) against a
# throwaway local Postgres: up twice, the verify file, the local checks below,
# down twice, then up and verify again. Fails if any step raises, if the counts
# a manager gets are not the worked figures, if a non-manager is not refused,
# or if the down does not leave the schema exactly as it was before the up.
# Nothing touches a real project: the cluster lives in a temp directory and is
# deleted on exit.
#
#   scripts/db-checks/verify_021.sh     (needs initdb, pg_ctl, psql, pg_dump
#                                         on PATH; brew install postgresql@14)
set -euo pipefail
cd "$(dirname "$0")/../.."

for bin in initdb pg_ctl psql pg_dump; do
  command -v "$bin" >/dev/null || { echo "needs $bin on PATH (brew install postgresql@14)"; exit 2; }
done

TMP=$(mktemp -d /tmp/crm021.XXXXXX)   # short: a Unix socket path is capped at 103 bytes
PORT=${VERIFY_PG_PORT:-55421}
cleanup() { pg_ctl -D "$TMP/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

initdb -D "$TMP/data" -U postgres --auth=trust >/dev/null
pg_ctl -D "$TMP/data" -o "-p $PORT -k $TMP -c listen_addresses=''" -l "$TMP/log" -w start >/dev/null
CONN=(-h "$TMP" -p "$PORT" -U postgres -d postgres)
PSQL=(psql -X -q -v ON_ERROR_STOP=1 "${CONN[@]}")

step() {
  local name=$1; shift
  if out=$("$@" 2>&1); then
    echo "ok    $name$(echo "$out" | grep -o 'crm/021 [a-z ]*\(verified\|passed\).*' | head -1 | sed 's/^/  (/; s/$/)/')"
  else
    echo "FAIL  $name"; echo "$out" | grep -E 'ERROR|CONTEXT' | head -3; exit 1
  fi
}

# The stub of the live tables and the local checks live here, not in .sql files:
# they are fixtures for this throwaway cluster, never migrations.
cat >"$TMP/stub.sql" <<'SQL_STUB'
-- ============================================================================
-- The parts of the hosted Supabase project that crm/021 reads, for a throwaway
-- local Postgres. Used by verify_021.sh only. Never run this against a real
-- project. Synthetic: no live data.
--
--   * the API roles anon and authenticated, auth.uid() from the JWT claims,
--     and Supabase's default grants on the public schema;
--   * profiles and is_manager() (manager or owner);
--   * each table the query counts, with only the columns it reads.
-- The deviation log itself is the real crm/017, applied after this.
-- ============================================================================

create role anon nologin;
create role authenticated nologin;

create schema auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(current_setting('request.jwt.claim.sub', true),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant execute on all functions in schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;

create table public.profiles (id uuid primary key, role text not null default 'employee');
create or replace function public.is_manager() returns boolean
language sql security definer set search_path = public stable as $$
  select exists (select 1 from public.profiles
                  where id = auth.uid() and role in ('manager', 'owner'));
$$;
insert into public.profiles (id, role) values
  ('00000000-0000-0000-0000-00000000000a', 'manager'),
  ('00000000-0000-0000-0000-00000000000b', 'employee');

create table public.quote_jobs (id bigint primary key, created_at text);
create table public.pending_calendar_actions (id bigint primary key, enqueued_at timestamp);
create table public.deal_events (id bigint generated always as identity primary key,
  deal_id bigint not null, field text not null, new_value text, at text not null);
create table public.invoices (id bigint primary key, sent_at text);
create table public.availability_digests (digest_day date primary key);
create table public.shift_digests (employee_id uuid, digest_day date);
create table public.coi_requests (id bigint primary key, requested_at timestamptz);
create table public.payroll_sheets (id bigint primary key, requested_at timestamptz);
create table public.cash_count_reminders (id bigint primary key, store_date date, posted_at timestamptz);
create table public.pool_jobs (id bigint primary key, job text, due_at timestamptz);
SQL_STUB

cat >"$TMP/local.sql" <<'SQL_LOCAL'
-- Local checks for crm/021, run by verify_021.sh after the up and the verify
-- file. Invented rows, all rolled back:
--   1. A manager gets the worked counts: deals completed are deals moved to
--      Event Complete (a stage move, counted once a deal a day, on its New York
--      day); deals changed count a deal once a day; misses leave out noise;
--      a deviation over the bar still open shows on over_bar.
--   2. Someone who is not a manager is refused with 42501.

BEGIN;
INSERT INTO public.deal_events (deal_id, field, new_value, at) VALUES
  -- Deal 101 is moved to Event Complete twice on Dec 9 New York (03:30Z and
  -- a naive UTC 04:30 are both the evening of Dec 9): one deal completed.
  (101, 'stage', 'Event Complete', '2026-12-10T03:30:00Z'),
  (101, 'stage', 'Event Complete', '2026-12-10T04:30:00'),
  (102, 'stage', 'Event Complete', '2026-12-10T15:00:00Z'),
  -- Not a move to Event Complete: a move to Booked Paid, and another field
  -- that happens to hold the same words.
  (103, 'stage', 'Booked Paid', '2026-12-10T16:00:00Z'),
  (104, 'notes', 'Event Complete', '2026-12-10T17:00:00Z'),
  -- Before the first day asked for, and a stamp that is not a timestamp.
  (105, 'stage', 'Event Complete', '2026-11-20T15:00:00Z'),
  (106, 'stage', 'Event Complete', 'yesterday');

INSERT INTO public.deviations (fingerprint, queue, kind, source, source_kind, summary,
                               first_seen_at, last_seen_at, cleared_at, severity,
                               outcome, triaged_at) VALUES
  ('t:1', 'deals_unpaid_after_event', 'error', 'test', 'check', 'invented',
   '2026-12-10T15:00:00Z', '2026-12-10T15:00:00Z', '2026-12-10T15:00:00Z', NULL, NULL, NULL),
  ('t:2', 'deals_unpaid_after_event', 'error', 'test', 'check', 'invented',
   '2026-12-10T16:00:00Z', '2026-12-10T16:00:00Z', '2026-12-10T16:00:00Z', NULL,
   'noise', '2026-12-10T17:00:00Z'),
  ('t:3', 'deals_booked_no_date', 'stuck', 'test', 'check', 'invented',
   '2026-11-01T15:00:00Z', '2026-11-01T15:00:00Z', NULL, 'over_bar', NULL, NULL);

SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE got text;
BEGIN
  SELECT string_agg(concat_ws('|', part, name, day, n), E'\n' ORDER BY part, name, day)
    INTO got FROM public.metric_queue_days('2026-12-01');
  IF got IS DISTINCT FROM concat_ws(E'\n',
       'items|deals_booked|2026-12-10|1',
       'items|deals_changed|2026-12-09|1',
       'items|deals_changed|2026-12-10|3',
       'items|deals_completed|2026-12-09|1',
       'items|deals_completed|2026-12-10|1',
       'misses|deals_unpaid_after_event|2026-12-10|1',
       'over_bar|deals_booked_no_date|1') THEN
    RAISE EXCEPTION E'a manager got the wrong counts:\n%', got;
  END IF;
  RAISE NOTICE 'crm/021 local checks: manager counts passed';
END $$;
ROLLBACK;

BEGIN;
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM * FROM public.metric_queue_days('2026-12-01');
  RAISE EXCEPTION 'someone who is not a manager got the counts';
EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM <> 'metric_queue_days is for managers' THEN
    RAISE EXCEPTION 'refused with the wrong words: %', SQLERRM;
  END IF;
END $$;
DO $$ BEGIN RAISE NOTICE 'crm/021 local checks passed'; END $$;
ROLLBACK;
SQL_LOCAL

"${PSQL[@]}" -f "$TMP/stub.sql" >/dev/null
if ! "${PSQL[@]}" -f supabase/crm/017_deviation_log.sql >/dev/null 2>"$TMP/err"; then
  cat "$TMP/err"; echo "FAILED applying supabase/crm/017_deviation_log.sql"; exit 1
fi
# pg_dump 16.10+ wraps a dump in \restrict lines with a random key; drop them.
schema() { pg_dump -s "${CONN[@]}" | grep -v -e '^\\restrict ' -e '^\\unrestrict '; }
schema >"$TMP/before.sql"

step "021 up"            "${PSQL[@]}" -f supabase/crm/021_queue_metrics.sql
step "021 up again"      "${PSQL[@]}" -f supabase/crm/021_queue_metrics.sql
step "021 verify"        "${PSQL[@]}" -f supabase/crm/021_queue_metrics_verify.sql
step "021 local checks"  "${PSQL[@]}" -f "$TMP/local.sql"
step "021 down"          "${PSQL[@]}" -f supabase/crm/021_queue_metrics_down.sql
step "021 down again"    "${PSQL[@]}" -f supabase/crm/021_queue_metrics_down.sql

schema >"$TMP/after.sql"
if ! diff -u "$TMP/before.sql" "$TMP/after.sql"; then
  echo "FAIL  the schema after the down is not the schema before the up"; exit 1
fi
echo "ok    schema after down == schema before up"

step "021 up after down" "${PSQL[@]}" -f supabase/crm/021_queue_metrics.sql
step "021 verify"        "${PSQL[@]}" -f supabase/crm/021_queue_metrics_verify.sql
