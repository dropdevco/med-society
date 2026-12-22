\set ON_ERROR_STOP on
-- 0098: our team corrects a listing. Made-up people. Each check prints t; refusals print a NOTICE.
\set ADMIN '''00000000-0000-4000-8000-0000000000ba'''
\set OWNER '''00000000-0000-4000-8000-0000000000bb'''
\set UNCONF '''00000000-0000-4000-8000-0000000000bc'''
\set P '''00000000-0000-4000-8000-00000000a001'''
\set Q '''00000000-0000-4000-8000-00000000a002'''
insert into auth.users values (:ADMIN, 'Ana@Team.test', now()), (:OWNER, 'owner@clinic.test', now()), (:UNCONF, 'beto@team.test', null);
insert into public.app_admins values ('ana@team.test'), ('beto@team.test');
insert into public.providers (id, name, specialty, city, address, "postalCode", lat, lng, phone) values
  (:P, 'Dra. Inventada', '{general,massage}', 'Tijuana', 'Calle Vieja 1', null, 32.5123456, -117.0123456, '+526640000000'),
  (:Q, 'Clínica Vieja', '{Cardiology}', 'Tijuana', 'X', '99', 10, -117, null);

/* ── Who may ── */
select 'a visitor may call none of it' as check, not bool_or(has_function_privilege('anon', oid, 'execute')) as ok
  from pg_proc where pronamespace = 'public'::regnamespace and proname like any (array['admin\_listing\_%', '\_listing\_%']);
select 'nobody calls the inside functions' as check, not bool_or(has_function_privilege('authenticated', oid, 'execute')) as ok
  from pg_proc where pronamespace = 'public'::regnamespace and proname like '\_listing\_%';
set role authenticated;
do $$ declare who uuid; p uuid := '00000000-0000-4000-8000-00000000a001'; begin
  foreach who in array array[null, '00000000-0000-4000-8000-0000000000bb', '00000000-0000-4000-8000-0000000000bc']::uuid[] loop
    perform set_config('test.uid', coalesce(who::text, ''), false);
    begin perform public.admin_listing_correct(p, '{"address":"Calle Vieja 1"}', '{"address":"Calle Nueva 2"}'); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: only a confirmed admin corrects'; end;
    begin perform public.admin_listing_undo(p); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: only a confirmed admin undoes'; end;
    begin perform public.admin_listing_corrections(p); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: only a confirmed admin reads the history'; end;
    begin perform 1 from public.listing_corrections; raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: nobody reads the table itself'; end;
  end loop;
end $$;

/* ── A pin, with who and when ── */
select set_config('test.uid', :ADMIN, false) \g /dev/null
select public.admin_listing_correct(:P, '{"lat":32.5123456,"lng":-117.0123456}', '{"lat":32.53,"lng":-117.0123456}', '  The doctor called ') as pin \gset
select 'the pin moved, and nothing else did' as check, lat = 32.53 and lng = -117.0123456 and region = 'sandiego-tijuana' and address = 'Calle Vieja 1'
   and specialty = '{general,massage}' and "postalCode" is null and phone = '+526640000000' and updated_by = :ADMIN and updated_at > now() - interval '1 minute' as ok from public.providers where id = :P;
select 'the history says who, when, why, and both pins' as check, jsonb_array_length(h) = 1 and h->0->>'by' = 'ana@team.test' and h->0->>'note' = 'The doctor called'
   and (h->0->>'changed_at')::timestamptz > now() - interval '1 minute' and h->0->'before' = '{"lat":32.5123456,"lng":-117.0123456}' and h->0->'after' = '{"lat":32.53,"lng":-117.0123456}'
   and (h->0->>'stands')::boolean and not (h->0->>'is_undo')::boolean and h->0->>'name' = 'Dra. Inventada' as ok from (select public.admin_listing_corrections(:P) h) x;

/* ── Specialties, address and postal code together ── */
select public.admin_listing_correct(:P, '{"specialty":["general","massage"],"address":"Calle Vieja 1","postalCode":null}',
  '{"specialty":["thoracic_pulmonology","general"],"address":"  Av.  Nueva 2,\n Zona Río ","postalCode":"22010"}') as three \gset
