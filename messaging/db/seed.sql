-- LOCAL ONLY. Invented people, messages and summaries for development and the demo.
-- No real patient, doctor or clinic. IDs are fixed so tests and the API can name them.
-- Listing names live in Supabase in real use; they appear here only in comments.
--
-- Listings (Supabase providers.id)
--   c1000000-...-0001  Clínica Demo Juárez   clinic: front desk + two doctors
--   c1000000-...-0002  Dental Demo Tijuana   clinic: owner only
--   d1000000-...-0001  Dr. Demo López        doctor, linked to Clínica Demo Juárez
--   d1000000-...-0002  Dra. Demo Ruiz        doctor, linked to Clínica Demo Juárez
--   d1000000-...-0003  Dra. Demo Soto        doctor who runs her own listing (no clinic)
--
-- People (Supabase auth.users.id) and the request context the API would set for them
--   f1000000-...-0001  front desk, Juárez    provider_ids {c1..01}
--   f1000000-...-0002  owner, Juárez         provider_ids {c1..01}
--   f1000000-...-0003  owner, Tijuana        provider_ids {c1..02}
--   e1000000-...-0001  Dr. López             doctor_links {c1..01:d1..01}
--   e1000000-...-0002  Dra. Ruiz             doctor_links {c1..01:d1..02}
--   e1000000-...-0003  Dra. Soto             provider_ids {d1..03}, doctor_links {d1..03:d1..03}
--   b1000000-...-0001  Ana Prueba            patient
--   b1000000-...-0002  Luis Ejemplo          patient
--   b1000000-...-0003  Marta Nueva           patient who has not written yet, nor agreed to the privacy notice

truncate messaging.consents, messaging.alerts, messaging.alert_contacts, messaging.summary_entry_checks, messaging.summary_entries, messaging.patient_summaries,
         messaging.read_markers, messaging.taken_back_messages, messaging.messages, messaging.conversation_events, messaging.care_team,
         messaging.conversations, messaging.audit_log, messaging.appointments, messaging.booking_settings,
         messaging.schedules, messaging.visit_steps restart identity cascade;

-- No switch from one notice to the next going on here: only the newest counts.
update messaging.privacy_notices set only_from = '-infinity';

-- Ana and Luis agreed to the privacy notice before their first message (Ana read it in
-- English, Luis in Spanish). Marta has not: her first message asks her first.
insert into messaging.consents (user_id, kind, notice_version, language, at) values
    ('b1000000-0000-4000-8000-000000000001', 'given', '2026-12-31', 'en', now() - interval '3 days' - interval '2 minutes'),
    ('b1000000-0000-4000-8000-000000000002', 'given', '2026-12-31', 'es', now() - interval '5 hours' - interval '2 minutes');

-- Conversations, one per patient and listing
--   a..01  Ana  · Clínica Demo Juárez (the front desk added Dr. López to her care team)
--   a..02  Ana  · Dental Demo Tijuana
--   a..03  Luis · Clínica Demo Juárez
--   a..05  Luis · Dra. Soto (her own listing: she is its front desk and its doctor)
-- The message trigger fills last_patient_message_at, last_clinic_message_at and
-- needs_response. Waiting for a reply after the seed: all four.
insert into messaging.conversations (id, provider_id, patient_user_id, patient_display_name, opened_by, created_at) values
    ('a0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001',
     'Ana Prueba', 'b1000000-0000-4000-8000-000000000001', now() - interval '3 days'),
    ('a0000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001',
     'Ana Prueba', 'b1000000-0000-4000-8000-000000000001', now() - interval '1 day'),
    ('a0000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002',
     'Luis Ejemplo', 'b1000000-0000-4000-8000-000000000002', now() - interval '3 hours'),
    ('a0000000-0000-4000-8000-000000000005', 'd1000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000002',
     'Luis Ejemplo', 'b1000000-0000-4000-8000-000000000002', now() - interval '5 hours');

-- The front desk added Dr. López to Ana's care team (add_doctor() writes these in real use).
insert into messaging.care_team (conversation_id, practitioner_id, added_by, added_at) values
    ('a0000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', now() - interval '49 hours');
