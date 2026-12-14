-- Made-up people and questions. Every select prints t when the rule holds.
insert into auth.users values
  ('00000000-0000-0000-0000-00000000000a', 'admin@example.com', now()),
  ('00000000-0000-0000-0000-00000000000b', 'patient@example.com', now());
insert into public.app_admins values ('admin@example.com');
insert into public.patient_inquiries (id, created_at, provider_name, patient_name, contact, contact_kind, message, language, status) values
  ('10000000-0000-0000-0000-00000000000a', now() - interval '30 hours', 'Clinica Uno', 'Ana', '+1 555 0100', 'phone', 'Do you take walk-ins?', 'en', 'new'),
  ('10000000-0000-0000-0000-00000000000b', now() - interval '2 hours', 'Clinica Dos', 'Beto', 'beto@example.com', 'email', 'Cuanto cuesta?', 'es', 'new'),
  ('10000000-0000-0000-0000-00000000000c', now() - interval '3 days', 'Clinica Tres', 'Carla', '+1 555 0102', 'phone', 'Old one', 'en', 'contacted');

select 'old rows keep their status and get no invented times',
       (select status = 'contacted' and contacted_at is null from public.patient_inquiries where patient_name = 'Carla');
do $$ begin insert into public.patient_inquiries (patient_name, contact, message, status) values ('X', 'x@x.x', 'x', 'lost'); raise exception 'bad status'; exception when check_violation then raise notice 'ok: status is still checked'; end $$;
insert into public.patient_inquiries (patient_name, contact, message, status) values ('Dora', 'd@x.x', 'hi', 'replied');
select 'replied is a status now', exists (select 1 from public.patient_inquiries where status = 'replied');
delete from public.patient_inquiries where patient_name = 'Dora';

-- A patient (signed in, not an admin) gets nothing.
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000b';
do $$ begin perform * from public.admin_inquiry_queue(10); raise exception 'patient read the queue'; exception when insufficient_privilege then raise notice 'ok: a non-admin cannot read the queue'; end $$;
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'contacted'); raise exception 'patient wrote'; exception when insufficient_privilege then raise notice 'ok: a non-admin cannot record a step'; end $$;
do $$ begin perform * from public.patient_inquiries; raise exception 'read the table'; exception when insufficient_privilege then raise notice 'ok: the table itself stays closed'; end $$;
reset role;

-- Signed out.
set role anon;
do $$ begin perform * from public.admin_inquiry_queue(10); raise exception 'anon read the queue'; exception when insufficient_privilege then raise notice 'ok: signed out cannot call the queue'; end $$;
reset role;

-- The admin.
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
select 'the admin sees every question, newest first',
       (select array_agg(patient_name) from public.admin_inquiry_queue(10)) = array['Beto', 'Ana', 'Carla'];
select 'an older contacted row comes back with no contact time and no answer, for the app to list apart',
       (select status = 'contacted' and contacted_at is null and replied_at is null and appointment_on is null from public.admin_inquiry_queue(10) where patient_name = 'Carla');
select 'the queue carries the question', (select message from public.admin_inquiry_queue(10) where patient_name = 'Ana') = 'Do you take walk-ins?';

select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'contacted', now() - interval '29 hours');
select 'contacted records the given time and moves new to contacted',
       (select status = 'contacted' and contacted_at between now() - interval '29 hours 1 minute' and now() - interval '28 hours 59 minutes' from public.admin_inquiry_queue(10) where patient_name = 'Ana');

do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'replied', null, '   '); raise exception 'blank reply'; exception when invalid_parameter_value then raise notice 'ok: a reply needs the clinic answer'; end $$;
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'replied', null, repeat('x', 2001)); raise exception 'long reply'; exception when invalid_parameter_value then raise notice 'ok: a reply is at most 2000 characters'; end $$;
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'replied', now() + interval '1 day', 'Yes'); raise exception 'future'; exception when invalid_parameter_value then raise notice 'ok: a time in the future is refused'; end $$;
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'contacted', now() - interval '40 hours'); raise exception 'before'; exception when invalid_parameter_value then raise notice 'ok: a time before the question is refused'; end $$;
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'answered'); raise exception 'unknown'; exception when invalid_parameter_value then raise notice 'ok: an unknown step is refused'; end $$;
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-0000000000ff', 'contacted'); raise exception 'missing'; exception when no_data_found then raise notice 'ok: an unknown inquiry is refused'; end $$;
select 'refused calls changed nothing', (select status = 'contacted' and replied_at is null and clinic_reply is null from public.admin_inquiry_queue(10) where patient_name = 'Ana');

