#!/usr/bin/env bash
# LOCAL DEMO ONLY. Restarts the whole messaging demo in one go, with invented people:
#   1. checks Docker is running
#   2. stops whatever is still running on the demo ports (5190 API, 5177 site)
#   3. resets the messaging database to the invented data (or keeps it with --keep)
#   4. starts the messaging API and the website together, and waits until both answer
# Ctrl+C stops both.
#   bash messaging/demo.sh            fresh invented data
#   bash messaging/demo.sh --keep     keep what you did in the last demo
#   npm run messaging:demo            the same as the first line
set -euo pipefail
cd "$(dirname "$0")/.."

API_PORT=5190
WEB_PORT=5177
keep=false
for arg in "$@"; do
    case "$arg" in
        --keep) keep=true ;;
        -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "Unknown option: $arg (try --keep or --help)"; exit 1 ;;
    esac
done

if ! docker info >/dev/null 2>&1; then
    echo "Docker isn't running. Start Docker Desktop, wait for it to finish starting, and run this again."
    exit 1
fi

# Free the demo ports: an old API or site from a closed terminal, or what npx left behind.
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

if $keep; then
    echo "Keeping the current demo data"
    docker compose -f messaging/docker-compose.yml up -d messaging-db >/dev/null
else
    echo "Resetting the demo data"
    # Quiet unless it fails; then everything it said is shown.
    if ! out="$(bash messaging/db/reset.sh 2>&1)"; then
        echo "$out"
        echo "Resetting the demo data failed (above)."
        exit 1
    fi
    echo "$out" | tail -1
    # The second version of appointments, while it is being built: VITE_NEW_APPOINTMENTS=on npm run messaging:demo
    if [ "${VITE_NEW_APPOINTMENTS:-}" = on ]; then
        docker compose -f messaging/docker-compose.yml exec -T messaging-db psql -U postgres -d messaging -v ON_ERROR_STOP=1 -q -X < messaging/db/demo-setup.sql >/dev/null
    fi
fi

[ -d messaging/api/node_modules ] || { echo "Installing the API's packages"; (cd messaging/api && npm ci --silent); }
[ -d node_modules ] || { echo "Installing the site's packages"; npm ci --silent; }

# Stop both servers together when this script ends (Ctrl+C, a crash, or closing the terminal).
cleanup() {
    trap - EXIT INT TERM
    echo
    echo "Stopping the messaging demo"
    kill $(jobs -p) 2>/dev/null || true
    wait 2>/dev/null || true
    free_ports quiet
}
trap cleanup EXIT INT TERM

(cd messaging/api && MESSAGING_DEMO=1 MESSAGING_PORT="$API_PORT" exec npx tsx watch src/server.ts) &
# --host localhost: the demo stays on this computer, whatever the site's own config says.
VITE_MESSAGING=on VITE_MESSAGING_DEMO=on npx vite --host localhost --port "$WEB_PORT" --strictPort --clearScreen false &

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
    echo "Messaging demo is running:"
    echo "  Messages        http://localhost:$WEB_PORT/messages"
    echo "  Patients        http://localhost:$WEB_PORT/messages/patients"
    echo "  Clinic page     http://localhost:$WEB_PORT/providers/c1000000-0000-4000-8000-000000000001"
    echo "Pick who to be in the Demo pill (bottom left; beside the logo on a phone). Ctrl+C stops both."
else
    echo "Still starting after 30 seconds; check the messages above for errors."
fi

wait