insert into messaging.conversation_events (conversation_id, kind, practitioner_id, actor_user_id, at) values
    ('a0000000-0000-4000-8000-000000000001', 'connected', 'd1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', now() - interval '49 hours');

-- 9e..10 is a team note from Dr. López to the front desk: Ana never sees it.
-- 9e..05 is Ana asking Dr. López directly (a mention), so it waits on him.
insert into messaging.messages (id, conversation_id, sender_user_id, sender_side, body, about_practitioner_id, created_at, sender_name,
                                sender_practitioner_id, team_only, mentions) values
    ('9e000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient',
     'Hello, I would like dental implants for two lower molars. My left side hurts when I chew. (Test data.)',
     'd1000000-0000-4000-8000-000000000001', now() - interval '3 days', null, null, false, '{}'),
    ('9e000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic',
     'Hi Ana, thanks for writing. How long has it hurt, and do you have any allergies? (Test reply from the front desk.)',
     null, now() - interval '71 hours', 'Sofía Demo', null, false, '{}'),
    ('9e000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient',
     'About three months. I am allergic to penicillin. (Test data.)',
     null, now() - interval '70 hours', null, null, false, '{}'),
    ('9e000000-0000-4000-8000-000000000009', 'a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', 'clinic',
     'Thank you, Ana. Dr. López has joined our conversation and will write to you here. (Test reply.)',
     null, now() - interval '49 hours', 'Sofía Demo', null, false, '{}'),
    ('9e000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic',
     'Hi Ana, I am Dr. López. I have read your summary. Before planning implants I would like a panoramic X-ray. (Test data.)',
     null, now() - interval '48 hours', 'Dr. Demo López', 'd1000000-0000-4000-8000-000000000001', false, '{}'),
    ('9e000000-0000-4000-8000-000000000010', 'a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', 'clinic',
     'Could you check whether radiology has a morning slot on her consultation day? (Test team note.)',
     null, now() - interval '48 hours' + interval '2 minutes', 'Dr. Demo López', 'd1000000-0000-4000-8000-000000000001', true,
     '{c1000000-0000-4000-8000-000000000001}'),
    ('9e000000-0000-4000-8000-000000000005', 'a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'patient',
     'Sounds good. Can I get the X-ray the same day as the consultation? (Test data.)',
     null, now() - interval '47 hours', null, null, false, '{d1000000-0000-4000-8000-000000000001}'),
    ('9e000000-0000-4000-8000-000000000006', 'a0000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001', 'patient',
     'Hola, ¿cuánto cuesta una consulta? Datos de prueba.', null, now() - interval '1 day', null, null, false, '{}'),
    ('9e000000-0000-4000-8000-000000000007', 'a0000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000002', 'patient',
     'Do you accept walk-ins on Saturdays? (Test data.)', null, now() - interval '3 hours', null, null, false, '{}'),
    ('9e000000-0000-4000-8000-000000000008', 'a0000000-0000-4000-8000-000000000005', 'b1000000-0000-4000-8000-000000000002', 'patient',
     'Dra. Soto, do you see patients for knee pain? (Test data.)', null, now() - interval '5 hours', null, null, false, '{}');

insert into messaging.read_markers (conversation_id, user_id, last_read_at) values
    ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', now() - interval '47 hours'),
    ('a0000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000001', now() - interval '49 hours'),
    ('a0000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001', now() - interval '48 hours');

-- Ana's summary at the Juárez clinic: what the front desk gathered, then Dr. López's assessment.
-- The symptom rests on Ana's own message (9e..03), with the front desk's note under it.
insert into messaging.patient_summaries (id, provider_id, patient_user_id, created_at) values
    ('5a000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', now() - interval '3 days');