select 'three fields at once: order kept, address tidied' as check, specialty = '{thoracic_pulmonology,general}' and address = 'Av. Nueva 2, Zona Río' and "postalCode" = '22010' and lat = 32.53 as ok from public.providers where id = :P;
select public.admin_listing_correct(:P, '{"postalCode":"22010","address":"Av. Nueva 2, Zona Río"}', '{"postalCode":"","address":"Av. Nueva 2, Zona Río"}') as blank \gset
select 'an emptied postal code is no code, and only it is in the history' as check, (select "postalCode" is null from public.providers where id = :P)
   and h->0->'after' = '{"postalCode":null}' and h->0->'before' = '{"postalCode":"22010"}' as ok from (select public.admin_listing_corrections(:P) h) x;

/* ── Refused, and nothing written ── */
do $$ declare p uuid := '00000000-0000-4000-8000-00000000a001'; t record; v_was jsonb := '{"specialty":["thoracic_pulmonology","general"],"address":"Av. Nueva 2, Zona Río","postalCode":null,"lat":32.53,"lng":-117.0123456}'; begin
  for t in select * from (values
    ('{"phone":"1"}', 'bad_field', 'the phone is not corrected here'), ('{"name":"X"}', 'bad_field', 'nor the name'), ('{"status":"live"}', 'bad_field', 'nor whether it is public'),
    ('{"lat":32.5}', 'bad_field', 'half a pin'), ('[]', 'bad_field', 'not an object'), ('{}', 'nothing_changed', 'nothing at all'),
    ('{"address":"Av. Nueva 2, Zona Río"}', 'nothing_changed', 'the same address'), ('{"lat":32.53,"lng":-117.0123456}', 'nothing_changed', 'the same pin'),
    ('{"specialty":[]}', 'bad_specialty', 'no specialty'), ('{"specialty":["wizard"]}', 'bad_specialty', 'one we do not have'), ('{"specialty":["general","general"]}', 'bad_specialty', 'one twice'),
    ('{"specialty":"general"}', 'bad_specialty', 'not a list'), ('{"specialty":[null]}', 'bad_specialty', 'an empty one'), ('{"address":"  a "}', 'bad_address', 'no real address'), ('{"address":null}', 'bad_address', 'an empty address'),
    ('{"postalCode":"2201"}', 'bad_postal', 'a short postal code'), ('{"lat":19.4,"lng":-99.1}', 'bad_pin', 'a pin in Mexico City'), ('{"lat":-117.0,"lng":32.5}', 'bad_pin', 'a pin the wrong way round'),
    ('{"lat":32.0,"lng":-117.0}', 'bad_pin', 'a pin in the sea off Rosarito'), ('{"lat":"32.5","lng":-117.0}', 'bad_pin', 'a pin that is text'), ('{"lat":null,"lng":null}', 'bad_pin', 'no pin')
  ) x(set, code, what) loop
    begin perform public.admin_listing_correct(p, v_was, t.set::jsonb); raise exception 'let in: %', t.what;
    exception when others then if sqlerrm <> t.code then raise exception '% gave %', t.what, sqlerrm; end if; raise notice 'ok: refused, %', t.what; end;
  end loop;
  begin perform public.admin_listing_correct(p, '{"address":"Calle Vieja 1"}', '{"address":"Calle Tres 3"}'); raise exception 'let in'; exception when object_not_in_prerequisite_state then raise notice 'ok: a listing that changed meanwhile is not overwritten'; end;
  begin perform public.admin_listing_correct(p, '{}', '{"address":"Calle Tres 3"}'); raise exception 'let in'; exception when object_not_in_prerequisite_state then raise notice 'ok: nor by somebody who did not say what they saw'; end;
  begin perform public.admin_listing_correct(gen_random_uuid(), '{}', '{"address":"Calle Tres 3"}'); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: no such listing'; end;
  begin perform public.admin_listing_correct(p, v_was, '{"address":"Calle Tres 3"}', repeat('x', 301)); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: a note over 300 letters'; end;
