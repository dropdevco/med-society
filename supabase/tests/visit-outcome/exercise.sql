-- Made-up people and questions. Every select prints t when the rule holds.
insert into auth.users values
  ('00000000-0000-0000-0000-00000000000a', 'admin@example.com', now()),
  ('00000000-0000-0000-0000-00000000000b', 'patient@example.com', now());
insert into public.app_admins values ('admin@example.com');
insert into public.patient_inquiries (id, created_at, provider_name, patient_name, contact, contact_kind, message, language, status) values
  ('10000000-0000-0000-0000-00000000000a', now() - interval '5 days', 'Clinica Uno', 'Ana', '+1 555 0100', 'phone', 'Walk-ins?', 'en', 'new'),
  ('10000000-0000-0000-0000-00000000000b', now() - interval '2 days', 'Clinica Dos', 'Beto', 'beto@example.com', 'email', 'Precio?', 'es', 'new'),
  ('10000000-0000-0000-0000-00000000000c', now() - interval '1 day', 'Clinica Tres', 'Carla', '+1 555 0102', 'phone', 'No date yet', 'en', 'new'),
  ('10000000-0000-0000-0000-00000000000d', now() - interval '6 days', 'Clinica Cuatro', 'Dora', '+1 555 0103', 'phone', 'Lunes?', 'es', 'new');

-- Signed out and a patient: refused.
set role anon;
do $$ begin perform public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'attended'); raise exception 'anon marked'; exception when insufficient_privilege then raise notice 'ok: signed out cannot mark a visit'; end $$;
reset role;
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000b';
do $$ begin perform public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'attended'); raise exception 'patient marked'; exception when insufficient_privilege then raise notice 'ok: a non-admin cannot mark a visit'; end $$;
reset role;

-- The admin saves dates: Ana's was 2 days ago, Beto's is in 10 days.
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
select public.admin_request_confirm('10000000-0000-0000-0000-00000000000a', current_date - 2, '09:30', 'Bring ID');
select public.admin_request_confirm('10000000-0000-0000-0000-00000000000b', current_date + 10, null, null);

do $$ begin perform public.admin_visit_mark('10000000-0000-0000-0000-00000000000c', 'attended'); raise exception 'marked without a date'; exception when invalid_parameter_value then raise notice 'ok: no appointment date, no outcome'; end $$;
do $$ begin perform public.admin_visit_mark('10000000-0000-0000-0000-00000000000b', 'attended'); raise exception 'attended early'; exception when invalid_parameter_value then raise notice 'ok: attended is refused before the day'; end $$;
do $$ begin perform public.admin_visit_mark('10000000-0000-0000-0000-00000000000b', 'no_show'); raise exception 'no-show early'; exception when invalid_parameter_value then raise notice 'ok: no-show is refused before the day'; end $$;
do $$ begin perform public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'went'); raise exception 'odd outcome'; exception when invalid_parameter_value then raise notice 'ok: an unknown outcome is refused'; end $$;
do $$ begin perform public.admin_visit_mark('10000000-0000-0000-0000-0000000000ff', 'attended'); raise exception 'ghost'; exception when no_data_found then raise notice 'ok: an unknown question is refused'; end $$;

select public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'attended');
select 'attended is recorded with its time and the date it is about',
       (select visit_outcome = 'attended' and visit_outcome_at is not null and visit_outcome_on = current_date - 2
          from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select 'the queue also carries the appointment time', (select appointment_time = '09:30' from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select 'marking does not touch the question''s status or reply times',
       (select status = 'contacted' and replied_at is null and closed_at is null from public.admin_inquiry_queue(10) where patient_name = 'Ana');

-- A wrong press is corrected by marking again, or cleared completely.
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'no_show');
select 'marking again overwrites', (select visit_outcome = 'no_show' from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'clear');
select 'clear removes the mark, its time and its date',
       (select visit_outcome is null and visit_outcome_at is null and visit_outcome_on is null from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'clear');
select 'clearing twice is harmless', (select visit_outcome is null from public.admin_inquiry_queue(10) where patient_name = 'Ana');

-- Rescheduled before the day, then the clinic's new date is saved: the old mark stays, about the old date.
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000b', 'rescheduled');
select public.admin_request_confirm('10000000-0000-0000-0000-00000000000b', current_date + 17, null, null);
select 'a moved date keeps the rescheduled mark, tied to the earlier date',
       (select visit_outcome = 'rescheduled' and visit_outcome_on = current_date + 10 and appointment_on = current_date + 17 from public.admin_inquiry_queue(10) where patient_name = 'Beto');

-- Review of #124 (round 2): clearing that old rescheduled mark must not erase the move either.
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000b', 'clear');
select 'clearing a rescheduled mark about an earlier date keeps the move',
       (select visit_outcome is null and visit_outcome_on is null and visit_rescheduled_from = current_date + 10 and appointment_on = current_date + 17
          from public.admin_inquiry_queue(10) where patient_name = 'Beto');

-- Marking the new date later must not erase that the visit was moved.
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'rescheduled');
select public.admin_request_confirm('10000000-0000-0000-0000-00000000000a', current_date - 1, null, null);
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'attended');
select 'marking the new date keeps the earlier rescheduled date',
       (select visit_outcome = 'attended' and visit_outcome_on = current_date - 1 and visit_rescheduled_from = current_date - 2
          from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'no_show');
select 'correcting the new date''s mark keeps the move', (select visit_outcome = 'no_show' and visit_rescheduled_from = current_date - 2 from public.admin_inquiry_queue(10) where patient_name = 'Ana');
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000a', 'clear');
select 'clear removes the current mark and keeps the move',
       (select visit_outcome is null and visit_rescheduled_from = current_date - 2 from public.admin_inquiry_queue(10) where patient_name = 'Ana');
-- A rescheduled press corrected on the same date is a wrong press, not a move.
select public.admin_request_confirm('10000000-0000-0000-0000-00000000000d', current_date - 3, null, null);
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000d', 'rescheduled');
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000d', 'attended');
select 'rescheduled then went on the same date records no move',
       (select visit_outcome = 'attended' and visit_rescheduled_from is null from public.admin_inquiry_queue(10) where patient_name = 'Dora');
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000d', 'rescheduled');
select public.admin_visit_mark('10000000-0000-0000-0000-00000000000d', 'clear');
select 'clearing a rescheduled mark on the current date records no move',
       (select visit_outcome is null and visit_rescheduled_from is null from public.admin_inquiry_queue(10) where patient_name = 'Dora');
reset role;

-- The table refuses half a mark, even from the service role.
do $$ begin update public.patient_inquiries set visit_outcome = 'attended' where patient_name = 'Carla'; raise exception 'half mark'; exception when check_violation then raise notice 'ok: a mark needs its time and date'; end $$;
do $$ begin update public.patient_inquiries set visit_outcome = 'maybe', visit_outcome_at = now(), visit_outcome_on = current_date where patient_name = 'Carla'; raise exception 'odd value'; exception when check_violation then raise notice 'ok: the outcome values are checked'; end $$;
