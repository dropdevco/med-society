-- 0091 listing_has_team, with made-up listings. Each check prints t when it holds.
insert into auth.users (id) values ('00000000-0000-4000-8000-0000000000a1'), ('00000000-0000-4000-8000-0000000000a2');
insert into public.providers (id, name) values
  ('00000000-0000-4000-8000-0000000000b1', 'Owned listing'),
  ('00000000-0000-4000-8000-0000000000b2', 'Staff-only listing'),
  ('00000000-0000-4000-8000-0000000000b3', 'Nobody runs this');
insert into public.provider_owners (provider_id, user_id, role) values
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000a1', 'owner'),
  ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-4000-8000-0000000000a2', 'staff');

set role anon;
select 'anon: an owned listing has a team' as check, public.listing_has_team('00000000-0000-4000-8000-0000000000b1') as ok;
select 'anon: staff alone counts as a team' as check, public.listing_has_team('00000000-0000-4000-8000-0000000000b2') as ok;
select 'anon: a listing nobody runs has none' as check, not public.listing_has_team('00000000-0000-4000-8000-0000000000b3') as ok;
select 'anon: an unknown id has none' as check, not public.listing_has_team('00000000-0000-4000-8000-0000000000ff') as ok;
do $$ begin perform 1 from public.provider_owners;
  raise exception 'anon read provider_owners'; exception when insufficient_privilege then raise notice 'ok: anon still cannot read who'; end $$;
reset role;
select 'returns only a boolean' as check,
  (select prorettype = 'boolean'::regtype from pg_proc where proname = 'listing_has_team') as ok;
