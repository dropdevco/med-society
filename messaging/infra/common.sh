# Shared by the scripts in messaging/infra. Reads target.env (the AWS account, region and
# addresses), refuses placeholders, and refuses an AWS sign-in for any other account.
# Nothing here prints a secret.
set -euo pipefail
export AWS_PAGER=""
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
say() { printf '%s\n' "$*" >&2; }

if [ ! -f "$HERE/target.env" ]; then
    say "No messaging/infra/target.env yet. Copy target.env.example to target.env and fill it in."
    exit 1
fi
# shellcheck disable=SC1091
set -a; source "$HERE/target.env"; set +a
for v in AWS_PROFILE MESSAGING_ACCOUNT_ID MESSAGING_REGION MESSAGING_API_DOMAIN MESSAGING_ALERT_EMAIL; do
    val="${!v:-}"
    case "$val" in
        ''|REPLACE_ME|000000000000|*example.com*) say "target.env: $v is still a placeholder. Fill it in first."; exit 1 ;;
    esac
done
[[ "$MESSAGING_ACCOUNT_ID" =~ ^[0-9]{12}$ ]] || { say "target.env: MESSAGING_ACCOUNT_ID must be the 12-digit account id."; exit 1; }

STACK=${MESSAGING_STACK:-medsociety-messaging}
REGION=$MESSAGING_REGION
aws_() { aws --region "$REGION" "$@"; }

# The signed-in account must be the one in target.env: nothing is ever created in the wrong account.
signed_in=$(aws sts get-caller-identity --query Account --output text 2>/dev/null || true)
if [ "$signed_in" != "$MESSAGING_ACCOUNT_ID" ]; then
    if [ -z "$signed_in" ]; then
        say "The AWS profile '$AWS_PROFILE' can't sign in. If it uses SSO: aws sso login --profile $AWS_PROFILE"
    else
        say "The AWS profile '$AWS_PROFILE' is signed in to account ...${signed_in: -4}, not the one in target.env (...${MESSAGING_ACCOUNT_ID: -4}). Stopping."
    fi
    exit 1
fi

# A stack output by name, e.g. out ApiServerId
out() { aws_ cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }

# The outside health check and the account-wide permission alerts live in us-east-1, where
# Route 53 and IAM report (messaging-health.yaml, created by health.sh).
HEALTH_STACK=${STACK}-health
HEALTH_REGION=us-east-1
health_aws() { aws --region "$HEALTH_REGION" "$@"; }
health_exists() { health_aws cloudformation describe-stacks --stack-name "$HEALTH_STACK" >/dev/null 2>&1; }
health_out() { health_aws cloudformation describe-stacks --stack-name "$HEALTH_STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }

# Turns the monitoring's e-mails off while everything is stopped on purpose (quiet), and back on
# (watch): the alarms' actions in both regions, and the outside health check itself.
monitoring() { # quiet | watch
    local action names
    [ "$1" = quiet ] && action=disable-alarm-actions || action=enable-alarm-actions
    names=$(aws_ cloudwatch describe-alarms --alarm-name-prefix medsociety-messaging- --query 'MetricAlarms[].AlarmName' --output text)
    if [ -n "$names" ] && [ "$names" != None ]; then
        # shellcheck disable=SC2086 # one name per word: the names are ours and have no spaces
        aws_ cloudwatch "$action" --alarm-names $names
    fi
    if health_exists; then
        health_aws cloudwatch "$action" --alarm-names medsociety-messaging-api-unreachable
        if [ "$1" = quiet ]; then
            health_aws route53 update-health-check --health-check-id "$(health_out HealthCheckId)" --disabled >/dev/null
        else
            health_aws route53 update-health-check --health-check-id "$(health_out HealthCheckId)" --no-disabled >/dev/null
        fi
    fi
}

# A command on the API server, through Run Command (no SSH); prints its status and output.
on_server() {
    local instance id; instance=$(out ApiServerId)
    id=$(aws_ ssm send-command --instance-ids "$instance" --document-name AWS-RunShellScript \
        --parameters "commands=[\"$1\"]" --query Command.CommandId --output text)
    aws_ ssm wait command-executed --command-id "$id" --instance-id "$instance" || true
    aws_ ssm get-command-invocation --command-id "$id" --instance-id "$instance" --query '[Status,StandardOutputContent,StandardErrorContent]' --output text
}

# Pause or resume messaging: stored in Parameter Store, read by the API when it starts.
set_paused() { # on | off
    aws_ ssm put-parameter --name /medsociety/messaging/MESSAGING_PAUSED --type String --value "$1" --overwrite >/dev/null
}
# Signals end the script through exit, so its EXIT traps run (bash skips them on an unhandled
# Ctrl-\): the token's file is removed and the alert-state message is shown.
on_signals() { trap 'exit 130' INT; trap 'exit 131' QUIT; trap 'exit 143' TERM; trap 'exit 129' HUP; }
# Saves or removes one of the API's settings, for the scripts that ask for them (after on_signals).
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
# A plain setting's value: "off" when it isn't set, "unknown" when AWS refuses to say.
# The error is kept apart from the value, so a warning the CLI prints never changes the answer.
setting() { # name
    local err value; err=$(mktemp)
    if value=$(aws_ ssm get-parameter --name "/medsociety/messaging/$1" --query Parameter.Value --output text 2>"$err"); then
        printf '%s\n' "$value"
    elif grep -q ParameterNotFound "$err"; then
        echo off
    else
        echo unknown
    fi
    rm -f "$err"
}
paused_setting() { setting MESSAGING_PAUSED; }
api_answer() { # the health answer and its status, e.g. {"ok":true} 200; or unreachable
    local r
    if r=$(curl -s --max-time 5 -w ' %{http_code}' "https://$(out ApiDomain)/v1/health"); then printf '%s\n' "$r"; else echo unreachable; fi
}

# Turns the schedule that keeps the database stopped on (ENABLED) or off (DISABLED).
restop_schedule() {
    local schedule f; schedule=$(aws_ scheduler get-schedule --name medsociety-messaging-restop --output json)
    f=$(mktemp)
    python3 -I -c 'import json,sys; s=json.load(sys.stdin); keep={k:s[k] for k in ("Name","ScheduleExpression","FlexibleTimeWindow","Target","Description") if k in s}; keep["State"]=sys.argv[1]; print(json.dumps(keep))' "$1" <<<"$schedule" > "$f"
    aws_ scheduler update-schedule --cli-input-json "file://$f" >/dev/null; rm -f "$f"
}
