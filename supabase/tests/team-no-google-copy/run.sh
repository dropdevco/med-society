#!/usr/bin/env bash
# provider_team without Google's copied rating (0104), in a throwaway local Postgres 17 (never production), with made-up listings.
# Runs the checks once on 0049's definition (they must fail there) and again after 0104 (applied twice).
#   bash supabase/tests/team-no-google-copy/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
name=ms-team-no-google-copy-test
docker rm -f $name >/dev/null 2>&1 || true
docker run -d --name $name -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f '$name' >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec $name pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec $name psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /sql/stubs.sql
psql -f /sql/seed.sql

before="$(psql -f /sql/checks.sql 2>&1)" || { echo "$before"; echo "FAILED: checks.sql stopped on an error before 0104"; exit 1; }
if ! echo "$before" | grep -qE ' \| f?$'; then echo "$before"; echo "FAILED: the checks pass without 0104, so they test nothing"; exit 1; fi
echo "before 0104: $(echo "$before" | grep -cE ' \| f?$') check(s) fail, as they should"

psql -f /migrations/0104_team_no_google_copy.sql && psql -f /migrations/0104_team_no_google_copy.sql && echo "0104 applied (twice, to prove it re-runs)"
out="$(psql -f /sql/checks.sql 2>&1)" || { echo "$out"; echo "FAILED: checks.sql stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f?$'; then echo "FAILED: a check returned false or null"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true"
