#!/usr/bin/env bash
# Runs 0090_patient_reviews in a throwaway local Postgres 17 (never production) with made-up people and listings.
#   bash supabase/tests/patient-reviews/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
name=ms-patient-reviews-test
docker rm -f $name >/dev/null 2>&1 || true
docker run -d --name $name -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f $name >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec $name pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec $name psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /sql/stubs.sql
psql -f /migrations/0009_patient_inquiries.sql
psql -f /migrations/0026_patient_inquiries_user.sql
# The columns the migration reads from later migrations: practitioner_id (0049), appointment_on (0065), visit_outcome (0080).
psql -c "alter table public.patient_inquiries add column if not exists practitioner_id uuid, add column if not exists appointment_on date, add column if not exists visit_outcome text, add column if not exists visit_outcome_on date"
psql -f /migrations/0090_patient_reviews.sql && psql -f /migrations/0090_patient_reviews.sql && echo "0090 applied (twice, to prove it re-runs)"
out="$(psql -f /sql/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: the script stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f?$'; then echo "FAILED: a check returned false or null"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true"
