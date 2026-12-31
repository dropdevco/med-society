#!/usr/bin/env bash
# Runs 0080_visit_outcome (on top of 0009, 0026, the 0065 columns and 0072) in a throwaway local Postgres 17 (never production) with made-up questions.
#   bash supabase/tests/visit-outcome/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
docker rm -f ms-visit-outcome-test >/dev/null 2>&1 || true
# The Supabase stubs are the inquiry queue's (same roles, auth.uid(), is_app_admin()).
docker run -d --name ms-visit-outcome-test -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../inquiry-queue:/stubs:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f ms-visit-outcome-test >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec ms-visit-outcome-test pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec ms-visit-outcome-test psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /stubs/stubs.sql
psql -f /migrations/0009_patient_inquiries.sql
psql -f /migrations/0026_patient_inquiries_user.sql
psql -c "alter table public.patient_inquiries add column if not exists appointment_on date, add column if not exists appointment_set_at timestamptz, add column if not exists appointment_time time, add column if not exists appointment_note text"
psql -c "create table public.trip_items (inquiry_id uuid, updated_at timestamptz)"
psql -c "$(sed -n '/^create or replace function public.admin_request_confirm/,/^grant execute on function public.admin_request_confirm/p' "$here/../../migrations/0065_trip_t4.sql")"
psql -f /migrations/0072_inquiry_queue.sql
psql -f /migrations/0080_visit_outcome.sql && psql -f /migrations/0080_visit_outcome.sql && echo "0080 applied (twice, to prove it re-runs)"
# 0103: the column the feedback e-mail job stamps (api/visit-feedback-ask.ts). It must not disturb 0080's checks below.
psql -f /migrations/0103_visit_feedback_asked.sql && psql -f /migrations/0103_visit_feedback_asked.sql && echo "0103 applied (twice, to prove it re-runs)"
[ "$(psql -tA -c "select data_type from information_schema.columns where table_schema = 'public' and table_name = 'patient_inquiries' and column_name = 'feedback_asked_at'")" = "timestamp with time zone" ] \
    || { echo "FAILED: 0103 did not add patient_inquiries.feedback_asked_at as timestamptz"; exit 1; }
out="$(psql -f /sql/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: the script stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f?$'; then echo "FAILED: a check returned false or null"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true, $(echo "$out" | grep -c 'NOTICE:  ok') refused"
