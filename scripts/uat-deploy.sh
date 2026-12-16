#!/usr/bin/env bash
# Deploy a branch (any git checkout or worktree) to the site's UAT project on Vercel,
# then optionally run an acceptance check against the UAT address.
#
#   uat-deploy.sh [--allow-dirty] [DIR] [-- CHECK COMMAND...]
#   uat-deploy.sh . -- node check/uat.mjs
#
# Needs .env.uat.local in DIR or in the repo's main checkout (gitignored), holding:
#   UAT_URL, UAT_PROJECT_ID, UAT_ORG_ID, UAT_SCOPE, and UAT_DEMO_CODE if the site has a PIN gate.
# The check gets BASE_URL and DEMO_CODE. Production is never touched: the deploy goes to
# the separate <name>-uat project, whose "production" is the UAT address. Never prints secrets.
set -euo pipefail
ALLOW_DIRTY=0
if [ "${1:-}" = "--allow-dirty" ]; then ALLOW_DIRTY=1; shift; fi
DIR=.
if [ $# -gt 0 ] && [ "$1" != "--" ]; then DIR=$1; shift; fi
if [ "${1:-}" = "--" ]; then shift; fi
DIR=$(cd "$DIR" && pwd)
MAIN=$(cd "$DIR" && dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
ENVF="$DIR/.env.uat.local"; [ -f "$ENVF" ] || ENVF="$MAIN/.env.uat.local"
[ -f "$ENVF" ] || { echo "no .env.uat.local in $DIR or $MAIN: set up UAT first (see SKILL.md)"; exit 1; }
set -a; . "$ENVF"; set +a
: "${UAT_PROJECT_ID:?missing in $ENVF}" "${UAT_ORG_ID:?missing in $ENVF}" "${UAT_URL:?missing in $ENVF}" "${UAT_SCOPE:?missing in $ENVF}"
SCOPE=$UAT_SCOPE
# Safety: UAT must never hold production-only secrets.
if grep -Eq '^(SUPABASE_SERVICE_ROLE_KEY|RESEND_API_KEY|GHL_PIT_[A-Z_]*|CRON_SECRET)=' "$ENVF"; then
  echo "$ENVF holds a production-only secret (service role, Resend, GHL or CRON_SECRET); refusing"; exit 1
fi

# Safety: refuse if the UAT project id is the one the checkout links to as production.
[ -f "$MAIN/.vercel/project.json" ] || { echo "no .vercel/project.json: run 'vercel link' to the production project first, so this script can refuse to deploy to it"; exit 1; }
LINKED=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['projectId'])" "$MAIN/.vercel/project.json")
if [ "$LINKED" = "$UAT_PROJECT_ID" ]; then echo "UAT_PROJECT_ID is the production project; refusing"; exit 1; fi

BRANCH=$(git -C "$DIR" rev-parse --abbrev-ref HEAD); SHA=$(git -C "$DIR" rev-parse --short HEAD)
if [ -n "$(git -C "$DIR" status --porcelain)" ]; then
  if [ "$ALLOW_DIRTY" = 1 ]; then echo "note: $BRANCH has uncommitted changes; they will be deployed too"
  else echo "$BRANCH has uncommitted or untracked files (Vercel would upload them): commit, ignore or remove them, or pass --allow-dirty"; exit 1; fi
fi
echo "deploying $BRANCH@$SHA from $DIR to UAT ($UAT_URL)"
LOG=$(mktemp -t uat-deploy)
if ! URL=$(VERCEL_ORG_ID="$UAT_ORG_ID" VERCEL_PROJECT_ID="$UAT_PROJECT_ID" \
    vercel deploy --cwd "$DIR" --prod --yes --scope "$SCOPE" -m branch="$BRANCH" -m sha="$SHA" 2>"$LOG" \
    | grep -o 'https://[^" ]*\.vercel\.app' | tail -1); then
  echo "deploy failed:"; tail -20 "$LOG"; exit 1
fi
echo "deployment: $URL"

code=000
for i in $(seq 1 20); do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 5 "$UAT_URL/" || true)
  case "$code" in 200|302|307) break;; esac; sleep 3
done
echo "UAT responds: $code   (PIN in $ENVF)"
case "$(curl -sI --max-time 5 "$UAT_URL/" | grep -i '^location:' || true)" in
  *vercel.com/sso*) echo "UAT is behind Vercel's login: the domain must be a production domain of the UAT project"; exit 1;;
esac

if [ $# -gt 0 ]; then
  echo "running check: $*"
  (cd "$DIR" && BASE_URL="$UAT_URL" DEMO_CODE="${UAT_DEMO_CODE:-}" "$@")
fi