end $$;
select 'the refused ones left no trace' as check, jsonb_array_length(public.admin_listing_corrections(:P)) = 3 and (select address = 'Av. Nueva 2, Zona Río' and lat = 32.53 from public.providers where id = :P) as ok;

/* ── Undo ── */
do $$ declare c uuid; begin
  c := (select x->>'id' from jsonb_array_elements(public.admin_listing_corrections('00000000-0000-4000-8000-00000000a001')) x where x->'after' ? 'specialty');
  begin perform public.admin_listing_undo(c); raise exception 'let in'; exception when object_not_in_prerequisite_state then raise notice 'ok: a correction that was corrected again is not undone'; end;
end $$;
select public.admin_listing_undo(:'pin') as undone \gset
select 'the pin is back where it was, the rest stays' as check, lat = 32.5123456 and specialty = '{thoracic_pulmonology,general}' and address = 'Av. Nueva 2, Zona Río' as ok from public.providers where id = :P;
select 'the undo is in the history too, and the correction shows it' as check,
   (select (x->>'is_undo')::boolean and x->>'by' = 'ana@team.test' from jsonb_array_elements(h) x where x->>'id' = :'undone')
   and (select x->>'undone_at' is not null and not (x->>'stands')::boolean from jsonb_array_elements(h) x where x->>'id' = :'pin') as ok from (select public.admin_listing_corrections(:P) h) x;
do $$ declare h jsonb := public.admin_listing_corrections('00000000-0000-4000-8000-00000000a001'); x jsonb; begin
  for x in select * from jsonb_array_elements(h) loop
    if x->>'undone_at' is not null then begin perform public.admin_listing_undo((x->>'id')::uuid); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: not undone twice'; end; end if;
    if (x->>'is_undo')::boolean then begin perform public.admin_listing_undo((x->>'id')::uuid); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: an undo is not undone'; end; end if;
  end loop;
end $$;

/* ── A listing that was wrong from the start can be corrected and put back as it was ── */
select public.admin_listing_correct(:Q, '{"specialty":["Cardiology"],"address":"X","postalCode":"99","lat":10,"lng":-117}', '{"specialty":["cardiology","general"],"address":"Calle Real 10","postalCode":"22000","lat":32.52,"lng":-117.03}') as old \gset
select 'specialties in another order do not count as the same' as check, (h->0->>'stands')::boolean as ok from (select public.admin_listing_corrections(:Q) h) x;
reset role;
update public.providers set specialty = '{general,cardiology}' where id = :Q;
set role authenticated;
select 'and the owner’s reorder stops the undo' as check, not (h->0->>'stands')::boolean as ok from (select public.admin_listing_corrections(:Q) h) x;
do $$ begin
  begin perform public.admin_listing_undo((select (x->>'id')::uuid from jsonb_array_elements(public.admin_listing_corrections('00000000-0000-4000-8000-00000000a002')) x)); raise exception 'let in'; exception when object_not_in_prerequisite_state then raise notice 'ok: refused after the reorder'; end;
end $$;
reset role;
update public.providers set specialty = '{cardiology,general}' where id = :Q;
set role authenticated;
select public.admin_listing_undo(:'old') \g /dev/null
select 'an undo restores even values we would refuse today' as check, specialty = '{Cardiology}' and address = 'X' and "postalCode" = '99' and lat = 10 as ok from public.providers where id = :Q;
select 'the latest anywhere, newest first, as many as asked' as check, jsonb_array_length(public.admin_listing_corrections(null, 2)) = 2 and public.admin_listing_corrections(null, 2)->0->>'name' = 'Clínica Vieja'
   and jsonb_array_length(public.admin_listing_corrections()) = 6 as ok;
reset role;
delete from auth.users where id = :OWNER;
update public.providers set updated_by = null; delete from auth.users where id = :ADMIN;
select 'the history keeps the name of an admin whose account is gone' as check, bool_and(changed_by is null and changed_by_email = 'ana@team.test') as ok from public.listing_corrections;
