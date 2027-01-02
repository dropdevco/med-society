-- LOCAL DEMO ONLY: what Clínica Demo Juárez offers in the second version of appointments (0008, 0009), so its Hours and
-- Services pages aren't empty. Invented. messaging/demo.sh loads it when VITE_NEW_APPOINTMENTS=on; the tests don't.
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
select messaging.build_openings(c.provider_id, c.calendar_id, current_date - 1, s.built_to) from messaging.calendars c join messaging.schedules s using (provider_id) where c.provider_id = 'c1000000-0000-4000-8000-000000000001';
commit;
