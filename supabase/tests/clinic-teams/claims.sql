\set ON_ERROR_STOP on
-- 0085: a listing's phone and e-mail are its owner's; a claim never adds an owner beside one
-- without their say; check 3 can't go through contacts a person set; "verified doctor" means
-- a reviewed doctor claim. Runs after exercise.sql. Each check prints t; refusals print a NOTICE.
\set CN '''00000000-0000-4000-8000-0000000000c1'''
\set ANA '''00000000-0000-4000-8000-0000000000d1'''
\set CLEAN '''00000000-0000-4000-8000-0000000000c9'''
\set ADMIN '''00000000-0000-4000-8000-0000000000a1'''

reset role;
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-0000000000a1', 'reviewer@medsociety.test', now()),   -- MedSociety admin
  ('00000000-0000-4000-8000-0000000000e9', 'desk3@clinica.test', now()),         -- front desk at Clínica Norte
  ('00000000-0000-4000-8000-0000000000ea', 'claimant1@else.test', now()),
  ('00000000-0000-4000-8000-0000000000eb', 'claimant2@else.test', now()),
  ('00000000-0000-4000-8000-0000000000ec', 'claimant3@else.test', now());
insert into public.app_admins (email) values ('reviewer@medsociety.test');
insert into public.provider_owners (provider_id, user_id, role) values (:CN, '00000000-0000-4000-8000-0000000000e9', 'staff');
-- A listing from an import: nobody signed in, so its phone is the source's.
select set_config('test.uid', '', false) \g /dev/null
insert into public.providers (id, name, source, specialty, city, lat, lng, phone)
values (:CLEAN, 'Consultorio Importado', 'google', '{general}', 'Tijuana', 32.5, -117.0, '+526561230000');
select 'an imported listing''s phone is not marked as set by a person' as check,
  not exists (select 1 from public.provider_contact_doubts where provider_id = :CLEAN) as ok;
select 'who set a listing''s contact is not a column of the listing (provider_public returns every column)' as check,
  not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'providers' and column_name like 'contact_changed%') as ok;
select 'a listing a person edited before 0085 stays in doubt' as check,
  'edited_before_tracking' = any (public.claim_contact_doubts('00000000-0000-4000-8000-0000000000c8')) as ok;
update public.providers set updated_at = now() where id = '00000000-0000-4000-8000-0000000000cc';
select 'an edit after 0085 that leaves the contact alone is no doubt' as check,
  public.claim_contact_doubts('00000000-0000-4000-8000-0000000000cc') = '{}' as ok;
select 'a listing that had a team before 0085 stays in doubt, stamped or not' as check,
  'edited_before_tracking' = any (public.claim_contact_doubts('00000000-0000-4000-8000-0000000000cb')) as ok;

-- 1. Who changes a listing's phone and e-mail.
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e9', false) \g /dev/null
do $$ begin update public.providers set phone = '+526569999999' where id = '00000000-0000-4000-8000-0000000000c1';
  raise exception 'front desk changed the clinic phone'; exception when insufficient_privilege then
    if sqlerrm <> 'owner_only' then raise; end if; raise notice 'ok: front desk cannot change the clinic''s phone'; end $$;
do $$ begin update public.providers set email = 'me@else.test' where name = 'Dra. Nueva Cuatro';
  raise exception 'front desk changed a managed doctor''s e-mail'; exception when insufficient_privilege then
    if sqlerrm <> 'owner_only' then raise; end if; raise notice 'ok: nor the e-mail of a doctor listing the clinic manages'; end $$;
update public.providers set name = 'Clínica Norte' where id = :CN;
select 'front desk can still edit the rest of the profile' as check, true as ok;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e1', false) \g /dev/null
update public.providers set phone = '+526561112233' where id = :CN;
update public.providers set phone = '+526561112244' where name = 'Dra. Nueva Cuatro';
-- A doctor profile the clinic creates now copies the clinic's phone: set by a person.
select public.practitioner_create(:CN, 'Dr. Otro Cinco', '{general}') \g /dev/null
reset role;
select 'a doctor profile created with the clinic''s phone is marked as set by a person' as check,
  (select p.phone = '+526561112233' and d.set_by = '00000000-0000-4000-8000-0000000000e1'
     from public.providers p join public.provider_contact_doubts d on d.provider_id = p.id where p.name = 'Dr. Otro Cinco') as ok;
select 'the owner changes the clinic''s phone, and the change is recorded' as check,
  (select p.phone = '+526561112233' and d.set_by = '00000000-0000-4000-8000-0000000000e1'
     from public.providers p join public.provider_contact_doubts d on d.provider_id = p.id where p.id = :CN) as ok;
