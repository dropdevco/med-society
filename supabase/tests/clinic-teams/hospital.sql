\set ON_ERROR_STOP on
-- 0096: a hospital's list. Runs last. Made-up people. Each check prints t; refusals print a NOTICE.
\set H '''00000000-0000-4000-8000-0000000000b1'''
\set ADMIN '''00000000-0000-4000-8000-0000000000ba'''
\set BOSS '''00000000-0000-4000-8000-0000000000bb'''
\set DOC '''00000000-0000-4000-8000-0000000000bc'''
\set RUN1 '''01900000-0000-7000-8000-000000000001'''
\set RUN2 '''01900000-0000-7000-8000-000000000002'''
\set RUN3 '''01900000-0000-7000-8000-000000000003'''

reset role;
insert into auth.users (id, email, email_confirmed_at) values
  (:ADMIN, 'admin@list.test', now()), (:BOSS, 'boss@hospital.test', now()), (:DOC, 'own@doctor.test', now());
insert into public.app_admins (email) values ('admin@list.test');
insert into public.providers (id, name, kind, status, city, region, address, phone, lat, lng, specialty) values
  (:H, 'Hospital Prueba Tijuana', 'clinic', 'live', 'Tijuana', 'sandiego-tijuana', 'Av. Prueba 1', '6640000000', 32.5, -117, '{general}');
insert into public.providers (id, name, status, city, region, country, lat, lng, specialty) values
  ('00000000-0000-4000-8000-00000000a001', 'Dra. Carla Cédula Mora',     'live',   'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{cardiology}'),
  ('00000000-0000-4000-8000-00000000a002', 'Dr. Bruno Insignia Paz',     'live',   'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{general}'),
  ('00000000-0000-4000-8000-00000000a003', 'Dra. Nadia Nombre Solo',     'live',   'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{general}'),
  ('00000000-0000-4000-8000-00000000a004', 'Dr. Hugo Repetido Ruiz',     'live',   'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{general}'),
  ('00000000-0000-4000-8000-00000000a005', 'Hugo Repetido Ruiz',         'live',   'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{dentist}'),
  ('00000000-0000-4000-8000-00000000a006', 'Dr. Oculto Bajado Vega',     'hidden', 'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{general}'),
  ('00000000-0000-4000-8000-00000000a007', 'Dra. Dueña Perfil Lara',     'live',   'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{general}'),
  ('00000000-0000-4000-8000-00000000a008', 'Dr. Lejos Juarez Pena',      'live',   'Juárez',  'elpaso-juarez',    'MX', 31.7, -106, '{general}'),
  ('00000000-0000-4000-8000-00000000a009', 'Dr. Otro Numero Cano',       'live',   'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{general}'),
  ('00000000-0000-4000-8000-00000000a010', 'Dra. Admin Propia Gil',      'live',   'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{general}'),
  ('00000000-0000-4000-8000-00000000a011', 'Dr. Domicilio Aqui Soto',    'live',   'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{general}');
insert into public.doctors (id, display_name)
  select ('00000000-0000-4000-9000-' || right(id::text, 12))::uuid, name from public.providers where id::text like '00000000-0000-4000-8000-00000000a0%';
insert into public.doctor_listings (provider_id, doctor_id, method)
  select id, ('00000000-0000-4000-9000-' || right(id::text, 12))::uuid, 'new_listing' from public.providers where id::text like '00000000-0000-4000-8000-00000000a0%';
insert into public.doctor_cedulas (cedula, doctor_id, first_source) values
  ('1111111', '00000000-0000-4000-9000-00000000a001', 'test'), ('8888888', '00000000-0000-4000-9000-00000000a008', 'test'),
  ('9999999', '00000000-0000-4000-9000-00000000a009', 'test'), ('6666666', '00000000-0000-4000-9000-00000000a006', 'test');
insert into public.organizations (id, slug, name, kind) values ('00000000-0000-4000-a000-000000000001', 'hospital-prueba', 'Hospital Prueba', 'hospital');
insert into public.data_sources (slug, organization_id, name, access) values ('hospital-prueba', '00000000-0000-4000-a000-000000000001', 'Hospital Prueba', 'permission');
insert into public.source_runs (id, source_slug, started_at, status) values (:RUN3, 'hospital-prueba', now(), 'green');
insert into public.doctor_affiliations (doctor_id, organization_id, label, status, source_slug, created_run_id, last_confirmed_run_id, last_confirmed_at)
  values ('00000000-0000-4000-9000-00000000a002', '00000000-0000-4000-a000-000000000001', 'Hospital Prueba Tijuana', 'confirmed', 'hospital-prueba', :RUN3, :RUN3, now());
