\set ON_ERROR_STOP on
-- Runs before migration 0088: one listing holds a JCI badge, still with no logo. Made-up records.
insert into public.listing_affiliations (provider_id, organization_id, label, status, source_slug, facts, created_run_id, last_confirmed_run_id, last_confirmed_at)
select (select id from public.providers order by id limit 1), o.id, 'Ambulatory Care Program', 'confirmed', 'jci', '{"accreditations":"Ambulatory Care Program: Accredited (2016-01-16)"}',
       '01a20000-0000-7000-8000-0000000000a1', '01a20000-0000-7000-8000-0000000000a1', now()
from public.organizations o where o.slug = 'jci';
insert into public.source_runs (id, source_slug, started_at, status) values ('01a20000-0000-7000-8000-0000000000a3', 'gha', now(), 'green');
insert into public.listing_affiliations (provider_id, organization_id, label, status, source_slug, created_run_id, last_confirmed_run_id, last_confirmed_at)
select (select id from public.providers order by id limit 1), o.id, 'Ambulatory Center Accreditation for Medical Travel', 'confirmed', 'gha',
       '01a20000-0000-7000-8000-0000000000a3', '01a20000-0000-7000-8000-0000000000a3', now()
from public.organizations o where o.slug = 'gha';
select public.refresh_listing_badges(array[(select id from public.providers order by id limit 1)]);
select 'before 0088 a JCI badge has no logo' as check,
  (select count(*) = 1 from public.providers p, jsonb_array_elements(p.badges) b
   where b->>'org' = 'jci' and b->>'logo' is null) as ok;

-- For 0089: the two Obesity Control listings, and a JCI record rejected against another clinic.
insert into public.providers (id, name, city, region, address, kind) values
  ('36dc5860-cbeb-4912-9915-f14634229342', 'Obesity Control Center', 'Tijuana', 'sandiego-tijuana', 'Old address', 'clinic'),
  ('5df695da-c8d8-4dd4-8900-43e89d4b9ce0', 'Obesitty Control Clinic', 'Tijuana', 'sandiego-tijuana', 'Other address', 'clinic'),
  ('dbe34bce-a01d-48be-9641-23d73b99e9c3', 'Dental Bc', 'Tijuana', 'sandiego-tijuana', 'x', 'clinic');
insert into public.source_entries (source_slug, external_id, name, label, specialties, cedulas, region, url, facts, first_seen_run_id, last_seen_run_id) values
  ('jci', '60009758', 'Hospital BC', 'Hospital Program', '{}', '{}', 'sandiego-tijuana', 'https://example.test',
   '{"accreditations":"Hospital Program: Accredited (2022-11-18)"}', '01a20000-0000-7000-8000-0000000000a1', '01a20000-0000-7000-8000-0000000000a1');
insert into public.facility_source_ids (source_slug, external_id, provider_id, status, tier, first_run_id, last_run_id) values
  ('jci', '60009758', 'dbe34bce-a01d-48be-9641-23d73b99e9c3', 'rejected', 3, '01a20000-0000-7000-8000-0000000000a1', '01a20000-0000-7000-8000-0000000000a1');
