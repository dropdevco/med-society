#!/usr/bin/env bash
# Runs migrations 0068 to 0071 (add a doctor, and the keys that let Claude do it) in a throwaway local Postgres 17,
# never production, with made-up people. Needs Docker.
#   bash supabase/tests/add-doctor-connector/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
docker rm -f ms-connector-test >/dev/null 2>&1 || true
docker run -d --name ms-connector-test -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f ms-connector-test >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec ms-connector-test pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec ms-connector-test psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /sql/stubs.sql
for m in 0068_admin_add_doctor 0069_doctor_lookup_speed 0070_thoracic_pulmonology 0071_admin_connector_keys; do psql -f "/migrations/$m.sql"; done
echo "migrations applied"
out="$(psql -f /sql/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: a check stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -q 'FAIL:'; then echo "FAILED: a check returned false"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -c 'NOTICE:  ok')"
