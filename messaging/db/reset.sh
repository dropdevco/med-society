#!/usr/bin/env bash
# LOCAL ONLY. Starts the messaging database in Docker, applies every migration in
# order, creates the local API login and loads invented data. Safe to run again:
# it wipes the messaging tables and reloads the seed.
#   bash messaging/db/reset.sh
# Then connect the API with:
#   postgres://messaging_api:localdev@127.0.0.1:54340/messaging
set -euo pipefail
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")/../.."

docker compose -f messaging/docker-compose.yml up -d messaging-db >/dev/null
for _ in $(seq 1 40); do
    docker compose -f messaging/docker-compose.yml exec -T messaging-db pg_isready -U postgres -d messaging -q && break
    sleep 1
done
sleep 1

psql() { docker compose -f messaging/docker-compose.yml exec -T messaging-db psql -U postgres -d messaging -v ON_ERROR_STOP=1 -q -X "$@"; }

# Start from an empty schema, so a changed migration applies cleanly. Local only.
psql -c "drop schema if exists messaging cascade"
for m in messaging/db/migrations/*.sql; do
    psql -f "/messaging-db/migrations/$(basename "$m")"
    echo "applied $(basename "$m")"
done
psql -f /messaging-db/local-roles.sql
psql -f /messaging-db/seed.sql
echo "messaging-db ready on 127.0.0.1:54340 with invented data"
