#!/usr/bin/env bash
# Applies messaging/db/migrations and rds-roles.sql to the RDS database, through an
# encrypted Session Manager tunnel via the API server (the database is never on the internet).
# Needs the Session Manager plugin for the AWS CLI and Docker (for psql). Asks for the admin password.
#   bash messaging/infra/migrate.sh
# Only what is committed: the SQL is taken from the commit itself (git show), never from the
# files on disk, and it refuses when those files have changes not committed or there are .sql
# files git doesn't track (they would reach the patient database unreviewed). It asks before
# applying a commit that isn't on origin/main. Everything runs in one transaction, so a failure
# part-way leaves the database as it was. Each run is recorded in messaging.applied_migrations
# (file, SHA-256, commit), which also warns when a file already applied has changed:
# `create table if not exists` never changes a table that exists, so a changed column needs a
# migration of its own (0002 and on), not an edit to 0001.
source "$(dirname "$0")/common.sh"
command -v session-manager-plugin >/dev/null || { say "Install the Session Manager plugin first: https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html"; exit 1; }
command -v lsof >/dev/null || { say "lsof is needed to check the tunnel's port; install it first. Nothing was applied."; exit 1; }
MIG=messaging/db/migrations
tunnel=""; owned=0; work=$(mktemp -d)
# The tunnel is aws with session-manager-plugin under it: stop every process in that tree, so
# no forward to the patient database outlives this script.
tree_pids() { local child; echo "$1"; for child in $(pgrep -P "$1" 2>/dev/null || true); do tree_pids "$child"; done; }
stop_tunnel() { # asks the whole tree to stop, makes sure it did, and says so if the port is still open
    local pids pid i
    pids=$(tree_pids "$tunnel")
    for pid in $pids; do kill "$pid" 2>/dev/null || true; done
    for i in 1 2 3 4 5 6; do
        lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1 || break
        sleep 0.5
    done
    for pid in $pids; do kill -9 "$pid" 2>/dev/null || true; done
    # Only about a port this run's tunnel held (someone else's listener was already named).
    if [ "$owned" = 1 ] && lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
        say "WARNING: port $port is still open after the run; close it: lsof -nP -iTCP:$port -sTCP:LISTEN"
    fi
}
port=15432
cleanup() { if [ -n "$tunnel" ]; then stop_tunnel; fi; rm -rf "$work"; }
trap cleanup EXIT
# Signals end the script through exit, so the cleanup above runs for them too (bash skips the
# EXIT trap on an unhandled Ctrl-\). Only a forced kill (-9) can skip it; the port check below
# then refuses the next run and names the port.
trap 'exit 130' INT; trap 'exit 131' QUIT; trap 'exit 143' TERM; trap 'exit 129' HUP