select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'replied', now() - interval '10 hours', '  Yes, 9 to 5, no appointment needed.  ');
select 'replied keeps the trimmed answer and its time',
       (select status = 'replied' and clinic_reply = 'Yes, 9 to 5, no appointment needed.' and replied_at < now() - interval '9 hours' from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'replied', null, 'Corrected answer');
select 'recording again with no time corrects the answer and keeps the reply time',
       (select clinic_reply = 'Corrected answer' and replied_at between now() - interval '10 hours 1 minute' and now() - interval '9 hours 59 minutes' from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'replied', now() - interval '8 hours', 'Corrected answer');
select 'recording again with a time corrects the reply time',
       (select replied_at between now() - interval '8 hours 1 minute' and now() - interval '7 hours 59 minutes' from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'contacted', now() - interval '29 hours');
select 'marking contacted again does not undo the reply', (select status = 'replied' from public.admin_inquiry_queue(10) where patient_name = 'Ana');

select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'closed');
select 'closed', (select status = 'closed' and closed_at is not null from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'reopen');
select 'reopen goes back to replied', (select status = 'replied' and closed_at is null from public.admin_inquiry_queue(10) where patient_name = 'Ana');

select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000b', 'closed');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000b', 'reopen');
select 'reopening with nothing recorded goes back to new', (select status = 'new' from public.admin_inquiry_queue(10) where patient_name = 'Beto');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000b', 'closed');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000b', 'replied', null, 'Late answer');
select 'a reply on a closed question stays closed', (select status = 'closed' and clinic_reply = 'Late answer' from public.admin_inquiry_queue(10) where patient_name = 'Beto');
reset role;
-- An appointment date as admin_request_confirm (0065) records it: date, time recorded, status contacted, no replied_at.
insert into public.patient_inquiries (id, created_at, provider_name, patient_name, contact, contact_kind, message, language, status, appointment_on, appointment_set_at) values
  ('10000000-0000-0000-0000-00000000000d', now() - interval '3 days', 'Clinica Cuatro', 'Eva', '+1 555 0103', 'phone', 'Can I come Friday?', 'en', 'contacted', date '2026-12-20', now() - interval '2 days');
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
select 'the queue returns the appointment date and when it was recorded',
       (select appointment_on = date '2026-12-20' and appointment_set_at < now() - interval '47 hours' and replied_at is null from public.admin_inquiry_queue(10) where patient_name = 'Eva');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000d', 'closed');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000d', 'reopen');
select 'reopening a question with an appointment date goes back to contacted, as 0065 sets it',
       (select status = 'contacted' and appointment_on is not null from public.admin_inquiry_queue(10) where patient_name = 'Eva');
select 'the queue limit holds', (select count(*) from public.admin_inquiry_queue(1)) = 1;

-- Close then Reopen on an older 'contacted' row (no contact time) keeps it contacted, still with no invented time.
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000c', 'closed');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000c', 'reopen');
select 'reopening an older contacted row keeps it contacted, with no invented time',
       (select status = 'contacted' and contacted_at is null and closed_at is null from public.admin_inquiry_queue(20) where patient_name = 'Carla');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000c', 'closed');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000c', 'closed');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000c', 'reopen');
select 'closing twice still reopens to contacted', (select status = 'contacted' from public.admin_inquiry_queue(20) where patient_name = 'Carla');
reset role;

