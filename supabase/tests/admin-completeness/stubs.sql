-- The parts of production that 0102 leans on. auth.uid() reads a setting; the rest is copied
-- from 0026 and the providers columns it counts (25 Dec 2026).
create role anon; create role authenticated;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
create table public.app_admins (email text primary key check (email = lower(email)));
create function public.is_app_admin() returns boolean language sql stable security definer set search_path = public, auth as $$
    select exists (select 1 from auth.users u join public.app_admins a on a.email = lower(u.email)
                    where u.id = auth.uid() and u.email_confirmed_at is not null) $$;
create function public._admin_guard() returns void language plpgsql stable security definer set search_path = public, auth as $$
begin
    if not public.is_app_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
end $$;
revoke all on function public._admin_guard() from public, anon, authenticated;
create table public.providers (
    id uuid primary key default gen_random_uuid(), name text not null, status text not null default 'live',
    lat double precision, lng double precision,
    phone text, website text, email text, address text, hours jsonb, description text,
    "imageUrl" text, "galleryUrls" text[] not null default '{}', languages text[] not null default '{}',
    insurances text[] not null default '{}', services jsonb, socials jsonb not null default '{}'::jsonb,
    "reviewCount" integer, licensed boolean not null default false, verified boolean not null default false,
    region text generated always as (case when lng is null then null::text when lng < (-110)::double precision then 'sandiego-tijuana'::text else 'elpaso-juarez'::text end) stored);
alter table public.providers enable row level security;
create table public.provider_details (provider_id uuid primary key references public.providers (id));
