#!/usr/bin/env bash
# Runs crm/018 (the deal change trace) against a throwaway local Postgres:
# up twice, the verify file, the local-only checks, down twice, then up and
# verify again. Fails if any step raises, if the down does not leave the schema
# exactly as it was before the up, or if the down loses the trace rows.
# Nothing touches a real project: the cluster lives in a temp directory and is
# deleted on exit.
#
#   scripts/db-checks/018_deal_trace/verify_018.sh     (needs initdb, pg_ctl, psql, pg_dump
#                                         on PATH; brew install postgresql@14)
set -euo pipefail
cd "$(dirname "$0")/../../.."

for bin in initdb pg_ctl psql pg_dump; do
  command -v "$bin" >/dev/null || { echo "needs $bin on PATH (brew install postgresql@14)"; exit 2; }
done

TMP=$(mktemp -d /tmp/crm018.XXXXXX)   # short: a Unix socket path is capped at 103 bytes
PORT=${VERIFY_PG_PORT:-55418}
cleanup() { pg_ctl -D "$TMP/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

initdb -D "$TMP/data" -U postgres --auth=trust >/dev/null
pg_ctl -D "$TMP/data" -o "-p $PORT -k $TMP -c listen_addresses=''" -l "$TMP/log" -w start >/dev/null
CONN=(-h "$TMP" -p "$PORT" -U postgres -d postgres)
PSQL=(psql -X -q -v ON_ERROR_STOP=1 "${CONN[@]}")

step() {
  local name=$1; shift
  if out=$("$@" 2>&1); then
    echo "ok    $name$(echo "$out" | grep -o 'crm/018 [a-z ]*\(verified\|passed\).*' | head -1 | sed 's/^/  (/; s/$/)/')"
  else
    echo "FAIL  $name"; echo "$out" | grep -E 'ERROR|CONTEXT' | head -3; exit 1
  fi
}

"${PSQL[@]}" -f scripts/db-checks/018_deal_trace/stub.sql >/dev/null
if ! "${PSQL[@]}" -f time-app/supabase/migration_25.sql >/dev/null 2>"$TMP/err"; then
  cat "$TMP/err"; echo "FAILED applying time-app/supabase/migration_25.sql"; exit 1
fi
# pg_dump 16.10+ wraps a dump in \restrict lines with a random key; drop them.
schema() { pg_dump -s "${CONN[@]}" | grep -v -e '^\\restrict ' -e '^\\unrestrict '; }
schema >"$TMP/before.sql"

step "018 up"            "${PSQL[@]}" -f supabase/crm/018_deal_trace.sql
step "018 up again"      "${PSQL[@]}" -f supabase/crm/018_deal_trace.sql
step "018 verify"        "${PSQL[@]}" -f supabase/crm/018_deal_trace_verify.sql
step "018 local checks"  "${PSQL[@]}" -f scripts/db-checks/018_deal_trace/018_deal_trace_local.sql
# The local checks commit a short trace history and check its size; the down
# must keep every row of it.
deal_rows() { "${PSQL[@]}" -A -t -c "select count(*) from public.row_audit where table_name = 'deals'"; }
committed=$(deal_rows)
if [ "$committed" = 0 ]; then
  echo "FAIL  no trace rows were committed, so the down's keep check proves nothing"; exit 1
fi
step "018 down"          "${PSQL[@]}" -f supabase/crm/018_deal_trace_down.sql
step "018 down again"    "${PSQL[@]}" -f supabase/crm/018_deal_trace_down.sql

schema >"$TMP/after.sql"
if ! diff -u "$TMP/before.sql" "$TMP/after.sql"; then
  echo "FAIL  the schema after the down is not the schema before the up"; exit 1
fi
echo "ok    schema after down == schema before up"
kept=$(deal_rows)
if [ "$kept" != "$committed" ]; then
  echo "FAIL  the down kept $kept of the $committed committed trace rows"; exit 1
fi
echo "ok    down kept the $committed committed trace rows"

step "018 up after down" "${PSQL[@]}" -f supabase/crm/018_deal_trace.sql
step "018 verify"        "${PSQL[@]}" -f supabase/crm/018_deal_trace_verify.sql
