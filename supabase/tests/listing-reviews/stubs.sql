-- The parts of production that 0099 leans on. auth.uid() reads a setting; functions copied (21 Dec 2026).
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
create function public._admin_guard() returns void language plpgsql stable security definer set search_path = public, auth as $$
begin
    if not public.is_app_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
end $$;
revoke all on function public._admin_guard() from public, anon, authenticated;
create table public.providers (
    id uuid primary key default gen_random_uuid(), name text not null, kind text, specialty text[] not null default '{general}', country text not null default 'MX',
    city text not null default 'Tijuana', address text not null default 'Calle 1', lat double precision not null default 32.5001, lng double precision not null default -117.0001,
    phone text, email text, website text, description text, source text default 'self', status text not null default 'pending',
    updated_at timestamptz, updated_by uuid, name_norm text, phone_norm text,
    region text generated always as (case when lng < -110 then 'sandiego-tijuana' else 'elpaso-juarez' end) stored);
grant select on public.providers to anon, authenticated;
create function public.providers_norm_trg() returns trigger language plpgsql as $$
begin
    new.name_norm := btrim(regexp_replace(regexp_replace(lower(extensions.unaccent('extensions.unaccent', new.name)), '\m(dr|dra|clinica|hospital)\M', ' ', 'g'), '[^a-z0-9]+', ' ', 'g'));
    new.phone_norm := right(regexp_replace(coalesce(new.phone, ''), '\D', '', 'g'), 10);
    return new;
end $$;
create trigger providers_norm before insert or update of name, phone on public.providers for each row execute function public.providers_norm_trg();
create table public.provider_owners (provider_id uuid references public.providers on delete cascade, user_id uuid references auth.users on delete cascade,
    role text not null default 'owner', created_at timestamptz not null default now(), primary key (provider_id, user_id));
create function public.manages_provider(target uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
    select exists (select 1 from public.provider_owners where provider_id = target and user_id = auth.uid()) $$;
create table public.leads (id serial primary key, clinic text, contact text, email text, phone text, specialty text, city text, message text, locale text, plan text);
create function public.bh_notify_new_listing() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_email text;
begin
    if new.source <> 'self' or new.status <> 'pending' then return new; end if;
    select email into v_email from auth.users where id = new.updated_by;
    insert into public.leads (clinic, message, plan) values (new.name,
        left(format(E'Self-serve listing pending review.\nprovider_id: %s\nSurvey answers: bh_responses where provider_id = ''%s''\nApprove: update providers set status = ''live'' where id = ''%s'';',
                    new.id, new.id, new.id), 2000), 'free-listing');
    return new;
end $$;
create trigger providers_notify_new_listing after insert on public.providers for each row execute function public.bh_notify_new_listing();
