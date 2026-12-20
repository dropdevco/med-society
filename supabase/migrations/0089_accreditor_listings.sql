-- 0089: the listings behind the GHA and JCI badges, after the audit of 19 Dec 2026 (Emilio).
--
-- 1. Obesity Control Center: Doctoralia gave an old address. GHA, JCI and the center's own site all
--    say Paseo de los Héroes 9111 #100. The position is the one its own site publishes.
-- 2. "Obesitty Control Clinic" is hidden as its duplicate (Emilio's call; the name is the only
--    evidence). It holds no owner, claim, doctor, badge or review, so nothing moves. Hidden, not
--    deleted, so it can come back.
-- 3. Hospital BC, accredited by JCI since 2022, had no listing: its record had only met "Dental Bc",
--    rightly rejected, and a rejected record is never matched again. It is added here, live on
--    Emilio's decision (ADR 0007's pending state is for records a run would add by itself), and its
--    record is tied to it. Address, position and services are from hospitalbc.com.
--
-- LIMARP and Clínica Santa Clarita have expired GHA terms and no listing, so nothing is done for them.
-- Needs 0088 (the seal in facts). Safe to run twice.
-- Run in: Supabase dashboard -> SQL editor (or apply_migration).

update public.providers
set address = 'Paseo de los Héroes 9111 #100, Zona Urbana Río, 22010, Tijuana, México', "postalCode" = '22010',
    lat = 32.53053, lng = -117.0265, website = 'https://obesitycontrolcenter.com'
where id = '36dc5860-cbeb-4912-9915-f14634229342';

update public.providers set status = 'hidden' where id = '5df695da-c8d8-4dd4-8900-43e89d4b9ce0';

insert into public.providers (name, kind, specialty, country, city, address, "postalCode", lat, lng, website, source, status)
select 'Hospital BC', 'clinic', array['bariatric_surgery','plastic_surgery'], 'MX', 'Tijuana',
       'Santa Isabel 219, 22415, Tijuana, México', '22415', 32.517735, -116.991485, 'https://hospitalbc.com', 'manual', 'live'
where exists (select 1 from public.source_entries where source_slug = 'jci' and external_id = '60009758')
  and not exists (select 1 from public.providers where name = 'Hospital BC' and city = 'Tijuana');

update public.facility_source_ids m
set status = 'confirmed', provider_id = p.id, decided_at = now()
from public.providers p
where m.source_slug = 'jci' and m.external_id = '60009758' and p.name = 'Hospital BC' and p.city = 'Tijuana'
  and m.provider_id is distinct from p.id;

-- The badge, as admin_facility_decide writes it.
insert into public.listing_affiliations
    (provider_id, organization_id, label, status, source_slug, evidence_entry_id,
     created_run_id, last_confirmed_run_id, last_confirmed_at, valid_from, valid_to, facts, url)
select p.id, d.organization_id, e.label, 'confirmed', 'jci', e.id,
       e.last_seen_run_id, e.last_seen_run_id, r.started_at, e.valid_from, e.valid_to, e.facts, e.url
from public.source_entries e
join public.data_sources d on d.slug = e.source_slug
join public.source_runs r on r.id = e.last_seen_run_id
join public.providers p on p.name = 'Hospital BC' and p.city = 'Tijuana'
where e.source_slug = 'jci' and e.external_id = '60009758'
on conflict (provider_id, organization_id, label) do nothing;

select public.refresh_listing_badges(coalesce(array_agg(id), '{}'::uuid[]))
from public.providers where name = 'Hospital BC' and city = 'Tijuana';

-- Rollback:
--     update public.providers set address = 'Leona Vicario #1510, 2º piso Zona Río, 22320, Tijuana, México',
--         "postalCode" = '22320', lat = 32.530006, lng = -117.026299, website = null where id = '36dc5860-cbeb-4912-9915-f14634229342';
--     update public.providers set status = 'live' where id = '5df695da-c8d8-4dd4-8900-43e89d4b9ce0';
--     update public.facility_source_ids set status = 'rejected', provider_id = 'dbe34bce-a01d-48be-9641-23d73b99e9c3'
--         where source_slug = 'jci' and external_id = '60009758';
--     update public.providers set status = 'hidden' where name = 'Hospital BC' and city = 'Tijuana' and source = 'manual';
