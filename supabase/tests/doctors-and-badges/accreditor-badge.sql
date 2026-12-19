\set ON_ERROR_STOP on
-- Runs before migration 0082: one listing holds a JCI badge, still with no logo. Made-up records.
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
select 'before 0082 a JCI badge has no logo' as check,
  (select count(*) = 1 from public.providers p, jsonb_array_elements(p.badges) b
   where b->>'org' = 'jci' and b->>'logo' is null) as ok;
