-- Stand-ins for the production tables 0076 reads and writes. Not production's definitions.
-- Synthetic rows only: no real doctor or clinic.
create role anon; create role authenticated;
create table public.providers (
    id uuid primary key, name text not null, specialty text[] not null default '{}',
    source text, "doctoraliaId" text, "googlePlaceId" text,
    kind text check (kind is null or kind in ('stay', 'clinic')));  -- as 0049 left it
create table public.doctoralia_doctors (
    doctoralia_id text primary key, entity_type text not null default 'doctor',
    specializations text[] not null default '{}', found_under_slugs text[] not null default '{}',
    mapped_specialties text[] not null default '{}', provider_id uuid references public.providers (id),
    updated_at timestamptz not null default now());
create table public.google_places_san_diego (place_id text primary key, found_via text[] not null default '{}');

-- specialty[1] is the listing's main specialty (icon, map pin, ranking), so
-- exercise.sql checks the order of every array, not only what is in it.
insert into public.providers (id, name, specialty, source, "doctoraliaId", "googlePlaceId", kind) values
  -- Doctoralia
  ('00000000-0000-0000-0000-000000000001', 'Dr. Uno Neumólogo',          '{general}',            'doctoralia', 'd1', null, null),
  ('00000000-0000-0000-0000-000000000002', 'Dra. Dos Mixta',             '{general}',            'doctoralia', 'd2', null, null),
  ('00000000-0000-0000-0000-000000000003', 'Clínica Tres',               '{general,urgent_care}','doctoralia', 'd3', null, null),
  ('00000000-0000-0000-0000-000000000004', 'Dr. Cuatro Cirujano',        '{cardiology}',         'doctoralia', 'd4', null, null),
  ('00000000-0000-0000-0000-000000000005', 'Dr. Cinco Internista',       '{general}',            'doctoralia', 'd5', null, null),
  ('00000000-0000-0000-0000-000000000006', 'Hospital Seis',              '{urgent_care,general}','doctoralia', 'd6', null, null),
  ('00000000-0000-0000-0000-000000000007', 'Dr. Siete Cardiovascular',   '{cardiology}',         'doctoralia', 'd7', null, null),
  ('00000000-0000-0000-0000-000000000008', 'Dra. Ocho Neumóloga',        '{general,pediatrics}', 'doctoralia', 'd8', null, null),
  ('00000000-0000-0000-0000-000000000009', 'Dr. Nueve Neumólogo',        '{general}',            'doctoralia', 'd9', null, null),
  -- Lung plus a specialization that is not lung: keeps general first (compare row 8)
  ('00000000-0000-0000-0000-000000000010', 'Dra. Diez Neumopediatra',    '{general,pediatrics}', 'doctoralia', 'd10', null, null),
  -- Google, by name. 0049's backfill set kind = 'clinic' on every Google listing
  -- not linked to a doctor and not named Dr/Dra, so in production most of these
  -- are clinics. Row 11 stays null to cover listings imported as doctors.
  ('00000000-0000-0000-0000-000000000011', 'Clínica del Pulmón',         '{general}',            'google', null, 'p11', null),
  ('00000000-0000-0000-0000-000000000012', 'Gastro Health',              '{general}',            'google', null, 'p12', 'clinic'),
  ('00000000-0000-0000-0000-000000000013', 'Gastronomía Tijuana Café',   '{general}',            'google', null, 'p13', 'clinic'),
  ('00000000-0000-0000-0000-000000000014', 'Hospital Tórax y Urgencias', '{urgent_care}',        'google', null, 'p14', 'clinic'),
  ('00000000-0000-0000-0000-000000000015', 'Coastal Endoscopy Center',   '{general}',            'google', null, 'p15', 'clinic'),
  ('00000000-0000-0000-0000-000000000016', 'Hospital del Tórax',         '{urgent_care,general}','google', null, 'p16', 'clinic'),
  ('00000000-0000-0000-0000-000000000017', 'Casa de Recuperación Digestiva', '{general}',        'google', null, 'p17', 'stay'),
  -- No specialty at all: gains a main specialty, so the preview must list it
  ('00000000-0000-0000-0000-000000000018', 'Neumología Baja',            '{}',                   'google', null, 'p18', 'clinic'),
  -- Primary care plus another specialty: rule 2 only appends, general stays first
  ('00000000-0000-0000-0000-000000000019', 'Clínica Pulmón Infantil',    '{general,pediatrics}', 'google', null, 'p19', 'clinic'),
  -- Google, San Diego searches ("John Smith, MD" is not named Dr, so 0049 made it a clinic)
  ('00000000-0000-0000-0000-000000000021', 'John Smith, MD',             '{general}',            'google', null, 'p21', 'clinic'),
  ('00000000-0000-0000-0000-000000000022', 'Jane Roe, MD',               '{general}',            'google', null, 'p22', null),
  ('00000000-0000-0000-0000-000000000023', 'Maria Lopez, MD',            '{general}',            'google', null, 'p23', null),
  ('00000000-0000-0000-0000-000000000024', 'Ana Ruiz, MD',               '{cardiology}',         'google', null, 'p24', null),
  ('00000000-0000-0000-0000-000000000025', 'Harbor Recovery House',      '{general}',            'google', null, 'p25', 'stay'),
  -- Linked to Doctoralia, so rule 1 governs it, not the San Diego searches (as in rule 2)
  ('00000000-0000-0000-0000-000000000026', 'Dr. Veintiseis Linked',      '{general}',            'google', 'd26', 'p26', null),
  -- Self-listed: never touched, whatever the name says
  ('00000000-0000-0000-0000-000000000031', 'Neumología Propia',          '{general}',            'self', null, null, null);

