-- Extra stand-ins for the real claim functions (0047), loaded after
-- ../doctors-and-badges/stubs.sql and ../clinic-teams/stubs.sql. Not production's definitions.
alter table auth.users add column created_at timestamptz default now();
alter table public.providers add column if not exists email text, add column if not exists website text, add column phone_norm text, add column verified_base boolean;
alter table public.provider_claims add column if not exists reviewed_at timestamptz;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create function public.bh_phone(t text) returns text language sql immutable as $$ select right(regexp_replace(coalesce(t, ''), '\D', '', 'g'), 10) $$;
-- The Border Health survey row bh_claim_provider (0047) reads; these tests never call it.
create table public.bh_responses (id uuid primary key default gen_random_uuid(), provider_id uuid, contact_name text, contact_org text,
    contact_email text, contact_phone text, created_at timestamptz default now());
create table public.leads (id uuid primary key default gen_random_uuid(), created_at timestamptz default now(), clinic text, contact text, email text, phone text, message text, plan text);
