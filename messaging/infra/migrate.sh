#!/usr/bin/env bash
# Applies messaging/db/migrations and rds-roles.sql to the RDS database, through an
# encrypted Session Manager tunnel via the API server (the database is never on the internet).
# Needs the Session Manager plugin for the AWS CLI and Docker (for psql). Asks for the admin password.
#   bash messaging/infra/migrate.sh
source "$(dirname "$0")/common.sh"
command -v session-manager-plugin >/dev/null || { say "Install the Session Manager plugin first: https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html"; exit 1; }
instance=$(out ApiServerId); host=$(out DatabaseEndpoint)
user=$(aws_ cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Parameters[?ParameterKey=='DbMasterUsername'].ParameterValue" --output text)
port=15432
aws_ ssm start-session --target "$instance" --document-name AWS-StartPortForwardingSessionToRemoteHost \
    --parameters "{\"host\":[\"$host\"],\"portNumber\":[\"5432\"],\"localPortNumber\":[\"$port\"]}" >/dev/null 2>&1 &
tunnel=$!
trap 'kill $tunnel 2>/dev/null || true' EXIT
sleep 4
all=$(mktemp -d); cat "$ROOT"/messaging/db/migrations/*.sql "$HERE/rds-roles.sql" > "$all/all.sql"
# AWS's certificate authority for RDS, so psql checks it reaches the real database (as the API does).
curl -fsSL -o "$all/rds-ca.pem" https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
say "Applying $(ls "$ROOT"/messaging/db/migrations/*.sql | wc -l | tr -d ' ') migration(s) and the API login as $user (psql asks for the password)."
# The image by its digest (PostgreSQL 17), not a tag that could change: the admin password is typed into it.
docker run --rm -it -v "$all:/m:ro" postgres:17@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9 psql \
    "host=host.docker.internal port=$port dbname=messaging user=$user sslmode=verify-ca sslrootcert=/m/rds-ca.pem" \
    -v ON_ERROR_STOP=1 -q -X -f /m/all.sql
rm -rf "$all"
say "Migrations applied."
