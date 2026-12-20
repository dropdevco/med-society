-- Extra stand-ins for 0048 and 0081, loaded after ../doctors-and-badges/stubs.sql
-- and 0042_doctor_identity. Not production's definitions: only the columns these
-- tests touch, shaped as 0047 leaves them.
create extension if not exists pgcrypto schema extensions;
alter table auth.users add column email text, add column email_confirmed_at timestamptz, add column created_at timestamptz default now();
alter table public.providers add column if not exists email text, add column if not exists website text, add column if not exists phone text, add column if not exists updated_at timestamptz;

create table public.provider_owners (
    provider_id uuid not null references public.providers (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    role text not null default 'owner' check (role in ('owner', 'staff')),
    created_at timestamptz not null default now(),
    primary key (provider_id, user_id));

create table public.provider_claims (
    id uuid primary key default gen_random_uuid(),
    provider_id uuid not null references public.providers (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    status text not null check (status in ('incomplete', 'pending', 'needs_info', 'approved', 'rejected')),
    evidence text, history jsonb not null default '[]', created_at timestamptz not null default now(),
    reviewed_at timestamptz, claimant_role text, legal_name text, phone text, cedula text, npi text,
    submitted_at timestamptz, review_note text, reviewer_note text, reviewer_checks jsonb, reviewed_by uuid, signals jsonb,
    unique (provider_id, user_id));
create function public._claim_history(h jsonb, actor text, event text, status text, note text default null)
returns jsonb language sql immutable set search_path = pg_temp as $$
    select coalesce(h, '[]'::jsonb) || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'at', now(), 'by', actor, 'event', event, 'status', status, 'note', note))) $$;

create table public.claim_documents (
    id uuid primary key default gen_random_uuid(),
    claim_id uuid not null references public.provider_claims (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    kind text not null, storage_path text not null unique, created_at timestamptz not null default now());

-- As 0020b leaves them, without the foreign keys to auth.users the tests do not need.
create table public.clinic_practitioners (
    clinic_id uuid not null references public.providers (id) on delete cascade,
    practitioner_id uuid not null references public.providers (id) on delete cascade,
    status text not null default 'active', managed boolean not null default false, sort integer not null default 0,
    added_by uuid, created_at timestamptz not null default now(), primary key (clinic_id, practitioner_id));
create table public.provider_invites (
    id uuid primary key default gen_random_uuid(),
    provider_id uuid not null references public.providers (id) on delete cascade,
    clinic_id uuid not null references public.providers (id) on delete cascade,
    email text not null, role text not null, token_hash text not null unique, invited_by uuid,
    created_at timestamptz not null default now(), expires_at timestamptz not null default now() + interval '14 days',
    accepted_at timestamptz, accepted_by uuid, revoked_at timestamptz);

grant select on public.provider_claims to authenticated;
