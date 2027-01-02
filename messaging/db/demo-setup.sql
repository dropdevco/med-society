-- LOCAL DEMO ONLY: what Clínica Demo Juárez offers in the second version of appointments (0008, 0009), so its Hours and
-- Services pages, its calendar (0010) and its history aren't empty. Invented. messaging/demo.sh loads it when VITE_NEW_APPOINTMENTS=on; the tests don't.
begin;
insert into messaging.schedules (provider_id, time_zone, taking, built_to)
values ('c1000000-0000-4000-8000-000000000001', 'America/Denver', true, ((now() at time zone 'America/Denver')::date + interval '12 months')::date) on conflict do nothing;
insert into messaging.calendars (provider_id, calendar_id, kind)
select 'c1000000-0000-4000-8000-000000000001', d::uuid, 'doctor' from unnest(array['d1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002']) d on conflict do nothing;
insert into messaging.services (id, provider_id, kind, name, minutes, needs_appointment, note, position) values
    ('5e100000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'consultation', null, 30, true, null, 0),
    ('5e100000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001', 'checkup', null, 45, true, null, 1),
    ('5e100000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001', 'xray', null, 30, true, null, 2),
    ('5e100000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000001', 'lab', null, 15, false, 'Ven en ayunas', 3),
    ('5e100000-0000-4000-8000-000000000005', 'c1000000-0000-4000-8000-000000000001', 'cleaning', null, 60, true, null, 4)
on conflict do nothing;
insert into messaging.service_calendars (provider_id, service_id, calendar_id)
select 'c1000000-0000-4000-8000-000000000001', ('5e100000-0000-4000-8000-00000000000' || s)::uuid, ('d1000000-0000-4000-8000-00000000000' || d)::uuid
  from (values (1, 1), (2, 1), (1, 2), (3, 2)) x (s, d) on conflict do nothing;
-- Dr. López: consultations with a gap at midday, and check-ups in the afternoon. Dra. Ruiz: consultations, and X-rays at the same hours.
insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute)
select 'c1000000-0000-4000-8000-000000000001', ('5e100000-0000-4000-8000-00000000000' || s)::uuid, ('d1000000-0000-4000-8000-00000000000' || d)::uuid, w, a, b
  from (values (1, 1, 1, 5, 480, 720), (1, 1, 1, 5, 780, 1020), (2, 1, 1, 4, 840, 1020), (1, 2, 1, 5, 540, 900), (3, 2, 2, 5, 540, 780)) x (s, d, first, last, a, b)
 cross join lateral generate_series(x.first, x.last) w
on conflict do nothing;
insert into messaging.days_off (provider_id, calendar_id, service_ids, from_day, to_day)
select 'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', null, current_date + 10, current_date + 11
 where not exists (select 1 from messaging.days_off where provider_id = 'c1000000-0000-4000-8000-000000000001');
