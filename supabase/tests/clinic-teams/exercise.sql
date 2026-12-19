\set ON_ERROR_STOP on
-- Each check prints t; refused actions print a NOTICE.
\set CN '''00000000-0000-4000-8000-0000000000c1'''
\set DRG '''00000000-0000-4000-8000-0000000000c2'''
\set CS '''00000000-0000-4000-8000-0000000000c3'''
\set STAY '''00000000-0000-4000-8000-0000000000c4'''
\set ANA '''00000000-0000-4000-8000-0000000000d1'''
\set LUIS '''00000000-0000-4000-8000-0000000000d2'''
\set ROSA '''00000000-0000-4000-8000-0000000000d3'''

-- Backfill and suggestions (run by the migration).
select 'Google clinic, Doctoralia facility marked clinic' as check,
  (select count(*) from public.providers where id in (:CN, :CS) and kind = 'clinic') = 2 as ok;
select 'Dr. on Google, doctors and the stay left alone' as check,
  (select kind is null from public.providers where id = :DRG)
  and (select count(*) from public.providers where id in (:ANA, :LUIS, :ROSA) and kind is not null) = 0
  and (select kind = 'stay' from public.providers where id = :STAY) as ok;
select 'one suggestion: Rosa at Centro Médico Sur, from the exact name' as check,
  (select count(*) = 1 and bool_and(clinic_id = :CS and practitioner_id = :ROSA)
     from public.clinic_practitioner_suggestions) as ok;

set role authenticated;

-- Front desk (staff) of Clínica Norte.
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e2', false);
do $$ begin perform public.team_set_role('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000e2', 'owner');
  raise exception 'staff promoted themselves'; exception when insufficient_privilege then raise notice 'ok: staff cannot change roles'; end $$;
do $$ begin perform public.team_invite('00000000-0000-4000-8000-0000000000c1', 'boss@else.test', 'owner');
  raise exception 'staff invited an owner'; exception when insufficient_privilege then raise notice 'ok: staff cannot invite an owner'; end $$;
do $$ begin perform public.team_remove_member('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000e1');
  raise exception 'staff removed the owner'; exception when insufficient_privilege then raise notice 'ok: staff cannot remove an owner'; end $$;
select 'staff can invite staff' as check, (public.team_invite(:CN, 'nurse@clinica.test', 'staff'))->>'kind' = 'team' as ok;
select 'staff sees my_role staff' as check, (public.team_overview(:CN))->>'my_role' = 'staff' as ok;

select 'linking an unclaimed doctor is active but not managed' as check,
  public.practitioner_link(:CN, :ANA) = '{"status": "active", "managed": false}'::jsonb as ok;
select 'so the clinic cannot edit her listing' as check, not public.manages_provider(:ANA) as ok;
select 'linking a doctor who owns his listing waits for him' as check,
  (public.practitioner_link(:CN, :LUIS))->>'status' = 'pending' as ok;
select (public.practitioner_create(:CN, 'Dra. Nueva Cuatro', '{cardiology}'))->>'provider_id' as nueva \gset
select 'staff can edit the doctor the clinic created' as check, public.manages_provider(:'nueva') as ok;

reset role;
select 'a created doctor is managed and gets a doctor identity' as check,
  (select l.managed and dl.method = 'new_listing'
     from public.clinic_practitioners l join public.doctor_listings dl on dl.provider_id = l.practitioner_id
    where l.clinic_id = :CN and l.practitioner_id = :'nueva') as ok;
set role anon;
select 'clinic page shows active doctors only (Ana, Nueva; not pending Luis)' as check,
  (select jsonb_array_length(public.provider_team(:CN)->'practitioners')) = 2
  and not (public.provider_team(:CN)->'practitioners' @> jsonb_build_array(jsonb_build_object('id', :LUIS))) as ok;
select 'Ana''s page shows where she practises' as check,
  (public.provider_team(:ANA)->'clinics'->0->>'name') = 'Clínica Norte' as ok;
select 'roster carries no contact fields' as check,
  not (public.provider_team(:CN)::text ~ '"(phone|email|website)"') as ok;
do $$ begin perform 1 from public.clinic_practitioner_suggestions; raise exception 'anon read suggestions';
  exception when insufficient_privilege then raise notice 'ok: anon cannot read suggestions'; end $$;
do $$ begin perform public.team_overview('00000000-0000-4000-8000-0000000000c1'); raise exception 'anon read a team';
  exception when insufficient_privilege then raise notice 'ok: anon cannot read a team'; end $$;
reset role;

-- Owner invites Ana to claim her listing.
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e1', false);
select (public.team_invite(:CN, 'ana@doctor.test', 'owner', :ANA))->>'token' as tok \gset
select set_config('test.tok', :'tok', false) \g /dev/null
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e5', false);
do $$ begin perform public.invite_accept(current_setting('test.tok'));
  raise exception 'someone else used the link'; exception when insufficient_privilege then raise notice 'ok: the link only works for the invited e-mail'; end $$;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e4', false);
