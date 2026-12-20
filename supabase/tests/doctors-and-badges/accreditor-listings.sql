\set ON_ERROR_STOP on
-- Runs after 0089 has been applied twice, on the rows accreditor-badge.sql set up. Made-up records.
select 'Obesity Control Center has its new address, postal code and website' as check,
  (select address like 'Paseo de los Héroes 9111 #100%' and "postalCode" = '22010' and website = 'https://obesitycontrolcenter.com' and status = 'live'
   from public.providers where id = '36dc5860-cbeb-4912-9915-f14634229342') as ok;
select 'its duplicate is hidden, not deleted' as check,
  (select status = 'hidden' from public.providers where id = '5df695da-c8d8-4dd4-8900-43e89d4b9ce0') as ok;
select 'Hospital BC is listed once, with its JCI badge and seal' as check,
  (select count(*) = 1 and bool_and(status = 'live' and jsonb_array_length(badges) = 1 and badges->0->>'org' = 'jci' and badges->0->'facts'->>'seal' = 'accredited')
   from public.providers where name = 'Hospital BC') as ok;
select 'its JCI record now points at it, no longer at the rejected listing' as check,
  (select m.status = 'confirmed' and p.name = 'Hospital BC' from public.facility_source_ids m join public.providers p on p.id = m.provider_id
   where m.source_slug = 'jci' and m.external_id = '60009758') as ok;
