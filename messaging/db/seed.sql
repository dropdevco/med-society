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
         messaging.conversations, messaging.audit_log restart identity cascade;

-- Ana and Luis agreed to the privacy notice before their first message (Ana read it in
-- English, Luis in Spanish). Marta has not: her first message asks her first.
insert into messaging.consents (user_id, kind, notice_version, language, at) values
    ('b1000000-0000-4000-8000-000000000001', 'given', '2026-12-08', 'en', now() - interval '3 days' - interval '2 minutes'),
    ('b1000000-0000-4000-8000-000000000002', 'given', '2026-12-08', 'es', now() - interval '5 hours' - interval '2 minutes');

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
