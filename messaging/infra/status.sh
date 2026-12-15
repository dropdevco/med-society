#!/usr/bin/env bash
# Shows whether the database and the API server are running, whether messaging is paused,
# and what the API answers ({"ok":true} 200, {"error":"paused"} 503, or unreachable).
#   bash messaging/infra/status.sh
source "$(dirname "$0")/common.sh"
printf 'database:  %s\n' "$(aws_ rds describe-db-instances --db-instance-identifier "$(out DatabaseId)" --query 'DBInstances[0].DBInstanceStatus' --output text)"
printf 'server:    %s\n' "$(aws_ ec2 describe-instances --instance-ids "$(out ApiServerId)" --query 'Reservations[0].Instances[0].State.Name' --output text)"
printf 'keep-stopped schedule: %s\n' "$(aws_ scheduler get-schedule --name medsociety-messaging-restop --query State --output text)"
printf 'paused:    %s\n' "$(paused_setting)"
printf 'api:       %s\n' "$(api_answer)"
