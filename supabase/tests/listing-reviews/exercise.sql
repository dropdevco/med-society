\set ON_ERROR_STOP on
-- 0099: publishing or declining a new listing. Made-up people. Each check prints t; refusals print a NOTICE.
\set ADMIN '''00000000-0000-4000-8000-0000000000ba'''
\set SENDER '''00000000-0000-4000-8000-0000000000bb'''
\set UNCONF '''00000000-0000-4000-8000-0000000000bc'''
\set N '''00000000-0000-4000-8000-00000000a001'''
\set I '''00000000-0000-4000-8000-00000000a002'''
\set U '''00000000-0000-4000-8000-00000000a003'''
\set OLD '''00000000-0000-4000-8000-00000000a004'''
insert into auth.users values (:ADMIN, 'Ana@Team.test', now()), (:SENDER, 'Nueva@Clinic.test', now()), (:UNCONF, 'sin@confirmar.test', null);
insert into public.app_admins values ('ana@team.test');
insert into public.providers (id, name, status, phone, source, updated_by) values
  (:N, 'Clínica Nueva Esperanza', 'pending', '+52 664 111 2222', 'self', :SENDER),
  (:I, 'Casa de Recuperación Inventada', 'pending', null, 'google', null),
  (:U, 'Dra. Sin Confirmar', 'pending', null, 'self', :UNCONF),
  (:OLD, 'Perfil Bajado', 'hidden', null, 'doctoralia', null);
insert into public.providers (id, name, status, phone, lat, lng) values
  ('00000000-0000-4000-8000-00000000b001', 'Hospital Nueva Esperansa', 'live', null, 32.51, -117.01),
  ('00000000-0000-4000-8000-00000000b002', 'Otro Nombre Distinto', 'live', '6641112222', 32.51, -117.01),
  ('00000000-0000-4000-8000-00000000b003', 'Nueva Esperanza', 'live', null, 31.7, -106.4);
insert into public.provider_owners (provider_id, user_id) values (:N, :SENDER), (:U, :UNCONF);
select 'the team alert now says where to decide' as check, message like '%https://medsociety.one/admin?tab=listings (' || :N || ')' and message not like '%update providers%' as ok
  from public.leads where clinic = 'Clínica Nueva Esperanza';

/* ── Who may ── */
select 'a visitor may call none of it' as check, not bool_or(has_function_privilege('anon', oid, 'execute')) as ok
  from pg_proc where pronamespace = 'public'::regnamespace and proname like any (array['admin\_listing\_%', 'listing\_review%']);
select 'only the server sends the e-mails' as check, not bool_or(has_function_privilege('authenticated', oid, 'execute')) and bool_and(has_function_privilege('service_role', oid, 'execute')) as ok
  from pg_proc where pronamespace = 'public'::regnamespace and proname like 'listing\_review\_emails\_%';
set role authenticated;
do $$ declare who uuid; p uuid := '00000000-0000-4000-8000-00000000a001'; begin
  foreach who in array array[null, '00000000-0000-4000-8000-0000000000bb']::uuid[] loop
    perform set_config('test.uid', coalesce(who::text, ''), false);
    begin perform public.admin_listing_queue(); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: only an admin sees the queue'; end;
    begin perform public.admin_listing_decide(p, 'published', 'pending'); raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: the sender cannot publish their own'; end;
    begin perform 1 from public.listing_reviews; raise exception 'let in'; exception when insufficient_privilege then raise notice 'ok: nobody reads the table itself'; end;
  end loop;
end $$;

/* ── The queue ── */
select set_config('test.uid', :ADMIN, false) \g /dev/null
select public.admin_listing_queue() as q \gset
select 'three wait; the one taken down another way is not among them' as check, (:'q'::jsonb->>'waiting')::int = 3 and jsonb_array_length(:'q'::jsonb->'pending') = 3 as ok;
select 'who sent it, or nobody' as check,
   (select x->>'sender' = 'Nueva@Clinic.test' and (x->>'confirmed')::boolean from jsonb_array_elements(:'q'::jsonb->'pending') x where x->>'id' = :N)
   and (select x->>'sender' is null from jsonb_array_elements(:'q'::jsonb->'pending') x where x->>'id' = :I) as ok;
select 'look-alikes: same phone first, then a like name in the same city' as check,
   (select jsonb_path_query_array(x->'lookalikes', '$[*].id') = '["00000000-0000-4000-8000-00000000b002", "00000000-0000-4000-8000-00000000b001"]'
      from jsonb_array_elements(:'q'::jsonb->'pending') x where x->>'id' = :N) as ok;

