#!/usr/bin/env bash
# Starts the database and the API server (a few minutes), and stops keeping them stopped.
#   bash messaging/infra/start.sh
source "$(dirname "$0")/common.sh"
db=$(out DatabaseId); instance=$(out ApiServerId)
restop_schedule DISABLED
aws_ rds start-db-instance --db-instance-identifier "$db" >/dev/null 2>&1 || say "(the database was not stopped)"
say "Waiting for the database..."; aws_ rds wait db-instance-available --db-instance-identifier "$db"
aws_ ec2 start-instances --instance-ids "$instance" >/dev/null
aws_ ec2 wait instance-running --instance-ids "$instance"
say "Running. The API answers at https://$(out ApiDomain)/v1/health within a minute."
case "$(paused_setting)" in
    on) say "Messaging is still paused: the site shows it as temporarily unavailable until bash messaging/infra/resume.sh." ;;
    unknown) say "Couldn't check whether messaging is paused (AWS refused to say); bash messaging/infra/status.sh shows it." ;;
esac
exit 0
