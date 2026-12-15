-- Stand-ins for production objects migrations 0068 to 0071 reference. Not production's definitions,
-- except auth.uid(), is_app_admin(), bh_norm() and bh_phone(), which are copied from production (4 Dec 2026).
create schema extensions;
create extension pgcrypto schema extensions;
create extension pg_trgm schema extensions;
create extension unaccent schema extensions;
alter database postgres set search_path = "$user", public, extensions;
set search_path = "$user", public, extensions;
create role anon; create role authenticated; create role service_role bypassrls;
grant usage on schema extensions to anon, authenticated, service_role;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

create table public.app_admins (email text primary key check (email = lower(email)));
alter table public.app_admins enable row level security;
revoke all on public.app_admins from anon, authenticated;
create function public.is_app_admin() returns boolean language sql stable security definer set search_path = public, auth as $$
    select exists (select 1 from auth.users u join public.app_admins a on a.email = lower(u.email)
                    where u.id = auth.uid() and u.email_confirmed_at is not null);
$$;
revoke all on function public.is_app_admin() from public, anon;
grant execute on function public.is_app_admin() to authenticated;

create function public.bh_norm(t text) returns text language sql stable set search_path = public, extensions, pg_temp as $$
    select btrim(regexp_replace(
        regexp_replace(
            regexp_replace(lower(extensions.unaccent(coalesce(t, ''))), '[^a-z0-9]+', ' ', 'g'),
            '\m(dr|dra|doctor|doctora|lic|mtro|mtra|clinica|clinicas|consultorio|centro|medico|medica|medicos|hospital|salud|grupo|especialidades|dental|dentista|odontologia|de|del|la|el|los|las|y|en|sa|cv|s|a|c|v|clinic|clinics|medical|center|centre|family|health|care|group|services|the|of|at|and|pllc|llc|pa|md|dds|inc)\M',
            ' ', 'g'),
        '\s+', ' ', 'g'));
$$;
create function public.bh_phone(t text) returns text language sql immutable as $$
    select nullif(right(regexp_replace(coalesce(t, ''), '\D', '', 'g'), 10), '');
$$;

create table public.providers (
    id uuid primary key default gen_random_uuid(), name text, specialty text[] default '{}', country text default 'MX', city text, region text,
    address text, lat double precision, lng double precision, phone text, email text, website text, languages text[],
    source text default 'doctoralia', status text default 'live', updated_at timestamptz, updated_by uuid,
    name_norm text, city_norm text, phone_norm text);
create function public.stub_providers_norm() returns trigger language plpgsql set search_path = public, extensions as $$
begin new.name_norm := public.bh_norm(new.name); new.city_norm := public.bh_norm(new.city); new.phone_norm := public.bh_phone(new.phone); return new; end $$;
create trigger providers_norm before insert or update on public.providers for each row execute function public.stub_providers_norm();
create index providers_name_norm_trgm on public.providers using gin (name_norm extensions.gin_trgm_ops);
create table public.provider_owners (provider_id uuid, user_id uuid);
create table public.doctoralia_doctors (doctoralia_id text primary key, name text, slug text, specializations text[], languages text[], provider_id uuid);