insert into public.clinic_practitioner_suggestions (clinic_id, practitioner_id, source, evidence)
  values (:H, '00000000-0000-4000-8000-00000000a011', 'doctoralia', '{}');
insert into public.provider_owners (provider_id, user_id, role) values
  (:H, :BOSS, 'owner'), ('00000000-0000-4000-8000-00000000a007', :DOC, 'owner'), ('00000000-0000-4000-8000-00000000a010', :ADMIN, 'owner');

/* ── Who may ── */
set role authenticated;
select set_config('test.uid', :BOSS, false) \g /dev/null
do $$ declare h uuid := '00000000-0000-4000-8000-0000000000b1'; begin
  begin perform public.admin_hospital_list_check(h, '[]'); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: the hospital itself cannot run a check'; end;
  begin perform public.admin_hospital_list_load('01900000-0000-7000-8000-000000000001', h, 'someone', 1, '[{}]'); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: nor load'; end;
  begin perform public.admin_hospital_lists(h); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: nor see past loads'; end;
  begin perform public.admin_hospital_list_known(h); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: nor the directory we hold'; end;
  begin perform public.admin_hospital_list_undo('01900000-0000-7000-8000-000000000001'); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: nor undo'; end;
  begin perform 1 from public.hospital_lists; raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: nor read the table'; end;
end $$;
select 'a visitor may call none of it' as check, not bool_or(has_function_privilege('anon', p.oid, 'execute')) as ok
  from pg_proc p where p.proname like '%hospital_list%' or p.proname = 'clinic_doctor_limit';

/* ── The dry run ── */
select set_config('test.uid', :ADMIN, false) \g /dev/null
do $$ begin
  begin perform public.admin_hospital_list_check('00000000-0000-4000-8000-00000000a001', '[]'); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: a doctor''s own page is not a hospital'; end;
