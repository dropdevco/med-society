#!/usr/bin/env bash
# Runs 0061, 0062_trips, 0063_trip_requests, 0064_trip_share, 0065_trip_t4 and 0066_trip_proposals in a throwaway local Postgres 17 (never production) with made-up trips.
#   bash supabase/tests/trips/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
docker rm -f ms-trips-test >/dev/null 2>&1 || true
docker run -d --name ms-trips-test -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f ms-trips-test >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec ms-trips-test pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec ms-trips-test psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /sql/stubs.sql
psql -f /migrations/0061_travel_bookings.sql
psql -f /migrations/0062_trips.sql && psql -f /migrations/0062_trips.sql && echo "0062 applied (twice, to prove it re-runs)"
psql -f /migrations/0063_trip_requests.sql && psql -f /migrations/0063_trip_requests.sql && echo "0063 applied (twice)"
psql -f /migrations/0064_trip_share.sql && psql -f /migrations/0064_trip_share.sql && echo "0064 applied (twice)"
psql -f /migrations/0065_trip_t4.sql && psql -f /migrations/0065_trip_t4.sql && echo "0065 applied (twice)"
psql -f /migrations/0066_trip_proposals.sql && psql -f /migrations/0066_trip_proposals.sql && echo "0066 applied (twice)"
out="$(psql -f /sql/exercise.sql -f /sql/exercise_ai.sql 2>&1)" || { echo "$out"; echo "FAILED: a script stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f$'; then echo "FAILED: a check returned false"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true, $(echo "$out" | grep -c 'NOTICE:  ok') refused"
