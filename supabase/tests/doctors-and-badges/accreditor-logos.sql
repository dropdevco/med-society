\set ON_ERROR_STOP on
-- Runs after migration 0082, on a listing that held a JCI badge before it. Made-up records.
select 'GHA and JCI have their own logo and a permission date' as check,
  (select count(*) = 2 from public.organizations
   where slug in ('gha', 'jci') and logo_url = '/logos/orgs/' || slug || '.png' and logo_permission_at = timestamptz '2026-12-18 00:00:00+00') as ok;
select 'a GHA badge built before 0082 now carries the logo and its program''s seal' as check,
  (select count(*) = 1 from public.providers p, jsonb_array_elements(p.badges) b
   where b->>'org' = 'gha' and b->>'logo' = '/logos/orgs/gha.png' and b->'facts'->>'seal' = 'medical-travel') as ok;
select 'a JCI badge built before 0082 now carries the logo and the Accredited seal' as check,
  (select count(*) = 1 from public.providers p, jsonb_array_elements(p.badges) b
   where b->>'org' = 'jci' and b->>'logo' = '/logos/orgs/jci.png' and b->'facts'->>'seal' = 'accredited') as ok;
