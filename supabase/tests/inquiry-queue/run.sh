#!/usr/bin/env bash
# Runs 0072_inquiry_queue in a throwaway local Postgres 17 (never production) with made-up inquiries.
#   bash supabase/tests/inquiry-queue/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
docker rm -f ms-inquiry-queue-test >/dev/null 2>&1 || true
docker run -d --name ms-inquiry-queue-test -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f ms-inquiry-queue-test >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec ms-inquiry-queue-test pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec ms-inquiry-queue-test psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /sql/stubs.sql
psql -f /migrations/0009_patient_inquiries.sql
psql -f /migrations/0026_patient_inquiries_user.sql
# The appointment columns 0065 adds (0065 itself needs the trips tables), its
# admin_request_confirm as 0065 wrote it, and the one trip_items column it touches.
psql -c "alter table public.patient_inquiries add column if not exists appointment_on date, add column if not exists appointment_set_at timestamptz, add column if not exists appointment_time time, add column if not exists appointment_note text"
psql -c "create table public.trip_items (inquiry_id uuid, updated_at timestamptz)"
psql -c "$(sed -n '/^create or replace function public.admin_request_confirm/,/^grant execute on function public.admin_request_confirm/p' "$here/../../migrations/0065_trip_t4.sql")"
psql -f /migrations/0072_inquiry_queue.sql && psql -f /migrations/0072_inquiry_queue.sql && echo "0072 applied (twice, to prove it re-runs)"
out="$(psql -f /sql/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: the script stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f?$'; then echo "FAILED: a check returned false or null"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true, $(echo "$out" | grep -c 'NOTICE:  ok') refused"
