\set ON_ERROR_STOP on
-- Made-up listings and people. Nothing here is a real doctor, phone or address.
insert into auth.users values
  ('00000000-0000-4000-8000-0000000000ba', 'ana@team.test', now()),        -- an admin
  ('00000000-0000-4000-8000-0000000000bb', 'someone@visitor.test', now()); -- any signed-in account
insert into public.app_admins values ('ana@team.test');
insert into public.providers (id, name, city, address, phone, email, status) values
  ('00000000-0000-4000-8000-00000000c001', 'Consultorio Lucía Inventada Ruiz', 'Tijuana', 'Calle Falsa 1', '+52 664 555 0101', 'lucia@inventada.test', 'live'),
  ('00000000-0000-4000-8000-00000000c002', 'Clínica Ficticia Montes',          'Ciudad Juárez', 'Av. Imaginaria 2', '656 555 0202', 'montes@ficticia.test', 'live'),
  ('00000000-0000-4000-8000-00000000c003', 'Hospital Oculto Pérez',            'Tijuana', 'Calle Oculta 3', '664 555 0303', 'oculto@perez.test', 'hidden'),
  -- A Google copy of the first listing at the same address: the place shows once.
  ('00000000-0000-4000-8000-00000000c004', 'Consultorio Lucía Inventada Ruiz', 'Tijuana', 'Calle Falsa 1', null, null, 'live');
insert into public.provider_owners values ('00000000-0000-4000-8000-00000000c004', '00000000-0000-4000-8000-0000000000bb');
