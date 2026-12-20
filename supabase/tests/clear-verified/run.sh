#!/usr/bin/env bash
# Runs 0084_clear_unearned_verified in a throwaway local Postgres 17 (never production) with made-up listings.
#   bash supabase/tests/clear-verified/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
dir="$(cd "$(dirname "$0")" && pwd)"; here="$(native "$dir")"; migrations="$dir/../../migrations"
name=ms-clear-verified-test; file=0084_clear_unearned_verified.sql
docker rm -f $name >/dev/null 2>&1 || true
docker run -d --name $name -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f $name >/dev/null' EXIT
# Over TCP: the image's setup phase answers on the socket only, then restarts.
for _ in $(seq 1 60); do docker exec $name pg_isready -h 127.0.0.1 -U postgres -q && break; sleep 1; done
psql() { docker exec -i $name psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
# One "create function … ;" statement, copied as it is from the migration that defines it.
fn() { sed -n "/^create\( or replace\)\{0,1\} function public\.$2(/,/^\$\$;\|\$\$;\$\|^end \$\$;/p" "$migrations/$1"; }
block() { sed -n "/^-- $1 begin\$/,/^-- $1 end\$/{s/^--   //p;}" "$migrations/$file"; }
for b in preview rollback; do [ -n "$(block $b)" ] || { echo "FAILED: $b not found in 0084"; exit 1; }; done

psql -f /sql/stubs.sql
{ fn 0029_plan_billing.sql billing_grace; fn 0029_plan_billing.sql sub_grants_access; fn 0029_plan_billing.sql recompute_provider_plan
  fn 0004_language_confirmation.sql confirm_languages_on_change; fn 0079_lighter_directory_refresh.sql note_directory_change
  echo "create trigger languages_confirmed_on_change before update on public.providers for each row execute function public.confirm_languages_on_change();"
  echo "create trigger directory_changes_note after insert or update or delete on public.providers for each statement execute function public.note_directory_change();"
  echo "create table public.before as select * from public.providers;"; } | psql

results=""
check() { results="$results$1 | $2"$'\n'; }
is() { [ "$1" = "$2" ] && echo t || echo f; }
state="select md5(string_agg(to_jsonb(p)::text, '' order by id)) from public.providers p"
original="$(psql -At -c "$state")"
previewed="$(block preview | psql -At -F ' ' | awk '{s+=$NF} END {print s+0}')"
check "the preview changes nothing" "$(is "$(psql -At -c "$state")" "$original")"
psql -f /migrations/$file
check "the preview counts what 0084 clears ($previewed)" "$(is "$previewed" "$(psql -At -c 'select count(*) from public.verified_cleared_0084')")"

# A person's check later earns a free listing the badge: a second run must leave it.
psql -c "update public.providers set verified = true where name = 'Neither'"
after="$(psql -At -c "$state")"
psql -f /migrations/$file
check "a second run changes nothing, not even a badge earned since" "$(is "$(psql -At -c "$state")" "$after")"
psql -c "update public.providers set verified = false where name = 'Neither'"

# The rollback as written in 0084, in a transaction that is thrown away.
undone="$({ echo 'begin;'; block rollback; echo "$state;"; echo "select to_regclass('public.verified_cleared_0084') is null;"; echo 'rollback;'; } | psql -At)"
check "the rollback restores every listing exactly, and drops the log" "$(is "$undone" "$original"$'\n't)"

out="$(psql -f /sql/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: the script stopped on an error"; exit 1; }
out="$results$out"; echo "$out"
if echo "$out" | grep -qE ' \| f?$'; then echo "FAILED: a check returned false or null"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true"