select 'an owner of the clinic changes the phone of a doctor profile it manages that nobody owns yet' as check,
  (select phone = '+526561112244' from public.providers where name = 'Dra. Nueva Cuatro') as ok;

-- Claims to review (as claim_submit would leave them).
insert into public.provider_claims (provider_id, user_id, status, claimant_role) values
  (:CLEAN, '00000000-0000-4000-8000-0000000000ea', 'pending', 'doctor'),
  (:ANA,   '00000000-0000-4000-8000-0000000000eb', 'pending', 'doctor'),
  (:CN,    '00000000-0000-4000-8000-0000000000ec', 'pending', 'owner');
-- And one approved the old way, before review existed (0005): no role, no reviewer.
insert into public.provider_claims (provider_id, user_id, status, reviewed_at)
values (:CLEAN, '00000000-0000-4000-8000-0000000000e5', 'approved', now());

select set_config('test.uid', '00000000-0000-4000-8000-0000000000a1', false) \g /dev/null
select set_config('test.c_clean', (select id::text from public.provider_claims where provider_id = '00000000-0000-4000-8000-0000000000c9' and user_id = '00000000-0000-4000-8000-0000000000ea'), false) \g /dev/null
select set_config('test.c_ana', (select id::text from public.provider_claims where provider_id = '00000000-0000-4000-8000-0000000000d1' and user_id = '00000000-0000-4000-8000-0000000000eb'), false) \g /dev/null
select set_config('test.c_cn', (select id::text from public.provider_claims where provider_id = '00000000-0000-4000-8000-0000000000c1' and user_id = '00000000-0000-4000-8000-0000000000ec'), false) \g /dev/null
set role authenticated;

-- 3. Check 3.
select 'an imported listing''s own phone can confirm a claim' as check,
  (public.admin_claim_contact_check(current_setting('test.c_clean')::uuid)) @> '{"contact_trusted": true, "has_team": false}' as ok;
select 'a listing linked to a clinic can''t' as check,
  (public.admin_claim_contact_check(current_setting('test.c_ana')::uuid)) @> '{"contact_trusted": false, "doubts": ["linked_to_a_clinic"]}' as ok;
select 'nor one whose phone a person changed' as check,
  (public.admin_claim_contact_check(current_setting('test.c_cn')::uuid)) @> '{"contact_trusted": false, "doubts": ["set_by_a_person"]}' as ok;
do $$ begin perform public.admin_claim_decide(current_setting('test.c_ana')::uuid, 'approve', null, null,
    '{"id_matches_name": true, "credential_verified": true, "contact_confirmed": true}');
  raise exception 'approved through a clinic-linked phone'; exception when invalid_parameter_value then raise notice 'ok: check 3 through a clinic-linked listing is refused'; end $$;
do $$ begin perform public.admin_claim_decide(current_setting('test.c_ana')::uuid, 'approve', null, 'too short',
    '{"id_matches_name": true, "credential_verified": true, "video_call_verified": true}');
  raise exception 'approved without saying how'; exception when invalid_parameter_value then raise notice 'ok: a video call needs a note saying how it went'; end $$;
select public.admin_claim_decide(current_setting('test.c_ana')::uuid, 'approve', null,
    'Video call 15 Dec, held her INE and cédula to the camera; matches.',
    '{"id_matches_name": true, "credential_verified": true, "video_call_verified": true}') \g /dev/null
select public.admin_claim_decide(current_setting('test.c_clean')::uuid, 'approve', null, null,
    '{"id_matches_name": true, "credential_verified": true, "contact_confirmed": true}') \g /dev/null

-- 2. A second owner only with the first one's agreement.
do $$ begin perform public.admin_claim_decide(current_setting('test.c_cn')::uuid, 'approve', null,
    'Video call 15 Dec with the claimant and their documents.',
    '{"id_matches_name": true, "credential_verified": true, "video_call_verified": true}');
  raise exception 'added an owner beside the owner'; exception when invalid_parameter_value then raise notice 'ok: a claim on a listing with an owner needs that owner''s agreement'; end $$;
select public.admin_claim_decide(current_setting('test.c_cn')::uuid, 'approve', null,
    'Owner (owner@clinica.test) agreed by phone 15 Dec; video call with the claimant.',
    '{"id_matches_name": true, "credential_verified": true, "video_call_verified": true, "existing_owner_consent": true}') \g /dev/null
reset role;
select 'with it on record, the claimant becomes an owner' as check,
  exists (select 1 from public.provider_owners where provider_id = :CN and user_id = '00000000-0000-4000-8000-0000000000ec' and role = 'owner') as ok;
