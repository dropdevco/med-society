#!/usr/bin/env bash
# Pauses messaging without stopping AWS: the API answers every request with 503 "paused", and
# the site shows patients and clinics that messages are temporarily unavailable. Nothing is
# lost: conversations stay in the database, and the hourly sweeps (deletions a patient asked
# for, closing quiet conversations) keep running. For when something is wrong and messaging
# should stop while it is looked at. Undo with resume.sh.
#   bash messaging/infra/pause.sh
source "$(dirname "$0")/common.sh"
set_paused on
say "Paused in Parameter Store. Restarting the API so it takes effect (a few seconds)..."
state=$(aws_ ec2 describe-instances --instance-ids "$(out ApiServerId)" --query 'Reservations[0].Instances[0].State.Name' --output text)
if [ "$state" = "running" ]; then
    on_server "systemctl restart messaging-api && sleep 3 && systemctl is-active messaging-api"
    say "The API now answers: $(api_answer)"
else
    say "The server is $state: messaging is already unavailable, and stays paused when it starts."
fi
