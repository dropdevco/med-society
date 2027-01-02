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
-- Appointments, second version (0008): one of each status, a time held, a patient without an account, and the changes it told.
insert into messaging.schedules (provider_id, time_zone, taking) values ('c1000000-0000-4000-8000-000000000001', 'America/Denver', true);
insert into messaging.calendars (provider_id, calendar_id, kind, name) values ('c1000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000001', 'room', 'X-ray room');
insert into messaging.services (id, provider_id, kind, minutes) values ('5e100000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'xray', 30);
insert into messaging.service_calendars values ('c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000001');
insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute) select 'c1000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000001', w, 540, 900 from generate_series(1, 7) w;
insert into messaging.days_off (provider_id, from_day, to_day) values ('c1000000-0000-4000-8000-000000000001', current_date + 20, current_date + 21);
insert into messaging.patients (id, provider_id, name, created_by) values ('5b000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'Rosa Inventada', 'f1000000-0000-4000-8000-000000000001');
insert into messaging.visits (provider_id, patient_id, service_id, calendar_id, kind, minutes, gap_minutes, starts_at, time_zone, status, cancelled_by, number, created_by, client_id, updated_by)
select provider_id, '5b000000-0000-4000-8000-000000000001', id, 'ca000000-0000-4000-8000-000000000001', kind, minutes, 0, date_trunc('hour', now()) + n * interval '1 day', 'America/Denver', m[1],
       case when m[1] = 'cancelled' then 'clinic' end, messaging.visit_number(), 'f1000000-0000-4000-8000-000000000001', gen_random_uuid(), 'f1000000-0000-4000-8000-000000000001'
  from messaging.services, pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') with ordinality r (m, n)
 where c.conrelid = 'messaging.visits'::regclass and c.conname = 'visits_status_check';
insert into messaging.visit_choices select provider_id, id, 1, calendar_id, starts_at from messaging.visits where status = 'requested';
insert into messaging.held_time select id, calendar_id, tstzrange(starts_at, starts_at + interval '30 minutes') from messaging.visits where status = 'confirmed';
select messaging.extend_openings();
