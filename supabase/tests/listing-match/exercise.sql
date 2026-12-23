\set ON_ERROR_STOP on
-- After 0100. Each check prints t. Run as a visitor, a signed-in account and an admin:
-- phone and e-mail must answer nothing for any of them.
\set ANY_USER '''00000000-0000-4000-8000-0000000000bb'''
\set ADMIN '''00000000-0000-4000-8000-0000000000ba'''

/* ── Who may call it ── */
select 'a visitor and a signed-in account may still call it' as check,
       has_function_privilege('anon', 'public.bh_match_providers(text,text,text,text,text)', 'execute')
   and has_function_privilege('authenticated', 'public.bh_match_providers(text,text,text,text,text)', 'execute') as ok;
select 'one version of it, the same five inputs' as check,
       count(*) = 1 and bool_and(pg_get_function_identity_arguments(oid) = 'p_name text, p_org text, p_phone text, p_email text, p_city text') as ok
  from pg_proc where proname = 'bh_match_providers';

/* ── Phone and e-mail tell nothing, whoever asks ── */
create temp table who (label text, role text, uid text);
insert into who values ('a visitor', 'anon', ''), ('a signed-in account', 'authenticated', :ANY_USER), ('an admin', 'authenticated', :ADMIN);
grant select on who to anon, authenticated;
create temp table answers (label text, probe text, n int, contact_reason boolean, same_as_without boolean);
grant all on answers to anon, authenticated;

do $$
declare w record;
begin
  for w in select * from who loop
    execute format('set role %I', w.role);
    perform set_config('test.uid', w.uid, false);
    insert into answers
    select w.label, 'phone alone', count(*), coalesce(bool_or(reasons && array['phone','email']), false), null
      from public.bh_match_providers('zzqx', null, '+52 664 555 0101', null, null);
    insert into answers
    select w.label, 'e-mail alone', count(*), coalesce(bool_or(reasons && array['phone','email']), false), null
      from public.bh_match_providers('zzqx', null, null, 'montes@ficticia.test', null);
    insert into answers
    select w.label, 'phone and e-mail, no name', count(*), coalesce(bool_or(reasons && array['phone','email']), false), null
      from public.bh_match_providers(null, null, '6565550202', 'lucia@inventada.test', null);
    -- With a real name, the right phone and e-mail change neither the rows nor their order or score.
    insert into answers
    select w.label, 'name with the right phone and e-mail', count(*), coalesce(bool_or(r.reasons && array['phone','email']), false),
           (select array_agg(row(a.id, a.score, a.reasons) order by a.score desc, a.id)
              from public.bh_match_providers('Dr. Ficticia Montes', null, '656 555 0202', 'montes@ficticia.test', 'Juárez') a)
         = (select array_agg(row(b.id, b.score, b.reasons) order by b.score desc, b.id)
              from public.bh_match_providers('Dr. Ficticia Montes', null, null, null, 'Juárez') b)
      from public.bh_match_providers('Dr. Ficticia Montes', null, '656 555 0202', 'montes@ficticia.test', 'Juárez') r;
    reset role;
  end loop;
end $$;

select label || ': ' || probe || ' finds nothing' as check, n = 0 as ok
  from answers where probe <> 'name with the right phone and e-mail' order by label, probe;
select label || ': no answer ever gives phone or e-mail as a reason' as check, not bool_or(contact_reason) as ok
  from answers group by label order by label;
select label || ': the right phone and e-mail change nothing next to a name' as check, same_as_without as ok
  from answers where probe = 'name with the right phone and e-mail' order by label;

/* ── What the callers need still works (as a visitor) ── */
do $$ begin perform set_config('test.uid', '', false); end $$;
set role anon;
select 'a name finds its listing, with name and city as reasons' as check,
       exists (select 1 from public.bh_match_providers('Dra. Lucía Inventada Ruiz', null, null, null, 'Tijuana')
                where name = 'Consultorio Lucía Inventada Ruiz' and reasons = array['name', 'city']) as ok;
select 'the organization name finds it too' as check,
       exists (select 1 from public.bh_match_providers(null, 'Clínica Ficticia Montes', null, null, null)
                where name = 'Clínica Ficticia Montes') as ok;
select 'a duplicate shows once, the owned copy' as check,
       count(*) = 1 and bool_and(owned) and bool_and(id = '00000000-0000-4000-8000-00000000c004') as ok
  from public.bh_match_providers('Lucía Inventada Ruiz', null, null, null, null) where name = 'Consultorio Lucía Inventada Ruiz';
select 'a hidden listing is never offered' as check,
       not exists (select 1 from public.bh_match_providers('Hospital Oculto Pérez', null, '6645550303', 'oculto@perez.test', null)) as ok;
select 'the old survey call, every input named, is still accepted' as check,
       count(*) >= 1 as ok
  from public.bh_match_providers(p_name => 'Lucía Inventada Ruiz', p_org => null, p_phone => '6645550101',
                                 p_email => 'lucia@inventada.test', p_city => 'Tijuana');
select 'the team search call (name only) still works' as check,
       count(*) >= 1 as ok
  from public.bh_match_providers('Ficticia Montes', null, null, null, null);
reset role;
