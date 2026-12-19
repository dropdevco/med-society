#!/usr/bin/env bash
# The whole claim, start to finish, with the real functions: claim_submit and
# admin_claim_decide (0047), the e-mail outbox (0048), team_invite and
# invite_accept (0049) and the automatic approval (0081), in a throwaway local
# Postgres 17 (never production) with made-up people. ../claim-auto covers 0081 alone.
#   bash supabase/tests/claim-flow/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
docker rm -f ms-claim-flow-test >/dev/null 2>&1 || true
docker run -d --name ms-claim-flow-test -e POSTGRES_PASSWORD=localtest -v "$here/..:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f ms-claim-flow-test >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec ms-claim-flow-test pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec ms-claim-flow-test psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
for s in doctors-and-badges clinic-teams claim-flow; do psql -f "/sql/$s/stubs.sql"; done
for m in 0020b_clinic_teams 0042_doctor_identity 0043_sources_and_badges 0047_claim_verification 0048_claim_emails 0049_clinic_listings 0081_claim_auto_approval; do
    psql -f "/migrations/$m.sql"
    echo "$m applied"
done
out="$(psql -f /sql/claim-flow/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: exercise stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f$'; then echo "FAILED: a check returned false"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true, $(echo "$out" | grep -c 'NOTICE:  ok') refused"
