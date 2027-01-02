-- Made-up people and questions. Every select prints t when the rule holds.
insert into auth.users values
  ('00000000-0000-0000-0000-00000000000a', 'admin@example.com', now()),
  ('00000000-0000-0000-0000-00000000000b', 'patient@example.com', now());
insert into public.app_admins values ('admin@example.com');
insert into public.patient_inquiries (id, created_at, provider_name, patient_name, contact, contact_kind, message, language, status, replied_at, clinic_reply) values
  ('10000000-0000-4000-8000-00000000000a', now() - interval '30 hours', 'Clinica Uno', 'Ana', 'ana@example.com', 'email', 'Do you take walk-ins?', 'es', 'replied', now() - interval '20 hours',
   E'Sí, el jueves a las 10:00.\nTraiga sus estudios.\n'),
  ('10000000-0000-4000-8000-00000000000b', now() - interval '2 hours', 'Clinica Dos', 'Beto', 'beto@example.com', 'email', 'Cuanto cuesta?', 'es', 'new', null, null);

select 'Postgres md5() of the stored answer is the hash api/inquiry-answer.ts writes (scripts/inquiry-answer-selftest.ts)',
       (select md5(clinic_reply) = '13d245063f9b30870a254e48b77025a8' from public.patient_inquiries where patient_name = 'Ana');

-- Signed out, and a patient: nothing, as before.
set role anon;
do $$ begin perform * from public.admin_inquiry_queue(10); raise exception 'anon read the queue'; exception when insufficient_privilege then raise notice 'ok: signed out cannot call the queue'; end $$;
reset role;
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000b';
do $$ begin perform * from public.admin_inquiry_queue(10); raise exception 'patient read the queue'; exception when insufficient_privilege then raise notice 'ok: a non-admin cannot read the queue'; end $$;
do $$ begin update public.patient_inquiries set answer_emailed_at = now(); raise exception 'patient wrote'; exception when insufficient_privilege then raise notice 'ok: a signed-in account cannot stamp the column itself'; end $$;
reset role;

set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
select 'never e-mailed: no time, and no current flag (not false)',
       (select answer_emailed_at is null and answer_emailed_current is null from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select 'the queue still carries 0080''s columns and its order',
       (select array_agg(patient_name) from public.admin_inquiry_queue(10)) = array['Beto', 'Ana']
       and (select visit_outcome is null and visit_rescheduled_from is null from public.admin_inquiry_queue(10) where patient_name = 'Ana');
reset role;

-- What api/inquiry-answer.ts does with the service role after GoHighLevel accepted the e-mail.
update public.patient_inquiries set answer_emailed_at = now() - interval '1 hour', answer_emailed_md5 = '13d245063f9b30870a254e48b77025a8'
 where id = '10000000-0000-4000-8000-00000000000a';

set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
select 'after the send: the time, and the saved answer is the one e-mailed',
       (select answer_emailed_at is not null and answer_emailed_current from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select 'a question never e-mailed is unchanged by another one''s send',
       (select answer_emailed_at is null and answer_emailed_current is null from public.admin_inquiry_queue(10) where patient_name = 'Beto');

-- The team corrects the answer through the usual step ("Update reply" keeps the reply time).
select public.admin_inquiry_mark('10000000-0000-4000-8000-00000000000a', 'replied', null, 'Sí, el viernes a las 10:00.');
select 'after the answer changed: the send time is kept, and the flag says it is not the one e-mailed',
       (select answer_emailed_at is not null and answer_emailed_current = false from public.admin_inquiry_queue(10) where patient_name = 'Ana');

-- Undo the reply (a wrong press): the answer is gone, the e-mail is still on record and no longer matches.
select public.admin_inquiry_mark('10000000-0000-4000-8000-00000000000a', 'undo-replied');
select 'reply withdrawn: the e-mail that went out is still on record, marked as not the saved answer',
       (select answer_emailed_at is not null and answer_emailed_current = false and clinic_reply is null from public.admin_inquiry_queue(10) where patient_name = 'Ana');
reset role;
