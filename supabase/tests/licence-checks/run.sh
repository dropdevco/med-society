#!/usr/bin/env bash
# Runs 0086_licence_checks and 0087_verified_needs_a_check in a throwaway local Postgres 17 (never production)
# with made-up listings, and the real claim, billing and admin functions from earlier migrations.
#   bash supabase/tests/licence-checks/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
MIGRATION_86="${MIGRATION_86:-0086_licence_checks.sql}"   # another file name only to prove the checks can fail
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
dir="$(cd "$(dirname "$0")" && pwd)"; here="$(native "$dir")"; migrations="$dir/../../migrations"
name=ms-licence-checks-test
docker rm -f $name >/dev/null 2>&1 || true
docker run -d --name $name -e POSTGRES_PASSWORD=localtest -v "$here:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f $name >/dev/null' EXIT
# Over TCP: the image's setup phase answers on the socket only, then restarts.
for _ in $(seq 1 60); do docker exec $name pg_isready -h 127.0.0.1 -U postgres -q && break; sleep 1; done
psql() { docker exec -i $name psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
# One "create function … ;" statement, copied as it is from the migration that defines it.
fn() { local out; out="$(sed -n "/^create\( or replace\)\{0,1\} function public\.$2(/,/^\$\$;\|\$\$;\$\|^end \$\$;/p" "$migrations/$1")"; [ -n "$out" ] || { echo "FAILED: $2 not found in $1" >&2; exit 1; }; echo "$out"; }

psql -f /sql/stubs.sql
{ fn 0005b_borderhealth_match_tighten.sql bh_norm; fn 0026_admin_dashboard.sql is_app_admin; fn 0026_admin_dashboard.sql _admin_guard
  fn 0029_plan_billing.sql billing_grace; fn 0029_plan_billing.sql sub_grants_access; fn 0029_plan_billing.sql recompute_provider_plan
  fn 0047_claim_verification.sql _claim_history; fn 0047_claim_verification.sql admin_claim_decide; fn 0079_lighter_directory_refresh.sql note_directory_change
  echo "create trigger directory_changes_note after insert or update or delete on public.providers for each statement execute function public.note_directory_change();"
  echo "create table public.before as select * from public.providers;"; } | psql

if psql -f /migrations/0087_verified_needs_a_check.sql 2>/dev/null; then early="0087 before 0086 is refused | f"; else early="0087 before 0086 is refused | t"; fi
psql -f "/migrations/$MIGRATION_86" && psql -f "/migrations/$MIGRATION_86" 2>/dev/null && echo "0086 applied twice"
run() { psql -f "/sql/$1" 2>&1 || { echo "FAILED: $1 stopped on an error"; return 1; }; }
out="$early"$'\n'"$(run exercise.sql)" || { echo "$out"; exit 1; }
psql -f /migrations/0087_verified_needs_a_check.sql && psql -f /migrations/0087_verified_needs_a_check.sql && echo "0087 applied twice"
out="$out"$'\n'"$(run after-0087.sql)" || { echo "$out"; exit 1; }
# The undo as written in 0086, in a transaction that is thrown away.
undo="$(sed -n '/^-- rollback begin$/,/^-- rollback end$/{s/^--   //p;}' "$migrations/0086_licence_checks.sql")"
free="$({ echo 'begin;'; echo "$undo"; echo "update public.providers set verified = true where id = public.u(8);"; echo "select verified from public.providers where id = public.u(8);"; echo 'rollback;'; } | psql -At)"
out="$out"$'\n'"the undo lets verified be written again | $free"
# Claim approval as 0085 (held) would leave it, also thrown away. Its contact check is stubbed: nothing in doubt.
with85="$({ echo 'begin;'; fn 0085_claims_and_contacts.sql admin_claim_decide
  echo "create function public.claim_contact_doubts(uuid) returns text[] language sql as \$\$ select '{}'::text[] \$\$;"
  echo "insert into public.providers (id, name) values (public.u(60), 'Dr. Con 0085');"
  echo "insert into public.provider_claims (id, provider_id, user_id, claimant_role, legal_name, cedula) values (public.u(160), public.u(60), public.u(903), 'doctor', 'Con Ochenta', '6060606');"
  echo "set test.uid = '00000000-0000-0000-0000-000000000901';"
  echo "select public.admin_claim_decide(public.u(160), 'approve', null, null, '{\"id_matches_name\": true, \"credential_verified\": true, \"contact_confirmed\": true}') is null as x \\gset"
  echo "select public.badge(60) = 'true ' || public.today();"; echo 'rollback;'; } | psql -At)"
out="$out"$'\n'"approving a claim saves the check with 0085 applied too | $with85"
echo "$out"
if echo "$out" | grep -qE ' \| f?$'; then echo "FAILED: a check returned false or null"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true"
