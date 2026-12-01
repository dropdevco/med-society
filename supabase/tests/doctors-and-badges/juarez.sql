\set ON_ERROR_STOP on
-- 0067: Juárez Med Travel as a cluster organization and a doctor source. Made-up records.
select 'Juárez Med Travel is a cluster with its own doctor source' as check,
  (select count(*) = 1 from public.data_sources d join public.organizations o on o.id = d.organization_id
   where d.slug = 'juarez-med-travel' and o.slug = 'juarez-med-travel' and o.kind = 'cluster' and o.country = 'MX'
     and d.entity = 'doctor' and d.doctor_links = true and d.cadence = 'weekly') as ok;
select 'its permission is recorded, the letter date left empty until it is known' as check,
  (select access = 'permission' and permission_granted_on is null and permission_scope like 'Scrape, store and display a badge%'
     and permission_ref like 'Written permission on paper, granted to DropDev%' from public.data_sources where slug = 'juarez-med-travel') as ok;
select 'its logo is authorized and points at the file that ships' as check,
  (select logo_permission_at = timestamptz '2026-11-30 00:00:00+00' and logo_url = '/logos/orgs/juarez-med-travel.png' from public.organizations where slug = 'juarez-med-travel') as ok;

-- A member a reviewer confirmed (the source prints no cédula, so nothing confirms on its own).
insert into public.providers (id, name, region, specialty) values
  ('00000000-0000-4000-8000-000000007a71', 'Dra. Eva Prueba Juarez', 'elpaso-juarez', '{ophthalmology}');
insert into public.doctors (id, display_name, name_key) values
  ('00000000-0000-4000-8000-000000007a72', 'Dra. Eva Prueba Juarez', 'EVPR');
insert into public.doctor_listings (provider_id, doctor_id, method) values
  ('00000000-0000-4000-8000-000000007a71', '00000000-0000-4000-8000-000000007a72', 'review');
insert into public.source_runs (id, source_slug, started_at, status) values ('01a20000-0000-7000-8000-000000007a73', 'juarez-med-travel', now(), 'green');
insert into public.source_entries (source_slug, external_id, name, label, specialties, cedulas, region, url, facts, first_seen_run_id, last_seen_run_id) values
  ('juarez-med-travel', 'eva-prueba-juarez', 'Eva Prueba Juarez', 'Juárez Med Travel', '{Oftalmología}', '{}', 'elpaso-juarez',
   'https://juarezmedtravel.org/directorio-salud-turismo-medico-ciudad-juarez/medicina/oftalmologia',
   '{"member":"doctor","pages":"oftalmologia"}', '01a20000-0000-7000-8000-000000007a73', '01a20000-0000-7000-8000-000000007a73');
insert into public.doctor_source_ids (source_slug, external_id, doctor_id, status, tier, confidence, first_run_id, last_run_id)
  values ('juarez-med-travel', 'eva-prueba-juarez', '00000000-0000-4000-8000-000000007a72', 'confirmed', 3, 0.9,
          '01a20000-0000-7000-8000-000000007a73', '01a20000-0000-7000-8000-000000007a73');
select 'sync creates the badge' as check,
  (public.sync_source_badges('juarez-med-travel', '01a20000-0000-7000-8000-000000007a73', true)->>'renewed')::int = 1 as ok;
select 'the card reads the organization''s name as an affiliation, linked to the page that lists the member' as check,
  (select b->>'org' = 'juarez-med-travel' and b->>'kind' = 'cluster' and b->>'label' = 'Juárez Med Travel' and b->>'name' = 'Juárez Med Travel'
     and b->>'url' = 'https://juarezmedtravel.org/directorio-salud-turismo-medico-ciudad-juarez/medicina/oftalmologia' and b->>'logo' = '/logos/orgs/juarez-med-travel.png'
   from public.provider_list p, jsonb_array_elements(p.badges) b where p.id = '00000000-0000-4000-8000-000000007a71') as ok;