-- An appointment date set, then cleared, in Trip requests (admin_request_confirm).
insert into public.patient_inquiries (id, created_at, provider_name, patient_name, contact, contact_kind, message, language, status) values
  ('10000000-0000-0000-0000-00000000000f', now() - interval '30 hours', 'Clinica Cinco', 'Fay', '+1 555 0105', 'phone', 'Monday?', 'en', 'new');
-- Same, but the date was set before 0072, so the row has no contacted_at.
insert into public.patient_inquiries (id, created_at, provider_name, patient_name, contact, contact_kind, message, language, status, appointment_on, appointment_set_at) values
  ('10000000-0000-0000-0000-000000000010', now() - interval '3 days', 'Clinica Seis', 'Gil', '+1 555 0106', 'phone', 'Tuesday?', 'en', 'contacted', date '2026-12-21', now() - interval '50 hours');
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
select public.admin_request_confirm('10000000-0000-0000-0000-00000000000f', date '2026-12-22', null, null);
select 'setting a date moves new to contacted and records when',
       (select status = 'contacted' and contacted_at > now() - interval '1 minute' and appointment_on = date '2026-12-22' from public.admin_inquiry_queue(20) where patient_name = 'Fay');
select public.admin_request_confirm('10000000-0000-0000-0000-00000000000f', null, null, null);
select 'clearing the date leaves a contact time, so the question waits again instead of looking older than the queue',
       (select status = 'contacted' and contacted_at is not null and appointment_on is null and appointment_set_at is null from public.admin_inquiry_queue(20) where patient_name = 'Fay');
select public.admin_request_confirm('10000000-0000-0000-0000-000000000010', null, null, null);
select 'clearing a date set before 0072 uses when that date was recorded as the contact time',
       (select status = 'contacted' and contacted_at between now() - interval '50 hours 1 minute' and now() - interval '49 hours 59 minutes' and appointment_on is null from public.admin_inquiry_queue(20) where patient_name = 'Gil');
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000a', 'contacted', now() - interval '29 hours');
select public.admin_request_confirm('10000000-0000-0000-0000-00000000000a', date '2026-12-23', null, null);
select 'setting a date keeps a contact time already recorded',
       (select contacted_at < now() - interval '28 hours' from public.admin_inquiry_queue(20) where patient_name = 'Ana');
reset role;
-- A reschedule: the date was first recorded 25 hours ago, then moved. The first answer time stays.
insert into public.patient_inquiries (id, created_at, provider_name, patient_name, contact, contact_kind, message, language, status, contacted_at, appointment_on, appointment_set_at) values
  ('10000000-0000-0000-0000-000000000013', now() - interval '30 hours', 'Clinica Nueve', 'Juan', '+1 555 0109', 'phone', 'Thursday?', 'en', 'contacted', now() - interval '25 hours', date '2026-12-20', now() - interval '25 hours');
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
select public.admin_request_confirm('10000000-0000-0000-0000-000000000013', date '2026-12-27', time '10:00', 'moved by the patient');
select 'moving an appointment to a new date keeps when the first date was recorded',
       (select appointment_on = date '2026-12-27' and appointment_set_at between now() - interval '25 hours 1 minute' and now() - interval '24 hours 59 minutes' from public.admin_inquiry_queue(30) where patient_name = 'Juan');
select public.admin_request_confirm('10000000-0000-0000-0000-000000000013', null, null, null);
select public.admin_request_confirm('10000000-0000-0000-0000-000000000013', date '2026-12-28', null, null);
select 'a date cleared and set again is a new answer, timed now',
       (select appointment_set_at > now() - interval '1 minute' from public.admin_inquiry_queue(30) where patient_name = 'Juan');
reset role;

-- Withdrawing a step recorded by mistake.
insert into public.patient_inquiries (id, created_at, provider_name, patient_name, contact, contact_kind, message, language, status) values
  ('10000000-0000-0000-0000-000000000011', now() - interval '30 hours', 'Clinica Siete', 'Hugo', '+1 555 0107', 'phone', 'Wrong row', 'en', 'new'),
  ('10000000-0000-0000-0000-000000000012', now() - interval '30 hours', 'Clinica Ocho', 'Ines', '+1 555 0108', 'phone', 'Voicemail', 'en', 'new');
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000b';
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-000000000011', 'undo-contacted'); raise exception 'patient undid'; exception when insufficient_privilege then raise notice 'ok: a non-admin cannot withdraw a step'; end $$;
set test.uid = '00000000-0000-0000-0000-00000000000a';

