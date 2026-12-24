#!/usr/bin/env bash
# Stores the API's settings in Parameter Store (/medsociety/messaging/...). The server reads
# them at each start. The GHL token is encrypted (SecureString); the rest are plain values.
#   bash messaging/infra/settings.sh
source "$(dirname "$0")/common.sh"
# Signals end the script through exit, so its EXIT traps run (bash skips them on an unhandled
# Ctrl-\): the token's file is removed and the alert-state message is shown.
on_signals() { trap 'exit 130' INT; trap 'exit 131' QUIT; trap 'exit 143' TERM; trap 'exit 129' HUP; }
on_signals
put() ( # name type value-from-stdin; a subshell, so its trap removes the file however it ends
    on_signals
    f=$(mktemp); chmod 600 "$f"; trap 'rm -f "$f"' EXIT
    python3 -I -c 'import json,sys; print(json.dumps({"Name":"/medsociety/messaging/"+sys.argv[1],"Type":sys.argv[2],"Value":sys.stdin.read(),"Overwrite":True}))' "$1" "$2" > "$f"
    aws_ ssm put-parameter --cli-input-json "file://$f" >/dev/null
    say "  saved $1"
)
drop() ( # name: removes a setting. Not being there is fine; any other refusal stops the script.
    if err=$(aws_ ssm delete-parameter --name "/medsociety/messaging/$1" 2>&1 >/dev/null); then
        say "  removed $1"
    elif ! grep -q ParameterNotFound <<<"$err"; then
        say "Could not remove $1, so it is still set: $err"
        exit 1
    fi
)
is_email() { LC_ALL=C grep -qE "^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\$" <<<"$1"; }
read -r -p "Supabase project URL (https://....supabase.co): " v; printf '%s' "$v" | put SUPABASE_URL String
read -r -p "Supabase public (anon) key: " v; printf '%s' "$v" | put SUPABASE_ANON_KEY String
read -r -p "Site URL for alert links [https://medsociety.one]: " v; printf '%s' "${v:-https://medsociety.one}" | put MESSAGING_SITE_URL String

# Alerts: every answer first, then the writes, so stopping part-way through the questions
# changes nothing. A test recipient left behind sends every real alert to the tester (and drops
# every phone alert with no test phone), so each one is set here or removed here.
read -r -p "Send alerts through GHL? (on/off) [off]: " send; send=${send:-off}
case "$send" in on|off) ;; *) say "Answer on or off. Alert settings were not changed."; exit 1 ;; esac
if [ "$send" = on ]; then
    read -r -s -p "GHL private integration token: " t; say ""
    [ -n "$t" ] || { say "Alerts need the token. Alert settings were not changed."; exit 1; }
    # Who hears what is meant for a clinic (patients are always told themselves).
    read -r -p "Alerts meant for clinics go to the MedSociety team or to each clinic? (team/clinic) [team]: " to; to=${to:-team}
    case "$to" in team|clinic) ;; *) say "Answer team or clinic. Alert settings were not changed."; exit 1 ;; esac
    team_email=""
    if [ "$to" = team ]; then
        read -r -p "The team's e-mail: " team_email
        is_email "$team_email" || { say "That isn't an e-mail address. Alert settings were not changed."; exit 1; }
    fi
    read -r -p "Test e-mail that receives every e-mail alert while trying it out (blank: none): " test_email
    read -r -p "Test phone (with country code) that receives every phone alert while trying it out (blank: none): " test_phone
    # A test answer must be a real address or number: anything else ("-", "none", stray
    # characters) would read as "no test recipient" and send real alerts. The API refuses to
    # start on such a value too (config.ts); this catches it before anything is saved.
    if [ -n "$test_email" ] && ! is_email "$test_email"; then
        say "The test e-mail isn't an e-mail address (leave it blank for none). Alert settings were not changed."; exit 1
    fi
    if [ -n "$test_phone" ]; then
        test_phone=$(LC_ALL=C tr -d ' ().-' <<<"$test_phone")
        LC_ALL=C grep -qE '^\+?[0-9]{8,15}$' <<<"$test_phone" \
            || { say "The test phone isn't a phone number with country code (8 to 15 digits; leave it blank for none). Alert settings were not changed."; exit 1; }
    fi
    # Two blank answers mean real alerts: never by pressing Enter alone.
    if [ -z "$test_email" ] && [ -z "$test_phone" ]; then
        if [ "$to" = team ]; then say "LIVE: with no test recipient, patients are e-mailed for real, and alerts for clinics go to $team_email."
        else say "LIVE: with no test recipient, alerts go to real clinics and patients."; fi
        confirm=""; IFS= read -r -p "Type live to send real alerts (anything else changes nothing): " confirm || true
        [ "$confirm" = live ] || { say "Alert settings were not changed."; exit 1; }
    fi
    # "off" first and "on" last: if anything in between fails or is stopped, alerts stay off
    # (never on with an old test recipient, or with none while switching from one to another).
    # The message only once "off" is saved (if that write fails, nothing changed). A stop at the
    # very end can't tell whether AWS took the last write, so the message says so.
    printf 'off' | put MESSAGING_ALERTS_SEND String
    trap 'say "Stopped before the end: alerts are most likely OFF, but may be on if the last step went through. Check: bash messaging/infra/status.sh, then run settings.sh again."' EXIT
    if [ -n "$test_email" ]; then printf '%s' "$test_email" | put MESSAGING_ALERTS_TEST_EMAIL String; else drop MESSAGING_ALERTS_TEST_EMAIL; fi
    if [ -n "$test_phone" ]; then printf '%s' "$test_phone" | put MESSAGING_ALERTS_TEST_PHONE String; else drop MESSAGING_ALERTS_TEST_PHONE; fi
    if [ -n "$team_email" ]; then printf '%s' "$team_email" | put MESSAGING_ALERTS_TEAM_EMAIL String; else drop MESSAGING_ALERTS_TEAM_EMAIL; fi
    printf '%s' "$to" | put MESSAGING_ALERTS_TO String
    printf '%s' "$t" | put GHL_PIT_MEDSOCIETY SecureString; unset t
    printf 'on' | put MESSAGING_ALERTS_SEND String
    trap - EXIT
    if [ -n "$test_email$test_phone" ]; then say "  alerts are on (test recipients only)"; else say "  alerts are on and LIVE"; fi
else
    # "off" first: it stops alerts whatever happens to the rest.
    printf 'off' | put MESSAGING_ALERTS_SEND String
    drop MESSAGING_ALERTS_TEST_EMAIL
    drop MESSAGING_ALERTS_TEST_PHONE
fi
if ! n=$(aws_ ssm get-parameters --names /medsociety/messaging/MESSAGING_ALERTS_TEST_EMAIL /medsociety/messaging/MESSAGING_ALERTS_TEST_PHONE \
        --query 'length(Parameters)' --output text); then
    say "Couldn't check for test recipients; bash messaging/infra/status.sh shows them."
elif [ "$n" != 0 ]; then
    say "TEST MODE: alerts go only to the test recipient(s), never to clinics or patients; a kind with no test recipient is not sent."
fi
say "Restart the API to use them: bash messaging/infra/release.sh --restart"
