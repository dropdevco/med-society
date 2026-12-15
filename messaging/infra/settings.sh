#!/usr/bin/env bash
# Stores the API's settings in Parameter Store (/medsociety/messaging/...). The server reads
# them at each start. The GHL token is encrypted (SecureString); the rest are plain values.
#   bash messaging/infra/settings.sh
source "$(dirname "$0")/common.sh"
put() ( # name type value-from-stdin; a subshell, so its trap removes the file however it ends
    f=$(mktemp); chmod 600 "$f"; trap 'rm -f "$f"' EXIT
    python3 -I -c 'import json,sys; print(json.dumps({"Name":"/medsociety/messaging/"+sys.argv[1],"Type":sys.argv[2],"Value":sys.stdin.read(),"Overwrite":True}))' "$1" "$2" > "$f"
    aws_ ssm put-parameter --cli-input-json "file://$f" >/dev/null
    say "  saved $1"
)
read -r -p "Supabase project URL (https://....supabase.co): " v; printf '%s' "$v" | put SUPABASE_URL String
read -r -p "Supabase public (anon) key: " v; printf '%s' "$v" | put SUPABASE_ANON_KEY String
read -r -p "Site URL for alert links [https://medsociety.one]: " v; printf '%s' "${v:-https://medsociety.one}" | put MESSAGING_SITE_URL String
read -r -p "Send alerts through GHL? (on/off) [off]: " v; printf '%s' "${v:-off}" | put MESSAGING_ALERTS_SEND String
if [ "${v:-off}" = "on" ]; then
    read -r -s -p "GHL private integration token: " t; say ""; printf '%s' "$t" | put GHL_PIT_MEDSOCIETY SecureString; unset t
    read -r -p "Test e-mail that receives every alert while trying it out (blank: none): " v
    [ -n "$v" ] && printf '%s' "$v" | put MESSAGING_ALERTS_TEST_EMAIL String
fi
say "Restart the API to use them: bash messaging/infra/release.sh --restart"
