-- Made-up people and questions. Every select prints t when the rule holds;
-- every refused call prints "NOTICE:  ok: …".
insert into auth.users values
  ('00000000-0000-0000-0000-00000000000a', 'admin@example.com', now()),
  ('00000000-0000-0000-0000-00000000000b', 'ana@example.com', now()),
  ('00000000-0000-0000-0000-00000000000c', 'beto@example.com', now());
insert into public.app_admins values ('admin@example.com');
insert into public.patient_inquiries (id, created_at, provider_name, patient_name, contact, contact_kind, message, language, status, user_id, appointment_on) values
  -- Ana's question; the appointment was yesterday.
  ('10000000-0000-0000-0000-00000000000a', now() - interval '5 days', 'Clinica Uno', 'Ana', 'ana@example.com', 'email', 'Do you take walk-ins?', 'es', 'contacted', '00000000-0000-0000-0000-00000000000b', current_date - 1),
  -- Ana's other question; the appointment is next week.
  ('10000000-0000-0000-0000-00000000000b', now() - interval '1 day', 'Clinica Dos', 'Ana', 'ana@example.com', 'email', 'Price?', 'en', 'contacted', '00000000-0000-0000-0000-00000000000b', current_date + 7),
  -- Beto's question, no appointment recorded.
  ('10000000-0000-0000-0000-00000000000c', now() - interval '3 days', 'Clinica Tres', 'Beto', 'beto@example.com', 'email', 'Hours?', 'en', 'new', '00000000-0000-0000-0000-00000000000c', null);

-- Signed out: nothing.
set role anon;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'yes'); raise exception 'anon wrote'; exception when insufficient_privilege then raise notice 'ok: signed out cannot send feedback'; end $$;
do $$ begin perform * from public.my_visit_feedback('10000000-0000-0000-0000-00000000000a'); raise exception 'anon read'; exception when insufficient_privilege then raise notice 'ok: signed out cannot read feedback'; end $$;
do $$ begin perform public.delete_my_visit_feedback('10000000-0000-0000-0000-00000000000a'); raise exception 'anon deleted'; exception when insufficient_privilege then raise notice 'ok: signed out cannot delete feedback'; end $$;
do $$ begin perform * from public.visit_feedback; raise exception 'anon read the table'; exception when insufficient_privilege then raise notice 'ok: the table is closed to signed-out visitors'; end $$;
reset role;

-- Ana, signed in.
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000b';
do $$ begin perform * from public.visit_feedback; raise exception 'read the table'; exception when insufficient_privilege then raise notice 'ok: the table itself stays closed to patients'; end $$;
do $$ begin insert into public.visit_feedback (inquiry_id, went) values ('10000000-0000-0000-0000-00000000000c', 'yes'); raise exception 'wrote the table'; exception when insufficient_privilege then raise notice 'ok: a patient cannot write the table directly'; end $$;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-00000000000c', 'yes'); raise exception 'wrote for Beto'; exception when no_data_found then raise notice 'ok: another patient''s question is refused'; end $$;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-0000000000ff', 'yes'); raise exception 'unknown'; exception when no_data_found then raise notice 'ok: an unknown question is refused the same way'; end $$;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'maybe'); raise exception 'bad went'; exception when invalid_parameter_value then raise notice 'ok: went must be yes, no or rescheduled'; end $$;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', null); raise exception 'null went'; exception when invalid_parameter_value then raise notice 'ok: went is required'; end $$;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'yes', 6); raise exception 'rating 6'; exception when invalid_parameter_value then raise notice 'ok: a rating over 5 is refused'; end $$;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'yes', 0); raise exception 'rating 0'; exception when invalid_parameter_value then raise notice 'ok: a rating under 1 is refused'; end $$;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'no', 3); raise exception 'rated a missed visit'; exception when invalid_parameter_value then raise notice 'ok: a rating needs went = yes'; end $$;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-00000000000b', 'yes', 5); raise exception 'too early'; exception when invalid_parameter_value then raise notice 'ok: yes is refused before the recorded appointment date'; end $$;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'yes', 5, true, repeat('x', 1001)); raise exception 'long'; exception when invalid_parameter_value then raise notice 'ok: a comment over 1000 characters is refused'; end $$;
do $$ begin perform public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'yes', 5, true, null, 'fr'); raise exception 'fr'; exception when invalid_parameter_value then raise notice 'ok: an unknown language is refused'; end $$;
select 'refused calls saved nothing', not exists (select 1 from public.my_visit_feedback('10000000-0000-0000-0000-00000000000a'));