-- Clinic contacted pressed on the wrong row, then withdrawn: back to new, no time, so the daily chase (status=new) lists it again.
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000011', 'contacted');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000011', 'undo-contacted');
select 'withdrawing a mistaken contact puts the question back to new with no contact time',
       (select status = 'new' and contacted_at is null from public.admin_inquiry_queue(30) where patient_name = 'Hugo');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000011', 'closed');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000011', 'reopen');
select 'close and reopen after the withdraw stays new', (select status = 'new' from public.admin_inquiry_queue(30) where patient_name = 'Hugo');
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-000000000011', 'undo-contacted'); raise exception 'nothing to undo'; exception when invalid_parameter_value then raise notice 'ok: withdrawing a contact that is not recorded is refused'; end $$;
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-000000000011', 'undo-replied'); raise exception 'nothing to undo'; exception when invalid_parameter_value then raise notice 'ok: withdrawing a reply that is not recorded is refused'; end $$;

-- Clinic replied pressed with a note that was not an answer, then withdrawn: back to the furthest stage still on record.
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'contacted', now() - interval '29 hours');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'replied', null, 'no answer, left voicemail');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'undo-replied');
select 'withdrawing a mistaken reply clears its time and text and goes back to contacted',
       (select status = 'contacted' and replied_at is null and clinic_reply is null and contacted_at is not null from public.admin_inquiry_queue(30) where patient_name = 'Ines');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'closed');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'reopen');
select 'close and reopen after a withdrawn reply comes back contacted, not replied', (select status = 'contacted' from public.admin_inquiry_queue(30) where patient_name = 'Ines');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'undo-contacted');
select 'withdrawing the contact too goes back to new', (select status = 'new' and contacted_at is null from public.admin_inquiry_queue(30) where patient_name = 'Ines');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'replied', null, 'Yes, Monday');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'undo-replied');
select 'a reply with no contact behind it withdraws to new', (select status = 'new' and replied_at is null from public.admin_inquiry_queue(30) where patient_name = 'Ines');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'contacted');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'replied', null, 'Yes, Monday');
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'undo-contacted');
select 'withdrawing the contact keeps a real reply', (select status = 'replied' and contacted_at is null and clinic_reply = 'Yes, Monday' from public.admin_inquiry_queue(30) where patient_name = 'Ines');

-- Closed rows and appointment dates are refused, so nothing is withdrawn behind the team's back.
select public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'closed');
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-000000000012', 'undo-replied'); raise exception 'closed undo'; exception when invalid_parameter_value then raise notice 'ok: a closed question must be reopened before a withdraw'; end $$;
select 'a refused withdraw on a closed row changed nothing', (select status = 'closed' and replied_at is not null from public.admin_inquiry_queue(30) where patient_name = 'Ines');
do $$ begin perform public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000d', 'undo-contacted'); raise exception 'date undo'; exception when invalid_parameter_value then raise notice 'ok: a contact recorded by an appointment date is withdrawn in Trip requests'; end $$;
select 'the appointment row is unchanged', (select status = 'contacted' and appointment_on is not null from public.admin_inquiry_queue(30) where patient_name = 'Eva');

-- An older contacted row (no time) pressed by mistake: withdrawing it lets the chase list it again.
select public.admin_inquiry_mark('10000000-0000-0000-0000-00000000000c', 'undo-contacted');
select 'an older contacted row can be withdrawn to new', (select status = 'new' and contacted_at is null from public.admin_inquiry_queue(30) where patient_name = 'Carla');
reset role;
select 'the queue never returns contact details',
       not exists (select 1 from information_schema.parameters p join information_schema.routines r on r.specific_name = p.specific_name
                    where r.routine_name = 'admin_inquiry_queue' and p.parameter_name in ('contact', 'contact_kind', 'user_id'));
