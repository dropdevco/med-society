\set ON_ERROR_STOP on
-- Each check prints t; refused actions print a NOTICE. Made-up people only.
\set DOC '''00000000-0000-4000-8000-0000000000a1'''
\set PAL '''00000000-0000-4000-8000-0000000000a2'''
\set DOC2 '''00000000-0000-4000-8000-0000000000a3'''
\set ADM '''00000000-0000-4000-8000-0000000000ad'''
\set P1 '''00000000-0000-4000-8000-0000000000b1'''
\set P2 '''00000000-0000-4000-8000-0000000000b2'''
insert into auth.users (id, email, email_confirmed_at) values
  (:DOC, 'contacto@clinicaejemplo.mx', now()), (:PAL, 'amigo@otro.mx', now()),
  (:DOC2, 'dr@segundo.mx', now()), (:ADM, 'admin@medsociety.test', now());
insert into public.app_admins values ('admin@medsociety.test');
select to_regprocedure('public.verified_doctor(uuid, uuid)') is not null as has85 \gset
insert into public.providers (id, name, country, status, website) values
  (:P1, 'Dra. María Ejemplo', 'MX', 'live', 'https://clinicaejemplo.mx'), (:P2, 'Dr. Juan Segundo', 'MX', 'live', 'https://segundo.mx');
insert into public.doctors (id, display_name) values
  ('00000000-0000-4000-8000-0000000000d1', 'Dra. María Ejemplo'), ('00000000-0000-4000-8000-0000000000d2', 'Dr. Juan Segundo');
insert into public.doctor_cedulas (cedula, doctor_id, first_source, verified_by) values
  ('1234567', '00000000-0000-4000-8000-0000000000d1', 'doctoralia', 'source_published'),
  ('7654321', '00000000-0000-4000-8000-0000000000d2', 'doctoralia', 'source_published');
insert into public.doctor_listings (doctor_id, provider_id, method) values
  ('00000000-0000-4000-8000-0000000000d1', :P1, 'cedula'), ('00000000-0000-4000-8000-0000000000d2', :P2, 'cedula');
insert into storage.objects (bucket_id, name)
  select 'claim-documents', u || '/' || p || '/' || f from (values (:DOC, :P1), (:DOC2, :P2)) v (u, p), unnest(array['id.jpg', 'ced.jpg']) f;
create function pg_temp.docs(u text, p text) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('kind', 'government_id', 'path', u || '/' || p || '/id.jpg'),
                           jsonb_build_object('kind', 'cedula', 'path', u || '/' || p || '/ced.jpg')) $$;
create function pg_temp.judge(p uuid, d text, why jsonb default '[]') returns text language sql as $$
  select public.claim_auto_record(c.id, c.submitted_at, 'on', 'test', d, '[]', why, '{}', 10) ->> 'status' from public.provider_claims c where c.provider_id = p $$;
create function pg_temp.mail(p uuid) returns text[] language sql as $$
  select array_agg(e.kind order by e.created_at, e.kind) from public.claim_emails e join public.provider_claims c on c.id = e.claim_id where c.provider_id = p and e.sent_at is null $$;

-- ── A clear case: submit, approved by the rules, e-mails, the doctor edits ──
select set_config('test.uid', :DOC, false);
select 'submit: the real function takes the claim' as check,
  public.claim_submit(p_provider => :P1, p_role => 'doctor', p_legal_name => 'María Ejemplo', p_phone => '6561234567', p_cedula => '1234567',
                      p_documents => pg_temp.docs(:DOC, :P1), p_consent => true) ->> 'status' = 'pending' as ok;