select 'the review keeps why check 3 could not use the listing''s contacts' as check,
  (select reviewer_checks -> 'contact_doubts' = '["linked_to_a_clinic"]' from public.provider_claims where id = current_setting('test.c_ana')::uuid) as ok;

-- Unlinking doesn't clear the doubt: the clinic's staff could still answer that phone.
delete from public.clinic_practitioners where practitioner_id = :ANA;
select 'a doctor listing unlinked from its clinic stays in doubt' as check,
  'linked_to_a_clinic' = any (public.claim_contact_doubts(:ANA)) as ok;
-- An admin changing a contact isn't recorded as a doubt (and isn't refused).
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000a1', false) \g /dev/null
update public.providers set email = 'consultorio@importado.test' where id = :CLEAN;
reset role;
select 'an admin''s change to a contact is allowed and adds no doubt' as check,
  (select email = 'consultorio@importado.test' from public.providers where id = :CLEAN)
  and not exists (select 1 from public.provider_contact_doubts where provider_id = :CLEAN) as ok;
-- A listing whose team is front desk only: a claimant still needs someone on it to agree.
insert into public.providers (id, name, source, specialty, city, lat, lng, phone)
values ('00000000-0000-4000-8000-0000000000ca', 'Solo Recepción', 'google', '{general}', 'Tijuana', 32.5, -117.0, '+526561239999');
insert into public.provider_owners (provider_id, user_id, role) values ('00000000-0000-4000-8000-0000000000ca', '00000000-0000-4000-8000-0000000000e9', 'staff');
insert into public.provider_claims (provider_id, user_id, status, claimant_role)
values ('00000000-0000-4000-8000-0000000000ca', '00000000-0000-4000-8000-0000000000eb', 'pending', 'owner');
select set_config('test.c_staff', (select id::text from public.provider_claims where provider_id = '00000000-0000-4000-8000-0000000000ca'), false) \g /dev/null
set role authenticated;
select 'the review screen says the listing already has a team' as check,
  (public.admin_claim_contact_check(current_setting('test.c_staff')::uuid)) @> '{"contact_trusted": true, "has_team": true}' as ok;
do $$ begin perform public.admin_claim_decide(current_setting('test.c_staff')::uuid, 'approve', null, null,
    '{"id_matches_name": true, "credential_verified": true, "contact_confirmed": true}');
  raise exception 'became owner over a front desk'; exception when invalid_parameter_value then
    if sqlerrm <> 'owner_consent_required' then raise; end if; raise notice 'ok: a listing run by front desk only still needs someone on it to agree'; end $$;
reset role;

-- 4. Verified doctor.
select 'a doctor claim approved after review makes a verified doctor' as check,
  public.verified_doctor(:CLEAN, '00000000-0000-4000-8000-0000000000ea') as ok;
select 'a claim approved before review existed does not' as check,
  not public.verified_doctor(:CLEAN, '00000000-0000-4000-8000-0000000000e5') as ok;
select 'nor does an owner claim' as check,
  not public.verified_doctor(:CN, '00000000-0000-4000-8000-0000000000ec') as ok;
select 'nor a doctor claim on a clinic''s listing' as check,
  not exists (select 1 from public.provider_claims c where c.claimant_role = 'doctor' and c.status = 'approved'
               and public.verified_doctor(c.provider_id, c.user_id) and c.provider_id in (select id from public.providers where kind is not null)) as ok;
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000ea', false) \g /dev/null
select 'a doctor sees the listings they are verified on' as check,
  array(select public.my_verified_doctor_listings()) = array['00000000-0000-4000-8000-0000000000c9']::uuid[] as ok;
do $$ begin perform public.verified_doctor('00000000-0000-4000-8000-0000000000c9', '00000000-0000-4000-8000-0000000000ea');
  raise exception 'anyone can ask about anyone'; exception when insufficient_privilege then raise notice 'ok: nobody asks whether someone else is a verified doctor'; end $$;
do $$ begin perform public.admin_claim_contact_check(current_setting('test.c_cn')::uuid);
  raise exception 'a non-admin read the review check'; exception when insufficient_privilege then raise notice 'ok: only MedSociety''s admins see the review check'; end $$;
do $$ begin perform 1 from public.provider_contact_doubts;
  raise exception 'a user read the doubts'; exception when insufficient_privilege then raise notice 'ok: nobody reads who changed a contact from the browser'; end $$;
reset role;
delete from public.provider_owners where provider_id = :CLEAN and user_id = '00000000-0000-4000-8000-0000000000ea';
select 'a doctor removed from their listing is no longer its verified doctor' as check,
  not public.verified_doctor(:CLEAN, '00000000-0000-4000-8000-0000000000ea') as ok;