-- Patients: Ana and Luis have accounts, the clinic wrote down the rest. Two are called Rosa Inventada.
insert into messaging.patients (id, provider_id, user_id, name, phone, email, born, created_by) values
    ('9a000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'Ana Prueba', '915 555 0101', 'ana.prueba@pacientes-demo.example', '1984-03-12', 'f1000000-0000-4000-8000-000000000001'),
    ('9a000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', 'Luis Ejemplo', '915 555 0102', 'luis.ejemplo@pacientes-demo.example', '1979-08-30', 'f1000000-0000-4000-8000-000000000001'),
    ('9a000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001', null, 'Rosa Inventada', '915 555 0103', null, '1990-05-02', 'f1000000-0000-4000-8000-000000000001'),
    ('9a000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000001', null, 'Rosa Inventada', '915 555 0104', null, '1961-11-23', 'f1000000-0000-4000-8000-000000000001'),
    ('9a000000-0000-4000-8000-000000000005', 'c1000000-0000-4000-8000-000000000001', null, 'Pedro Muestra', '656 555 0105', null, '1972-01-19', 'f1000000-0000-4000-8000-000000000001'),
    ('9a000000-0000-4000-8000-000000000006', 'c1000000-0000-4000-8000-000000000001', null, 'Carla Simulada', '656 555 0106', 'carla@pacientes-demo.example', null, 'f1000000-0000-4000-8000-000000000001'),
    ('9a000000-0000-4000-8000-000000000007', 'c1000000-0000-4000-8000-000000000001', null, 'Marta Fingida', '915 555 0107', null, '1988-06-14', 'f1000000-0000-4000-8000-000000000001'),
    ('9a000000-0000-4000-8000-000000000008', 'c1000000-0000-4000-8000-000000000001', null, 'Jorge Supuesto', '656 555 0108', null, '1955-09-27', 'f1000000-0000-4000-8000-000000000001')
on conflict do nothing;
-- The n-th day the clinic is in from today (0: today, or Monday on a weekend), or before it.
create function pg_temp.workday(n integer) returns date language sql as $$
    with t as (select (now() at time zone 'America/Denver')::date as today)
    select case when n >= 0 then (select d::date from t, generate_series(t.today, t.today + 60, interval '1 day') d where extract(isodow from d) < 6 order by d offset n limit 1)
                else (select d::date from t, generate_series(t.today - 1, t.today - 60, interval '-1 day') d where extract(isodow from d) < 6 order by d desc offset -n - 1 limit 1) end;
$$;
create temp table demo_visits on commit drop as
select ('7e100000-0000-4000-8000-' || lpad(x.n::text, 12, '0'))::uuid as id, x.*, ((pg_temp.workday(x.day) + make_interval(mins => x.minute)) at time zone 'America/Denver') as at
  from (values -- patient, service, doctor, day, minute, status, number
    (1, 1, 1, 1, 1, 540, 'confirmed', 'D2M4-K7Q2', null), (2, 3, 1, 1, 1, 630, 'confirmed', 'D2M4-K7Q3', null), (3, 5, 2, 1, 1, 870, 'confirmed', 'D2M4-K7Q4', null),
    (4, 6, 3, 2, 1, 570, 'confirmed', 'D2M4-K7Q5', null), (5, 4, 1, 2, 1, 840, 'confirmed', 'D2M4-K7Q6', null), (6, 5, 1, 2, 3, 600, 'confirmed', 'D2M4-K7Q7', null),
    (7, 1, 1, 1, -8, 540, 'confirmed', 'D2M4-K7Q8', null), (8, 5, 3, 2, -5, 660, 'confirmed', 'D2M4-K7Q9', null), (9, 2, 1, 1, -4, 600, 'no_show', 'D2M4-K7R2', null),
    (10, 4, 2, 1, -2, 900, 'cancelled', 'D2M4-K7R3', 'patient'), (11, 6, 1, 2, -6, 720, 'cancelled', 'D2M4-K7R4', 'clinic'), (12, 3, 1, 1, -1, 540, 'confirmed', 'D2M4-K7R5', null),
    (13, 7, 1, 1, -3, 660, 'cancelled', 'D2M4-K7R6', 'patient'), (14, 8, 3, 2, -7, 600, 'no_show', 'D2M4-K7R7', null)
  ) x (n, patient, service, doctor, day, minute, status, number, by_who);
insert into messaging.visits (id, provider_id, patient_id, service_id, calendar_id, kind, minutes, gap_minutes, starts_at, time_zone, status, cancelled_by, number, created_by, client_id, updated_by, created_at, updated_at)
select x.id, v.provider_id, ('9a000000-0000-4000-8000-00000000000' || x.patient)::uuid, v.id, ('d1000000-0000-4000-8000-00000000000' || x.doctor)::uuid, v.kind, v.minutes, v.gap_minutes, x.at, 'America/Denver',
       x.status, x.by_who, x.number, 'f1000000-0000-4000-8000-000000000001', x.id, 'f1000000-0000-4000-8000-000000000001', least(x.at, now()) - interval '9 days', least(x.at, now()) - interval '1 day'
  from demo_visits x join messaging.services v on v.id = ('5e100000-0000-4000-8000-00000000000' || x.service)::uuid on conflict do nothing;
insert into messaging.held_time (visit_id, calendar_id, during)
select v.id, v.calendar_id, tstzrange(v.starts_at, v.starts_at + make_interval(mins => v.minutes + v.gap_minutes)) from messaging.visits v join demo_visits x on x.id = v.id where v.status = 'confirmed' on conflict do nothing;
-- Two requests: Luis has waited two weeks for a check-up, and Ana wants to move hers to any doctor.
insert into messaging.visits (id, provider_id, patient_id, service_id, calendar_id, kind, minutes, gap_minutes, starts_at, time_zone, status, moves_id, created_by, client_id, updated_by, created_at, updated_at) values
    ('7e100000-0000-4000-8000-000000000021', 'c1000000-0000-4000-8000-000000000001', '9a000000-0000-4000-8000-000000000002', '5e100000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'checkup', 45, 0,
     (pg_temp.workday(1) + time '15:30') at time zone 'America/Denver', 'America/Denver', 'requested', null, 'b1000000-0000-4000-8000-000000000002', '7e100000-0000-4000-8000-000000000021', 'b1000000-0000-4000-8000-000000000002', now() - interval '14 days', now() - interval '14 days'),
    ('7e100000-0000-4000-8000-000000000022', 'c1000000-0000-4000-8000-000000000001', '9a000000-0000-4000-8000-000000000001', '5e100000-0000-4000-8000-000000000001', null, 'consultation', 30, 0,
     (pg_temp.workday(2) + time '11:00') at time zone 'America/Denver', 'America/Denver', 'requested', '7e100000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', '7e100000-0000-4000-8000-000000000022', 'b1000000-0000-4000-8000-000000000001', now() - interval '20 minutes', now() - interval '20 minutes')
on conflict do nothing;
insert into messaging.visit_choices (provider_id, visit_id, position, calendar_id, starts_at)
select 'c1000000-0000-4000-8000-000000000001', ('7e100000-0000-4000-8000-0000000000' || x.visit)::uuid, x.n, x.who::uuid, (pg_temp.workday(x.day) + make_interval(mins => x.minute)) at time zone 'America/Denver'
  from (values (21, 1, 'd1000000-0000-4000-8000-000000000001', 1, 930), (21, 2, 'd1000000-0000-4000-8000-000000000001', 2, 840), (22, 1, null, 2, 660), (22, 2, null, 3, 840)) x (visit, n, who, day, minute)
on conflict do nothing;
select messaging.build_openings(c.provider_id, c.calendar_id, current_date - 1, s.built_to) from messaging.calendars c join messaging.schedules s using (provider_id) where c.provider_id = 'c1000000-0000-4000-8000-000000000001';
commit;