select 'accepting a doctor invite opens a claim' as check, (public.invite_accept(:'tok'))->>'status' = 'claim' as ok;
select 'opening it again is harmless' as check, (public.invite_accept(:'tok'))->>'status' = 'claim' as ok;
reset role;
select 'no owner row: ownership waits for review' as check,
  not exists (select 1 from public.provider_owners where provider_id = :ANA) as ok;
select 'the claim is incomplete and names the clinic' as check,
  (select status = 'incomplete' and history @> '[{"event": "invited_by_clinic", "note": "Clínica Norte"}]'::jsonb
     from public.provider_claims where provider_id = :ANA and user_id = '00000000-0000-4000-8000-0000000000e4') as ok;

-- Owner powers, kind switching, suggestions.
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e1', false);
select public.team_set_role(:CN, '00000000-0000-4000-8000-0000000000e2', 'owner') \g /dev/null
select 'owner can promote staff' as check,
  public.team_overview(:CN)->'members' @> '[{"email": "desk@clinica.test", "role": "owner"}]'::jsonb as ok;
select public.set_listing_kind(:CN, null) \g /dev/null
select 'owner can say the listing is not a clinic' as check, (select kind is null from public.providers where id = :CN) as ok;
do $$ begin perform public.set_listing_kind('00000000-0000-4000-8000-0000000000c4', 'clinic');
  raise exception 'owner changed a stay'; exception when insufficient_privilege then raise notice 'ok: a stay stays a stay'; end $$;
select 'the clinic sees Rosa as a suggestion' as check,
  jsonb_array_length(public.team_overview(:CS)->'suggestions') = 1 as ok;
select 'adding her links her straight away (unclaimed)' as check,
  (public.practitioner_link(:CS, :ROSA))->>'status' = 'active' as ok;
select 'and clears the suggestion' as check,
  jsonb_array_length(public.team_overview(:CS)->'suggestions') = 0 as ok;
select public.practitioner_link(:CN, :DRG) \g /dev/null
reset role;
select 'linking marks the listing a clinic again' as check,
  (select kind = 'clinic' from public.providers where id = :CN) as ok;

-- 0078: only a doctor's owner says yes or lets a clinic edit; "let it edit" is for one doctor's
-- own listing, from a live clinic; removing someone revokes the invites they sent.
\set PEND '''00000000-0000-4000-8000-0000000000c5'''
reset role;
select '0078 took "let it edit" off a clinic''s listing, and off a link from a clinic not live' as check,
  (select count(*) = 0 from public.clinic_practitioners where managed and practitioner_id in (:CN, :ROSA)) as ok;
select 'they stay linked' as check,
  (select count(*) = 2 from public.clinic_practitioners
    where (clinic_id, practitioner_id) in ((:CS::uuid, :CN::uuid), (:PEND::uuid, :ROSA::uuid))) as ok;
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-0000000000e6', 'desk@luis.test', now()),     -- front desk on Luis's own listing
  ('00000000-0000-4000-8000-0000000000e7', 'someone@new.test', now());   -- runs Clínica Pendiente, not yet reviewed
insert into public.provider_owners (provider_id, user_id, role) values
  (:LUIS, '00000000-0000-4000-8000-0000000000e6', 'staff'),
  (:PEND, '00000000-0000-4000-8000-0000000000e7', 'owner'),
  (:CS, '00000000-0000-4000-8000-0000000000e6', 'staff');
set role authenticated;

select set_config('test.uid', '00000000-0000-4000-8000-0000000000e7', false) \g /dev/null
do $$ begin perform public.practitioner_link('00000000-0000-4000-8000-0000000000c5', '00000000-0000-4000-8000-0000000000c1');
  raise exception 'a clinic not yet live asked for a link'; exception when insufficient_privilege then raise notice 'ok: a clinic waiting for review cannot ask anyone for a link'; end $$;

-- Clínica Norte's link to Luis waits for him (from the checks above). His front desk can't say yes for him.
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e6', false) \g /dev/null
do $$ begin perform public.practitioner_update_link('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d2', true, null);
  raise exception 'staff accepted a clinic'; exception when insufficient_privilege then raise notice 'ok: a doctor''s front desk cannot accept a clinic'; end $$;
do $$ begin perform public.practitioner_update_link('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d2', null, true);
  raise exception 'staff let a clinic edit'; exception when insufficient_privilege then raise notice 'ok: nor let it edit the doctor''s profile'; end $$;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e3', false) \g /dev/null
select public.practitioner_update_link(:CN, :LUIS, true, true) \g /dev/null
reset role;
select 'Luis, the owner, accepts and lets the clinic edit' as check,
  (select status = 'active' and managed from public.clinic_practitioners where clinic_id = :CN and practitioner_id = :LUIS) as ok;
set role authenticated;

-- A clinic's own listing can't be "edited by" another clinic, even by its owner.
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e1', false) \g /dev/null
do $$ begin perform public.practitioner_update_link('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000c3', true, true);
  raise exception 'a clinic let another edit it'; exception when invalid_parameter_value then raise notice 'ok: a clinic''s listing is never managed by another clinic'; end $$;