if [ -n "$(git -C "$ROOT" status --porcelain -- "$MIG/*.sql" messaging/infra/rds-roles.sql messaging/db/lock.sql)" ]; then
    say "$MIG, rds-roles.sql or lock.sql has changes that aren't committed. Commit them (reviewed) first; nothing was applied."
    exit 1
fi
commit=$(git -C "$ROOT" rev-parse HEAD)
# The .sql files in the commit, and the .sql files on disk: they must be the same list, so a file
# git ignores or doesn't know (or a symlink) is refused rather than quietly left out.
committed=$(git -C "$ROOT" ls-tree --name-only "$commit" -- "$MIG/" | { grep -E "^$MIG/[^/]+\.sql\$" || true; } | LC_ALL=C sort)
on_disk=$( (cd "$ROOT" && find "$MIG" -maxdepth 1 -name '*.sql' ! -type d 2>/dev/null || true) | LC_ALL=C sort)
if [ -z "$committed" ]; then
    say "No migrations are committed in $MIG; nothing was applied."
    exit 1
fi
if [ "$on_disk" != "$committed" ]; then
    say "$MIG has .sql files git doesn't track (ignored or new), or is missing committed ones. Commit or remove them first; nothing was applied."
    exit 1
fi
# Each file exactly as committed, checked to be a plain file with a plain name.
take() { # path in the commit, folder -> its copy in that folder, by the same name
    local mode name
    mode=$(git -C "$ROOT" ls-tree "$commit" -- "$1" | cut -d' ' -f1)
    name=$(basename "$1")
    [[ "$mode" =~ ^100(644|755)$ ]] || { say "$1 isn't a plain file in git (a symlink?); nothing was applied."; exit 1; }
    [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || { say "Unexpected file name: $name; nothing was applied."; exit 1; }
    git -C "$ROOT" show "$commit:$1" > "$2/$name"
    printf '%s\n' "$2/$name"
}
mkdir "$work/sql" "$work/roles"
# Each file is recorded by its name, so a migration can't share the roles file's name.
grep -qx "$MIG/rds-roles.sql" <<<"$committed" && { say "A migration can't be named rds-roles.sql (that name is the API login's file). Rename it; nothing was applied."; exit 1; }
files=()
while IFS= read -r p; do files+=("$(take "$p" "$work/sql")"); done <<<"$committed"
git -C "$ROOT" cat-file -e "$commit:messaging/infra/rds-roles.sql" 2>/dev/null \
    || { say "rds-roles.sql isn't committed; nothing was applied."; exit 1; }
roles=$(take messaging/infra/rds-roles.sql "$work/roles")
# Goes first: waits until nobody is using the tables, so that the migrations and a booking can't block each other.
git -C "$ROOT" cat-file -e "$commit:messaging/db/lock.sql" 2>/dev/null || { say "messaging/db/lock.sql isn't committed; nothing was applied."; exit 1; }
lock=$(take messaging/db/lock.sql "$work/roles")
# Committed isn't reviewed: the reviewed migrations are the ones merged into main.
if ! git -C "$ROOT" merge-base --is-ancestor "$commit" origin/main 2>/dev/null; then
    say "This commit (${commit:0:7}) isn't on origin/main, so it may not have been reviewed. (git fetch first if it was merged.)"
    ok=""; read -r -p "Apply it to the patient database anyway? Type yes: " ok || true
    [ "$ok" = yes ] || { say "Nothing was applied."; exit 1; }
fi

# A line break after each file: a file ending in a -- comment with no final newline would
# otherwise swallow the next file's first line.
for f in "$lock" "${files[@]}" "$roles"; do cat "$f"; printf '\n'; done > "$work/all.sql"
# The record of this run, in the same transaction.
{
    cat <<'SQL'
create table if not exists messaging.applied_migrations (
    id          bigint generated always as identity primary key,
    file        text not null,
    sha256      text not null,
    git_commit  text not null,
    applied_at  timestamptz not null default now(),
    applied_by  text not null default current_user
);
revoke all on messaging.applied_migrations from public;
SQL
    for f in "${files[@]}" "$roles"; do
        name=$(basename "$f"); sum=$(shasum -a 256 "$f" | cut -d' ' -f1)
        [[ "$name" =~ ^[A-Za-z0-9._-]+$ && "$sum" =~ ^[0-9a-f]{64}$ && "$commit" =~ ^[0-9a-f]{40}$ ]] || { say "Unexpected file name: $name"; exit 1; }
        cat <<SQL
do \$\$ begin
    if exists (select 1 from messaging.applied_migrations where file = '$name')
       and (select sha256 from messaging.applied_migrations where file = '$name' order by id desc limit 1) <> '$sum' then
        raise warning '$name changed since it was last applied: tables that already exist keep their old columns and checks. Put such changes in a new migration.';
    end if;
end \$\$;
insert into messaging.applied_migrations (file, sha256, git_commit) values ('$name', '$sum', '$commit');
SQL
    done
} >> "$work/all.sql"
# AWS's certificate authority for RDS, so psql checks it reaches the real database (as the API does).
curl -fsSL -o "$work/rds-ca.pem" https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem

instance=$(out ApiServerId); host=$(out DatabaseEndpoint)
user=$(aws_ cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Parameters[?ParameterKey=='DbMasterUsername'].ParameterValue" --output text)
[[ "$host" =~ ^[a-z0-9.-]+\.rds\.amazonaws\.com$ ]] || { say "The stack's database endpoint looks wrong ($host). Nothing was applied."; exit 1; }
# Something already on the port (a tunnel left from another run) would take this run's
# connection without anyone noticing: refuse instead.
if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    say "Port $port is already in use (a tunnel left open?). Close it first: lsof -nP -iTCP:$port -sTCP:LISTEN. Nothing was applied."
    exit 1
fi
# aws itself in the background, not the aws_ function: $! must be aws, or stopping it leaves the tunnel up.
aws --region "$REGION" ssm start-session --target "$instance" --document-name AWS-StartPortForwardingSessionToRemoteHost \
    --parameters "{\"host\":[\"$host\"],\"portNumber\":[\"5432\"],\"localPortNumber\":[\"$port\"]}" >/dev/null 2>&1 &
tunnel=$!; disown "$tunnel" # still stopped by cleanup, without bash's "Terminated" notice
# Up to 15 seconds for the tunnel to open its port.
listeners=""
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    sleep 1
    listeners=$(lsof -nP -t -iTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)
    [ -z "$listeners" ] || break
done
sleep 1 # let a slower second listener show itself too
listeners=$(lsof -nP -t -iTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)
# Whatever listens on the port now must be this run's own tunnel: another run started at the
# same moment (perhaps for another stack) would otherwise carry psql to a different database.
ours=" $(tree_pids "$tunnel" | tr '\n' ' ') "
if [ -z "$listeners" ]; then
    say "The tunnel didn't start (nothing listens on port $port). Nothing was applied."
    exit 1
fi
for pid in $listeners; do
    case "$ours" in *" $pid "*) ;; *) say "Port $port is held by another process ($pid), not this run's tunnel. Nothing was applied."; exit 1 ;; esac
done
owned=1
say "Applying ${#files[@]} migration(s) from commit ${commit:0:7} and the API login as $user (psql asks for the password)."
# The image by its digest (PostgreSQL 17), not a tag that could change: the admin password is typed into it.
# psql connects by the database's own name, which inside the container points at this computer
# (where the tunnel listens), and verify-full checks the certificate is for that name: the SQL
# and the password can only reach this stack's database, whatever holds the port.
docker run --rm -it --add-host "$host:host-gateway" -v "$work:/m:ro" postgres:17@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9 psql \
    "host=$host port=$port dbname=messaging user=$user sslmode=verify-full sslrootcert=/m/rds-ca.pem" \
    -v ON_ERROR_STOP=1 --single-transaction -q -X -f /m/all.sql
say "Migrations applied (commit ${commit:0:7}), and recorded in messaging.applied_migrations."
