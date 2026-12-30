#!/usr/bin/env bash
# Shows whether the database and the API server are running, whether messaging is paused,
# what the API answers ({"ok":true} 200, {"error":"paused"} 503, or unreachable), and which
# alarms are going off.
#   bash messaging/infra/status.sh
source "$(dirname "$0")/common.sh"
printf 'database:  %s\n' "$(aws_ rds describe-db-instances --db-instance-identifier "$(out DatabaseId)" --query 'DBInstances[0].DBInstanceStatus' --output text)"
printf 'server:    %s\n' "$(aws_ ec2 describe-instances --instance-ids "$(out ApiServerId)" --query 'Reservations[0].Instances[0].State.Name' --output text)"
printf 'keep-stopped schedule: %s\n' "$(aws_ scheduler get-schedule --name medsociety-messaging-restop --query State --output text)"
printf 'stop at budget: %s\n' "$(aws_ ssm get-parameter --name /medsociety/messaging-autostop --query Parameter.Value --output text 2>/dev/null || echo unknown) (never while alerts are LIVE)"
# The next two are the SAVED settings. The API reads them only when it starts, so a change made
# after its last start (release.sh --restart) isn't in effect yet.
# When they were last saved (dates only, never values): "never" if there are none, "unknown" if the check fails.
# JSON, not text: in text output the CLI applies --query to each page of results separately (10 per page).
# Latest by time (the dates carry their UTC offsets), printed as the CLI gave it.
saved=$(aws_ ssm get-parameters-by-path --path /medsociety/messaging --query 'Parameters[].LastModifiedDate' --output json 2>/dev/null \
    | python3 -I -c 'import json, sys; from datetime import datetime; d = json.load(sys.stdin); d = [] if d is None else d; assert isinstance(d, list) and all(isinstance(x, str) for x in d); print(max(d, key=datetime.fromisoformat) if d else "never")' 2>/dev/null) || saved=unknown
printf 'settings last saved: %s (the API uses them from its next start)\n' "$saved"
printf 'paused:    %s (saved)\n' "$(paused_setting)"
# Which alert settings exist, never their values: a test recipient means real alerts go nowhere real.
# A refused check says so, rather than looking like "off" or "no test recipient".
alerts_send=$(setting MESSAGING_ALERTS_SEND)
if names=$(aws_ ssm get-parameters --names /medsociety/messaging/MESSAGING_ALERTS_TEST_EMAIL /medsociety/messaging/MESSAGING_ALERTS_TEST_PHONE \
        --query 'Parameters[].Name' --output text 2>/dev/null); then
    test_set=$(printf '%s' "$names" | sed 's#/medsociety/messaging/MESSAGING_ALERTS_##g')
else
    test_set="?"
fi
case "$alerts_send:$test_set" in
    unknown:*) alerts="unknown (couldn't read MESSAGING_ALERTS_SEND)" ;;
    on:\?)     alerts="on, test recipients unknown (couldn't read them)" ;;
    on:)       alerts="on, LIVE" ;;
    on:*)      alerts="on, TEST recipient only ($test_set)" ;;
    *)         alerts=off ;;
esac
printf 'alerts:    %s (saved)\n' "$alerts"
# team: MedSociety's own address; clinic: each clinic's contacts. Patients are always told themselves.
alerts_to=$(setting MESSAGING_ALERTS_TO)
[ "$alerts_to" = off ] && alerts_to="not set"
printf 'alerts for clinics go to: %s (saved)\n' "$alerts_to"
# Its client's id and secret go together: with one of them the API refuses to start.
google=$(aws_ ssm get-parameters --names /medsociety/messaging/MESSAGING_GOOGLE_CLIENT_ID /medsociety/messaging/MESSAGING_GOOGLE_CLIENT_SECRET \
    --query 'length(Parameters)' --output text 2>/dev/null) || google="?"
case "$google" in 2) google=on ;; 0) google=off ;; 1) google="HALF SET: the API won't start. Run google-calendar.sh again" ;; *) google=unknown ;; esac
printf 'Google Calendar: %s (saved)\n' "$google"
printf 'api:       %s\n' "$(api_answer)"
# Monitoring: which alarms are going off now, and whether their e-mails are on (stop.sh turns them off).
alarming=$(aws_ cloudwatch describe-alarms --alarm-name-prefix medsociety-messaging- --state-value ALARM --query 'MetricAlarms[].AlarmName' --output text 2>/dev/null) || alarming="?"
if health_exists; then
    if [ "$(health_aws cloudwatch describe-alarms --alarm-names medsociety-messaging-api-unreachable --state-value ALARM --query 'length(MetricAlarms)' --output text 2>/dev/null)" = 1 ]; then
        alarming="$alarming medsociety-messaging-api-unreachable"
    fi
    check=$(health_aws route53 get-health-check --health-check-id "$(health_out HealthCheckId)" --query 'HealthCheck.HealthCheckConfig.Disabled' --output text 2>/dev/null) || check="?"
    case "$check" in True) check=off ;; False) check=on ;; *) check=unknown ;; esac
else
    check="not created (health.sh)"
fi
emails=$(aws_ cloudwatch describe-alarms --alarm-name-prefix medsociety-messaging- --query 'MetricAlarms[?ActionsEnabled==`false`] | length(@)' --output text 2>/dev/null) || emails="?"
case "$emails" in 0) emails=on ;; \?) emails=unknown ;; *) emails="off for $emails alarm(s) (start.sh turns them on)" ;; esac
alarming=$(printf '%s' "$alarming" | tr -s '[:space:]' ' ' | sed 's/^ //; s/ $//; s/^None$//')
printf 'alarms:    %s\n' "${alarming:-none going off}"
printf 'alarm e-mails: %s; outside health check: %s\n' "$emails" "$check"
