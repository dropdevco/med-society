-- Links 0078 must clean up, made the way the old rules allowed: "let it edit" ticked on a
-- listing that is itself a clinic (Clínica Norte, marked a clinic by 0049, managed by Centro
-- Médico Sur), and from a clinic that isn't live. Made-up data.
insert into public.providers (id, name, source, specialty, city, lat, lng, status) values
  ('00000000-0000-4000-8000-0000000000c5', 'Clínica Pendiente', 'self', '{general}', 'Tijuana', 32.5, -117.0, 'pending');
-- A listing a person edited before 0081 recorded who changes contacts.
insert into public.providers (id, name, source, specialty, city, lat, lng, phone, updated_by) values
  ('00000000-0000-4000-8000-0000000000c8', 'Editado Antes', 'google', '{general}', 'Tijuana', 32.5, -117.0, '+526560008888',
   '00000000-0000-4000-8000-0000000000e3');
insert into public.clinic_practitioners (clinic_id, practitioner_id, status, managed) values
  ('00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-0000000000c1', 'active', true),
  ('00000000-0000-4000-8000-0000000000c5', '00000000-0000-4000-8000-0000000000d3', 'active', true);
