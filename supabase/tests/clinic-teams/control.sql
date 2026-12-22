\set ON_ERROR_STOP on
-- 0095: a doctor who becomes the first owner of their listing takes back sole control.
-- Runs after exercise.sql and claims.sql. Each check prints t; refusals print a NOTICE.
\set CN '''00000000-0000-4000-8000-0000000000c1'''
\set CS '''00000000-0000-4000-8000-0000000000c3'''
\set DOC '''00000000-0000-4000-8000-0000000000f8'''
\set DOC_DESK '''00000000-0000-4000-8000-0000000000f9'''
\set COOWNER '''00000000-0000-4000-8000-0000000000fa'''
\set CLINIC_OWNER '''00000000-0000-4000-8000-0000000000e1'''
\set CLINIC_DESK '''00000000-0000-4000-8000-0000000000e9'''

reset role;
-- As production: row security on listings, so 0020b's update policy decides whose saves count.
alter table public.providers enable row level security;
create policy "Public can read providers" on public.providers for select to anon, authenticated using (status = 'live');
insert into auth.users (id, email, email_confirmed_at) values
  (:DOC, 'control@doctor.test', now()), (:DOC_DESK, 'desk@control.test', now()), (:COOWNER, 'second@control.test', now());

-- The clinic makes the doctor's profile and edits it; a second clinic only lists them.
set role authenticated;
select set_config('test.uid', :CLINIC_OWNER, false) \g /dev/null
select (public.practitioner_create(:CN, 'Dra. Control Seis', '{general}'))->>'provider_id' as p \gset
select public.practitioner_link(:CS, :'p') \g /dev/null
select set_config('test.uid', :CLINIC_DESK, false) \g /dev/null
update public.providers set name = 'Dra. Control Seis B' where id = :'p';
reset role;
select 'before: the clinic''s front desk edits the profile the clinic made' as check,
  (select name = 'Dra. Control Seis B' from public.providers where id = :'p') as ok;

-- A manager's claim adds staff, not an owner: nothing changes yet.
reset role;
insert into public.provider_owners (provider_id, user_id, role) values (:'p', :DOC_DESK, 'staff');
select 'the doctor''s front desk joining first changes nothing' as check,
  (select managed from public.clinic_practitioners where clinic_id = :CN and practitioner_id = :'p') as ok;

-- The doctor becomes the owner.
insert into public.provider_owners (provider_id, user_id, role) values (:'p', :DOC, 'owner');
select 'the doctor owns it: no clinic edits it any more' as check,
  not exists (select 1 from public.clinic_practitioners where practitioner_id = :'p' and managed) as ok;
select 'both clinics still list the doctor' as check,
  (select count(*) = 2 from public.clinic_practitioners where practitioner_id = :'p' and status = 'active') as ok;
select 'the doctor is still on the clinic''s public page' as check,
  public.provider_team(:CN)->'practitioners' @> jsonb_build_array(jsonb_build_object('id', :'p')) as ok;
select 'other doctors'' profiles the clinic made stay its to edit' as check,
  exists (select 1 from public.clinic_practitioners where clinic_id = :CN and managed) as ok;

-- Through the real policy, as the clinic: its owner and its front desk change nothing.
set role authenticated;
select set_config('test.uid', :CLINIC_OWNER, false) \g /dev/null
select 'the clinic''s owner may no longer edit' as check, not public.manages_provider(:'p') as ok;
update public.providers set name = 'Changed by the clinic' where id = :'p';
select set_config('test.uid', :CLINIC_DESK, false) \g /dev/null
select 'nor its front desk' as check, not public.manages_provider(:'p') as ok;
update public.providers set name = 'Changed by the front desk' where id = :'p';
reset role;
select 'and their saves change nothing' as check, (select name = 'Dra. Control Seis B' from public.providers where id = :'p') as ok;

-- Only the doctor lets the clinic back in.
select set_config('test.p', :'p', false) \g /dev/null
set role authenticated;
select set_config('test.uid', :CLINIC_OWNER, false) \g /dev/null
do $$ begin perform public.practitioner_update_link('00000000-0000-4000-8000-0000000000c1', current_setting('test.p')::uuid, null, true);
  raise exception 'the clinic let itself back in'; exception when insufficient_privilege then raise notice 'ok: the clinic cannot let itself back in'; end $$;
select set_config('test.uid', :DOC_DESK, false) \g /dev/null
do $$ begin perform public.practitioner_update_link('00000000-0000-4000-8000-0000000000c1', current_setting('test.p')::uuid, null, true);
  raise exception 'the doctor''s front desk let the clinic in'; exception when insufficient_privilege then raise notice 'ok: nor can the doctor''s front desk'; end $$;
select set_config('test.uid', :CLINIC_OWNER, false) \g /dev/null
select public.practitioner_unlink(:CN, :'p') \g /dev/null
select public.practitioner_link(:CN, :'p') \g /dev/null
reset role;
select 'removing and adding the doctor again is no way round it: it waits for them, without editing' as check,
  (select status = 'pending' and not managed from public.clinic_practitioners where clinic_id = :CN and practitioner_id = :'p') as ok;
set role authenticated;
select set_config('test.uid', :DOC, false) \g /dev/null
select public.practitioner_update_link(:CN, :'p', true, true) \g /dev/null
select set_config('test.uid', :CLINIC_DESK, false) \g /dev/null
update public.providers set name = 'Dra. Control Seis C' where id = :'p';
reset role;
select 'the doctor accepts and lets the clinic edit: it can' as check,
  (select name = 'Dra. Control Seis C' from public.providers where id = :'p') as ok;

-- A choice the doctor made is not undone by a co-owner joining, nor by the doctor's row being written again.
reset role;
insert into public.provider_owners (provider_id, user_id, role) values (:'p', :COOWNER, 'owner');
insert into public.provider_owners (provider_id, user_id, role) values (:'p', :DOC, 'owner') on conflict do nothing;
select 'a second owner joining keeps the doctor''s choice' as check,
  (select managed from public.clinic_practitioners where clinic_id = :CN and practitioner_id = :'p') as ok;

-- Someone made owner by a change of role counts too.
set role authenticated;
select set_config('test.uid', :CLINIC_OWNER, false) \g /dev/null
select (public.practitioner_create(:CN, 'Dr. Control Siete', '{general}'))->>'provider_id' as p7 \gset
reset role;
insert into public.provider_owners (provider_id, user_id, role) values (:'p7', :DOC, 'staff');
update public.provider_owners set role = 'owner' where provider_id = :'p7' and user_id = :DOC;
select 'staff made the first owner takes control too' as check,
  (select not managed from public.clinic_practitioners where clinic_id = :CN and practitioner_id = :'p7') as ok;

-- A clinic's own listing getting an owner leaves the doctors it edits alone.
insert into public.provider_owners (provider_id, user_id, role) values (:CN, :COOWNER, 'owner');
select 'a new owner of the clinic changes nothing for the doctors it edits' as check,
  exists (select 1 from public.clinic_practitioners where clinic_id = :CN and managed) as ok;
select 'nobody can call the trigger''s function' as check,
  not has_function_privilege('authenticated', 'public.provider_owners_first_owner()', 'execute')
  and not has_function_privilege('anon', 'public.provider_owners_first_owner()', 'execute') as ok;
