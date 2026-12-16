#!/usr/bin/env bash
# Runs 0076_retag_lung_and_gi_specialists in a throwaway local Postgres 17 (never production) with made-up listings.
#   bash supabase/tests/specialty-retag/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
docker rm -f ms-specialty-retag-test >/dev/null 2>&1 || true
docker run -d --name ms-specialty-retag-test -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f ms-specialty-retag-test >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec ms-specialty-retag-test pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec ms-specialty-retag-test psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /sql/stubs.sql
# The preview queries, copied verbatim from the comment at the end of 0076, run before it is applied.
migration="$(dirname "$0")/../../migrations/0076_retag_lung_and_gi_specialists.sql"
preview() { sed -n "/^-- preview $1 begin\$/,/^-- preview $1 end\$/{s/^--   //p;}" "$migration"; }
ids() { psql -At -F '|' -c "$1" | cut -d'|' -f1 | sort; }
for v in A B; do [ -n "$(preview "$v")" ] || { echo "FAILED: preview $v not found in 0076"; exit 1; }; done
preview_a="$(ids "$(preview A)")" || { echo "FAILED: preview A stopped on an error"; exit 1; }
preview_b="$(ids "$(preview B)")" || { echo "FAILED: preview B stopped on an error"; exit 1; }
psql -f /migrations/0076_retag_lung_and_gi_specialists.sql && psql -f /migrations/0076_retag_lung_and_gi_specialists.sql && echo "0076 applied (twice, to prove it re-runs)"
# Every logged row whose main specialty (specialty[1]) changed, whatever else it had.
logged_a="$(ids "select provider_id from public.specialty_retag_0076 where old_specialty[1] is distinct from new_specialty[1]")"
logged_b="$(ids "select provider_id from public.specialty_retag_0076 where old_specialty[1] is distinct from new_specialty[1] and rule <> 'search'")"
out="$(psql -f /sql/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: the script stopped on an error"; exit 1; }
same() { if [ -n "$1" ] && [ "$1" = "$2" ]; then echo t; else echo f; fi; }
out="$out
preview A lists exactly the rows whose main specialty 0076 changed ($(echo "$preview_a" | grep -c . || true) rows) | $(same "$preview_a" "$logged_a")
preview B lists them without rule 3 ($(echo "$preview_b" | grep -c . || true) rows) | $(same "$preview_b" "$logged_b")"
[ "$preview_a" = "$logged_a" ] || { echo "preview A:"; echo "$preview_a"; echo "log:"; echo "$logged_a"; }
[ "$preview_b" = "$logged_b" ] || { echo "preview B:"; echo "$preview_b"; echo "log (no rule 3):"; echo "$logged_b"; }
echo "$out"
if echo "$out" | grep -qE ' \| f?$'; then echo "FAILED: a check returned false or null"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true"