select 'submit: "received" to the doctor and "new claim" to the team are queued' as check, pg_temp.mail(:P1) = array['claimant_received', 'team_new_claim'] as ok;
select 'facts: built from a real claim, nothing decided by a person' as check,
  f #>> '{claim,role}' = 'doctor' and f #>> '{claim,cedula}' = '1234567' and f #> '{claim,documents}' @> '["government_id","cedula"]'
  and (f #>> '{registry,doctorsLinked}')::int = 1 and (f #>> '{listing,domainShared}')::int = 1 and not (f #>> '{claim,personDecided}')::boolean
  and f #> '{listing,contactDoubts}' = '[]' as ok
  from (select public.claim_auto_facts(id) f from public.provider_claims where provider_id = :P1) x;
select 'rules approve' as check, pg_temp.judge(:P1, 'approve') = 'approved' as ok;
select 'approved: "approved" to the doctor, the result to the team, nothing else' as check, pg_temp.mail(:P1) = array['claimant_approved', 'team_auto_approved'] as ok;
select 'approved: the doctor may edit the listing' as check, public.manages_provider(:P1) as ok;
-- Verified means a named person checked the licence (ADR 0005, 0086): the rules are not a person.
select 'approved by the rules: no licence check is stored and no Verified badge shows' as check,
  not exists (select 1 from public.licence_checks where provider_id = :P1) and not (select verified from public.providers where id = :P1) as ok;
\if :has85
select 'approved by the rules: not a verified doctor for messaging (0085)' as check, not public.verified_doctor(:P1, :DOC) as ok;
\endif
select 'approved: a second claim by the same doctor just says "owner"' as check,
  public.claim_submit(p_provider => :P1, p_role => 'doctor', p_legal_name => 'María Ejemplo', p_phone => '6561234567', p_cedula => '1234567',
                      p_documents => pg_temp.docs(:DOC, :P1), p_consent => true) ->> 'status' = 'owner' as ok;

-- ── It was the wrong person: they invite others, then an admin undoes it ────
select public.team_invite(:P1, 'amigo@otro.mx', 'owner') ->> 'token' as token \gset
select public.team_invite(:P1, 'abierta@otro.mx', 'staff') ->> 'token' as open_token \gset
select set_config('test.uid', :PAL, false);
-- Its own statement: a check in the same statement would read the owners as they were before.
select public.invite_accept(:'token') ->> 'status' as joined \gset
select 'a co-owner joins by the real invite' as check, :'joined' = 'accepted' and public.manages_provider(:P1) as ok;
select set_config('test.uid', :ADM, false);
select 'undo' as check, public.admin_claim_undo_auto((select id from public.provider_claims where provider_id = :P1), 'The photo ID is another person') @> '{"status":"pending","team_removed":1,"invites_revoked":1}' as ok;
select 'undo: nobody is left on the listing' as check, not exists (select 1 from public.provider_owners where provider_id = :P1) as ok;
select set_config('test.uid', :PAL, false);
select 'undo: the co-owner can no longer edit' as check, not public.manages_provider(:P1) as ok;
-- The used token still answers "accepted" to the person who used it, but must not let them back in.
select public.invite_accept(:'token') as again \gset
select 'undo: the used invitation does not let them back in' as check, not public.manages_provider(:P1) as ok;
update auth.users set email = 'abierta@otro.mx' where id = :PAL;
select set_config('test.open', :'open_token', false);
do $$ begin perform public.invite_accept(current_setting('test.open'));
  raise exception 'a revoked invitation worked'; exception when no_data_found then raise notice 'ok: the open invitation is dead'; end $$;

-- ── It was the doctor after all: a person checks the licence and approves ───
select set_config('test.uid', :ADM, false);
select public.admin_claim_decide((select id from public.provider_claims where provider_id = :P1), 'approve', null, 'Video call with the doctor, holding the ID and the cédula',
  '{"id_matches_name": true, "credential_verified": true, "video_call_verified": true}') ->> 'status' as decided \gset
select 'a person approves the undone claim: the licence check is stored and Verified shows' as check,
  :'decided' = 'approved' and (select verified from public.providers where id = :P1)
  and (select count(*) from public.licence_checks where provider_id = :P1 and checked_by = :ADM) = 1 as ok;
\if :has85
select 'a person approved: a verified doctor for messaging (0085)' as check, public.verified_doctor(:P1, :DOC) as ok;
\endif

-- ── The rules cannot decide: a person steps in, rejects, and stays in charge ─
select set_config('test.uid', :DOC2, false);
select 'second claim submitted' as check,
  public.claim_submit(p_provider => :P2, p_role => 'doctor', p_legal_name => 'Juan Segundo', p_phone => '6641234567', p_cedula => '7654321',
                      p_documents => pg_temp.docs(:DOC2, :P2), p_consent => true) ->> 'status' = 'pending' as ok;
select 'rules hold' as check, pg_temp.judge(:P2, 'hold', '["Website domain is shared by 9 listings"]') = 'recorded' as ok;
select 'held: "received" to the doctor, "needs you" to the team' as check, pg_temp.mail(:P2) = array['claimant_received', 'team_needs_person'] as ok;
select 'held: the e-mail carries the reason' as check,
  (select auto_reasons from public.claim_emails_take(50) where kind = 'team_needs_person' and provider_id = :P2) = '["Website domain is shared by 9 listings"]' as ok;
select set_config('test.uid', :ADM, false);
select 'a person rejects it, with the real function' as check,
  public.admin_claim_decide((select id from public.provider_claims where provider_id = :P2), 'reject', 'We could not confirm this with the clinic') ->> 'status' = 'rejected' as ok;
update public.provider_claims set reviewed_at = now() - interval '31 days' where provider_id = :P2;
select set_config('test.uid', :DOC2, false);
select 'sent again after 30 days' as check,
  public.claim_submit(p_provider => :P2, p_role => 'doctor', p_legal_name => 'Juan Segundo', p_phone => '6641234567', p_cedula => '7654321',
                      p_documents => pg_temp.docs(:DOC2, :P2), p_consent => true) ->> 'status' = 'pending' as ok;
select 'sent again: the facts remember that a person decided' as check,
  (public.claim_auto_facts((select id from public.provider_claims where provider_id = :P2)) #>> '{claim,personDecided}')::boolean as ok;

-- ── A clinic that manages a listing changes its contact, then claims it ─────
insert into public.providers (id, name, country, status, website) values ('00000000-0000-4000-8000-0000000000b3', 'Dr. Tres Ajeno', 'MX', 'live', null);
insert into public.provider_owners (provider_id, user_id, role) values (:P2, :DOC2, 'owner');
insert into public.clinic_practitioners (clinic_id, practitioner_id, status, managed) values (:P2, '00000000-0000-4000-8000-0000000000b3', 'active', true);
set role authenticated;
update public.providers set email = 'dr@segundo.mx', updated_at = now() where id = '00000000-0000-4000-8000-0000000000b3';
reset role;
insert into public.provider_claims (id, provider_id, user_id, status, claimant_role) values
  ('00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-0000000000b3', :DOC2, 'pending', 'doctor');
select 'the clinic could set the e-mail, so a match with it proves nothing' as check,
  f #>> '{listing,email}' = 'dr@segundo.mx' and f #> '{listing,contactDoubts}' @> '["linked_to_a_clinic", "edited_by_a_person"]'
  and (not :'has85'::boolean or f #> '{listing,contactDoubts}' @> '["set_by_a_person"]') as ok
  from (select public.claim_auto_facts('00000000-0000-4000-8000-0000000000c3') f) x;

-- ── A second claim on a listing someone already runs (0093, or 0085) ────────
-- The owner of P2 is DOC2. PAL claims P2 too; a person may approve it only with
-- DOC2's agreement on record.
insert into public.provider_claims (id, provider_id, user_id, status, claimant_role, legal_name, submitted_at, history) values
  ('00000000-0000-4000-8000-0000000000c9', :P2, :PAL, 'pending', 'manager', 'Amigo Recepción', now(), '[]');
select set_config('test.uid', :ADM, false);
do $$ begin perform public.admin_claim_decide('00000000-0000-4000-8000-0000000000c9', 'approve', null, 'Video call with the front desk person',
  '{"id_matches_name": true, "credential_verified": true, "video_call_verified": true}');
  raise exception 'a second person joined without the owner agreeing'; exception when invalid_parameter_value then
  if sqlerrm like 'owner_consent_required%' then raise notice 'ok: a second claim needs the owner''s agreement'; else raise; end if; end $$;
select 'a second claim: the refused attempt changes nothing' as check,
  (select status = 'pending' from public.provider_claims where id = '00000000-0000-4000-8000-0000000000c9')
  and not exists (select 1 from public.provider_owners where provider_id = :P2 and user_id = :PAL) as ok;
-- Its own statement: a check in the same statement would read the owners as they were before.
select public.admin_claim_decide('00000000-0000-4000-8000-0000000000c9', 'approve', null,
    'Video call with the front desk person; Dr. Segundo agreed by phone on 21 Dec',
    '{"id_matches_name": true, "credential_verified": true, "video_call_verified": true, "existing_owner_consent": true}') ->> 'status' as second \gset
select 'a second claim: approved once the owner agreed, on record' as check,
  :'second' = 'approved'
  and exists (select 1 from public.provider_owners where provider_id = :P2 and user_id = :PAL and role = 'staff')
  and exists (select 1 from public.provider_owners where provider_id = :P2 and user_id = :DOC2 and role = 'owner') as ok;

-- ── A doctor claims a profile a clinic was editing (0095) ───────────────────
-- Approved by a person, then the same approved by the rules: either way the clinic stops
-- editing, and the doctor stays on its page.
select public.admin_claim_decide('00000000-0000-4000-8000-0000000000c3', 'approve', null,
    'Video call with the doctor holding the ID and the licence', '{"id_matches_name": true, "credential_verified": true, "video_call_verified": true}') ->> 'status' as byperson \gset
select 'a person approves the doctor: the clinic no longer edits the profile, and still lists it' as check,
  :'byperson' = 'approved' and (select status = 'active' and not managed from public.clinic_practitioners
    where clinic_id = :P2 and practitioner_id = '00000000-0000-4000-8000-0000000000b3') as ok;
insert into public.providers (id, name, country, status) values ('00000000-0000-4000-8000-0000000000b4', 'Dra. Cuatro Creada', 'MX', 'live');
insert into public.clinic_practitioners (clinic_id, practitioner_id, status, managed) values (:P2, '00000000-0000-4000-8000-0000000000b4', 'active', true);
insert into public.provider_claims (provider_id, user_id, status, claimant_role, submitted_at, history) values
  ('00000000-0000-4000-8000-0000000000b4', :DOC, 'pending', 'doctor', now(), '[]');
select pg_temp.judge('00000000-0000-4000-8000-0000000000b4', 'approve') as byrules \gset
select 'the rules approve the doctor: the same' as check,
  :'byrules' = 'approved' and (select status = 'active' and not managed from public.clinic_practitioners
    where clinic_id = :P2 and practitioner_id = '00000000-0000-4000-8000-0000000000b4') as ok;
