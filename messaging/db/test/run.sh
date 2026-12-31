#!/usr/bin/env bash
# Applies the messaging migrations to a throwaway Postgres 17 (never the dev database,
# never AWS), loads the invented seed and checks the access rules as the API role.
#   bash messaging/db/test/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
db="$(native "$(cd "$(dirname "$0")/.." && pwd)")"
docker rm -f ms-messaging-test >/dev/null 2>&1 || true
docker run -d --name ms-messaging-test -e POSTGRES_PASSWORD=localtest -e POSTGRES_DB=messaging \
    -v "$db:/messaging-db:ro" postgres:17 >/dev/null
trap 'docker rm -f ms-messaging-test >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec ms-messaging-test pg_isready -U postgres -d messaging -q && break; sleep 1; done
sleep 2
psql() { docker exec ms-messaging-test psql -U postgres -d messaging -v ON_ERROR_STOP=1 -q -X "$@"; }
for m in "$db"/migrations/*.sql; do psql -f "/messaging-db/migrations/$(basename "$m")"; done
# Twice: migrations must be safe to re-run.
for m in "$db"/migrations/*.sql; do psql -f "/messaging-db/migrations/$(basename "$m")"; done
psql -f /messaging-db/local-roles.sql
psql -f /messaging-db/seed.sql
out="$(psql -f /messaging-db/test/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: exercise stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f$'; then echo "FAILED: a check returned false"; exit 1; fi
# Once more with everything in use, as every later release does on the live database: a rule put
# back without something that has happened since would be refused, and no migration could land.
psql -f /messaging-db/test/activity.sql
for m in "$db"/migrations/*.sql; do
    psql -f "/messaging-db/migrations/$(basename "$m")" || { echo "FAILED: $(basename "$m") can't be applied again once the database is in use"; exit 1; }
done
numbers="$(psql -At -c "select count(number) || ' ' || count(distinct number) from messaging.appointments where id in ('af000000-0000-4000-8000-000000000002', 'af000000-0000-4000-8000-0000000000e9')")"
if [ "$numbers" != "2 1" ]; then echo "FAILED: appointments confirmed before there were numbers didn't get theirs ($numbers)"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true, $(echo "$out" | grep -c 'NOTICE:  ok') refused"
