#!/usr/bin/env bash
# Runs crm/022 (the National Do Not Call Registry copy) against a throwaway
# local Postgres: up twice, the verify file, the local checks below, down twice,
# then up and verify again. The copy it loads is a list file read and packed by
# lib/callDesk/registryFile.ts, so the browser's bitmap and the database's lookup
# are checked against each other. Fails if any step raises, if a number reads
# anything but the worked answer, if a bad load is accepted, if a non-manager
# gets in, or if the down does not leave the schema as it was before the up.
# Nothing touches a real project: the cluster lives in a temp directory and is
# deleted on exit.
#
#   scripts/db-checks/verify_022.sh     (needs npm install, and initdb, pg_ctl,
#                                         psql, pg_dump on PATH, Postgres 15 or
#                                         later; brew install postgresql@16)
set -euo pipefail
cd "$(dirname "$0")/../.."

for bin in initdb pg_ctl psql pg_dump; do
  command -v "$bin" >/dev/null || { echo "needs $bin on PATH (brew install postgresql@16)"; exit 2; }
done
[ -x node_modules/.bin/tsx ] || { echo "needs npm install"; exit 2; }

TMP=$(mktemp -d /tmp/crm022.XXXXXX)   # short: a Unix socket path is capped at 103 bytes
PORT=${VERIFY_PG_PORT:-55422}
cleanup() { pg_ctl -D "$TMP/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

initdb -D "$TMP/data" -U postgres --auth=trust >/dev/null
pg_ctl -D "$TMP/data" -o "-p $PORT -k $TMP -c listen_addresses=''" -l "$TMP/log" -w start >/dev/null
CONN=(-h "$TMP" -p "$PORT" -U postgres -d postgres)
PSQL=(psql -X -q -v ON_ERROR_STOP=1 "${CONN[@]}")

step() {
  local name=$1; shift
  if out=$("$@" 2>&1); then
    echo "ok    $name$(echo "$out" | grep -o 'crm/022 [a-z ]*\(verified\|passed\).*' | head -1 | sed 's/^/  (/; s/$/)/')"
  else
    echo "FAIL  $name"; echo "$out" | grep -E 'ERROR|CONTEXT' | head -3; exit 1
  fi
}

# The stub of the live tables and the local checks live here, not in .sql files:
# they are fixtures for this throwaway cluster, never migrations.
cat >"$TMP/stub.sql" <<'SQL_STUB'
-- The parts of the hosted Supabase project that crm/003 and crm/022 read, for a
-- throwaway local Postgres. Never run this against a real project. Synthetic: no
-- live data. The queue view and normalize_phone are the real crm/003, applied
-- after this.
create role anon nologin;
create role authenticated nologin;

create schema auth;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true), '')::jsonb
$$;
grant usage on schema auth to anon, authenticated;
grant execute on all functions in schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;

create or replace function public.is_manager() returns boolean
language sql security definer set search_path = public stable as $$
  select coalesce(auth.jwt() ->> 'email', '') = 'manager@example.org'
$$;

create table public.outreach_prospects (
  id bigint primary key, name text, company text, title text, phone text, email text,
  city text, category text, status text not null, last_outreach_at timestamptz,
  ever_booked boolean, deal_count integer, lifetime_value numeric, last_event_date date,
  notes text, updated_at timestamptz);
create table public.outreach_events (
  id bigint generated always as identity primary key, prospect_id bigint not null,
  event text not null, detail jsonb, occurred_at timestamptz not null default now());
create table public.outreach_suppression (email text primary key);
create table public.deals (
  id bigint primary key, contact_email text, stage text, event_type text, event_date text,
  package_name text, guest_count integer, payment_status text, amount_paid numeric,
  archived integer not null default 0, legacy_sf_id text);
SQL_STUB

