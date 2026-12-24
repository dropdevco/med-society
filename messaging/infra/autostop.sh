#!/usr/bin/env bash
# Whether passing the monthly budget stops the server and the database by itself. Turn it off
# before the pilot. It never stops anything while alerts are live, whatever this says.
#   bash messaging/infra/autostop.sh on|off
case "${1:-}" in on|off) ;; *) echo "Usage: autostop.sh on|off" >&2; exit 1 ;; esac
source "$(dirname "$0")/common.sh"
aws_ ssm put-parameter --name /medsociety/messaging-autostop --type String --value "$1" --overwrite >/dev/null
say "Stop at the budget: $1."
