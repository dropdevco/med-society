-- Links 0078 must clean up, made the way the old rules allowed: "let it edit" ticked on a
-- listing that is itself a clinic (Clínica Norte, marked a clinic by 0049, managed by Centro
-- Médico Sur), and from a clinic that isn't live. Made-up data.
insert into public.providers (id, name, source, specialty, city, lat, lng, status) values
  ('00000000-0000-4000-8000-0000000000c5', 'Clínica Pendiente', 'self', '{general}', 'Tijuana', 32.5, -117.0, 'pending');
-- A listing a person edited from the dashboard (which stamps updated_at, never updated_by) before 0085 recorded who changes contacts.
insert into public.providers (id, name, source, specialty, city, lat, lng, phone, updated_at) values
  ('00000000-0000-4000-8000-0000000000c8', 'Editado Antes', 'google', '{general}', 'Tijuana', 32.5, -117.0, '+526560008888', now()),
-- One whose team member wrote the phone through the API with no stamp, and has since left.
  ('00000000-0000-4000-8000-0000000000cb', 'Equipo Anterior', 'google', '{general}', 'Tijuana', 32.5, -117.0, '+526560007777', null),
-- And one nobody touched.
  ('00000000-0000-4000-8000-0000000000cc', 'Nunca Editado', 'google', '{general}', 'Tijuana', 32.5, -117.0, '+526560006666', null);
insert into public.provider_claims (provider_id, user_id, status, claimant_role) values
  ('00000000-0000-4000-8000-0000000000cb', '00000000-0000-4000-8000-0000000000e3', 'approved', 'owner');
insert into public.clinic_practitioners (clinic_id, practitioner_id, status, managed) values
  ('00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-0000000000c1', 'active', true),
  ('00000000-0000-4000-8000-0000000000c5', '00000000-0000-4000-8000-0000000000d3', 'active', true);
