#!/usr/bin/env bash
# The listing matcher (bh_match_providers) in a throwaway local Postgres 17 (never production), with made-up listings.
# First proves the leak on production's old version (0005d), then that 0100 closes it and the callers still work.
#   bash supabase/tests/listing-match/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
name=ms-listing-match-test
docker rm -f $name >/dev/null 2>&1 || true
docker run -d --name $name -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f '$name' >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec $name pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec $name psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
check() {   # $1 = label, $2 = output of a script whose checks each print t
    echo "$2"
    if echo "$2" | grep -qE ' \| f?$'; then echo "FAILED ($1): a check returned false or null"; exit 1; fi
}
psql -f /sql/stubs.sql
psql -f /migrations/0005d_borderhealth_match_materialize.sql
psql -f /sql/seed.sql
out="$(psql -f /sql/before.sql 2>&1)" || { echo "$out"; echo "FAILED: before.sql stopped on an error"; exit 1; }
check "before 0100" "$out"
before=$(echo "$out" | grep -cE ' \| t$')
psql -f /migrations/0100_match_without_contact.sql && psql -f /migrations/0100_match_without_contact.sql && echo "0100 applied (twice, to prove it re-runs)"
out="$(psql -f /sql/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: exercise.sql stopped on an error"; exit 1; }
check "after 0100" "$out"
echo "all checks passed: leak shown on 0005d ($before), $(echo "$out" | grep -cE ' \| t$') true after 0100"