-- Luis's owner can't let a clinic that isn't published edit; the refusal has words of its own.
reset role;
insert into public.clinic_practitioners (clinic_id, practitioner_id, status, managed) values (:PEND, :LUIS, 'active', false);
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e3', false) \g /dev/null
do $$ begin perform public.practitioner_update_link('00000000-0000-4000-8000-0000000000c5', '00000000-0000-4000-8000-0000000000d2', null, true);
  raise exception 'a clinic not live was let edit'; exception when insufficient_privilege then
    if sqlerrm <> 'clinic_not_published' then raise; end if; raise notice 'ok: a clinic that isn''t published cannot be let edit'; end $$;
reset role;
delete from public.clinic_practitioners where clinic_id = :PEND and practitioner_id = :LUIS;
set role authenticated;

-- Someone removed from a team takes the invitations they sent with them.
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e6', false) \g /dev/null
select public.team_invite(:CS, 'second@luis.test', 'staff') \g /dev/null
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e1', false) \g /dev/null
select public.team_remove_member(:CS, '00000000-0000-4000-8000-0000000000e6') \g /dev/null
reset role;
select 'removing someone revokes the invitations they sent' as check,
  (select count(*) = 1 and bool_and(revoked_at is not null) from public.provider_invites
    where clinic_id = :CS and email = 'second@luis.test') as ok;

-- 0078, second review: front desk can't make a listing of their own one of the clinic's doctors,
-- nor stay one after being removed; and only an owner says what kind a listing is.
\set MINE '''00000000-0000-4000-8000-0000000000c6'''
reset role;
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-0000000000e8', 'desk2@sur.test', now());       -- front desk at Centro Médico Sur, runs a listing of their own
insert into public.providers (id, name, source, specialty, city, lat, lng, status) values
  (:MINE, 'Dr. Propio', 'self', '{general}', 'Tijuana', 32.5, -117.0, 'live');
insert into public.provider_owners (provider_id, user_id, role) values
  (:CS, '00000000-0000-4000-8000-0000000000e8', 'staff'),
  (:MINE, '00000000-0000-4000-8000-0000000000e8', 'owner');
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e8', false) \g /dev/null
do $$ begin perform public.practitioner_link('00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-0000000000c6');
  raise exception 'front desk added their own listing as a doctor'; exception when insufficient_privilege then raise notice 'ok: front desk cannot make a listing they run one of the clinic''s doctors'; end $$;
do $$ begin perform public.set_listing_kind('00000000-0000-4000-8000-0000000000c3', null);
  raise exception 'staff changed the kind'; exception when insufficient_privilege then raise notice 'ok: staff cannot say what kind the clinic is'; end $$;
-- The clinic's owner adds it, the listing's owner accepts: a doctor there, as before.
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e1', false) \g /dev/null
select public.practitioner_link(:CS, :MINE) \g /dev/null
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e8', false) \g /dev/null
select public.practitioner_update_link(:CS, :MINE, true, null) \g /dev/null
reset role;
select 'an owner of the clinic can add it, and its owner accepts' as check,
  (select status = 'active' from public.clinic_practitioners where clinic_id = :CS and practitioner_id = :MINE) as ok;
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e1', false) \g /dev/null
select public.team_remove_member(:CS, '00000000-0000-4000-8000-0000000000e8') \g /dev/null
reset role;
select 'removed from the team, the listing they alone run is no longer one of its doctors' as check,
  not exists (select 1 from public.clinic_practitioners where clinic_id = :CS and practitioner_id = :MINE) as ok;
select 'the clinic''s other doctors stay' as check,
  exists (select 1 from public.clinic_practitioners where clinic_id = :CS and practitioner_id = :ROSA) as ok;
-- Again, sharing the listing with a co-owner first (a second account of theirs): the link still goes.
insert into public.provider_owners (provider_id, user_id, role) values
  (:CS, '00000000-0000-4000-8000-0000000000e8', 'staff'),
  (:MINE, '00000000-0000-4000-8000-0000000000e5', 'owner');
insert into public.clinic_practitioners (clinic_id, practitioner_id, status, managed) values (:CS, :MINE, 'active', false);
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e1', false) \g /dev/null
select public.team_remove_member(:CS, '00000000-0000-4000-8000-0000000000e8') \g /dev/null
reset role;
select 'a co-owner on their listing doesn''t keep it one of the clinic''s doctors after they go' as check,
  not exists (select 1 from public.clinic_practitioners where clinic_id = :CS and practitioner_id = :MINE) as ok;
-- Naming someone who isn't on the team changes nothing: Rosa's listing has an owner who never joined.
insert into public.provider_owners (provider_id, user_id, role) values (:ROSA, '00000000-0000-4000-8000-0000000000e6', 'owner');
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000e1', false) \g /dev/null
select public.team_remove_member(:CS, '00000000-0000-4000-8000-0000000000e6') \g /dev/null
reset role;
select 'removing someone who isn''t on the team leaves their listings as the clinic''s doctors' as check,
  exists (select 1 from public.clinic_practitioners where clinic_id = :CS and practitioner_id = :ROSA and status = 'active') as ok;
