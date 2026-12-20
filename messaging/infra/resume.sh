#!/usr/bin/env bash
# Turns messaging back on after pause.sh. The site notices within a minute on its own.
#   bash messaging/infra/resume.sh
source "$(dirname "$0")/common.sh"
set_paused off
state=$(aws_ ec2 describe-instances --instance-ids "$(out ApiServerId)" --query 'Reservations[0].Instances[0].State.Name' --output text)
if [ "$state" != "running" ]; then
    say "No longer paused. The server is $state: start it with start.sh."
    exit 0
fi
say "No longer paused. Restarting the API (a few seconds)..."
on_server "systemctl restart messaging-api && sleep 3 && systemctl is-active messaging-api"
say "The API now answers: $(api_answer)"
