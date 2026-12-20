#!/usr/bin/env bash
# Creates, or updates, the outside health check and the account-wide permission alerts in
# us-east-1 (messaging-health.yaml). Run it after the main stack, the DNS record and the first
# release, so the check finds the API answering. About $1-2 a month.
#   bash messaging/infra/health.sh
source "$(dirname "$0")/common.sh"
params=$(python3 -I -c 'import json,sys; print(json.dumps([{"ParameterKey":"ApiDomain","ParameterValue":sys.argv[1]},{"ParameterKey":"AlertEmail","ParameterValue":sys.argv[2]}]))' \
    "$MESSAGING_API_DOMAIN" "$MESSAGING_ALERT_EMAIL")
if health_exists; then
    say "Updating $HEALTH_STACK in $HEALTH_REGION."
    if ! result=$(health_aws cloudformation update-stack --stack-name "$HEALTH_STACK" --template-body "file://$HERE/messaging-health.yaml" \
            --parameters "$params" 2>&1); then
        if grep -q 'No updates are to be performed' <<<"$result"; then say "Nothing to change."; exit 0; fi
        say "$result"; exit 1
    fi
    health_aws cloudformation wait stack-update-complete --stack-name "$HEALTH_STACK"
else
    case "$(api_answer)" in
        *' 200') ;;
        *) say "https://$MESSAGING_API_DOMAIN/v1/health doesn't answer 200 yet (status.sh says why). Run this once it does, or the check alarms from the start."; exit 1 ;;
    esac
    say "Creating $HEALTH_STACK in $HEALTH_REGION: the HTTPS check of https://$MESSAGING_API_DOMAIN/v1/health (about \$1-2 a month)"
    say "and e-mail alerts for account-wide permission changes, to $MESSAGING_ALERT_EMAIL."
    read -r -p "Create it? (yes/no) " ok; [ "$ok" = "yes" ] || { say "Nothing created."; exit 0; }
    health_aws cloudformation create-stack --stack-name "$HEALTH_STACK" --template-body "file://$HERE/messaging-health.yaml" \
        --parameters "$params" >/dev/null
    say "Creating (a minute or two)..."
    health_aws cloudformation wait stack-create-complete --stack-name "$HEALTH_STACK"
    say "Done. Confirm the second subscription e-mail AWS sends to $MESSAGING_ALERT_EMAIL (this one is for us-east-1)."
fi
# Created while the rest is stopped: keep it quiet until start.sh.
if [ "$(aws_ ec2 describe-instances --instance-ids "$(out ApiServerId)" --query 'Reservations[0].Instances[0].State.Name' --output text)" = stopped ]; then
    monitoring quiet
    say "The API server is stopped, so the check stays off until start.sh."
fi
