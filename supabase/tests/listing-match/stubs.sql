-- The parts of production that bh_match_providers leans on. bh_norm and bh_phone copied from production (23 Dec 2026).
create role anon; create role authenticated; create role service_role;
create schema auth; create schema extensions;
create extension pg_trgm schema extensions; create extension unaccent schema extensions;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth, public, extensions to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated;
create table public.app_admins (email text primary key check (email = lower(email)));
create function public.is_app_admin() returns boolean language sql stable security definer set search_path = public, auth as $$
    select exists (select 1 from auth.users u join public.app_admins a on a.email = lower(u.email)
                    where u.id = auth.uid() and u.email_confirmed_at is not null) $$;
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
create function public.bh_phone(t text) returns text language sql immutable set search_path = pg_temp as $$
    select nullif(right(regexp_replace(coalesce(t, ''), '\D', '', 'g'), 10), '');
$$;

create table public.providers (
    id uuid primary key default gen_random_uuid(), name text not null, specialty text[] not null default '{general}',
    country text not null default 'MX', city text not null default 'Tijuana', address text not null default 'Calle 1',
    "imageUrl" text, phone text, email text, status text not null default 'live',
    name_norm text, city_norm text, phone_norm text);
-- As 0032 left it: a visitor reads listings but not their contact columns.
grant select (id, name, specialty, country, city, address, "imageUrl", status) on public.providers to anon, authenticated;
create function public.providers_norm_trg() returns trigger language plpgsql set search_path = public, extensions, pg_temp as $$
begin
    new.name_norm  := public.bh_norm(new.name);
    new.city_norm  := public.bh_norm(new.city);
    new.phone_norm := public.bh_phone(new.phone);
    return new;
end $$;
create trigger providers_norm before insert or update on public.providers for each row execute function public.providers_norm_trg();
create table public.provider_owners (provider_id uuid references public.providers on delete cascade, user_id uuid references auth.users on delete cascade,
    primary key (provider_id, user_id));