-- Entries 5e..01 to 5e..06. 5e..06: Ana takes no medication ("none reported").
insert into messaging.summary_entries (id, summary_id, section, kind, body, onset, author_user_id, author_role, created_at, message_id) values
    ('5e000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000001', 'reason', 'entry', 'Dental implants, two lower molars', null,
     'f1000000-0000-4000-8000-000000000001', 'front_desk', now() - interval '71 hours', null),
    ('5e000000-0000-4000-8000-000000000002', '5a000000-0000-4000-8000-000000000001', 'symptom', 'entry', 'Pain when chewing on the left side', (current_date - 90),
     'f1000000-0000-4000-8000-000000000001', 'front_desk', now() - interval '70 hours', '9e000000-0000-4000-8000-000000000003'),
    ('5e000000-0000-4000-8000-000000000003', '5a000000-0000-4000-8000-000000000001', 'allergy', 'entry', 'Penicillin', null,
     'f1000000-0000-4000-8000-000000000001', 'front_desk', now() - interval '70 hours', null),
    ('5e000000-0000-4000-8000-000000000004', '5a000000-0000-4000-8000-000000000001', 'logistics', 'entry', 'Travelling from Albuquerque; prefers a morning appointment', null,
     'f1000000-0000-4000-8000-000000000001', 'front_desk', now() - interval '70 hours', null),
    ('5e000000-0000-4000-8000-000000000005', '5a000000-0000-4000-8000-000000000001', 'assessment', 'entry', 'Possible bone loss at lower left first molar; panoramic X-ray before an implant plan', null,
     'e1000000-0000-4000-8000-000000000001', 'doctor', now() - interval '2 days', null),
    ('5e000000-0000-4000-8000-000000000006', '5a000000-0000-4000-8000-000000000001', 'medication', 'none_reported', null, null,
     'f1000000-0000-4000-8000-000000000001', 'front_desk', now() - interval '70 hours', null);

-- Dr. López checked the allergy the front desk recorded.
insert into messaging.summary_entry_checks (entry_id, doctor_user_id, checked_at) values
    ('5e000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000001', now() - interval '2 days');

-- Where alerts go (invented numbers and addresses). Clínica Demo Juárez's front desk
-- keeps two; nobody else has set anything up, so they are reached on their listing's
-- phone or e-mail (messaging/api/src/demo.ts), and Dra. Ruiz, who has neither, through
-- the clinic. Patients are told at their account's e-mail.
insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, label, added_by) values
    ('listing', 'c1000000-0000-4000-8000-000000000001', 'phone', '+12025550101', 'Front desk', 'f1000000-0000-4000-8000-000000000001'),
    ('listing', 'c1000000-0000-4000-8000-000000000001', 'email', 'recepcion@clinica-demo.example', null, 'f1000000-0000-4000-8000-000000000001'),
    ('patient', 'b1000000-0000-4000-8000-000000000001', 'email', 'ana.prueba@pacientes-demo.example', null, 'b1000000-0000-4000-8000-000000000001'),
    ('patient', 'b1000000-0000-4000-8000-000000000002', 'email', 'luis.ejemplo@pacientes-demo.example', null, 'b1000000-0000-4000-8000-000000000002');

