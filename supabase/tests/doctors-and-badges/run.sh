#!/usr/bin/env bash
# Runs our migrations (0042 to 0046, 0050, 0051, 0055, 0058, 0067, 0088, 0089) in a throwaway local Postgres 17 (never production) with made-up data.
#   bash supabase/tests/doctors-and-badges/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
docker rm -f ms-badges-test >/dev/null 2>&1 || true
docker run -d --name ms-badges-test -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f ms-badges-test >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec ms-badges-test pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec ms-badges-test psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /sql/stubs.sql
psql -f /migrations/0042_doctor_identity.sql && psql -f /migrations/0043_sources_and_badges.sql && psql -f /migrations/0044_facility_badges.sql && psql -f /migrations/0046_facility_candidates_index.sql && psql -f /migrations/0050_organization_groups.sql && psql -f /migrations/0051_match_scores.sql && psql -f /migrations/0055_review_compare.sql && echo "migrations applied"
# 0045 comes after the exercise, which needs a logo-free start to test the permission rule.
# 0058 comes after them, before accreditors.sql: exercise.sql and logos.sql count the organizations and sources that exist before it.
# 0067 (Juárez Med Travel) comes after those, for the same reason; 0088 (GHA and JCI logos) and 0089 (their listings, run twice) come next; 0094 (one badge per duplicate page) last.
out="$(psql -f /sql/exercise.sql 2>&1 && psql -f /migrations/0045_organization_logos.sql 2>&1 && psql -f /sql/logos.sql 2>&1 && psql -f /sql/scorer.sql 2>&1 && psql -f /sql/review.sql 2>&1 && psql -f /migrations/0058_accreditors_and_watch.sql 2>&1 && psql -f /sql/accreditors.sql 2>&1 && psql -f /migrations/0067_juarez_med_travel.sql 2>&1 && psql -f /sql/juarez.sql 2>&1 && psql -f /sql/accreditor-badge.sql 2>&1 && psql -f /migrations/0088_accreditor_logos.sql 2>&1 && psql -f /sql/accreditor-logos.sql 2>&1 && psql -f /migrations/0089_accreditor_listings.sql 2>&1 && psql -f /migrations/0089_accreditor_listings.sql 2>&1 && psql -f /sql/accreditor-listings.sql 2>&1 && psql -f /migrations/0094_one_badge_per_duplicate_page.sql 2>&1 && psql -f /sql/duplicate-pages.sql 2>&1)" || { echo "$out"; echo "FAILED: a script stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f$'; then echo "FAILED: a check returned false"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true, $(echo "$out" | grep -c 'NOTICE:  ok') refused"