select public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'yes', 4, true, '  Muy amables.  ');
select 'the answer is saved, trimmed, in the question''s language',
       (select went = 'yes' and rating = 4 and would_recommend and comment = 'Muy amables.' and language = 'es'
          from public.my_visit_feedback('10000000-0000-0000-0000-00000000000a'));
select public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'yes', 4, true, ' ' || repeat('é', 1000) || ' ');
select 'a 1,000-character comment is kept whole and reloads whole',
       (select char_length(comment) = 1000 from public.my_visit_feedback('10000000-0000-0000-0000-00000000000a'));
select pg_sleep(0.01);
select public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'no', null, false, '   ', 'en');
select 'sending again overwrites (one row per question), blank comment is empty, updated_at moves, created_at stays',
       (select went = 'no' and rating is null and not would_recommend and comment is null and language = 'en' and updated_at > created_at
          from public.my_visit_feedback('10000000-0000-0000-0000-00000000000a'))
       and (select count(*) = 1 from public.my_visit_feedback('10000000-0000-0000-0000-00000000000a'));
-- Pressing Enter in an empty textarea sends line breaks; tabs and carriage returns are blank too.
select public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'no', null, false, E'\n\t \r\n\n', 'en');
select 'a comment of only line breaks, tabs and spaces is empty',
       (select comment is null from public.my_visit_feedback('10000000-0000-0000-0000-00000000000a'));
select public.submit_visit_feedback('10000000-0000-0000-0000-00000000000a', 'no', null, false, E'\n\t Line one\nline two \t\r\n', 'en');
select 'outer line breaks and tabs are trimmed, inner line breaks are kept',
       (select comment = E'Line one\nline two' from public.my_visit_feedback('10000000-0000-0000-0000-00000000000a'));
select public.submit_visit_feedback('10000000-0000-0000-0000-00000000000b', 'rescheduled');
select 'rescheduled is allowed before the appointment date',
       (select went = 'rescheduled' from public.my_visit_feedback('10000000-0000-0000-0000-00000000000b'));
reset role;

-- Beto cannot see or remove Ana's answer.
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000c';
select 'another patient reads nothing', not exists (select 1 from public.my_visit_feedback('10000000-0000-0000-0000-00000000000a'));
select 'another patient deletes nothing', public.delete_my_visit_feedback('10000000-0000-0000-0000-00000000000a') = false;
do $$ begin perform * from public.admin_visit_feedback(10); raise exception 'patient read admin'; exception when insufficient_privilege then raise notice 'ok: a patient cannot read the admin list'; end $$;
select public.submit_visit_feedback('10000000-0000-0000-0000-00000000000c', 'yes', 5, true, 'Great', null);
select 'no appointment recorded: yes is accepted', (select went = 'yes' and rating = 5 from public.my_visit_feedback('10000000-0000-0000-0000-00000000000c'));
reset role;

-- The admin.
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
select 'the admin sees every answer, newest first, with the clinic',
       (select array_agg(provider_name) from public.admin_visit_feedback(10)) = array['Clinica Tres', 'Clinica Dos', 'Clinica Uno'];
select 'Ana''s answer survived Beto''s delete', (select went = 'no' from public.admin_visit_feedback(10) where provider_name = 'Clinica Uno');
reset role;

-- Ana withdraws her answer.
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000b';
select 'withdrawing returns true', public.delete_my_visit_feedback('10000000-0000-0000-0000-00000000000a');
select 'and the saved copy is gone', not exists (select 1 from public.my_visit_feedback('10000000-0000-0000-0000-00000000000a'));
select 'withdrawing again returns false', public.delete_my_visit_feedback('10000000-0000-0000-0000-00000000000a') = false;
reset role;

-- Deleting a question deletes its answer.
delete from public.patient_inquiries where id = '10000000-0000-0000-0000-00000000000b';
select 'an answer goes with its question', not exists (select 1 from public.visit_feedback where inquiry_id = '10000000-0000-0000-0000-00000000000b');
-- The table's own checks hold even for the service role.
do $$ begin insert into public.visit_feedback (inquiry_id, went, rating) values ('10000000-0000-0000-0000-00000000000c', 'no', 2) on conflict (inquiry_id) do update set went = 'no', rating = 2; raise exception 'table allowed rating on no'; exception when check_violation then raise notice 'ok: the table refuses a rating on a missed visit'; end $$;
