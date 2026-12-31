#!/usr/bin/env bash
# Reading busy times from clinics' Google Calendars (ADR 0026), on or off. Saves the Google
# project's web client and what goes with it in Parameter Store; nothing else is asked or changed.
#   bash messaging/infra/google-calendar.sh on
#   bash messaging/infra/google-calendar.sh off
source "$(dirname "$0")/common.sh"
on_signals
case "${1:-}" in on|off) ;; *) say "Say which: google-calendar.sh on, or google-calendar.sh off."; exit 1 ;; esac
# The client's id and secret go together: the API refuses to start with one of them.
half() { trap 'say "Stopped before the end: the API may not start as things are. Run google-calendar.sh again before restarting it."' EXIT; }

if [ "$1" = off ]; then
    half
    drop MESSAGING_GOOGLE_CLIENT_ID
    drop MESSAGING_GOOGLE_CLIENT_SECRET
    trap - EXIT
    # The key and what clinics connected stay, sealed, so turning it on again needs nothing from them.
    say "Off. Clinics that had connected stay connected for when it is on again; to end that for good, each disconnects in its settings first."
    say "Restart the API to use it: bash messaging/infra/release.sh --restart"
    exit 0
fi

# Every answer first, then the writes.
site=$(setting MESSAGING_SITE_URL)
[[ "$site" =~ ^https://[A-Za-z0-9.-]+/?$ ]] || { say "The site's address isn't set (or couldn't be read). Run settings.sh first. Nothing was changed."; exit 1; }
back="${site%/}/appointments/google"
say "In the Google project's web client, this must be one of the authorized redirect addresses, exactly:"
say "  $back"
read -r -p "Client ID (ends in .apps.googleusercontent.com): " id
[[ "$id" =~ ^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$ ]] || { say "That isn't a client ID. Nothing was changed."; exit 1; }
read -r -s -p "Client secret: " secret; say ""
[[ "$secret" =~ ^[A-Za-z0-9_-]{16,}$ ]] || { say "That isn't a client secret. Nothing was changed."; exit 1; }
# Google is asked before anything is saved: a wrong secret or an address it doesn't list would
# otherwise show only when the first doctor tries to connect. The made-up code is never good, so
# "invalid_grant" means the client itself is. The secret goes in on stdin, never as an argument.
answer=$(printf 'client_id=%s&client_secret=%s&redirect_uri=%s&grant_type=authorization_code&code=check' "$id" "$secret" "$back" \
    | curl -sS --max-time 15 --data @- https://oauth2.googleapis.com/token 2>/dev/null) || answer=""
case "$answer" in
    *invalid_client*) say "Google doesn't accept this client ID and secret together. Copy both again from the web client. Nothing was changed."; exit 1 ;;
    *invalid_grant*) ;;
    *) say "Couldn't check the client with Google. Try again in a moment. Nothing was changed."; exit 1 ;;
esac
leads=$(curl -sS --max-time 15 -o /dev/null -w '%{redirect_url}' "https://accounts.google.com/o/oauth2/v2/auth?client_id=$id&redirect_uri=$back&response_type=code&scope=https://www.googleapis.com/auth/calendar.events.freebusy" 2>/dev/null) || leads=""
case "$leads" in
    *accounts.google.com/signin/oauth/error*) say "Google doesn't list that redirect address for this client yet. Add it exactly as above (www or not matters), wait a few minutes and run this again. Nothing was changed."; exit 1 ;;
    https://accounts.google.com/*) ;;
    *) say "Couldn't check the redirect address with Google. Try again in a moment. Nothing was changed."; exit 1 ;;
esac
say "  Google accepts the client and the address"
# The key seals every connection: a new one would make every clinic connect again, so it is made once.
kept=$(aws_ ssm get-parameters --names /medsociety/messaging/MESSAGING_GOOGLE_KEY --query 'length(Parameters)' --output text) \
    || { say "Couldn't check whether there is a key already. Nothing was changed."; exit 1; }

# A server made before this feature passes on only the settings it knew, and an update of the
# stack doesn't run its setup again. So it is told the new names here; a server made since has them.
# In base64: it goes through JSON and two shells unchanged.
teach=$(base64 <<'SERVER' | tr -d '\n'
set -euo pipefail
f=/opt/messaging/run.sh
for n in MESSAGING_GOOGLE_CLIENT_ID MESSAGING_GOOGLE_CLIENT_SECRET MESSAGING_GOOGLE_KEY MESSAGING_GOOGLE_RETURN_URL; do
    grep -q "\"$n\"" "$f" || sed -i "s/\"MESSAGING_PAUSED\"/&,\"$n\"/" "$f"
    grep -q "\"$n\"" "$f"
done
bash -n "$f"
echo server-knows-google
SERVER
)
answer=$(on_server "echo $teach | base64 -d | bash") || answer=""
grep -q server-knows-google <<<"$answer" || { say "Couldn't reach the server (is it running? bash messaging/infra/start.sh). No setting was changed."; exit 1; }

if [ "$kept" = 0 ]; then openssl rand -base64 32 | tr -d '\n' | put MESSAGING_GOOGLE_KEY SecureString; fi
printf '%s' "$back" | put MESSAGING_GOOGLE_RETURN_URL String
half
printf '%s' "$secret" | put MESSAGING_GOOGLE_CLIENT_SECRET SecureString; unset secret
printf '%s' "$id" | put MESSAGING_GOOGLE_CLIENT_ID String
trap - EXIT
say "On. Restart the API to use it: bash messaging/infra/release.sh --restart"
