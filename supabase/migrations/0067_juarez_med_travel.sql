-- 0067: Juárez Med Travel (juarezmedtravel.org), the Clúster de Salud y Turismo Médico
-- de Ciudad Juárez, as an organization and a doctor source.
--
-- Its directory lists the cluster's doctors and dentists by specialty, with no cédula,
-- address or page per member (docs/sources/juarez-med-travel.md). A matched member gets an
-- affiliation badge, kind 'cluster' like Baja Health Cluster (0050): membership, not a
-- credential check. The badge's label is the organization's name, so it reads the same in
-- English and Spanish, and it links to the specialty page that lists the member
-- (doctor_links = true).
--
-- Written permission on paper (docs/sources/README.md): scrape, store, show a badge, logo use.
-- Granted to DropDev, which keeps the paper copy (Emilio, 30 Nov 2026). The letter's date is
-- not recorded, so permission_granted_on stays null until it is. The logo ships as
-- public/logos/orgs/juarez-med-travel.png (the cluster's horizontal logo); logo_permission_at is
-- the day the authorization was recorded, as in 0045 (docs/sources/README.md, Logo use).
--
-- No table changes. Needs 0042 to 0046 and 0050.
-- Run in: Supabase dashboard -> SQL editor (or apply_migration).
--
-- Rollback (only while nothing points at it; a loaded run adds rows that reference the source):
--   delete from public.source_observations where entry_id in (select id from public.source_entries where source_slug = 'juarez-med-travel');
--   delete from public.doctor_source_ids where source_slug = 'juarez-med-travel';
--   delete from public.doctor_affiliations where source_slug = 'juarez-med-travel';
--   delete from public.source_entries where source_slug = 'juarez-med-travel';
--   delete from public.source_runs where source_slug = 'juarez-med-travel';
--   delete from public.data_sources where slug = 'juarez-med-travel';
--   delete from public.organizations where slug = 'juarez-med-travel';
--   then rebuild badges: select public.refresh_listing_badges(coalesce(array_agg(id), '{}'::uuid[])) from public.providers where badges <> '[]'::jsonb;

insert into public.organizations (slug, name, kind, country, website, info_url, logo_url, logo_permission_at) values
    ('juarez-med-travel', 'Juárez Med Travel', 'cluster', 'MX', 'https://juarezmedtravel.org',
     'https://juarezmedtravel.org/quienes-somos', '/logos/orgs/juarez-med-travel.png', timestamptz '2026-11-30 00:00:00+00');

insert into public.data_sources (slug, organization_id, name, access, permission_granted_on, permission_scope, permission_ref, doctor_links, entity)
select 'juarez-med-travel', o.id, 'Juárez Med Travel doctor and dentist directory', 'permission', null,
       'Scrape, store and display a badge; logo use',
       'Written permission on paper, granted to DropDev; paper copy kept by DropDev (recorded 30 Nov 2026)',
       true, 'doctor'
from public.organizations o where o.slug = 'juarez-med-travel';