end $$;
create temp table r as select x->>'row' as row, x->>'state' as state, x->>'evidence' as why, right(x->>'pick', 4) as pick, x->'candidates' as c
  from jsonb_array_elements(public.admin_hospital_list_check(:H, '[
    {"row":1,"name":"CEDULA MORA CARLA","cedula":"1111111"}, {"row":2,"name":"Insignia Paz Bruno"}, {"row":3,"name":"Nadia Nombre Solo"},
    {"row":4,"name":"Hugo Repetido Ruiz"}, {"row":5,"name":"Oculto Bajado Vega"}, {"row":6,"name":"Zoé Nadie Conocida"},
    {"row":7,"name":"Nadia Nombre"}, {"row":8,"name":"Lejos Juarez Pena","cedula":"8888888"}, {"row":9,"name":"Otro Numero Cano","cedula":"5555555"},
    {"row":10,"name":"Dr."}, {"row":11,"name":"Domicilio Aqui Soto"}, {"row":12,"name":"Persona Muy Distinta","cedula":"1111111"},
    {"row":13,"name":"Nombre Cambiado Total","cedula":"6666666"}, {"row":14,"name":"Lejos Juarez Pena"}]')) x;
select 'a cédula we hold is sure, whatever the order of the names' as check, (select state = 'sure' and why = 'cedula' and pick = 'a001' from r where row = '1') as ok;
select 'the same name with the hospital''s badge is sure' as check, (select state = 'sure' and why = 'badge' and pick = 'a002' from r where row = '2') as ok;
select 'the same name with an address there is sure' as check, (select state = 'sure' and why = 'address' and pick = 'a011' from r where row = '11') as ok;
select 'the same name alone waits for a person' as check, (select state = 'same_name' and pick = 'a003' from r where row = '3') as ok;
select 'two profiles with the name: a person picks' as check, (select state = 'look' and why = 'several' and pick is null and jsonb_array_length(c) = 2 from r where row = '4') as ok;
select 'a profile taken down is held back' as check, (select state = 'held' from r where row = '5') as ok;
select 'also when only its cédula says so' as check, (select state = 'held' from r where row = '13') as ok;
select 'nobody like it is new' as check, (select state = 'new' and jsonb_array_length(c) = 0 from r where row = '6') as ok;
select 'a similar name is looked at, never taken' as check, (select state = 'look' and why = 'similar' and pick is null from r where row = '7') as ok;
select 'a cédula from the other crossing is looked at' as check, (select state = 'look' and why = 'cedula_disagrees' from r where row = '8') as ok;
select 'a name in the other crossing is not a match' as check, (select state = 'new' from r where row = '14') as ok;
select 'the same name with another cédula waits for a person' as check, (select state = 'same_name' and why = 'other_cedula' from r where row = '9') as ok;
select 'a cédula under a very different name is looked at' as check, (select state = 'look' and why = 'cedula_disagrees' from r where row = '12') as ok;
select 'a title is not a name' as check, (select state = 'unreadable' from r where row = '10') as ok;
select 'no answer names our internal doctor id' as check, not exists (select 1 from r where c::text ~ 'doctor_id|4000-9000') as ok;
select 'the directory we hold is offered as a list' as check, public.admin_hospital_list_known(:H) @> '[{"name":"Dr. Bruno Insignia Paz"}]' as ok;
reset role;
select 'a dry run writes nothing' as check, not exists (select 1 from public.clinic_practitioners where clinic_id = :H) and not exists (select 1 from public.hospital_lists) as ok;

/* ── The load ── */
set role authenticated;
select public.admin_hospital_list_load(:RUN1, :H, 'Ana, medical affairs, by e-mail', 20, '[
    {"row":1,"action":"link","provider_id":"00000000-0000-4000-8000-00000000a001"},
    {"row":2,"action":"link","provider_id":"00000000-0000-4000-8000-00000000a002"},
    {"row":3,"action":"link","provider_id":"00000000-0000-4000-8000-00000000a007"},
    {"row":4,"action":"link","provider_id":"00000000-0000-4000-8000-00000000a010"},
    {"row":5,"action":"link","provider_id":"00000000-0000-4000-8000-00000000a006"},
    {"row":6,"action":"new","name":"Zoé Nadie Conocida","specialty":["cardiology","nonsense"]},
    {"row":7,"action":"new","name":"Oculto Bajado Vega","specialty":["general"],"not_them":true},
    {"row":8,"action":"new","name":"Nadia Nombre Solo","specialty":["general"]},
    {"row":9,"action":"new","name":"Hugo Repetido Ruiz","specialty":["general"],"not_them":true},
    {"row":10,"action":"new","name":"Sin Especialidad Dada","specialty":[]},
    {"row":11,"action":"link","provider_id":"00000000-0000-4000-8000-00000000a001"},
    {"row":12,"action":"link","provider_id":"00000000-0000-4000-8000-00000000a011"}]') as l \gset
select 'counts' as check, (:'l'::jsonb) @> '{"linked":3,"waiting":1,"created":2,"already":1}' as ok;
select 'each refusal says why' as check, (:'l'::jsonb->'refused') = '[{"row":4,"why":"your_own"},{"row":5,"why":"not_a_live_doctor"},{"row":7,"why":"has_a_profile"},{"row":8,"why":"has_a_profile"},{"row":10,"why":"need_specialty"}]' as ok;
select 'pressing twice loads once' as check, public.admin_hospital_list_load(:RUN1, :H, 'Ana, medical affairs, by e-mail', 1, '[{"row":1,"action":"new","name":"Segundo Clic Nunca","specialty":["general"]}]') @> '{"repeat":true,"linked":3}' as ok;
reset role;
select 'the second press made nobody' as check, not exists (select 1 from public.providers where name = 'Segundo Clic Nunca') as ok;
select 'a doctor with an owner is asked' as check, (select status = 'pending' and not managed from public.clinic_practitioners where clinic_id = :H and practitioner_id::text like '%a007') as ok;
select 'listing a doctor gives the hospital nothing to edit' as check, not exists (select 1 from public.clinic_practitioners l join public.hospital_list_rows x on x.provider_id = l.practitioner_id where l.clinic_id = :H and x.action = 'linked' and l.managed) as ok;
select 'a profile made from the list is a doctor of its own, at the hospital' as check, (select p.address = 'Av. Prueba 1' and p.specialty = '{cardiology}' and p.status = 'live' and p.kind is null
    and exists (select 1 from public.doctor_listings d where d.provider_id = p.id) from public.providers p where p.name = 'Zoé Nadie Conocida') as ok;
select 'nobody was made an owner' as check, not exists (select 1 from public.provider_owners o join public.hospital_list_rows x on x.provider_id = o.provider_id where x.action = 'created') as ok;
select 'the public page shows the listed doctors, not the one still asked' as check, (select jsonb_array_length(public.provider_team(:H)->'practitioners') = 5) as ok;
select 'the suggestion is used up' as check, not exists (select 1 from public.clinic_practitioner_suggestions where clinic_id = :H) as ok;
select 'every row carries the run ID and a time' as check, (select count(*) = 6 and bool_and(run_id = :RUN1 and observed_at is not null) from public.hospital_list_rows) as ok;
set role authenticated;
do $$ declare h uuid := '00000000-0000-4000-8000-0000000000b1'; begin
  begin perform public.admin_hospital_list_load(gen_random_uuid(), h, 'someone at the hospital', 1, '[{"action":"new"}]'); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: a run ID is a UUIDv7'; end;
  begin perform public.admin_hospital_list_load('01900000-0000-7000-8000-000000000009', h, ' ', 1, '[{"action":"new"}]'); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: a load says who sent the list'; end;
end $$;
select 'a load that adds nobody is not kept' as check, public.admin_hospital_list_load(:RUN2, :H, 'Ana again', 1, '[{"row":1,"action":"link","provider_id":"00000000-0000-4000-8000-00000000a001"}]') @> '{"already":1,"linked":0}'
  and jsonb_array_length(public.admin_hospital_lists(:H)->'lists') = 1 as ok;

/* ── More than 100 doctors ── */
reset role;
insert into public.providers (name, status, city, region, country, lat, lng, specialty)
  select 'Doctor Relleno ' || chr(65 + n / 26) || chr(65 + n % 26), 'live', 'Tijuana', 'sandiego-tijuana', 'MX', 32.5, -117, '{general}' from generate_series(0, 109) n;
select jsonb_agg(jsonb_build_object('row', 1, 'action', 'link', 'provider_id', id)) as many from public.providers where name like 'Doctor Relleno%' \gset
set role authenticated;
select 'a hospital takes more than 100' as check, public.admin_hospital_list_load(:RUN2, :H, 'Ana, the rest', 110, :'many'::jsonb) @> '{"linked":110}' as ok;
select set_config('test.uid', :BOSS, false) \g /dev/null
select 'and its own team can still add the next one' as check, public.practitioner_link(:H, '00000000-0000-4000-8000-00000000a003') @> '{"status":"active"}' as ok;
select 'or make one' as check, (public.practitioner_create(:H, 'Siguiente Hecha Aqui', '{general}'))->>'provider_id' is not null as ok;

/* ── Undo ── */
reset role;
update public.clinic_practitioners set status = 'active' where clinic_id = :H and practitioner_id::text like '%a007';  -- the doctor said yes
insert into public.provider_owners (provider_id, user_id, role) select id, :DOC, 'owner' from public.providers where name = 'Hugo Repetido Ruiz' and source = 'self';  -- claimed since
set role authenticated;
select set_config('test.uid', :BOSS, false) \g /dev/null
select public.practitioner_unlink(:H, '00000000-0000-4000-8000-00000000a002'), public.practitioner_link(:H, '00000000-0000-4000-8000-00000000a002') \g /dev/null
select set_config('test.uid', :ADMIN, false) \g /dev/null
select 'undo takes back what nobody touched' as check, public.admin_hospital_list_undo(:RUN1) = '{"removed":3,"hidden":1}' as ok;
do $$ begin perform public.admin_hospital_list_undo('01900000-0000-7000-8000-000000000001'); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: a load is undone once'; end $$;
reset role;
select 'the doctor who said yes, the one who claimed, and the one added again by hand stay' as check,
  (select count(*) = 3 from public.clinic_practitioners l join public.providers p on p.id = l.practitioner_id
    where l.clinic_id = :H and (p.id::text like '%a007' or p.id::text like '%a002' or (p.name = 'Hugo Repetido Ruiz' and p.source = 'self' and p.status = 'live'))) as ok;
select 'the unclaimed profile it made is hidden, not deleted' as check, (select status = 'hidden' from public.providers where name = 'Zoé Nadie Conocida') as ok;
select 'the profile that was there before is untouched' as check, (select status = 'live' from public.providers where id::text like '%a001') as ok;
set role authenticated;
select public.admin_hospital_list_undo(:RUN2) \g /dev/null
select set_config('test.uid', :BOSS, false) \g /dev/null
reset role;
select 'with every load undone the limit is 100 again' as check, public.clinic_doctor_limit(:H) = 100 as ok;