-- Appointments (0002). Clínica Demo Juárez has set its own up: check-ups with either doctor, cleanings
-- with Dra. Ruiz, implant evaluations with Dr. López, X-rays by department, and lab tests with no
-- appointment. Dental Demo Tijuana and Dra. Soto have set nothing up, so nobody can ask for one there yet.
--   ca..01  Imaging (two patients at once)      ca..02  Laboratory
insert into messaging.booking_settings (provider_id, version, accepting, time_zone) values ('c1000000-0000-4000-8000-000000000001', 1, true, 'America/Denver');
insert into messaging.booking_calendars (provider_id, ref, kind, name, hours, capacity) values
    ('c1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'clinic', null,
     '{"mon":[["09:00","14:00"],["16:00","19:00"]],"tue":[["09:00","14:00"],["16:00","19:00"]],"wed":[["09:00","14:00"],["16:00","19:00"]],"thu":[["09:00","14:00"],["16:00","19:00"]],"fri":[["09:00","14:00"],["16:00","19:00"]],"sat":[["09:00","13:00"]],"sun":[]}', 1),
    ('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'doctor', null,
     '{"mon":[["09:00","14:00"]],"tue":[["09:00","14:00"]],"wed":[],"thu":[["09:00","14:00"]],"fri":[],"sat":[],"sun":[]}', 1),
    ('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 'doctor', null, null, 1),
    ('c1000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000001', 'department', 'Imaging',
     '{"mon":[["08:00","12:00"]],"tue":[["08:00","12:00"]],"wed":[["08:00","12:00"]],"thu":[["08:00","12:00"]],"fri":[["08:00","12:00"]],"sat":[],"sun":[]}', 2),
    ('c1000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000002', 'department', 'Laboratory',
     '{"mon":[["07:00","11:00"]],"tue":[["07:00","11:00"]],"wed":[["07:00","11:00"]],"thu":[["07:00","11:00"]],"fri":[["07:00","11:00"]],"sat":[["07:00","10:00"]],"sun":[]}', 1);
insert into messaging.booking_types (id, provider_id, kind, name, minutes, needs_appointment, note, calendars, position) values
    ('ce000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'checkup', null, 30, true, null,
     '{d1000000-0000-4000-8000-000000000001,d1000000-0000-4000-8000-000000000002}', 0),
    ('ce000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001', 'cleaning', null, 45, true, null, '{d1000000-0000-4000-8000-000000000002}', 1),
    ('ce000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000001', 'other', 'Implant evaluation', 60, true, 'Bring any X-rays you already have. (Test data.)',
     '{d1000000-0000-4000-8000-000000000001}', 2),
    ('ce000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000001', 'xray', null, 20, true, null, '{ca000000-0000-4000-8000-000000000001}', 3),
    ('ce000000-0000-4000-8000-000000000005', 'c1000000-0000-4000-8000-000000000001', 'lab', null, 15, false, 'Come without eating for 8 hours. (Test data.)',
     '{ca000000-0000-4000-8000-000000000002}', 4);

-- Where its doctors' hours stand (0005), as after a save of its own: the next change is told from these.
insert into messaging.booking_hours_kept (provider_id, ref, does, hours, types, closures, openings)
select 'c1000000-0000-4000-8000-000000000001', h.* from messaging.doctors_hours('c1000000-0000-4000-8000-000000000001') h;

-- Luis asked for a check-up with Dr. López three days ago (always a working day or more, so it shows as late); Ana has a confirmed X-ray. On weekdays two and three
-- weeks from now, on the clinic's clock.
insert into messaging.appointments (id, provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, starts_at, time_zone, status, client_id,
                                    created_at, updated_at, updated_by)
select v.id, 'c1000000-0000-4000-8000-000000000001', v.patient, v.name, v.type_id, v.kind, v.minutes, v.calendar, v.times, v.starts_at, 'America/Denver', v.status,
       gen_random_uuid(), now() - v.ago, now() - v.ago, v.by_who
  from (select (date_trunc('week', now() at time zone 'America/Denver') + interval '14 days') as monday) w
 cross join lateral (values
    ('af000000-0000-4000-8000-000000000001'::uuid, 'b1000000-0000-4000-8000-000000000002'::uuid, 'Luis Ejemplo', 'ce000000-0000-4000-8000-000000000001'::uuid, 'checkup', 30,
     'd1000000-0000-4000-8000-000000000001'::uuid,
     array[(w.monday + interval '10 hours') at time zone 'America/Denver', (w.monday + interval '3 days 11 hours') at time zone 'America/Denver'],
     null::timestamptz, 'requested', 'b1000000-0000-4000-8000-000000000002'::uuid, interval '3 days'),
    ('af000000-0000-4000-8000-000000000002'::uuid, 'b1000000-0000-4000-8000-000000000001'::uuid, 'Ana Prueba', 'ce000000-0000-4000-8000-000000000004'::uuid, 'xray', 20,
     'ca000000-0000-4000-8000-000000000001'::uuid,
     array[(w.monday + interval '8 days 9 hours') at time zone 'America/Denver'],
     (w.monday + interval '8 days 9 hours') at time zone 'America/Denver', 'confirmed', 'f1000000-0000-4000-8000-000000000001'::uuid, interval '2 hours')
 ) v(id, patient, name, type_id, kind, minutes, calendar, times, starts_at, status, by_who, ago);
