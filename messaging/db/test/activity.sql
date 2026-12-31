-- What a database in use holds, kept (exercise.sql undoes all it does), before run.sh applies the
-- migrations once more: every action the audit log allows now, whichever file added it, an
-- alert for every reason, a Google Calendar of a clinic's and a doctor's, days off, and a change of a doctor's hours.
insert into messaging.audit_log (actor_user_id, action)
select 'f1000000-0000-4000-8000-000000000001', m[1]
  from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_.]+)''', 'g') m
 where c.conrelid = 'messaging.audit_log'::regclass and c.conname = 'audit_log_action_check';
insert into messaging.alerts (appointment_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, queued_by)
select 'af000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'listing', 'c1000000-0000-4000-8000-000000000001', m[1], 'email', 'demo@clinic.example', 'settings', 'b1000000-0000-4000-8000-000000000002'
  from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') m
 where c.conrelid = 'messaging.alerts'::regclass and c.conname = 'alerts_reason_check';
insert into messaging.calendar_links (provider_id, token, connected_by, account) values ('c1000000-0000-4000-8000-000000000001', repeat('x', 40), 'f1000000-0000-4000-8000-000000000001', repeat('a', 64));
insert into messaging.calendar_matches values ('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'a@x.example');
insert into messaging.doctor_calendars (doctor_id, token, connected_by, google_ids) values ('d1000000-0000-4000-8000-000000000002', repeat('r', 40), 'e1000000-0000-4000-8000-000000000002', '{r@x.example}');
insert into messaging.booking_closures (provider_id, ref, from_day, to_day) values ('c1000000-0000-4000-8000-000000000001', null, current_date + 3, current_date + 4);
insert into messaging.booking_changes (provider_id, ref, what, by_doctor) values ('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', '{hours,types,off,extra}', true);
-- As before there were numbers (0006): one confirmed and moved, with none. Applying it again gives both the same one.
alter table messaging.appointments drop constraint appointments_numbered;
insert into messaging.appointments (id, provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, starts_at, time_zone, status, moves_id, client_id, updated_by, created_at)
select 'af000000-0000-4000-8000-0000000000e9', provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, starts_at + interval '7 days', time_zone, 'confirmed', id, gen_random_uuid(), updated_by, now()
  from messaging.appointments where id = 'af000000-0000-4000-8000-000000000002';
update messaging.appointments set status = 'replaced' where id = 'af000000-0000-4000-8000-000000000002';
update messaging.appointments set number = null;
