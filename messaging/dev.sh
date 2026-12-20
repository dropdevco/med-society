#!/usr/bin/env bash
# DEVELOPMENT. Runs the site with messaging on against this computer's messaging database
# (Docker), never AWS, with real Supabase sign-ins (the accounts the site already uses):
#   1. checks Docker is running and the site's .env.local has Supabase's address and public key
#   2. stops whatever is still running on the ports (5190 API, 5178 site; also the demo's API)
#   3. starts the messaging database, and builds it the first time (or again with --fresh)
#   4. starts the messaging API in development mode and the website, and waits until both answer
# Messages you write stay in the local database. Alerts go only to the test recipients in
# messaging/api/.env.local (MESSAGING_ALERTS_TEST_EMAIL / _PHONE), never to a real clinic.
# To try the clinic side, lend your test account a role in messaging/api/dev-roles.json
# (copy dev-roles.example.json). Ctrl+C stops both.
#   bash messaging/dev.sh            keep the local messages from last time
#   bash messaging/dev.sh --fresh    start the local messaging database over
#   npm run messaging:dev            the same as the first line
set -euo pipefail
cd "$(dirname "$0")/.."

API_PORT=5190
WEB_PORT=5178
fresh=false
for arg in "$@"; do
    case "$arg" in
        --fresh) fresh=true ;;
        -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "Unknown option: $arg (try --fresh or --help)"; exit 1 ;;
    esac
done

if ! docker info >/dev/null 2>&1; then
    echo "Docker isn't running. Start Docker Desktop, wait for it to finish starting, and run this again."
    exit 1
fi
for key in VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY; do
    if ! grep -q "^$key=." .env.local 2>/dev/null; then
        echo "The site's .env.local has no $key. It needs the same Supabase address and public key the site uses (see .env.example)."
        exit 1
    fi
done

free_ports() {
    for port in "$API_PORT" "$WEB_PORT"; do
        pids="$(lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null || true)"
        if [ -n "$pids" ]; then
            [ "${1:-}" = quiet ] || echo "Stopping what was still running on port $port"
            kill $pids 2>/dev/null || true
            for _ in $(seq 1 20); do lsof -ti "tcp:$port" -sTCP:LISTEN >/dev/null 2>&1 || break; sleep 0.25; done
        fi
    done
}
free_ports

compose=(docker compose -f messaging/docker-compose.yml)
"${compose[@]}" up -d messaging-db >/dev/null
for _ in $(seq 1 40); do "${compose[@]}" exec -T messaging-db pg_isready -U postgres -d messaging -q && break; sleep 1; done
built="$("${compose[@]}" exec -T messaging-db psql -U postgres -d messaging -tAc "select to_regclass('messaging.conversations') is not null" 2>/dev/null || echo f)"
if $fresh || [ "$built" != "t" ]; then
    echo "Building the local messaging database"
    if ! out="$(bash messaging/db/reset.sh 2>&1)"; then
        echo "$out"
        echo "Building the local messaging database failed (above)."
        exit 1
    fi
else
    echo "Keeping the local messages from last time (--fresh starts over)"
fi

[ -d messaging/api/node_modules ] || { echo "Installing the API's packages"; (cd messaging/api && npm ci --silent); }
[ -d node_modules ] || { echo "Installing the site's packages"; npm ci --silent; }

cleanup() {
    trap - EXIT INT TERM
    echo
    echo "Stopping messaging development"
    kill $(jobs -p) 2>/dev/null || true
    wait 2>/dev/null || true
    free_ports quiet
}
trap cleanup EXIT INT TERM

# The local database by name, so no other setting can point development at AWS.
(cd messaging/api && MESSAGING_DEV=1 MESSAGING_PORT="$API_PORT" \
    MESSAGING_DATABASE_URL=postgres://messaging_api:localdev@127.0.0.1:54340/messaging \
    exec npx tsx watch src/server.ts) &
# The site talks to the local API through the dev proxy: an API address set anywhere else is
# cleared, so it can't reach AWS. --host localhost keeps it on this computer.
VITE_MESSAGING=on VITE_MESSAGING_DEV=on VITE_MESSAGING_DEMO= VITE_MESSAGING_API_URL= \
    npx vite --host localhost --port "$WEB_PORT" --strictPort --clearScreen false &

ready=false
for _ in $(seq 1 60); do
    if curl -sf "http://127.0.0.1:$API_PORT/v1/health" >/dev/null 2>&1 && curl -sf "http://localhost:$WEB_PORT/" >/dev/null 2>&1; then
        ready=true
        break
    fi
    sleep 0.5
done

if $ready; then
    echo
    echo "Messaging development is running (local database, real sign-ins):"
    echo "  Site            http://localhost:$WEB_PORT"
    echo "  Messages        http://localhost:$WEB_PORT/messages"
    echo "Sign in with a test account, open a listing and write. Ctrl+C stops both."
else
    echo "Still starting after 30 seconds; check the messages above for errors."
fi

wait
