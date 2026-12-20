#!/usr/bin/env bash
# Stops the API server and the database between tests (about $6 a month while stopped), and
# keeps the database stopped (AWS would start it again after 7 days). Never during the pilot.
#   bash messaging/infra/stop.sh
source "$(dirname "$0")/common.sh"
db=$(out DatabaseId); instance=$(out ApiServerId)
# Stopped on purpose: no alarm e-mails until start.sh. Security alerts (GuardDuty, changes,
# permissions) stay on.
monitoring quiet
aws_ ec2 stop-instances --instance-ids "$instance" >/dev/null
aws_ rds stop-db-instance --db-instance-identifier "$db" >/dev/null 2>&1 || say "(the database was not running)"
restop_schedule ENABLED
say "Stopping. The database is kept stopped until start.sh."
