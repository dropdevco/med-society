\set ON_ERROR_STOP on
-- Each check prints t; refused actions print a NOTICE. Made-up people only.
\set U1 '''00000000-0000-4000-8000-0000000000a1'''
\set U2 '''00000000-0000-4000-8000-0000000000a2'''
\set U3 '''00000000-0000-4000-8000-0000000000a3'''
\set U4 '''00000000-0000-4000-8000-0000000000a4'''
\set ADM '''00000000-0000-4000-8000-0000000000ad'''
\set P1 '''00000000-0000-4000-8000-0000000000b1'''
\set P2 '''00000000-0000-4000-8000-0000000000b2'''
\set P3 '''00000000-0000-4000-8000-0000000000b3'''
\set P4 '''00000000-0000-4000-8000-0000000000b4'''
\set T '''2026-12-17 10:00:00+00'''

insert into auth.users (id, email, email_confirmed_at) values
  (:U1, 'contacto@clinicaejemplo.mx', now()), (:U2, 'dr@otro.mx', now()), (:U3, 'dr@tercero.mx', now()),
  (:U4, 'dr@cuarto.mx', now()), (:ADM, 'admin@medsociety.test', now());
insert into public.app_admins values (:ADM);
insert into public.providers (id, name, country, status, email, website) values
  (:P1, 'Consultorio Dra. Ejemplo', 'MX', 'live', 'citas@clinicaejemplo.mx', 'https://www.ClinicaEjemplo.mx/doctores'),
  (:P2, 'Dr. Otro', 'MX', 'live', null, 'https://otro.mx'),
  (:P3, 'Dr. Tercero', 'MX', 'live', null, 'tercero.mx/contacto'),
  (:P4, 'Dr. Cuarto', 'MX', 'live', null, 'https://cuarto.mx');
-- A hospital domain on four listings: shared.
insert into public.providers (name, country, status, website)
  select 'Hospital ' || g, 'MX', 'live', 'https://www.hospital.mx/medico-' || g from generate_series(1, 4) g;
insert into public.doctors (id, display_name, given_names, surname1) values
  ('00000000-0000-4000-8000-0000000000d1', 'Dra. María Ejemplo', 'María', 'Ejemplo'),
  ('00000000-0000-4000-8000-0000000000d2', 'Dr. Otro Uno', null, null);
insert into public.doctor_cedulas (cedula, doctor_id, first_source, verified_by) values
  ('1234567', '00000000-0000-4000-8000-0000000000d1', 'doctoralia', 'source_published'),
  ('7654321', '00000000-0000-4000-8000-0000000000d2', 'doctoralia', 'source_published');
insert into public.doctor_listings (provider_id, doctor_id, method) values (:P1, '00000000-0000-4000-8000-0000000000d1', 'doctoralia_link');

-- Submitted claims (the 0048 trigger queues "received" and the team alert).
insert into public.provider_claims (id, provider_id, user_id, status, claimant_role, legal_name, cedula, submitted_at) values
  ('00000000-0000-4000-8000-0000000000c1', :P1, :U1, 'pending', 'doctor', 'María Fernanda Ejemplo Ruiz', '7654321', :T),
  ('00000000-0000-4000-8000-0000000000c2', :P2, :U2, 'pending', 'doctor', 'Otro Uno', null, :T),
  ('00000000-0000-4000-8000-0000000000c3', :P3, :U3, 'pending', 'doctor', 'Tercero', null, :T),
  ('00000000-0000-4000-8000-0000000000c4', :P4, :U4, 'pending', 'doctor', 'Cuarto', null, :T);
insert into public.claim_documents (claim_id, user_id, kind, storage_path) values
  ('00000000-0000-4000-8000-0000000000c1', :U1, 'government_id', 'u1/p1/id.jpg'),
  ('00000000-0000-4000-8000-0000000000c1', :U1, 'cedula', 'u1/p1/ced.jpg');

-- ── Facts ───────────────────────────────────────────────────────────────────
select 'host helper matches shared/claimRules.ts websiteHost' as check,
  public._site_host('https://www.Clinica.MX/a?b') = 'clinica.mx' and public._site_host('clinica.mx/contacto') = 'clinica.mx'
  and public._site_host('') is null and public._site_host(null) is null and public._site_host('http://user@www.x.mx:8080/') = 'x.mx' as ok;
