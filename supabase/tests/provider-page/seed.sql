-- Made-up listings, people and reviews. None of them is real.
insert into public.providers (id, name, specialty, city, status, phone, email, website, description) values
    ('00000000-0000-4000-8000-0000000000c1', 'Clinica Inventada', '{dentist}', 'Tijuana', 'live', '+52 000 000 0001', 'clinic@example.test', 'https://clinic.example.test', 'A clinic that does not exist.'),
    ('00000000-0000-4000-8000-0000000000d1', 'Dra. Ficticia Uno', '{dentist}', 'Tijuana', 'live', '+52 000 000 0002', null, null, null),
    ('00000000-0000-4000-8000-0000000000d2', 'Dr. Pendiente Dos', '{dentist}', 'Tijuana', 'pending', '+52 000 000 0003', null, null, null),
    ('00000000-0000-4000-8000-0000000000d3', 'Dr. Oculto Tres', '{dentist}', 'Tijuana', 'hidden', '+52 000 000 0004', null, null, null);

insert into public.clinic_practitioners (clinic_id, practitioner_id, status, managed, sort) values
    ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d1', 'active', false, 1),
    ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d2', 'active', true, 2);

-- The clinic's owner manages the pending doctor through the clinic.
insert into public.provider_owners (provider_id, user_id) values
    ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000aaaa');

insert into public.doctoralia_doctors (doctoralia_id, provider_id) values
    ('fake-d1', '00000000-0000-4000-8000-0000000000d1'),
    ('fake-d2', '00000000-0000-4000-8000-0000000000d2');

-- 25 reviews for D1, a day apart, two of them on the same day (order falls back to id); one too short to count.
insert into public.doctoralia_reviews (doctoralia_id, author, rating, published_at, body)
select 'fake-d1', 'Paciente Inventado ' || g, 4 + (g % 2), timestamptz '2026-12-01' - make_interval(days => g), 'Muy buena atencion, numero ' || g
  from generate_series(1, 25) g;
insert into public.doctoralia_reviews (doctoralia_id, author, rating, published_at, body) values
    ('fake-d1', 'Otro Paciente', 5, timestamptz '2026-12-01' - interval '3 days', 'Misma fecha que la tercera'),
    ('fake-d1', 'Corto', 5, timestamptz '2026-12-02', 'ok'),
    ('fake-d2', 'Paciente De Pendiente', 5, timestamptz '2026-12-01', 'No se debe ver');
insert into public.review_embeddings (review_id, body_es, body_en, source_lang)
select id, body, 'Very good care', 'es' from public.doctoralia_reviews where doctoralia_id = 'fake-d1' and id % 3 = 0;
