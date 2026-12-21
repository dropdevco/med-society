\set ON_ERROR_STOP on
-- 0092 admin_claim_undo: undo an approval a person made. Runs after exercise.sql,
-- on listings of its own. Each check prints t; refused actions print a NOTICE.
\set U5 '''00000000-0000-4000-8000-0000000000a5'''
\set U6 '''00000000-0000-4000-8000-0000000000a6'''
\set U7 '''00000000-0000-4000-8000-0000000000a7'''
\set ADM '''00000000-0000-4000-8000-0000000000ad'''
\set P5 '''00000000-0000-4000-8000-0000000000b5'''
\set P6 '''00000000-0000-4000-8000-0000000000b6'''
\set C5 '''00000000-0000-4000-8000-0000000000c5'''

insert into auth.users (id, email, email_confirmed_at) values
  (:U5, 'equivocado@x.mx', now()), (:U6, 'amigo5@x.mx', now()), (:U7, 'real5@x.mx', now());
insert into public.providers (id, name, country, status) values
  (:P5, 'Clínica Cinco', 'MX', 'live'), (:P6, 'Clínica Seis', 'MX', 'live');
-- A reviewer approved U5 an hour ago (the trigger queues "approved" for the claimant).
insert into public.provider_claims (id, provider_id, user_id, status, claimant_role, legal_name, submitted_at,
                                    reviewed_by, reviewed_at, reviewer_checks, history) values
  (:C5, :P5, :U5, 'approved', 'owner', 'Persona Equivocada', now() - interval '2 hours',
   :ADM, now() - interval '1 hour', '{"id_matches_name": true, "credential_verified": true}', '[]');
insert into public.provider_owners (provider_id, user_id, role, created_at) values (:P5, :U5, 'owner', now() - interval '1 hour');
-- Since then U5 added U6, invited someone and linked a clinic. U7 is there by a person's decision.
insert into public.provider_owners (provider_id, user_id, role) values (:P5, :U6, 'staff'), (:P5, :U7, 'owner');
insert into public.provider_claims (provider_id, user_id, status, reviewed_by, history) values (:P5, :U7, 'approved', :ADM, '[]');
insert into public.provider_invites (provider_id, clinic_id, email, role, token_hash, invited_by) values
  (:P5, :P5, 'nuevo5@x.mx', 'staff', 'h5', :U5);
insert into public.clinic_practitioners (clinic_id, practitioner_id, managed) values (:P6, :P5, true);
select count(*) as emails_before from public.claim_emails where claim_id = :C5 \gset

set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000a6', false);
do $$ begin perform public.admin_claim_undo('00000000-0000-4000-8000-0000000000c5', 'not an admin trying this');
  raise exception 'non-admin undid'; exception when insufficient_privilege then raise notice 'ok: only admins undo a person''s approval'; end $$;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000ad', false);
do $$ begin perform public.admin_claim_undo('00000000-0000-4000-8000-0000000000c5', 'short');
  raise exception 'undo without a reason'; exception when invalid_parameter_value then raise notice 'ok: a person''s approval needs a reason to undo'; end $$;
do $$ begin perform public.admin_claim_undo('00000000-0000-4000-8000-0000000000c4', 'this one the rules approved');
  raise exception 'undid an auto-approval here'; exception when object_not_in_prerequisite_state then raise notice 'ok: auto-approvals use their own undo'; end $$;
do $$ begin perform public.admin_claim_undo('00000000-0000-4000-8000-0000000000c1', 'this one is waiting in the queue');
  raise exception 'undid a pending claim'; exception when object_not_in_prerequisite_state then raise notice 'ok: only approved claims are undone'; end $$;
select 'undo (person): back to pending' as check,
  public.admin_claim_undo(:C5, 'Phone call reached the claimant, not the clinic') ->> 'status' = 'pending' as ok;
reset role;
select 'undo (person): claimant and the staff they added are gone, the owner a person approved stays' as check,
  (select array_agg(user_id) from public.provider_owners where provider_id = :P5) = array[:U7::uuid] as ok;
select 'undo (person): their open invite is revoked' as check,
  (select revoked_at is not null from public.provider_invites where token_hash = 'h5') as ok;
select 'undo (person): the clinic link made since is gone' as check,
  not exists (select 1 from public.clinic_practitioners where :P5 in (clinic_id, practitioner_id)) as ok;
select 'undo (person): claim reset, reason in the note and history, documents kept a year' as check,
  (select status = 'pending' and reviewed_by is null and reviewed_at is null and reviewer_checks is null
          and history -> -1 ->> 'event' = 'approval_undone'
          and reviewer_note like '%Phone call reached the claimant%'
          and documents_keep_until > now() + interval '360 days'
     from public.provider_claims where id = :C5) as ok;
select 'undo (person): the team is told, the claimant is not re-sent "received"' as check,
  (select count(*) from public.claim_emails where claim_id = :C5) = :emails_before + 1
  and exists (select 1 from public.claim_emails where claim_id = :C5 and kind = 'team_new_claim')
  and not exists (select 1 from public.claim_emails where claim_id = :C5 and kind = 'claimant_received') as ok;
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000ad', false);
do $$ begin perform public.admin_claim_undo('00000000-0000-4000-8000-0000000000c5', 'trying the same undo twice');
  raise exception 'undid twice'; exception when object_not_in_prerequisite_state then raise notice 'ok: an undone approval cannot be undone again'; end $$;
reset role;