select public.claim_auto_facts('00000000-0000-4000-8000-0000000000c1') as f \gset
select 'facts: account, listing and counts' as check,
  (:'f'::jsonb #>> '{account,email}') = 'contacto@clinicaejemplo.mx' and (:'f'::jsonb #>> '{account,emailConfirmed}')::boolean
  and (:'f'::jsonb #>> '{listing,websiteShared}')::int = 1 and (:'f'::jsonb #>> '{listing,emailShared}')::int = 1 as ok;
select 'facts: registry doctor, cédulas on file' as check,
  (:'f'::jsonb #>> '{registry,doctorsLinked}')::int = 1 and (:'f'::jsonb #> '{registry,cedulasOnFile}') = '["1234567"]'::jsonb
  and (:'f'::jsonb #>> '{registry,doctorName,given}') = 'María' as ok;
select 'facts: a cédula of another doctor is flagged' as check, (:'f'::jsonb #>> '{registry,cedulaBelongsToOther}')::boolean as ok;
update public.provider_claims set cedula = '1234567' where id = '00000000-0000-4000-8000-0000000000c1';
select 'facts: the right cédula is not flagged; documents listed' as check,
  not (public.claim_auto_facts('00000000-0000-4000-8000-0000000000c1') #>> '{registry,cedulaBelongsToOther}')::boolean
  and (public.claim_auto_facts('00000000-0000-4000-8000-0000000000c1') #> '{claim,documents}') = '["cedula", "government_id"]'::jsonb as ok;
insert into public.claim_documents (claim_id, user_id, kind, storage_path) values
  ('00000000-0000-4000-8000-0000000000c1', :U1, 'other', 'u1/p1/other.pdf');
select 'documents: only photo ID and cédula paths of a pending claim' as check,
  (select count(*) from public.claim_auto_documents('00000000-0000-4000-8000-0000000000c1')) = 2
  and (select bool_and(kind in ('government_id', 'cedula')) from public.claim_auto_documents('00000000-0000-4000-8000-0000000000c1'))
  and (select count(*) from public.claim_auto_documents('00000000-0000-4000-8000-0000000000c2')) = 0 as ok;
update public.providers set website = 'https://www.hospital.mx/medico-x' where id = :P2;
select 'facts: a shared hospital domain counts every listing on it' as check,
  (public.claim_auto_facts('00000000-0000-4000-8000-0000000000c2') #>> '{listing,websiteShared}')::int = 5 as ok;

-- ── Shadow, then on ─────────────────────────────────────────────────────────
select 'candidates: all four pending claims' as check, (select count(*) from public.claim_auto_candidates('shadow', 20)) = 4 as ok;
select 'shadow: recorded, nothing applied' as check,
  public.claim_auto_record('00000000-0000-4000-8000-0000000000c1', :T, 'shadow', 'claim-auto-v1', 'approve', '["doctor"]', '[]', '{"channel":"website_domain"}', 10) ->> 'status' = 'recorded'
  and (select status from public.provider_claims where id = '00000000-0000-4000-8000-0000000000c1') = 'pending'
  and not exists (select 1 from public.provider_owners where provider_id = :P1) as ok;
select 'shadow: judged once per submission; "on" still to do' as check,
  (select count(*) from public.claim_auto_candidates('shadow', 20)) = 3 and (select count(*) from public.claim_auto_candidates('on', 20)) = 4 as ok;
select 'on: approved' as check,
  public.claim_auto_record('00000000-0000-4000-8000-0000000000c1', :T, 'on', 'claim-auto-v1', 'approve', '["doctor"]', '[]', '{"channel":"website_domain"}', 10) ->> 'status' = 'approved' as ok;
select 'on: owner granted, claim approved and marked automatic' as check,
  exists (select 1 from public.provider_owners where provider_id = :P1 and user_id = :U1 and role = 'owner')
  and (select status = 'approved' and (reviewer_checks ->> 'auto')::boolean and reviewed_by is null
            and history -> -1 ->> 'event' = 'auto_approved' and history -> -1 ->> 'by' = 'auto'
         from public.provider_claims where id = '00000000-0000-4000-8000-0000000000c1') as ok;
select 'on: "received" and "waiting" e-mails dropped; approval and team notice queued' as check,
  (select array_agg(kind order by kind) from public.claim_emails where claim_id = '00000000-0000-4000-8000-0000000000c1')
    = array['claimant_approved', 'team_auto_approved'] as ok;
select 'on: the same submission is not judged twice' as check,
  public.claim_auto_record('00000000-0000-4000-8000-0000000000c1', :T, 'on', 'claim-auto-v1', 'approve', '[]', '[]', '{}', 10) ->> 'status' = 'already_recorded' as ok;
select 'on: a hold changes nothing' as check,
  public.claim_auto_record('00000000-0000-4000-8000-0000000000c3', :T, 'on', 'claim-auto-v1', 'hold', '[]', '["Not linked"]', '{}', 10) ->> 'status' = 'recorded'
  and (select status from public.provider_claims where id = '00000000-0000-4000-8000-0000000000c3') = 'pending' as ok;
select 'on: refused when the claim changed since it was read' as check,
  public.claim_auto_record('00000000-0000-4000-8000-0000000000c4', '2026-12-17 09:00:00+00', 'on', 'claim-auto-v1', 'approve', '[]', '[]', '{}', 10) ->> 'reason' = 'claim changed after it was evaluated'
  and (select status from public.provider_claims where id = '00000000-0000-4000-8000-0000000000c4') = 'pending' as ok;
select 'on: refused at the daily cap, left for a person' as check,
  public.claim_auto_record('00000000-0000-4000-8000-0000000000c2', :T, 'on', 'claim-auto-v1', 'approve', '[]', '[]', '{}', 1) ->> 'reason' = 'daily auto-approval cap reached'
  and (select status from public.provider_claims where id = '00000000-0000-4000-8000-0000000000c2') = 'pending'
  and not exists (select 1 from public.provider_owners where provider_id = :P2) as ok;
select 'on: cap 0 never applies' as check,
  public.claim_auto_record('00000000-0000-4000-8000-0000000000c4', :T, 'shadow', 'claim-auto-v1', 'approve', '[]', '[]', '{}', 0) ->> 'status' = 'recorded' as ok;
do $$ begin perform public.claim_auto_record('00000000-0000-4000-8000-0000000000c4', null, 'live', 'v', 'approve');
  raise exception 'bad mode accepted'; exception when invalid_parameter_value then raise notice 'ok: unknown mode refused'; end $$;

select 'digest: pending claims, oldest first, with the rule verdict' as check,
  jsonb_array_length(public.claim_pending_digest() -> 'pending') = 3
  and public.claim_pending_digest() -> 'pending' -> 0 ->> 'provider_name' is not null
  and not (public.claim_pending_digest()::text ~ '@|1234567') as ok;

-- ── Who may call what ───────────────────────────────────────────────────────
set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000a2', false);
do $$ begin perform public.claim_auto_record('00000000-0000-4000-8000-0000000000c2', '2026-12-17 10:00:00+00', 'on', 'v', 'approve');
  raise exception 'a user granted themselves a listing'; exception when insufficient_privilege then raise notice 'ok: users cannot record verdicts'; end $$;
do $$ begin perform public.claim_pending_digest();
  raise exception 'a user read the digest'; exception when insufficient_privilege then raise notice 'ok: users cannot read the digest'; end $$;
do $$ begin perform public.claim_auto_facts('00000000-0000-4000-8000-0000000000c1');
  raise exception 'a user read claim facts'; exception when insufficient_privilege then raise notice 'ok: users cannot read facts'; end $$;
do $$ begin perform public.claim_auto_documents('00000000-0000-4000-8000-0000000000c1');
  raise exception 'a user read document paths'; exception when insufficient_privilege then raise notice 'ok: users cannot list document paths'; end $$;
do $$ begin perform public.admin_claim_undo_auto('00000000-0000-4000-8000-0000000000c1', 'not an admin trying');
  raise exception 'non-admin undid'; exception when insufficient_privilege then raise notice 'ok: only admins undo'; end $$;
do $$ begin perform public.admin_claim_auto_summary();
  raise exception 'non-admin read summary'; exception when insufficient_privilege then raise notice 'ok: only admins read the summary'; end $$;

-- ── Admin: see, undo, audit ─────────────────────────────────────────────────
select set_config('test.uid', '00000000-0000-4000-8000-0000000000ad', false);
select 'admin sees the decisions, newest first' as check,
  jsonb_array_length(public.admin_claim_auto('00000000-0000-4000-8000-0000000000c1')) = 2
  and public.admin_claim_auto('00000000-0000-4000-8000-0000000000c1') -> 0 ->> 'mode' = 'on' as ok;
select 'summary lists the auto-approval, unaudited' as check,
  (public.admin_claim_auto_summary() -> 'auto_applied' -> 0 ->> 'audited')::boolean = false
  and (public.admin_claim_auto_summary() ->> 'shadow_would_approve')::int = 2 as ok;
do $$ begin perform public.admin_claim_undo_auto('00000000-0000-4000-8000-0000000000c1', 'short');
  raise exception 'undo without a reason'; exception when invalid_parameter_value then raise notice 'ok: undo needs a reason'; end $$;
do $$ begin perform public.admin_claim_undo_auto('00000000-0000-4000-8000-0000000000c3', 'this one was never approved');
  raise exception 'undid a claim that was not auto-approved'; exception when object_not_in_prerequisite_state then raise notice 'ok: only auto-approvals are undone'; end $$;
select 'undo: back to pending' as check,
  public.admin_claim_undo_auto('00000000-0000-4000-8000-0000000000c1', 'ID photo does not match the legal name') ->> 'status' = 'pending' as ok;
reset role;
select 'undo: ownership removed, decision marked, history and note kept' as check,
  not exists (select 1 from public.provider_owners where provider_id = :P1)
  and (select undone_at is not null and undone_by = :ADM from public.claim_auto_decisions
        where claim_id = '00000000-0000-4000-8000-0000000000c1' and applied)
  and (select status = 'pending' and reviewer_checks is null and history -> -1 ->> 'event' = 'auto_approval_undone'
            and reviewer_note like '%ID photo does not match%' from public.provider_claims where id = '00000000-0000-4000-8000-0000000000c1') as ok;
select 'undo: the team is told, the claimant is not re-sent "received"' as check,
  (select count(*) from public.claim_emails where claim_id = '00000000-0000-4000-8000-0000000000c1' and kind = 'team_new_claim') = 1
  and (select count(*) from public.claim_emails where claim_id = '00000000-0000-4000-8000-0000000000c1' and kind = 'claimant_received') = 0 as ok;
select 'undo: the facts remember it, so the rules hold it next time' as check,
  (public.claim_auto_facts('00000000-0000-4000-8000-0000000000c1') #>> '{claim,previouslyUndone}')::boolean
  and (select count(*) from public.claim_auto_candidates('on', 20) where claim_id = '00000000-0000-4000-8000-0000000000c1') = 0 as ok;

-- Audit: approve P4's claim on a fresh submission, then mark it audited.
update public.provider_claims set submitted_at = '2026-12-17 11:00:00+00' where id = '00000000-0000-4000-8000-0000000000c4';
select 'a resubmission is judged again' as check,
  public.claim_auto_record('00000000-0000-4000-8000-0000000000c4', '2026-12-17 11:00:00+00', 'on', 'claim-auto-v1', 'approve', '[]', '[]', '{}', 10) ->> 'status' = 'approved' as ok;
set role authenticated;
select 'audit: marked' as check, public.admin_claim_audit_auto('00000000-0000-4000-8000-0000000000c4') ->> 'status' = 'audited' as ok;
do $$ begin perform public.admin_claim_audit_auto('00000000-0000-4000-8000-0000000000c4');
  raise exception 'audited twice'; exception when no_data_found then raise notice 'ok: nothing left to audit'; end $$;
do $$ begin perform public.admin_claim_audit_auto('00000000-0000-4000-8000-0000000000c1');
  raise exception 'audited an undone approval'; exception when no_data_found then raise notice 'ok: an undone approval is not audited'; end $$;
reset role;

-- ── Document retention (section 6) ──────────────────────────────────────────
\set C1 '''00000000-0000-4000-8000-0000000000c1'''
\set C2 '''00000000-0000-4000-8000-0000000000c2'''
\set C4 '''00000000-0000-4000-8000-0000000000c4'''
insert into public.claim_documents (claim_id, user_id, kind, storage_path) values
  (:C4, :U4, 'government_id', 'u4/p4/id.jpg'), (:C4, :U4, 'cedula', 'u4/p4/ced.jpg'),
  (:C2, :U2, 'government_id', 'u2/p2/id.jpg');
select 'retention: an undone approval keeps its documents a year' as check,
  (select documents_keep_until > now() + interval '360 days' from public.provider_claims where id = :C1) as ok;
update public.provider_claims set documents_keep_until = null where id = :C1;
update public.claim_documents set created_at = now() - interval '400 days' where claim_id = :C1;
update public.provider_claims set created_at = now() - interval '400 days', submitted_at = now() - interval '400 days' where id = :C1;
select 'retention: a pending claim never loses its documents, however old' as check,
  not exists (select 1 from public.claim_documents_expired(500) where claim_id = :C1) as ok;
select 'retention: a fresh decision keeps them' as check,
  not exists (select 1 from public.claim_documents_expired(500) where claim_id = :C4) as ok;
update public.provider_claims set reviewed_at = now() - interval '91 days' where id = :C4;
select 'retention: 90 days after the decision they are due' as check,
  (select count(*) from public.claim_documents_expired(500) where claim_id = :C4) = 2 as ok;
update public.claim_auto_decisions set audited_at = null where claim_id = :C4 and applied;
select 'retention: an auto-approval nobody audited keeps them' as check,
  not exists (select 1 from public.claim_documents_expired(500) where claim_id = :C4) as ok;
update public.claim_auto_decisions set audited_at = now() where claim_id = :C4 and applied;
update public.provider_claims set status = 'needs_info', reviewed_at = now() - interval '100 days',
       created_at = now() - interval '120 days', submitted_at = now() - interval '110 days' where id = :C2;
update public.claim_documents set created_at = now() - interval '120 days' where claim_id = :C2;
select 'retention: a claimant quiet for 90 days after "send more" loses them' as check,
  (select count(*) from public.claim_documents_expired(500) where claim_id = :C2) = 1 as ok;
insert into public.claim_documents (claim_id, user_id, kind, storage_path) values (:C2, :U2, 'cedula', 'u2/p2/ced.jpg');
select 'retention: a new upload is activity, so nothing is due' as check,
  not exists (select 1 from public.claim_documents_expired(500) where claim_id = :C2) as ok;

set role authenticated;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000a4', false);
do $$ begin perform public.claim_documents_expired(10);
  raise exception 'a user listed expired documents'; exception when insufficient_privilege then raise notice 'ok: users cannot list expired documents'; end $$;
do $$ begin perform public.claim_documents_forget(array['00000000-0000-4000-8000-000000000000'::uuid]);
  raise exception 'a user deleted document rows'; exception when insufficient_privilege then raise notice 'ok: users cannot delete document rows'; end $$;
do $$ begin perform public.admin_claim_keep_documents('00000000-0000-4000-8000-0000000000c4', true, 'trying as the claimant');
  raise exception 'a non-admin kept documents'; exception when insufficient_privilege then raise notice 'ok: only admins keep documents'; end $$;
select set_config('test.uid', '00000000-0000-4000-8000-0000000000ad', false);
do $$ begin perform public.admin_claim_keep_documents('00000000-0000-4000-8000-0000000000c4', true, 'short');
  raise exception 'kept without a reason'; exception when invalid_parameter_value then raise notice 'ok: keeping needs a reason'; end $$;
select 'keep: an admin keeps them a year as evidence' as check,
  (public.admin_claim_keep_documents('00000000-0000-4000-8000-0000000000c4', true, 'Same ID photo on two claims') ->> 'documents_keep_until')::timestamptz > now() + interval '360 days' as ok;
reset role;
select 'keep: nothing is due while kept, and the history says why' as check,
  not exists (select 1 from public.claim_documents_expired(500) where claim_id = :C4)
  and (select history -> -1 ->> 'event' = 'documents_kept' from public.provider_claims where id = :C4) as ok;
set role authenticated;
select 'keep: stopping needs no reason' as check,
  public.admin_claim_keep_documents('00000000-0000-4000-8000-0000000000c4', false) ->> 'documents_keep_until' is null as ok;
reset role;

-- Its own statement: a check in the same statement would read the rows as they were before.
select public.claim_documents_forget(array(select id from public.claim_documents where claim_id in (:C4, :C1))) as forgot \gset
select 'forget: drops only rows still due, notes it on the claim' as check,
  :forgot = 2
  and (select count(*) from public.claim_documents where claim_id = :C4) = 0
  and (select count(*) from public.claim_documents where claim_id = :C1) = 3
  and (select documents_deleted_at is not null and history -> -1 ->> 'event' = 'documents_deleted'
            and history -> -1 ->> 'note' = '2 file(s), retention period ended' from public.provider_claims where id = :C4)
  and (select documents_deleted_at is null from public.provider_claims where id = :C1) as ok;
select 'forget: the decision and the claim stay' as check,
  (select status = 'approved' from public.provider_claims where id = :C4)
  and exists (select 1 from public.claim_auto_decisions where claim_id = :C4 and applied) as ok;
