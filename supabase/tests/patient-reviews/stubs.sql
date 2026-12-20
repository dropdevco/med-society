-- The little of Supabase that 0009, 0026 and 0090 need.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, is_anonymous boolean not null default false, created_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase hands every new table and function in public to the API roles; the migration has to take them back.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
-- Admins, as in 0026.
create table public.app_admins (email text primary key);
create function public.is_app_admin() returns boolean language sql stable security definer set search_path = public, auth as $$
    select exists (select 1 from auth.users u join public.app_admins a on a.email = lower(u.email) where u.id = auth.uid() and u.email_confirmed_at is not null)
$$;
-- Listings and who owns them (as 0003).
create table public.providers (id uuid primary key default gen_random_uuid(), name text not null, city text, country text, status text not null default 'live');
create table public.provider_owners (
    provider_id uuid not null references public.providers (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    role text not null default 'owner' check (role in ('owner', 'staff')),
    created_at timestamptz not null default now(),
    primary key (provider_id, user_id));
create function public.owns_provider(target uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
    select exists (select 1 from public.provider_owners where provider_id = target and user_id = auth.uid())
$$;
-- Test helpers: run a statement as the current role and say how it ended.
create schema t;
create function t.msg(q text) returns text language plpgsql as $$ begin execute q; return 'NO ERROR'; exception when others then return sqlerrm; end $$;
create function t.state(q text) returns text language plpgsql as $$ begin execute q; return 'NO ERROR'; exception when others then return sqlstate; end $$;
grant usage on schema t to anon, authenticated, service_role;