insert into public.doctoralia_doctors (doctoralia_id, entity_type, specializations, found_under_slugs, mapped_specialties, provider_id) values
  ('d1', 'doctor',   '{Neumólogo}',                    '{neumologo}',            '{general}',             '00000000-0000-0000-0000-000000000001'),
  ('d2', 'doctor',   '{Neumólogo,"Médico general"}',   '{neumologo}',            '{general}',             '00000000-0000-0000-0000-000000000002'),
  ('d3', 'facility', '{}',                             '{clinicas/neumologia}',  '{general,urgent_care}', '00000000-0000-0000-0000-000000000003'),
  ('d4', 'doctor',   '{"Cirujano de tórax"}',          '{cirujano-toracico}',    '{cardiology}',          '00000000-0000-0000-0000-000000000004'),
  ('d5', 'doctor',   '{Internista}',                   '{internista}',           '{general}',             '00000000-0000-0000-0000-000000000005'),
  ('d6', 'facility', '{}',                             '{clinicas/neumologia}',  '{urgent_care,general}', '00000000-0000-0000-0000-000000000006'),
  ('d7', 'doctor',   '{"Cirujano cardiovascular y torácico"}', '{cirujano-cardiovascular-y-toracico}', '{cardiology}', '00000000-0000-0000-0000-000000000007'),
  ('d8', 'doctor',   '{Neumólogo}',                    '{neumologo}',            '{general,pediatrics}',  '00000000-0000-0000-0000-000000000008'),
  -- Listed under a general slug; only the specialization text says lung (rule 1's second branch)
  ('d9', 'doctor',   '{Neumólogo}',                    '{medico-general}',       '{general}',             '00000000-0000-0000-0000-000000000009'),
  ('d10', 'doctor',  '{Neumólogo,Pediatra}',           '{neumologo-pediatra}',   '{general,pediatrics}',  '00000000-0000-0000-0000-000000000010');

insert into public.google_places_san_diego (place_id, found_via) values
  ('p21', '{"internal medicine doctor in San Diego, CA","gastroenterologist in San Diego, CA"}'),
  ('p22', '{"family medicine doctor in San Diego, CA","pulmonologist in San Diego, CA"}'),
  ('p23', '{"family medicine doctor in San Diego, CA","pediatrician in San Diego, CA"}'),
  ('p24', '{"pulmonologist in San Diego, CA"}'),
  ('p25', '{"pulmonologist in San Diego, CA"}'),
  ('p26', '{"pulmonologist in San Diego, CA"}');