/* ── Refusals write nothing ── */
do $$ declare n uuid := '00000000-0000-4000-8000-00000000a001'; begin
  begin perform public.admin_listing_decide(n, 'declined', 'pending', '  no '); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: declining needs a reason'; end;
  begin perform public.admin_listing_decide(n, 'declined', 'pending'); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: none is not a reason'; end;
  begin perform public.admin_listing_decide(n, 'declined', 'pending', repeat('x', 501)); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: nor a novel'; end;
  begin perform public.admin_listing_decide(n, 'maybe', 'pending'); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: publish or decline, nothing else'; end;
  begin perform public.admin_listing_decide(n, 'published', 'hidden'); raise exception 'let in'; exception when object_not_in_prerequisite_state then raise notice 'ok: not what the admin saw'; end;
  begin perform public.admin_listing_decide('00000000-0000-4000-8000-00000000a004', 'published', 'hidden'); raise exception 'let in'; exception when object_not_in_prerequisite_state then raise notice 'ok: a listing taken down elsewhere is not brought back here'; end;
  begin perform public.admin_listing_decide(gen_random_uuid(), 'published', 'pending'); raise exception 'let in'; exception when invalid_parameter_value then raise notice 'ok: no such listing'; end;
end $$;

/* ── Publish, and who is told ── */
select public.admin_listing_decide(:N, 'published', 'pending', 'ignored on publish') as r \gset
select 'published, and the sender is the one to tell' as check, :'r'::jsonb = '{"status":"live","tells":"nueva@clinic.test"}' and (select status = 'live' and updated_by = :ADMIN from public.providers where id = :N) as ok;
do $$ begin
  begin perform public.admin_listing_decide('00000000-0000-4000-8000-00000000a001', 'published', 'live'); raise exception 'let in'; exception when object_not_in_prerequisite_state then raise notice 'ok: not twice'; end;
end $$;
select 'nobody to tell for one we imported' as check, public.admin_listing_decide(:I, 'declined', 'pending', 'Not a medical service') = '{"status":"hidden","tells":null}' as ok;
select 'nor an address nobody confirmed' as check, public.admin_listing_decide(:U, 'published', 'pending') = '{"status":"live","tells":null}' as ok;
reset role; set role service_role;
create temp table took as select * from public.listing_review_emails_take(20);
select 'one e-mail, to the sender, about publishing, with no reason' as check, count(*) = 1 and bool_and(to_email = 'nueva@clinic.test' and decision = 'published' and reason is null and provider_name = 'Clínica Nueva Esperanza' and attempts = 1) as ok from took;
select 'not handed out twice while it is being sent' as check, count(*) = 0 as ok from public.listing_review_emails_take(20);
select public.listing_review_emails_release(id) from took \g /dev/null
select 'given back without using a try' as check, attempts = 1 as ok from public.listing_review_emails_take(20);

/* ── A mistake changed before the e-mail went ── */
reset role; set role authenticated;
select public.admin_listing_decide(:N, 'declined', 'live', 'We already list this clinic') \g /dev/null
reset role; update public.listing_reviews set email_leased = null; set role service_role;
drop table took; create temp table took as select * from public.listing_review_emails_take(20);
select 'only the newer decision is sent' as check, count(*) = 1 and bool_and(decision = 'declined' and reason = 'We already list this clinic') as ok from took;
select public.listing_review_emails_done(id, false, null, 'GHL 500') from took \g /dev/null
select 'a failed send is tried again' as check, attempts = 2 as ok from public.listing_review_emails_take(20);
reset role; set role service_role;
select public.listing_review_emails_done(id, true, 'msg-1') from took \g /dev/null
select 'a sent one is not sent again' as check, count(*) = 0 as ok from public.listing_review_emails_take(20);

/* ── What the sender sees, and the record ── */
reset role; set role authenticated;
select set_config('test.uid', :SENDER, false) \g /dev/null
select 'the sender reads why, on their own listing only' as check, public.listing_review_mine(:N)->>'reason' = 'We already list this clinic' and public.listing_review_mine(:N)->>'decision' = 'declined'
   and public.listing_review_mine(:U) is null as ok;
select set_config('test.uid', :ADMIN, false) \g /dev/null
select 'the record says who, what and when, and which still counts' as check, jsonb_array_length(d) = 4 and d->0->>'by' = 'ana@team.test' and (d->0->>'latest')::boolean
   and (select count(*) from jsonb_array_elements(d) x where not (x->>'latest')::boolean) = 1 and d->0->>'email_sent_at' is not null as ok
  from (select public.admin_listing_queue()->'decided' d) x;
select 'declined can still be published after all' as check, public.admin_listing_decide(:N, 'published', 'hidden')->>'status' = 'live' as ok;
