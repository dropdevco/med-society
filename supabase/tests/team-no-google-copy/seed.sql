-- Made-up listings. None of them is real.
-- c1 (Doctoralia) lists a Doctoralia doctor, a Google-only doctor and a Google-only doctor still pending.
-- d1 (Doctoralia) also practises at c2, a Google-only clinic.
insert into public.providers (id, name, specialty, rating, "reviewCount", status, source) values
    ('00000000-0000-4000-8000-0000000000c1', 'Clinica Inventada',   '{dentist}', 4.8, 90,  'live',    'doctoralia'),
    ('00000000-0000-4000-8000-0000000000c2', 'Clinica Google Dos',  '{dentist}', 4.3, 515, 'live',    'google'),
    ('00000000-0000-4000-8000-0000000000d1', 'Dra. Ficticia Uno',   '{dentist}', 4.9, 37,  'live',    'doctoralia'),
    ('00000000-0000-4000-8000-0000000000d2', 'Dr. Google Inventado', '{dentist}', 4.6, 212, 'live',    'google'),
    ('00000000-0000-4000-8000-0000000000d3', 'Dr. Pendiente Tres',  '{dentist}', 4.1, 8,   'pending', 'google'),
    ('00000000-0000-4000-8000-0000000000d4', 'Dra. Sin Fuente',     '{dentist}', 5,   3,   'live',    null);

insert into public.clinic_practitioners (clinic_id, practitioner_id, status, sort) values
    ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d1', 'active', 1),
    ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d2', 'active', 2),
    ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d3', 'active', 3),
    ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d4', 'active', 4),
    ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000d1', 'active', 1);
