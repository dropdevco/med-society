#!/usr/bin/env bash
# provider_page (0101), one call for a profile page, in a throwaway local Postgres 17 (never production), with made-up listings.
# The three functions it wraps are production's own definitions (stubs.sql).
#   bash supabase/tests/provider-page/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
name=ms-provider-page-test
docker rm -f $name >/dev/null 2>&1 || true
docker run -d --name $name -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f '$name' >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec $name pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec $name psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /sql/stubs.sql
psql -f /sql/seed.sql
psql -f /migrations/0101_provider_page.sql && psql -f /migrations/0101_provider_page.sql && echo "0101 applied (twice, to prove it re-runs)"
out="$(psql -f /sql/checks.sql 2>&1)" || { echo "$out"; echo "FAILED: checks.sql stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f?$'; then echo "FAILED: a check returned false or null"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true, $(echo "$out" | grep -c 'NOTICE:  ok') refused"
