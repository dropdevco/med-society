\set ON_ERROR_STOP on
-- 0102: how complete live listings are, per region. Made-up listings. Each check prints t; refusals print a NOTICE.
\set ADMIN '''00000000-0000-4000-8000-0000000000ba'''
\set OWNER '''00000000-0000-4000-8000-0000000000bb'''
\set UNCONF '''00000000-0000-4000-8000-0000000000bc'''
insert into auth.users values (:ADMIN, 'Ana@Team.test', now()), (:OWNER, 'owner@clinic.test', now()), (:UNCONF, 'beto@team.test', null);
insert into public.app_admins values ('ana@team.test'), ('beto@team.test');

-- Tijuana (lng < -110): three live, one hidden. Juárez: two live. One live with no pin (region null).
insert into public.providers (name, status, lat, lng, phone, website, email, address, hours, description, "imageUrl", "galleryUrls",
                              languages, insurances, services, socials, "reviewCount", licensed, verified) values
  ('Tj completa', 'live', 32.5, -117.0, '+52 664', 'https://a.test', 'a@a.test', 'Calle 1', '{"mon":[["09:00","14:00"]]}', 'Texto', null, '{https://x/1.jpg}',
   '{en}', '{Seguro}', '[{"name":"Consulta","priceMxn":800},{"name":"Limpieza"}]', '{"instagram":"x"}', 12, true, false),
  ('Tj servicios sin precio', 'live', 32.5, -117.0, '', null, null, 'Calle 2', '{}', '', '', '{}',
   '{}', '{}', '[{"name":"Consulta","priceText":"Pregunte"}]', '{}', 0, false, true),
  ('Tj vacía', 'live', 32.5, -117.0, null, null, null, null, null, null, null, '{}', '{}', '{}', null, '{}', null, false, false),
  ('Tj oculta', 'hidden', 32.5, -117.0, '+52 664', null, null, 'Calle 4', null, 'Texto', 'https://x/2.jpg', '{}',
   '{en}', '{}', '[{"name":"Consulta","priceMxn":500}]', '{}', 3, true, true),
  ('Jz precio texto', 'live', 31.7, -106.4, '+52 656', null, null, 'Av 1', null, null, 'https://x/3.jpg', '{}',
   '{es}', '{}', '[{"name":"Consulta","priceMxn":"600"}]', '{}', 1, false, false),
  ('Jz servicios raros', 'live', 31.7, -106.4, null, null, null, null, null, null, null, '{}', '{}', '{}', '{"name":"no es lista"}', '{}', null, false, false),
  ('Sin pin', 'live', null, null, '+1', null, null, null, null, null, null, '{}', '{}', '{}', null, '{}', null, false, false);
insert into public.provider_details select id from public.providers where name = 'Tj completa';

/* ── Who may ── */
select 'a visitor may not call it' as check, not has_function_privilege('anon', 'public.admin_completeness_by_region()', 'execute') as ok;
set role authenticated;
do $$ declare who uuid; begin
  foreach who in array array[null, '00000000-0000-4000-8000-0000000000bb', '00000000-0000-4000-8000-0000000000bc']::uuid[] loop
    perform set_config('test.uid', coalesce(who::text, ''), false);
    begin perform public.admin_completeness_by_region(); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: only a confirmed admin reads the counts'; end;
  end loop;
end $$;

/* ── The counts ── */
select set_config('test.uid', :ADMIN, false) \g /dev/null
select public.admin_completeness_by_region() as r \gset
-- The answer is in :r now. The checks below compare it with the tables, which `authenticated` may not read.
reset role;
select 'one row per region with a live listing, a listing with no pin as (none)' as check,
       jsonb_array_length(:'r'::jsonb) = 3
   and (select array_agg(e->>'region' order by e->>'region' collate "C") from jsonb_array_elements(:'r'::jsonb) e) = '{(none),elpaso-juarez,sandiego-tijuana}' as ok;
select 'counts only: no name, contact or id leaves the function' as check,
       position('Tj completa' in :'r') = 0 and position('a@a.test' in :'r') = 0 and position('+52' in :'r') = 0
   and not exists (select 1 from public.providers p where position(p.id::text in :'r') > 0) as ok;

create temp table tj as select e as row from jsonb_array_elements(:'r'::jsonb) e where e->>'region' = 'sandiego-tijuana';
select 'Tijuana counts its three live listings, not the hidden one' as check, (row->>'live')::int = 3 as ok from tj;
select 'an empty string, an empty object and null are not filled in' as check,
       (row->>'phone')::int = 1 and (row->>'website')::int = 1 and (row->>'email')::int = 1 and (row->>'hours')::int = 1
   and (row->>'description')::int = 1 and (row->>'socials')::int = 1 and (row->>'insurances')::int = 1 and (row->>'languages')::int = 1 as ok from tj;
select 'address and map pin are counted' as check, (row->>'address')::int = 2 and (row->>'coordinates')::int = 3 as ok from tj;
select 'a gallery photo counts as a photo' as check, (row->>'photo')::int = 1 as ok from tj;
select 'services listed is not the same as services with a price' as check, (row->>'services')::int = 2 and (row->>'prices')::int = 1 as ok from tj;
select 'licensed counts a published licence or a person''s check' as check, (row->>'licensed')::int = 2 as ok from tj;
select 'reviews and Doctoralia detail profiles are counted' as check, (row->>'reviews')::int = 1 and (row->>'detail_profile')::int = 1 as ok from tj;

create temp table jz as select e as row from jsonb_array_elements(:'r'::jsonb) e where e->>'region' = 'elpaso-juarez';
select 'a price written as text is not a price' as check, (row->>'live')::int = 2 and (row->>'services')::int = 2 and (row->>'prices')::int = 0 as ok from jz;
select 'services that are not a list do not break the count' as check, (row->>'services')::int = 2 as ok from jz;

select 'every region''s live listings add up to the whole live directory, as 0026 counts it' as check,
       (select sum((e->>'live')::int) from jsonb_array_elements(:'r'::jsonb) e) = (select count(*) from public.providers where status = 'live') as ok;
select 'the per-region phone counts add up to 0026''s rule over the whole directory' as check,
       (select sum((e->>'phone')::int) from jsonb_array_elements(:'r'::jsonb) e)
     = (select count(*) filter (where coalesce(phone, '') <> '') from public.providers where status = 'live') as ok;
