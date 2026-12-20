#!/usr/bin/env bash
# Creates the messaging stack (database, API server, audit trail, GuardDuty, alerts, budget),
# or applies changes to messaging.yaml. Creating it starts paid services (ADR 0023): tell David first.
#   bash messaging/infra/stack.sh
source "$(dirname "$0")/common.sh"
if aws_ cloudformation describe-stacks --stack-name "$STACK" >/dev/null 2>&1; then
    say "Updating $STACK in $REGION (the admin password and other settings keep their values)."
    params='[{"ParameterKey":"DbMasterPassword","UsePreviousValue":true},{"ParameterKey":"AlertEmail","UsePreviousValue":true},
             {"ParameterKey":"ApiDomain","UsePreviousValue":true},{"ParameterKey":"SiteOrigins","UsePreviousValue":true},
             {"ParameterKey":"DbMasterUsername","UsePreviousValue":true},{"ParameterKey":"MonthlyBudgetUsd","UsePreviousValue":true}]'
    # An update sets the keep-stopped schedule back to the template's (off): keep what it was.
    kept=$(aws_ scheduler get-schedule --name medsociety-messaging-restop --query State --output text)
    aws_ cloudformation update-stack --stack-name "$STACK" --template-body "file://$HERE/messaging.yaml" \
        --capabilities CAPABILITY_IAM --parameters "$params"
    aws_ cloudformation wait stack-update-complete --stack-name "$STACK"
    if [ "$kept" = "ENABLED" ]; then restop_schedule ENABLED; fi
else
    say "Creating $STACK in $REGION. This starts paid AWS services (about \$28-31 a month while running)."
    email=$MESSAGING_ALERT_EMAIL; domain=$MESSAGING_API_DOMAIN
    say "Account ...${MESSAGING_ACCOUNT_ID: -4}, region $REGION, API at $domain, alerts to $email."
    read -r -p "Create it? (yes/no) " ok; [ "$ok" = "yes" ] || { say "Nothing created."; exit 0; }
    say "Database admin password (20+ characters; save it in your password manager first):"
    read -r -s -p "Password: " pw; say ""
    read -r -s -p "Again: " pw2; say ""
    [ "$pw" = "$pw2" ] || { say "The passwords differ."; exit 1; }
    # A file only you can read, so the password never sits in a command line; removed at the end.
    f=$(mktemp); chmod 600 "$f"; trap 'rm -f "$f"' EXIT
    python3 -I -c 'import json,sys; print(json.dumps({"StackName":sys.argv[1],"TemplateBody":open(sys.argv[2]).read(),"Capabilities":["CAPABILITY_IAM"],
      "Parameters":[{"ParameterKey":"AlertEmail","ParameterValue":sys.argv[3]},{"ParameterKey":"ApiDomain","ParameterValue":sys.argv[4]},
                    {"ParameterKey":"DbMasterPassword","ParameterValue":sys.stdin.read()}]}))' \
        "$STACK" "$HERE/messaging.yaml" "$email" "$domain" < <(printf '%s' "$pw") > "$f"
    unset pw pw2
    aws_ cloudformation create-stack --cli-input-json "file://$f" >/dev/null
    say "Creating (about 15 minutes, mostly the database)..."
    aws_ cloudformation wait stack-create-complete --stack-name "$STACK"
fi
say "Done. Next:"
say "  1. Confirm the subscription e-mail AWS sent to the alert address."
say "  2. Point the DNS A record for $(out ApiDomain) at $(out ApiAddress)."
say "  3. bash messaging/infra/settings.sh, then migrate.sh, then release.sh."
