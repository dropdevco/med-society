-- Stand-ins for the production objects 0075 reads. Not production's definitions.
-- Synthetic rows only: no real patient, doctor or clinic.
create role anon; create role authenticated;
create table public.patient_inquiries (
    id          uuid primary key default gen_random_uuid(),
    created_at  timestamptz not null default now(),
    provider_id uuid,
    message     text not null default 'synthetic',
    status      text not null default 'new',
    replied_at  timestamptz
);
alter table public.patient_inquiries enable row level security;
revoke all on public.patient_inquiries from anon, authenticated;

-- a1: 3 of 3 answered inside a day → true
-- a2: 2 of 3 inside a day (third after 30 h) → true (two thirds)
-- a3: 1 of 3 inside a day → false
-- a4: only 2 questions, both answered in an hour → false (too few to say "usually")
-- a5: 3 answered fast but all older than 180 days → false
-- a6: 3 answered fast but sent under 24 h ago → false (cannot judge yet)
-- a7: 3 questions, 2 closed with no answer → false
-- a8: no questions at all → false
-- a9: 1 fast, 1 slow, 1 with replied_at before created_at (bad data) → false
--     (counting the bad one as fast would make it 2 of 3)
insert into public.patient_inquiries (provider_id, created_at, replied_at, status) values
  ('00000000-0000-0000-0000-0000000000a1', now() - interval '10 days', now() - interval '10 days' + interval '2 hours',  'replied'),
  ('00000000-0000-0000-0000-0000000000a1', now() - interval '20 days', now() - interval '20 days' + interval '20 hours', 'replied'),
  ('00000000-0000-0000-0000-0000000000a1', now() - interval '30 days', now() - interval '30 days' + interval '1 hour',   'closed'),
  ('00000000-0000-0000-0000-0000000000a2', now() - interval '10 days', now() - interval '10 days' + interval '3 hours',  'replied'),
  ('00000000-0000-0000-0000-0000000000a2', now() - interval '11 days', now() - interval '11 days' + interval '23 hours', 'replied'),
  ('00000000-0000-0000-0000-0000000000a2', now() - interval '12 days', now() - interval '12 days' + interval '30 hours', 'replied'),
  ('00000000-0000-0000-0000-0000000000a3', now() - interval '10 days', now() - interval '10 days' + interval '3 hours',  'replied'),
  ('00000000-0000-0000-0000-0000000000a3', now() - interval '11 days', now() - interval '11 days' + interval '3 days',   'replied'),
  ('00000000-0000-0000-0000-0000000000a3', now() - interval '12 days', null,                                            'contacted'),
  ('00000000-0000-0000-0000-0000000000a4', now() - interval '10 days', now() - interval '10 days' + interval '1 hour',   'replied'),
  ('00000000-0000-0000-0000-0000000000a4', now() - interval '11 days', now() - interval '11 days' + interval '1 hour',   'replied'),
  ('00000000-0000-0000-0000-0000000000a5', now() - interval '200 days', now() - interval '200 days' + interval '1 hour', 'replied'),
  ('00000000-0000-0000-0000-0000000000a5', now() - interval '210 days', now() - interval '210 days' + interval '1 hour', 'replied'),
  ('00000000-0000-0000-0000-0000000000a5', now() - interval '220 days', now() - interval '220 days' + interval '1 hour', 'replied'),
  ('00000000-0000-0000-0000-0000000000a6', now() - interval '2 hours',  now() - interval '1 hour',                      'replied'),
  ('00000000-0000-0000-0000-0000000000a6', now() - interval '3 hours',  now() - interval '2 hours',                     'replied'),
  ('00000000-0000-0000-0000-0000000000a6', now() - interval '4 hours',  now() - interval '3 hours',                     'replied'),
  ('00000000-0000-0000-0000-0000000000a7', now() - interval '10 days', now() - interval '10 days' + interval '1 hour',   'replied'),
  ('00000000-0000-0000-0000-0000000000a7', now() - interval '11 days', null,                                            'closed'),
  ('00000000-0000-0000-0000-0000000000a7', now() - interval '12 days', null,                                            'closed'),
  ('00000000-0000-0000-0000-0000000000a9', now() - interval '10 days', now() - interval '10 days' + interval '1 hour',   'replied'),
  ('00000000-0000-0000-0000-0000000000a9', now() - interval '11 days', now() - interval '11 days' + interval '3 days',   'replied'),
  ('00000000-0000-0000-0000-0000000000a9', now() - interval '12 days', now() - interval '13 days',                      'replied');
