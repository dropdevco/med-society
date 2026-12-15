-- Stand-ins for the production tables 0074 reads and writes. Not production's definitions.
-- Synthetic rows only: no real doctor or clinic.
create role anon; create role authenticated;
create table public.providers (
    id uuid primary key, name text not null, specialty text[] not null default '{}',
    source text, "doctoraliaId" text, "googlePlaceId" text);
create table public.doctoralia_doctors (
    doctoralia_id text primary key, entity_type text not null default 'doctor',
    specializations text[] not null default '{}', found_under_slugs text[] not null default '{}',
    mapped_specialties text[] not null default '{}', provider_id uuid references public.providers (id),
    updated_at timestamptz not null default now());
create table public.google_places_san_diego (place_id text primary key, found_via text[] not null default '{}');

insert into public.providers (id, name, specialty, source, "doctoraliaId", "googlePlaceId") values
  -- Doctoralia
  ('00000000-0000-0000-0000-000000000001', 'Dr. Uno Neumólogo',          '{general}',            'doctoralia', 'd1', null),
  ('00000000-0000-0000-0000-000000000002', 'Dra. Dos Mixta',             '{general}',            'doctoralia', 'd2', null),
  ('00000000-0000-0000-0000-000000000003', 'Clínica Tres',               '{general,urgent_care}','doctoralia', 'd3', null),
  ('00000000-0000-0000-0000-000000000004', 'Dr. Cuatro Cirujano',        '{cardiology}',         'doctoralia', 'd4', null),
  ('00000000-0000-0000-0000-000000000005', 'Dr. Cinco Internista',       '{general}',            'doctoralia', 'd5', null),
  -- Google, by name
  ('00000000-0000-0000-0000-000000000011', 'Clínica del Pulmón',         '{general}',            'google', null, 'p11'),
  ('00000000-0000-0000-0000-000000000012', 'Gastro Health',              '{general}',            'google', null, 'p12'),
  ('00000000-0000-0000-0000-000000000013', 'Gastronomía Tijuana Café',   '{general}',            'google', null, 'p13'),
  ('00000000-0000-0000-0000-000000000014', 'Hospital Tórax y Urgencias', '{urgent_care}',        'google', null, 'p14'),
  ('00000000-0000-0000-0000-000000000015', 'Coastal Endoscopy Center',   '{general}',            'google', null, 'p15'),
  -- Google, San Diego searches
  ('00000000-0000-0000-0000-000000000021', 'John Smith, MD',             '{general}',            'google', null, 'p21'),
  ('00000000-0000-0000-0000-000000000022', 'Jane Roe, MD',               '{general}',            'google', null, 'p22'),
  ('00000000-0000-0000-0000-000000000023', 'Maria Lopez, MD',            '{general}',            'google', null, 'p23'),
  ('00000000-0000-0000-0000-000000000024', 'Ana Ruiz, MD',               '{cardiology}',         'google', null, 'p24'),
  -- Self-listed: never touched, whatever the name says
  ('00000000-0000-0000-0000-000000000031', 'Neumología Propia',          '{general}',            'self', null, null);

insert into public.doctoralia_doctors (doctoralia_id, entity_type, specializations, found_under_slugs, mapped_specialties, provider_id) values
  ('d1', 'doctor',   '{Neumólogo}',                    '{neumologo}',            '{general}',             '00000000-0000-0000-0000-000000000001'),
  ('d2', 'doctor',   '{Neumólogo,"Médico general"}',   '{neumologo}',            '{general}',             '00000000-0000-0000-0000-000000000002'),
  ('d3', 'facility', '{}',                             '{clinicas/neumologia}',  '{general,urgent_care}', '00000000-0000-0000-0000-000000000003'),
  ('d4', 'doctor',   '{"Cirujano de tórax"}',          '{cirujano-toracico}',    '{cardiology}',          '00000000-0000-0000-0000-000000000004'),
  ('d5', 'doctor',   '{Internista}',                   '{internista}',           '{general}',             '00000000-0000-0000-0000-000000000005');

insert into public.google_places_san_diego (place_id, found_via) values
  ('p21', '{"internal medicine doctor in San Diego, CA","gastroenterologist in San Diego, CA"}'),
  ('p22', '{"family medicine doctor in San Diego, CA","pulmonologist in San Diego, CA"}'),
  ('p23', '{"family medicine doctor in San Diego, CA","pediatrician in San Diego, CA"}'),
  ('p24', '{"pulmonologist in San Diego, CA"}');
