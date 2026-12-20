-- Stand-ins for the production tables 0086 and 0087 use. Not production's definitions.
-- Synthetic rows only: no real doctor, clinic, licence number or account.
-- run.sh adds the real functions from the migrations that define them.
create role anon; create role authenticated; create role service_role;
create schema auth; create schema extensions;
create extension unaccent schema extensions;
grant usage on schema auth, public to anon, authenticated, service_role;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant execute on function auth.uid() to anon, authenticated, service_role;
create table public.app_admins (email text primary key);
create table public.providers (
    id uuid primary key, name text not null, city text, country text not null default 'MX', kind text,
    status text not null default 'live', source text,
    tier text not null default 'basic', promoted boolean not null default false,
    verified boolean not null default false, verified_base boolean, licensed boolean not null default false);
create table public.provider_owners (provider_id uuid references public.providers (id), user_id uuid references auth.users (id), role text, primary key (provider_id, user_id));
create table public.clinic_practitioners (clinic_id uuid references public.providers (id), practitioner_id uuid references public.providers (id), status text default 'active');
create table public.provider_subscriptions (
    id uuid primary key default gen_random_uuid(), provider_id uuid not null references public.providers (id),
    plan text not null, status text not null default 'active', paid_through timestamptz);
create table public.provider_claims (
    id uuid primary key, provider_id uuid references public.providers (id), user_id uuid references auth.users (id),
    status text not null default 'pending', claimant_role text, legal_name text, cedula text, npi text,
    review_note text, reviewer_note text, reviewer_checks jsonb, reviewed_by uuid references auth.users (id),
    reviewed_at timestamptz, history jsonb not null default '[]');
create table public.directory_changes (id bigint generated always as identity primary key, at timestamptz not null default now());
-- As in production: an owner may write the name, never the badge.
grant select on public.providers to anon, authenticated;
grant update (name) on public.providers to authenticated;
grant select, insert, update, delete on public.providers to service_role;

create function public.u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
insert into auth.users values
  (public.u(901), 'checker@example.com', now()), (public.u(902), 'backup@example.com', now()), (public.u(903), 'doctor@example.com', now());
insert into public.app_admins values ('checker@example.com'), ('backup@example.com');
insert into public.providers (id, name, country, kind, tier, promoted, verified, verified_base, licensed) values
  (public.u(1),  'Dra. Ana Prueba Uno',       'MX', null,     'basic',    false, false, null,  true),
  (public.u(2),  'Dr. Paga Plan Dos',         'MX', null,     'promoted', true,  true,  false, true),
  (public.u(3),  'Clínica Plan Tres',         'MX', 'clinic', 'featured', true,  true,  false, false),
  (public.u(4),  'Clínica Con Doctores',      'MX', null,     'basic',    false, false, null,  false),
  (public.u(5),  'Dr. Reclama Cinco',         'MX', null,     'basic',    false, false, null,  true),
  (public.u(6),  'Dr. US Six',                'US', null,     'basic',    false, false, null,  false),
  (public.u(7),  'Dr. Aprobado Antes',        'MX', null,     'basic',    false, false, null,  true),
  (public.u(8),  'Dr. Compra Ocho',           'MX', null,     'basic',    false, false, null,  true),
  (public.u(9),  'Dr. Plan Vencido',          'MX', null,     'promoted', true,  true,  true,  true),
  (public.u(10), 'Clínica Reclamada',         'MX', null,     'basic',    false, false, null,  false),
  (public.u(11), 'Dr. Automático Once',       'MX', null,     'basic',    false, false, null,  true),
  (public.u(12), 'Dr. Rechazado Doce',        'MX', null,     'basic',    false, false, null,  true);
insert into public.clinic_practitioners values (public.u(4), public.u(1), 'active');
insert into public.provider_subscriptions (provider_id, plan, status, paid_through) values
  (public.u(2), 'promoted', 'active', now() + interval '20 days'), (public.u(3), 'featured', 'comp', null);
insert into public.provider_claims (id, provider_id, user_id, status, claimant_role, legal_name, cedula, npi, reviewer_checks, reviewed_by, reviewed_at) values
  (public.u(105), public.u(5),  public.u(903), 'pending',  'doctor', 'Reclama Cinco Pérez', '1234567', null, null, null, null),
  (public.u(106), public.u(6),  public.u(903), 'pending',  'doctor', 'US Six',              null, '1234567893', null, null, null),
  (public.u(107), public.u(7),  public.u(903), 'approved', 'doctor', 'Aprobado Antes',      '7654321', null, '{"credential_verified": true}', public.u(902), now() - interval '15 days'),
  (public.u(102), public.u(2),  public.u(903), 'approved', 'doctor', 'Paga Plan Dos',       '2222222', null, '{"credential_verified": true}', public.u(902), now() - interval '15 days'),
  (public.u(110), public.u(10), public.u(903), 'pending',  'owner',  'Dueña Clínica',       null, null, null, null, null),
  (public.u(111), public.u(11), public.u(903), 'pending',  'doctor', 'Automático Once',     '1111111', null, null, null, null),
  (public.u(112), public.u(12), public.u(903), 'pending',  'doctor', 'Rechazado Doce',      '1212121', null, null, null, null);
