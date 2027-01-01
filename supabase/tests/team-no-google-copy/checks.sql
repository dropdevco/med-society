-- provider_team after 0104, called as the browser key. Each check prints t.
\pset tuples_only on
\pset format unaligned
\pset fieldsep ' | '

select set_config('role', 'anon', false);

create function pg_temp.doc(clinic uuid, doctor uuid) returns jsonb language sql as $$
    select x from jsonb_array_elements(public.provider_team(clinic) -> 'practitioners') x where x ->> 'id' = doctor::text $$;
create function pg_temp.clinic(doctor uuid, clinic uuid) returns jsonb language sql as $$
    select x from jsonb_array_elements(public.provider_team(doctor) -> 'clinics') x where x ->> 'id' = clinic::text $$;

-- 1. A clinic's doctors.
select 'roster: a Google-only doctor has no rating and no count',
       pg_temp.doc('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d2') -> 'rating' = 'null'::jsonb
   and pg_temp.doc('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d2') -> 'reviewCount' = 'null'::jsonb;
select 'roster: Google''s figures appear nowhere in the answer',
       public.provider_team('00000000-0000-4000-8000-0000000000c1')::text !~ '4\.6|212';
select 'roster: the Google-only doctor is still listed, with its name',
       pg_temp.doc('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d2') ->> 'name' = 'Dr. Google Inventado';
select 'roster: a Doctoralia doctor keeps its rating and count',
       (pg_temp.doc('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d1') ->> 'rating')::numeric = 4.9
   and (pg_temp.doc('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d1') ->> 'reviewCount')::int = 37;
select 'roster: a listing with no source keeps its rating and count',
       (pg_temp.doc('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d4') ->> 'rating')::numeric = 5
   and (pg_temp.doc('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d4') ->> 'reviewCount')::int = 3;
select 'roster: a pending doctor is still not public',
       pg_temp.doc('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d3') is null;
select 'roster: same order as before (sort, then name)',
       (select string_agg(x ->> 'name', ',') from jsonb_array_elements(public.provider_team('00000000-0000-4000-8000-0000000000c1') -> 'practitioners') x)
       = 'Dra. Ficticia Uno,Dr. Google Inventado,Dra. Sin Fuente';
select 'roster: same keys as 0049 for every doctor',
       (select bool_and((select array_agg(k order by k) from jsonb_object_keys(x) k)
                        = '{badges,city,id,imageUrl,name,rating,reviewCount,serviceNames,specialty}'::text[])
          from jsonb_array_elements(public.provider_team('00000000-0000-4000-8000-0000000000c1') -> 'practitioners') x);

-- 2. The clinics a doctor practises at.
select 'practises at: a Google-only clinic has no rating and no count',
       pg_temp.clinic('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000c2') -> 'rating' = 'null'::jsonb
   and pg_temp.clinic('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000c2') -> 'reviewCount' = 'null'::jsonb
   and public.provider_team('00000000-0000-4000-8000-0000000000d1')::text !~ '4\.3|515';
select 'practises at: a Doctoralia clinic keeps its rating and count',
       (pg_temp.clinic('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000c1') ->> 'rating')::numeric = 4.8
   and (pg_temp.clinic('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000c1') ->> 'reviewCount')::int = 90;

-- 3. Unchanged edges.
select 'a pending listing: still nothing',
       public.provider_team('00000000-0000-4000-8000-0000000000d3') is null;
select 'an unknown id: still nothing',
       public.provider_team('00000000-0000-4000-8000-00000000ffff') is null;
select 'the browser key may still call it',
       has_function_privilege('anon', 'public.provider_team(uuid)', 'execute');