cat >"$TMP/local.sql" <<'SQL_LOCAL'
-- Local checks for crm/022. Invented 555-01xx numbers, all rolled back.
-- The file loaded lists 215-555-0100, 215-555-0101, 215-000-0000 and
-- 215-999-9999, and pads the area code to 20 numbers for the size check.
BEGIN;
CREATE FUNCTION pg_temp.expect(what text, got text, want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION '%: got %, want %', what, got, want; END IF;
END $$;
-- The words a load is refused with, or 'accepted'.
CREATE FUNCTION pg_temp.refusal(area text, obtained date, bits text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.dnc_registry_import(area, obtained, bits);
  RETURN 'accepted';
EXCEPTION WHEN invalid_parameter_value OR insufficient_privilege THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $$;
-- What the queue says about a prospect.
CREATE FUNCTION pg_temp.reads(prospect bigint) RETURNS text LANGUAGE sql AS $$
  SELECT registry_status FROM public.call_desk_queue WHERE prospect_id = prospect
$$;
CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql AS $$
  SELECT (now() AT TIME ZONE 'America/New_York')::date
$$;
-- A list of the first n line numbers of 215-555, as the import takes it.
CREATE FUNCTION pg_temp.list_of(n integer) RETURNS text LANGUAGE plpgsql AS $$
DECLARE b bytea := decode(repeat('00', 1250000), 'hex');
BEGIN
  FOR i IN 0 .. n - 1 LOOP b := set_bit(b, 5550000 + i, 1); END LOOP;
  RETURN encode(b, 'base64');
END $$;

INSERT INTO public.outreach_prospects (id, phone, status) VALUES
  (1, '(215) 555-0100', 'sequenced'),   -- listed
  (2, '+1 215 555 0101', 'sequenced'),  -- listed
  (3, '215-555-0102', 'sequenced'),     -- not listed
  (4, '267-555-0100', 'sequenced'),     -- an area code we hold no copy of
  (5, '555-0100', 'sequenced'),         -- not a ten-digit number
  (7, '215.555.0101', 'sequenced');     -- the same number as 2: counted once

SELECT set_config('request.jwt.claims', '{"email":"manager@example.org"}', true);
SET LOCAL ROLE authenticated;

SELECT pg_temp.expect('before any copy', pg_temp.reads(1), 'not_covered');
SELECT pg_temp.expect('the load''s counts', r::text, '(20,2)')
  FROM public.dnc_registry_import('215', pg_temp.today(), :'bits') r;
SELECT pg_temp.expect('prospect ' || id, pg_temp.reads(id), want)
  FROM (VALUES (1, 'listed'), (2, 'listed'), (3, 'not_listed'), (4, 'not_covered'), (5, 'not_covered')) v(id, want);
SELECT pg_temp.expect('the lowest number', registry_status, 'listed') FROM public.dnc_registry_check('2150000000');
SELECT pg_temp.expect('the highest number', registry_status, 'listed') FROM public.dnc_registry_check('2159999999');
SELECT pg_temp.expect('who loaded it', imported_by, 'manager@example.org') FROM public.dnc_registry_imports;

-- A contact added after the load is checked like any other.
INSERT INTO public.outreach_prospects (id, phone, status) VALUES (6, '2155550100', 'sequenced');
SELECT pg_temp.expect('a contact added later', pg_temp.reads(6), 'listed');
DO $$ BEGIN RAISE NOTICE 'crm/022 local checks: lookups passed'; END $$;

-- Refused loads, and the copy in force afterwards.
SELECT pg_temp.expect(what, pg_temp.refusal(area, obtained, bits), want) FROM (VALUES
  ('no such area code', '115', pg_temp.today(), pg_temp.list_of(20), '22023 Not an area code: 115'),
  ('a short bitmap', '215', pg_temp.today(), 'AAAA', '22023 The numbers for 215 arrived incomplete. Load the file again.'),
  ('a date in the future', '215', pg_temp.today() + 1, pg_temp.list_of(20), '22023 The file for 215 has no usable download date'),
  ('a list that lost over a tenth', '215', pg_temp.today(), pg_temp.list_of(17),
   '22023 The file for 215 has 17 numbers and the copy already loaded has 20. It looks cut off. Download it again.'),
  ('an empty list', '267', pg_temp.today(), pg_temp.list_of(0),
   '22023 The file for 267 has 0 numbers and the copy already loaded has 0. It looks cut off. Download it again.')
) v(what, area, obtained, bits, want);
SELECT pg_temp.expect('a file from yesterday',
  (pg_temp.refusal('215', pg_temp.today() - 1, pg_temp.list_of(20)) LIKE '22023 %older than the copy already loaded%')::text, 'true');
SELECT pg_temp.expect('a file 32 days old',
  (pg_temp.refusal('267', pg_temp.today() - 32, pg_temp.list_of(20)) LIKE '22023 %more than 31 days ago%')::text, 'true');
SELECT pg_temp.expect('a file 31 days old', pg_temp.refusal('267', pg_temp.today() - 31, pg_temp.list_of(20)), 'accepted');
SELECT pg_temp.expect('after the refusals', pg_temp.reads(1), 'listed');

-- A new copy replaces the old one: 0100 has left the registry. A tenth fewer
-- numbers is still accepted.
SELECT pg_temp.expect('a list that lost a tenth', pg_temp.refusal('215', pg_temp.today(), pg_temp.list_of(18)), 'accepted');
SELECT pg_temp.expect('a number the new copy drops', pg_temp.reads(1), 'not_listed');
SELECT pg_temp.expect('a number the new copy adds', registry_status, 'listed') FROM public.dnc_registry_check('2155550017');

-- Age. Only the owner of the log can backdate a copy.
RESET ROLE;
UPDATE public.dnc_registry_imports SET obtained_on = pg_temp.today() - 31 WHERE area_code = '215';
SELECT pg_temp.expect('day 31', pg_temp.reads(3), 'not_listed');
UPDATE public.dnc_registry_imports SET obtained_on = pg_temp.today() - 32 WHERE area_code = '215';
SELECT pg_temp.expect('day 32', pg_temp.reads(3), 'stale');
SELECT pg_temp.expect('a listing on day 32', registry_status, 'listed') FROM public.dnc_registry_check('2155550017');

-- Someone who is not a manager loads nothing and reads neither table.
SELECT set_config('request.jwt.claims', '{"email":"scooper@example.org"}', true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect('a load by a non-manager',
  pg_temp.refusal('215', pg_temp.today(), pg_temp.list_of(20)), '42501 Loading the registry is for managers');
SELECT pg_temp.expect('rows a non-manager sees',
  ((SELECT count(*) FROM public.dnc_registry_blocks) + (SELECT count(*) FROM public.dnc_registry_imports))::text, '0');
DO $$ BEGIN RAISE NOTICE 'crm/022 local checks passed'; END $$;
ROLLBACK;
SQL_LOCAL

cat >"$TMP/pack.ts" <<TS
import { readRegistryFile, toBase64 } from "$PWD/lib/callDesk/registryFile";
const lines = ["5550100", "5550101", "0000000", "9999999"];
for (let i = 0; i < 16; i += 1) lines.push("777" + String(i).padStart(4, "0"));
readRegistryFile(new Blob([lines.map((n) => "215," + n + "\n").join("")])).then((out) =>
  process.stdout.write(toBase64(out.get("215")!)),
);
TS
node_modules/.bin/tsx "$TMP/pack.ts" >"$TMP/bits"

"${PSQL[@]}" -f "$TMP/stub.sql" >/dev/null
if ! "${PSQL[@]}" -f supabase/crm/003_call_desk_compliance.sql >/dev/null 2>"$TMP/err"; then
  cat "$TMP/err"; echo "FAILED applying supabase/crm/003_call_desk_compliance.sql"; exit 1
fi
# pg_dump 16.10+ wraps a dump in \restrict lines with a random key; drop them.
# Comments are left out: the down does not restore the view's comment.
schema() { pg_dump -s --no-comments "${CONN[@]}" | grep -v -e '^\\restrict ' -e '^\\unrestrict '; }
schema >"$TMP/before.sql"

# The bitmap is too long for a command line, so psql reads it from its file.
{ echo "\\set bits \`cat $TMP/bits\`"; cat "$TMP/local.sql"; } >"$TMP/checks.sql"

step "022 up"            "${PSQL[@]}" -f supabase/crm/022_dnc_registry.sql
step "022 up again"      "${PSQL[@]}" -f supabase/crm/022_dnc_registry.sql
step "022 verify"        "${PSQL[@]}" -f supabase/crm/022_dnc_registry_verify.sql
step "022 local checks"  "${PSQL[@]}" -f "$TMP/checks.sql"
step "022 down"          "${PSQL[@]}" -f supabase/crm/022_dnc_registry_down.sql
step "022 down again"    "${PSQL[@]}" -f supabase/crm/022_dnc_registry_down.sql

schema >"$TMP/after.sql"
if ! diff -u "$TMP/before.sql" "$TMP/after.sql"; then
  echo "FAIL  the schema after the down is not the schema before the up"; exit 1
fi
echo "ok    schema after down == schema before up"

step "022 up after down" "${PSQL[@]}" -f supabase/crm/022_dnc_registry.sql
step "022 verify"        "${PSQL[@]}" -f supabase/crm/022_dnc_registry_verify.sql
