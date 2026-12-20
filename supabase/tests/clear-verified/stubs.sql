-- Stand-ins for the production tables 0084 reads and writes. Not production's definitions.
-- Synthetic rows only: no real doctor or clinic. run.sh adds the real billing
-- functions (0029), the directory trigger (0079) and the language trigger (0004).
create role anon; create role authenticated; create role service_role;
create table public.providers (
    id uuid primary key, name text not null, status text not null default 'live', region text, source text,
    tier text not null default 'basic' check (tier in ('basic', 'promoted', 'featured')),
    promoted boolean not null default false,
    verified boolean not null default false, verified_base boolean, licensed boolean not null default false,
    languages text[] not null default '{es}', languages_confirmed boolean not null default false);
create table public.provider_subscriptions (
    id uuid primary key default gen_random_uuid(),
    provider_id uuid not null references public.providers (id), plan text not null,
    status text not null default 'active', paid_through timestamptz);
create table public.directory_changes (id bigint generated always as identity primary key, at timestamptz not null default now());

insert into public.providers (id, name, status, region, source, tier, promoted, verified, verified_base, licensed) values
  ('00000000-0000-0000-0000-000000000001', 'Imported, live',            'live',   'sandiego-tijuana', 'doctoralia', 'basic',    false, true,  null,  true),
  ('00000000-0000-0000-0000-000000000002', 'Imported, hidden',          'hidden', 'sandiego-tijuana', 'doctoralia', 'basic',    false, true,  null,  true),
  ('00000000-0000-0000-0000-000000000003', 'Added by hand',             'live',   'elpaso-juarez',    'outreach',   'basic',    false, true,  null,  true),
  ('00000000-0000-0000-0000-000000000004', 'Licensed, never verified',  'live',   'elpaso-juarez',    'doctoralia', 'basic',    false, false, null,  true),
  ('00000000-0000-0000-0000-000000000005', 'Neither',                   'live',   'elpaso-juarez',    'google',     'basic',    false, false, null,  false),
  ('00000000-0000-0000-0000-000000000006', 'Paying, Promoted',          'live',   'elpaso-juarez',    'doctoralia', 'promoted', true,  true,  false, true),
  ('00000000-0000-0000-0000-000000000007', 'Complimentary, Featured',   'live',   'elpaso-juarez',    'self',       'featured', true,  true,  false, false),
  ('00000000-0000-0000-0000-000000000008', 'Paid, tier not caught up',  'live',   'sandiego-tijuana', 'doctoralia', 'basic',    false, true,  null,  true),
  ('00000000-0000-0000-0000-000000000009', 'Plan ran out long ago',     'live',   'sandiego-tijuana', 'doctoralia', 'basic',    false, true,  false, true),
  ('00000000-0000-0000-0000-000000000010', 'Imported, subscribes later','live',   'sandiego-tijuana', 'doctoralia', 'basic',    false, true,  null,  true);
insert into public.provider_subscriptions (provider_id, plan, status, paid_through) values
  ('00000000-0000-0000-0000-000000000006', 'promoted', 'active', now() + interval '20 days'),
  ('00000000-0000-0000-0000-000000000007', 'featured', 'comp',   null),
  ('00000000-0000-0000-0000-000000000008', 'promoted', 'active', now() + interval '20 days'),
  ('00000000-0000-0000-0000-000000000009', 'promoted', 'lapsed', now() - interval '60 days');
