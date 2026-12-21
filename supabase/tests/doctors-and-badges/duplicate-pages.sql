\set ON_ERROR_STOP on
-- 0094: one doctor, and one listing, on two pages of a source with the same label. Made-up records.
\set RD '''01a20000-0000-7000-8000-00000000dd01'''
\set RF '''01a20000-0000-7000-8000-00000000dd02'''
insert into public.providers (id, name, region, specialty) values
  ('00000000-0000-4000-8000-00000000dd01', 'Dr. Ivan Prueba Doble', 'sandiego-tijuana', '{general_surgery}'),
  ('00000000-0000-4000-8000-00000000dd02', 'Clínica Prueba Doble', 'sandiego-tijuana', '{}');
insert into public.doctors (id, display_name, name_key) values ('00000000-0000-4000-8000-00000000dd03', 'Dr. Ivan Prueba Doble', 'IVPR');
insert into public.doctor_listings (provider_id, doctor_id, method) values
  ('00000000-0000-4000-8000-00000000dd01', '00000000-0000-4000-8000-00000000dd03', 'review');
insert into public.source_runs (id, source_slug, started_at, status) values (:RD, 'hospital-angeles', now(), 'green'), (:RF, 'jci', now(), 'green');
insert into public.source_entries (source_slug, external_id, name, label, url, first_seen_run_id, last_seen_run_id) values
  ('hospital-angeles', 'ivan-prueba-doble', 'Iván Prueba Doble', 'Hospital Angeles Tijuana', 'https://example.test/a', :RD, :RD),
  ('hospital-angeles', 'leonardo-ivan-prueba-doble', 'Leonardo Ivan Prueba Doble', 'Hospital Angeles Tijuana', 'https://example.test/b', :RD, :RD);
insert into public.doctor_source_ids (source_slug, external_id, doctor_id, status, tier, confidence, first_run_id, last_run_id) values
  ('hospital-angeles', 'ivan-prueba-doble', '00000000-0000-4000-8000-00000000dd03', 'confirmed', 3, 1, :RD, :RD),
  ('hospital-angeles', 'leonardo-ivan-prueba-doble', '00000000-0000-4000-8000-00000000dd03', 'confirmed', 3, 1, :RD, :RD);
select 'a doctor on two pages with one label syncs without an error, as one badge' as check,
  (public.sync_source_badges('hospital-angeles', :RD, true)->>'renewed')::int = 1 as ok;
select 'only one badge was written' as check,
  (select count(*) = 1 from public.doctor_affiliations where doctor_id = '00000000-0000-4000-8000-00000000dd03' and source_slug = 'hospital-angeles') as ok;
select 'running it again renews the same badge' as check,
  (public.sync_source_badges('hospital-angeles', :RD, true)->>'renewed')::int = 1
  and (select count(*) = 1 from public.doctor_affiliations where doctor_id = '00000000-0000-4000-8000-00000000dd03') as ok;
select 'the listing shows it once' as check,
  (select count(*) = 1 from public.providers p, jsonb_array_elements(p.badges) b where p.id = '00000000-0000-4000-8000-00000000dd01' and b->>'org' = 'hospital-angeles') as ok;

insert into public.source_entries (source_slug, external_id, name, label, url, valid_to, first_seen_run_id, last_seen_run_id) values
  ('jci', 'dup-1', 'Clínica Prueba Doble', 'Hospital Program', 'https://example.test/c', '2025-01-01', :RF, :RF),
  ('jci', 'dup-2', 'Clinica Prueba Doble SC', 'Hospital Program', 'https://example.test/d', null, :RF, :RF);
insert into public.facility_source_ids (source_slug, external_id, provider_id, status, tier, first_run_id, last_run_id) values
  ('jci', 'dup-1', '00000000-0000-4000-8000-00000000dd02', 'confirmed', 3, :RF, :RF),
  ('jci', 'dup-2', '00000000-0000-4000-8000-00000000dd02', 'confirmed', 3, :RF, :RF);
select 'a place on two records with one label syncs without an error, as one badge' as check,
  (public.sync_facility_badges('jci', :RF, true)->>'renewed')::int = 1 as ok;
select 'only one badge was written, from the record that has not expired' as check,
  (select count(*) = 1 and bool_and(url = 'https://example.test/d' and valid_to is null) from public.listing_affiliations where provider_id = '00000000-0000-4000-8000-00000000dd02') as ok;
