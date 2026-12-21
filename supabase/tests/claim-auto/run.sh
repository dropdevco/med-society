#!/usr/bin/env bash
# Runs 0048_claim_emails, 0081_claim_auto_approval and 0092_undo_person_approval in a throwaway local Postgres 17
# (never production) with made-up claims. ADR 0024.
#   bash supabase/tests/claim-auto/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
docker rm -f ms-claim-auto-test >/dev/null 2>&1 || true
docker run -d --name ms-claim-auto-test -e POSTGRES_PASSWORD=localtest -v "$here/..:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f ms-claim-auto-test >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec ms-claim-auto-test pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec ms-claim-auto-test psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /sql/doctors-and-badges/stubs.sql
psql -f /migrations/0042_doctor_identity.sql
psql -f /sql/claim-auto/stubs.sql
psql -f /migrations/0048_claim_emails.sql
psql -f /migrations/0081_claim_auto_approval.sql
psql -f /migrations/0081_claim_auto_approval.sql
psql -f /migrations/0092_undo_person_approval.sql
psql -f /migrations/0092_undo_person_approval.sql
echo "0081 and 0092 applied (twice, to prove they re-run)"
out="$(psql -f /sql/claim-auto/exercise.sql -f /sql/claim-auto/undo-person.sql 2>&1)" || { echo "$out"; echo "FAILED: exercise stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f$'; then echo "FAILED: a check returned false"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true, $(echo "$out" | grep -c 'NOTICE:  ok') refused"
