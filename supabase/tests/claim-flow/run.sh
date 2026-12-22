#!/usr/bin/env bash
# The whole claim, start to finish, with the real functions: claim_submit and
# admin_claim_decide (0047), the e-mail outbox (0048), team_invite and
# invite_accept (0049), the automatic approval (0081) and the licence checks
# behind the Verified badge (0086), in a throwaway local Postgres 17 (never
# production) with made-up people. Runs twice: as production is, and with
# 0085_claims_and_contacts (held) applied last. 0093 (the second-owner guard
# on its own) is applied in both runs, before 0085, as production must. ../claim-auto covers 0081 alone.
#   bash supabase/tests/claim-flow/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
name=ms-claim-flow-test
trap 'docker rm -f $name >/dev/null 2>&1 || true' EXIT
psql() { docker exec $name psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
for last in "" 0085_claims_and_contacts; do
    echo "== $([ -n "$last" ] && echo "with $last" || echo "without 0085")"
    docker rm -f $name >/dev/null 2>&1 || true
    docker run -d --name $name -e POSTGRES_PASSWORD=localtest -v "$here/..:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
    # Over TCP: the image's setup phase answers on the socket only, then restarts.
    for _ in $(seq 1 60); do docker exec $name pg_isready -h 127.0.0.1 -U postgres -q && break; sleep 1; done
    for s in doctors-and-badges clinic-teams claim-flow; do psql -f "/sql/$s/stubs.sql"; done
    for m in 0020b_clinic_teams 0042_doctor_identity 0043_sources_and_badges 0047_claim_verification 0048_claim_emails 0049_clinic_listings \
             0078_clinic_link_owner_only 0086_licence_checks 0081_claim_auto_approval 0093_second_owner_guard 0095_doctor_takes_back_control $last; do
        psql -f "/migrations/$m.sql"
        echo "$m applied"
    done
    out="$(psql -f /sql/claim-flow/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: exercise stopped on an error"; exit 1; }
    echo "$out"
    if echo "$out" | grep -qE ' \| f?$'; then echo "FAILED: a check returned false or null"; exit 1; fi
    echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true, $(echo "$out" | grep -c 'NOTICE:  ok') refused"
done
