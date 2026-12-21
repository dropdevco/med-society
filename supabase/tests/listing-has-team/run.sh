#!/usr/bin/env bash
# Runs 0091_listing_has_team in a throwaway local Postgres 17 (never production)
# with made-up listings.
#   bash supabase/tests/listing-has-team/run.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash: keep /sql paths inside the container as written
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
here="$(native "$(cd "$(dirname "$0")" && pwd)")"
name=ms-listing-team-test
docker rm -f $name >/dev/null 2>&1 || true
docker run -d --name $name -e POSTGRES_PASSWORD=localtest -v "$here/..:/sql:ro" -v "$here/../../migrations:/migrations:ro" postgres:17 >/dev/null
trap 'docker rm -f '$name' >/dev/null' EXIT
for _ in $(seq 1 40); do docker exec $name pg_isready -U postgres -q && break; sleep 1; done
sleep 2
psql() { docker exec $name psql -U postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql -f /sql/doctors-and-badges/stubs.sql
# provider_owners as 0003 leaves it: readable only through RLS, never by anon.
psql -c "create table public.provider_owners (
    provider_id uuid not null references public.providers (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    role text not null default 'owner' check (role in ('owner', 'staff')),
    created_at timestamptz not null default now(), primary key (provider_id, user_id));
  alter table public.provider_owners enable row level security;
  revoke all on public.provider_owners from anon;
  grant usage on schema public to anon, authenticated;"
psql -f /migrations/0091_listing_has_team.sql
psql -f /migrations/0091_listing_has_team.sql
echo "0091 applied (twice, to prove it re-runs)"
out="$(psql -f /sql/listing-has-team/exercise.sql 2>&1)" || { echo "$out"; echo "FAILED: exercise stopped on an error"; exit 1; }
echo "$out"
if echo "$out" | grep -qE ' \| f$'; then echo "FAILED: a check returned false"; exit 1; fi
echo "all checks passed: $(echo "$out" | grep -cE ' \| t$') true, $(echo "$out" | grep -c 'NOTICE:  ok') refused"
