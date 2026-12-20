\pset tuples_only on
\pset format unaligned
\pset fieldsep ' | '
-- Made-up people and listings. Every select prints t when the rule holds; every "ok:" notice is a refusal that had to happen.
-- Listings: a1 Clinica Uno (MX, owners o1 + o2, staff s1), a2 Dr Two (US, unclaimed), a3 hidden, a4..a9 live (MX).
\set as_su    'reset role;'
\set as_anon  'reset role; set role anon; set test.uid = '''';'
\set as_svc   'reset role; set role service_role;'
\set as_admin 'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-00000000000a'';'
\set as_w1    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000001'';'
\set as_w2    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000002'';'
\set as_w3    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000003'';'
\set as_w4    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000004'';'
\set as_w5    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000005'';'
\set as_w7    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000007'';'
\set as_w8    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000008'';'
\set as_o1    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000011'';'
\set as_o2    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000012'';'
\set as_s1    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000013'';'
\set as_u0    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000021'';'
\set as_an    'reset role; set role authenticated; set test.uid = ''00000000-0000-0000-0000-000000000022'';'
\set as_nobody 'reset role; set role authenticated; set test.uid = '''';'

create table t.v (k text primary key, v text);
grant all on t.v to public;

insert into auth.users (id, email, email_confirmed_at, is_anonymous) values
  ('00000000-0000-0000-0000-00000000000a', 'admin@example.com',       now(), false),
  ('00000000-0000-0000-0000-000000000001', 'maria@example.com',       now(), false),
  ('00000000-0000-0000-0000-000000000002', 'beto@example.com',        now(), false),
  ('00000000-0000-0000-0000-000000000003', 'carla@example.com',       now(), false),
  ('00000000-0000-0000-0000-000000000004', 'dora@example.com',        now(), false),
  ('00000000-0000-0000-0000-000000000005', 'eva@example.com',         now(), false),
  ('00000000-0000-0000-0000-000000000006', 'fede@example.com',        now(), false),
  ('00000000-0000-0000-0000-000000000007', 'gina@example.com',        now(), false),
  ('00000000-0000-0000-0000-000000000008', 'hugo@example.com',        now(), false),
  ('00000000-0000-0000-0000-000000000009', 'ines@example.com',        now(), false),
  ('00000000-0000-0000-0000-000000000010', 'jose@example.com',        now(), false),
  ('00000000-0000-0000-0000-000000000011', 'owner1@example.com',      now(), false),
  ('00000000-0000-0000-0000-000000000012', 'owner2@example.com',      now(), false),
  ('00000000-0000-0000-0000-000000000013', 'staff1@example.com',      now(), false),
  ('00000000-0000-0000-0000-000000000021', 'unconfirmed@example.com', null,  false),
  ('00000000-0000-0000-0000-000000000022', 'guest@example.com',       now(), true);
insert into public.app_admins values ('admin@example.com');
insert into public.providers (id, name, city, country, status) values
  ('00000000-0000-0000-0000-0000000000a1', 'Clinica <b>Uno</b>', 'Ciudad Juarez', 'MX', 'live'),
  ('00000000-0000-0000-0000-0000000000a2', 'Dr Two', 'San Diego', 'US', 'live'),
  ('00000000-0000-0000-0000-0000000000a3', 'Hidden Clinic', 'Tijuana', 'MX', 'hidden'),
  ('00000000-0000-0000-0000-0000000000a4', 'Four', 'Tijuana', 'MX', 'live'),
  ('00000000-0000-0000-0000-0000000000a5', 'Five', 'Tijuana', 'MX', 'live'),
  ('00000000-0000-0000-0000-0000000000a6', 'Six', 'Tijuana', 'MX', 'live'),
  ('00000000-0000-0000-0000-0000000000a7', 'Seven', 'Tijuana', 'MX', 'live'),
  ('00000000-0000-0000-0000-0000000000a8', 'Eight', 'Tijuana', 'MX', 'live'),
  ('00000000-0000-0000-0000-0000000000a9', 'Nine', 'Tijuana', 'MX', 'live');
insert into public.provider_owners (provider_id, user_id, role) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000011', 'owner'),
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000012', 'owner'),
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000013', 'staff');

/* ═══ 1. The doors are shut ════════════════════════════════════════════ */
select 'the tables are closed to the browser roles',
       (select bool_and(not has_table_privilege(r, c, 'select,insert,update,delete'))
          from unnest(array['anon', 'authenticated']) r,
               unnest(array['public.patient_reviews', 'public.patient_review_reports', 'public.patient_review_submissions', 'public.review_emails']) c);
select 'RLS is on with no policies on all four',
       (select count(*) = 4 and bool_and(c.relrowsecurity) from pg_class c where c.oid = any (array['public.patient_reviews'::regclass, 'public.patient_review_reports'::regclass, 'public.patient_review_submissions'::regclass, 'public.review_emails'::regclass]))
       and not exists (select 1 from pg_policies where tablename in ('patient_reviews', 'patient_review_reports', 'patient_review_submissions', 'review_emails'));
select 'the service role has the tables', has_table_privilege('service_role', 'public.review_emails', 'select,insert,update,delete');
select 'every function is security definer with an empty search_path',
       (select bool_and(p.prosecdef and p.proconfig @> array['search_path=""']) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like '%review%');

:as_w1
select 'signed in, the tables stay closed (select)', t.state('select * from public.patient_reviews') = '42501';
select 'signed in, the tables stay closed (insert)', t.state($$insert into public.patient_reviews (provider_id, user_id, rating, body, author_name, language) values ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001', 5, 'x', 'x', 'en')$$) = '42501';
select 'signed in, reports stay closed', t.state('select * from public.patient_review_reports') = '42501';
select 'signed in, submissions stay closed', t.state('select * from public.patient_review_submissions') = '42501';
select 'signed in, the outbox stays closed', t.state('select * from public.review_emails') = '42501';
select 'signed in cannot take from the outbox', t.state('select * from public.review_emails_take(5)') = '42501';
select 'signed in cannot mark the outbox', t.state($$select public.review_emails_done('00000000-0000-0000-0000-000000000001', true, null, null)$$) = '42501';
select 'signed in cannot queue requests', t.state('select public.review_requests_enqueue()') = '42501';
select 'signed in cannot call an internal helper', t.state('select public._review_writer()') = '42501';
select 'a patient is not an admin (list)', t.msg('select public.admin_reviews()') = 'admins_only';
select 'a patient is not an admin (decide)', t.msg($$select public.admin_review_decide('00000000-0000-0000-0000-000000000001', 'publish', null)$$) = 'admins_only';
select 'a patient is not an admin (reply decide)', t.msg($$select public.admin_review_reply_decide('00000000-0000-0000-0000-000000000001', 'publish', null)$$) = 'admins_only';
select 'a patient is not an admin (resolve)', t.msg($$select public.admin_review_reports_resolve('00000000-0000-0000-0000-000000000001')$$) = 'admins_only';

:as_anon
select 'signed out, the tables stay closed', t.state('select * from public.patient_reviews') = '42501';
select 'signed out cannot write a review', t.state($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = '42501';
select 'signed out cannot read my review', t.state($$select * from public.my_review('00000000-0000-0000-0000-0000000000a1')$$) = '42501';
select 'signed out cannot call the admin list', t.state('select public.admin_reviews()') = '42501';
select 'signed out cannot take from the outbox', t.state('select * from public.review_emails_take(5)') = '42501';
select 'signed out may read published reviews', t.msg($$select * from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1')$$) = 'NO ERROR';
select 'signed out may read the average', t.msg($$select * from public.patient_reviews_summary('00000000-0000-0000-0000-0000000000a1')$$) = 'NO ERROR';
select 'with nothing published the average is null and the count 0',
       (select average is null and review_count = 0 from public.patient_reviews_summary('00000000-0000-0000-0000-0000000000a1'));

:as_svc
select 'the service role may call the outbox functions', t.msg('select * from public.review_emails_take(1)') = 'NO ERROR';
select 'and the service role is not an admin', t.msg('select public.admin_reviews()') = 'admins_only';

/* ═══ 2. Who may write, and what ═══════════════════════════════════════ */
:as_nobody
select 'sign_in: no account', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = 'sign_in';
:as_an
select 'sign_in: a guest (anonymous) account is refused even with an e-mail', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = 'sign_in';
select 'sign_in: a guest cannot report either', t.msg($$select public.report_review('00000000-0000-0000-0000-000000000001', 'other', null)$$) = 'sign_in';
:as_u0
select 'confirm_email: an unconfirmed e-mail cannot write', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = 'confirm_email';
:as_w1
select 'bad_rating: 0', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 0, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = 'bad_rating';
select 'bad_rating: 6', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 6, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = 'bad_rating';
select 'bad_rating: null', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', null, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = 'bad_rating';
select 'bad_body: 19 characters', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, '1234567890123456789', 'Ana', true, null, 'en')$$) = 'bad_body';
select 'bad_body: padding does not count (spaces, tabs, new lines)', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, E'   \t\n   Too short body    \n\t   ', 'Ana', true, null, 'en')$$) = 'bad_body';
select 'bad_body: padding does not count (non-breaking and zero-width spaces)', t.msg(format($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, %L, 'Ana', true, null, 'en')$$, repeat(chr(160), 20) || 'Too short' || repeat(chr(8203), 20))) = 'bad_body';
select 'bad_body: only spaces', t.msg(format($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, %L, 'Ana', true, null, 'en')$$, repeat(' ', 100))) = 'bad_body';
select 'bad_body: 2001 characters', t.msg(format($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, %L, 'Ana', true, null, 'en')$$, repeat('x', 2001))) = 'bad_body';
select 'bad_name: blank name when it is shown', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', E'  \t ', true, null, 'en')$$) = 'bad_name';
select 'bad_name: 81 characters', t.msg(format($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', %L, true, null, 'en')$$, repeat('n', 81))) = 'bad_name';
select 'bad_language', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', 'Ana', true, null, 'fr')$$) = 'bad_language';
select 'bad_month: next month', t.msg(format($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', 'Ana', true, %L, 'en')$$, date_trunc('month', (now() at time zone 'utc') + interval '1 month')::date)) = 'bad_month';
select 'bad_month: a day later in the future', t.msg(format($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', 'Ana', true, %L, 'en')$$, ((now() at time zone 'utc') + interval '40 days')::date)) = 'bad_month';
select 'bad_month: more than 5 years back', t.msg(format($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', 'Ana', true, %L, 'en')$$, date_trunc('month', (now() at time zone 'utc') - interval '5 years' - interval '1 month')::date)) = 'bad_month';
select 'not_found: no such listing', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000ff', 5, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = 'not_found';
select 'not_found: a listing that is not live', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a3', 5, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = 'not_found';
select 'nothing was written by the refused calls', (select count(*) = 0 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1'));
:as_o1
select 'own_listing: an owner cannot review their listing', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = 'own_listing';
:as_s1
select 'own_listing: staff of the listing cannot either', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'A calm visit and a clear explanation.', 'Ana', true, null, 'en')$$) = 'own_listing';
select 'an owner of a listing may review another', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a2', 5, 'A calm visit and a clear explanation.', 'Staff', true, null, 'en')$$) = 'NO ERROR';
:as_su
select 'the refused calls queued nothing for the team', (select count(*) = 1 from public.review_emails where kind = 'team_waiting');
delete from public.patient_reviews where user_id = '00000000-0000-0000-0000-000000000013';
delete from public.patient_review_submissions where user_id = '00000000-0000-0000-0000-000000000013';
delete from public.review_emails;

/* ═══ 3. A review waits, is checked, shows ═════════════════════════════ */
:as_w1
insert into t.v select 'r1', public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 4, E'  \t A calm visit and a clear explanation.  \n ', '  María   Gonzalez López ', true, null, 'es');
select 'the body is stored trimmed', (select body = 'A calm visit and a clear explanation.' from public.my_review('00000000-0000-0000-0000-0000000000a1'));
select 'my_review shows it pending', (select status = 'pending' and reject_reason is null and rating = 4 and language = 'es' and author_name = 'María   Gonzalez López' from public.my_review('00000000-0000-0000-0000-0000000000a1'));
select 'my_review is mine only', (select count(*) = 0 from public.my_review('00000000-0000-0000-0000-0000000000a2'));
:as_anon
select 'pending is invisible in the public list', (select count(*) = 0 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1'));
select 'pending is not in the average', (select review_count = 0 and average is null from public.patient_reviews_summary('00000000-0000-0000-0000-0000000000a1'));
:as_su
select 'the team is told once', (select count(*) = 1 from public.review_emails where kind = 'team_waiting' and review_id = (select v::uuid from t.v where k = 'r1'));
:as_w2
insert into t.v select 'r2', public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 2, 'The waiting room was crowded and I waited long.', 'Secret Person', false, date_trunc('month', now() at time zone 'utc')::date, 'en');
:as_su
select 'a second waiting review does not queue a second team e-mail', (select count(*) = 1 from public.review_emails where kind = 'team_waiting' and sent_at is null);
select 'visit month is stored as the first of the month', (select visit_month = date_trunc('month', visit_month::timestamp)::date from public.patient_reviews where id = (select v::uuid from t.v where k = 'r2'));
:as_w2
select 'a mid-month date is accepted', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a2', 5, 'A calm visit and a clear explanation.', 'Beto', true, date_trunc('month', now() at time zone 'utc')::date + 9, 'en')$$) = 'NO ERROR';
select 'and normalised to the first of the month', (select visit_month = date_trunc('month', now() at time zone 'utc')::date from public.my_review('00000000-0000-0000-0000-0000000000a2'));
select 'the oldest allowed month (5 years back) is accepted', t.msg(format($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a4', 5, 'A calm visit and a clear explanation.', 'Beto', true, %L, 'en')$$, date_trunc('month', (now() at time zone 'utc') - interval '5 years')::date)) = 'NO ERROR';
:as_w3
insert into t.v select 'r3', public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'Dr. Lopez explained every step to me.', 'Carla Ruiz', true, null, 'en');
:as_w4
insert into t.v select 'r4', public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 3, 'Fine, nothing special about the visit.', 'ana maria lopez ruiz', true, null, 'en');

-- Inquiries decide "Visit confirmed": w1 yesterday, w2 in the future, w3 today at the doctor (practitioner_id), w4 somewhere else.
:as_su
insert into public.patient_inquiries (provider_id, practitioner_id, provider_name, patient_name, contact, message, user_id, appointment_on) values
  ('00000000-0000-0000-0000-0000000000a1', null, 'Clinica Uno', 'Maria', 'm@x.x', 'Hello there', '00000000-0000-0000-0000-000000000001', (now() at time zone 'utc')::date - 1),
  ('00000000-0000-0000-0000-0000000000a1', null, 'Clinica Uno', 'Beto', 'b@x.x', 'Hello there', '00000000-0000-0000-0000-000000000002', (now() at time zone 'utc')::date + 3),
  ('00000000-0000-0000-0000-0000000000a9', '00000000-0000-0000-0000-0000000000a1', 'Nine', 'Carla', 'c@x.x', 'Hello there', '00000000-0000-0000-0000-000000000003', (now() at time zone 'utc')::date),
  ('00000000-0000-0000-0000-0000000000a5', null, 'Five', 'Dora', 'd@x.x', 'Hello there', '00000000-0000-0000-0000-000000000004', (now() at time zone 'utc')::date - 2),
  ('00000000-0000-0000-0000-0000000000a1', null, 'Clinica Uno', 'Someone', 's@x.x', 'Hello there', '00000000-0000-0000-0000-000000000010', (now() at time zone 'utc')::date - 2),
  ('00000000-0000-0000-0000-0000000000a1', null, 'Clinica Uno', 'Nodate', 'n@x.x', 'Hello there', '00000000-0000-0000-0000-000000000004', null);

-- The team decides: publish r1, r2, r3, r4 in that order (separate statements, so separate times).
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'r1'), 'publish', null);
select public.admin_review_decide((select v::uuid from t.v where k = 'r2'), 'publish', null);
select public.admin_review_decide((select v::uuid from t.v where k = 'r3'), 'publish', null);
select public.admin_review_decide((select v::uuid from t.v where k = 'r4'), 'publish', null);
:as_anon
select 'published reviews show, newest first', (select array_agg(rating order by published_at desc, id) = array[3, 5, 2, 4] and array_agg(id order by published_at desc, id) = (select array[r4.v::uuid, r3.v::uuid, r2.v::uuid, r1.v::uuid] from t.v r1, t.v r2, t.v r3, t.v r4 where r1.k = 'r1' and r2.k = 'r2' and r3.k = 'r3' and r4.k = 'r4') from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1'));
select 'the list is in the order returned (newest first)', (select array_agg(rating) = array[3, 5, 2, 4] from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1'));
select 'name reduced: first name and last initial', (select author_label = 'María L.' from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 4);
select 'name reduced: lower case names are tidied', (select author_label = 'Ana R.' from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 3);
select 'name reduced: two words', (select author_label = 'Carla R.' from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 5);
select 'a hidden name comes back null', (select author_label is null from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 2);
select 'the hidden name is not anywhere in the public rows', (select not (string_agg(p::text, ' ') like '%Secret%') from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') p);
:as_su
select 'initials stay initials, one word stays one word',
       public._review_author_label('m. g.', true) = 'M. G.' and public._review_author_label('MADONNA', true) = 'Madonna' and public._review_author_label('   ', true) is null and public._review_author_label('Ana', false) is null;
:as_anon
select 'the average is over published reviews', (select average = 3.5 and review_count = 4 from public.patient_reviews_summary('00000000-0000-0000-0000-0000000000a1'));
select 'visit confirmed: appointment yesterday', (select visit_confirmed from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 4);
select 'visit confirmed: false for an appointment in the future', (select not visit_confirmed from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 2);
select 'visit confirmed: true for a question to the doctor (practitioner_id) today', (select visit_confirmed from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 5);
select 'visit confirmed: false when the question was to another listing or has no date', (select not visit_confirmed from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 3);
:as_su
update public.patient_inquiries set visit_outcome = 'no_show', visit_outcome_on = appointment_on where user_id = '00000000-0000-0000-0000-000000000001' and provider_id = '00000000-0000-0000-0000-0000000000a1';
select 'visit confirmed: false when the team marked a no-show', not public._review_visit_confirmed('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1');
update public.patient_inquiries set visit_outcome = 'rescheduled', visit_outcome_on = appointment_on where user_id = '00000000-0000-0000-0000-000000000001' and provider_id = '00000000-0000-0000-0000-0000000000a1';
select 'visit confirmed: false when that date was moved', not public._review_visit_confirmed('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1');
update public.patient_inquiries set visit_outcome_on = appointment_on - 7 where user_id = '00000000-0000-0000-0000-000000000001' and provider_id = '00000000-0000-0000-0000-0000000000a1';
select 'visit confirmed: a mark about an earlier date does not count', public._review_visit_confirmed('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1');
update public.patient_inquiries set visit_outcome = 'attended', visit_outcome_on = appointment_on where user_id = '00000000-0000-0000-0000-000000000001' and provider_id = '00000000-0000-0000-0000-0000000000a1';
select 'visit confirmed: true when marked attended', public._review_visit_confirmed('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1');
select 'visit confirmed does not use other people''s questions', not public._review_visit_confirmed('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a5');
:as_anon
select 'limit is clamped to at least 1', (select count(*) = 1 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1', 0));
select 'limit 2 gives two', (select count(*) = 2 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1', 2));
select 'a huge limit gives them all', (select count(*) = 4 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1', 5000));
:as_su
-- A published review on a listing that is not live shows nowhere.
insert into public.patient_reviews (provider_id, user_id, rating, body, author_name, language, status, published_at)
values ('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-000000000001', 5, 'A review on a hidden listing.', 'Maria', 'en', 'published', now());
select 'a listing that is not live shows no reviews', (select count(*) = 0 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a3')) and (select review_count = 0 from public.patient_reviews_summary('00000000-0000-0000-0000-0000000000a3'));
delete from public.patient_reviews where provider_id = '00000000-0000-0000-0000-0000000000a3';
select 'the writer got one "published" mail each', (select count(*) = 4 from public.review_emails where kind = 'writer_published');
select 'the owners were queued one row each, not staff, once per review', (select count(*) = 8 and count(distinct user_id) = 2 from public.review_emails where kind = 'owner_new_review');

/* ═══ 4. Decisions ═════════════════════════════════════════════════════ */
:as_admin
select 'bad_decision', t.msg($$select public.admin_review_decide('00000000-0000-0000-0000-000000000001', 'maybe', null)$$) = 'bad_decision';
select 'bad_reason: a rating is not a reason', t.msg(format($$select public.admin_review_decide(%L, 'reject', 'low_rating')$$, (select v from t.v where k = 'r2'))) = 'bad_reason';
select 'bad_reason: none given', t.msg(format($$select public.admin_review_decide(%L, 'reject', null)$$, (select v from t.v where k = 'r2'))) = 'bad_reason';
select 'not_found: no such review', t.msg($$select public.admin_review_decide('00000000-0000-0000-0000-0000000000ee', 'publish', null)$$) = 'not_found';
select 'refused decisions changed nothing', (select count(*) = 4 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1'));
select public.admin_review_decide((select v::uuid from t.v where k = 'r1'), 'publish', null);
:as_su
select 'publishing twice mailed the writer once and the owners once', (select count(*) = 1 from public.review_emails where kind = 'writer_published' and review_id = (select v::uuid from t.v where k = 'r1'))
   and (select count(*) = 2 from public.review_emails where kind = 'owner_new_review' and review_id = (select v::uuid from t.v where k = 'r1'));
:as_admin
-- take-down: reject a published one
select public.admin_review_decide((select v::uuid from t.v where k = 'r2'), 'reject', 'insult');
:as_anon
select 'a taken-down review leaves the list and the average', (select count(*) = 3 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1')) and (select review_count = 3 and average = 4.0 from public.patient_reviews_summary('00000000-0000-0000-0000-0000000000a1'));
:as_w2
select 'the writer sees the reason', (select status = 'rejected' and reject_reason = 'insult' from public.my_review('00000000-0000-0000-0000-0000000000a1'));
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'r2'), 'reject', 'insult');
:as_su
select 'rejecting the same way twice mails once', (select count(*) = 1 from public.review_emails where kind = 'writer_rejected' and review_id = (select v::uuid from t.v where k = 'r2'));
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'r2'), 'reject', 'advert');
:as_su
select 'a different reason is new information, mailed again', (select count(*) = 2 from public.review_emails where kind = 'writer_rejected' and review_id = (select v::uuid from t.v where k = 'r2'));
:as_admin
-- publishing a rejected one
select public.admin_review_decide((select v::uuid from t.v where k = 'r2'), 'publish', null);
:as_anon
select 'a rejected review can be published', (select count(*) = 4 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1'));
:as_su
select 'republishing a taken-down review does not tell the owners again', (select count(*) = 2 from public.review_emails where kind = 'owner_new_review' and review_id = (select v::uuid from t.v where k = 'r2'));
select 'the reason is cleared when published', (select reject_reason is null and decided_by = '00000000-0000-0000-0000-00000000000a' from public.patient_reviews where id = (select v::uuid from t.v where k = 'r2'));

-- An edit hides the review and sends it back; a rejected one being edited loses its reason.

:as_su
select 'submissions so far: one per new review', (select count(*) = 1 from public.patient_review_submissions where user_id = '00000000-0000-0000-0000-000000000004');
:as_w4
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 1, 'Fine, nothing special about the visit, edited.', 'ana maria lopez ruiz', true, null, 'en');
:as_anon
select 'an edit hides the review at once', (select count(*) = 3 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1')) and (select review_count = 3 from public.patient_reviews_summary('00000000-0000-0000-0000-0000000000a1'));
:as_w4
select 'an edit goes back to pending and says so', (select status = 'pending' and rating = 1 and body like '%edited.' from public.my_review('00000000-0000-0000-0000-0000000000a1'));
:as_su
select 'an edit is not a new submission', (select count(*) = 1 from public.patient_review_submissions where user_id = '00000000-0000-0000-0000-000000000004');
select 'the edit waits for the team (one unsent team e-mail)', (select count(*) >= 1 from public.review_emails where kind = 'team_waiting' and sent_at is null);
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'r4'), 'reject', 'unreadable');
:as_w4
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 3, 'Fine, nothing special about the visit, third try.', 'Dora', true, null, 'en') is not null as sent;
select 'a rejected review being edited clears the reason', (select status = 'pending' and reject_reason is null from public.my_review('00000000-0000-0000-0000-0000000000a1'));
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'r4'), 'publish', null);
:as_su
select 'a republished edit does not tell the owners again', (select count(*) = 2 from public.review_emails where kind = 'owner_new_review' and review_id = (select v::uuid from t.v where k = 'r4'));
select 'but the writer is told it is published', (select count(*) = 2 from public.review_emails where kind = 'writer_published' and review_id = (select v::uuid from t.v where k = 'r4'));

/* ═══ 5. Delete, and the limit of five new reviews ═════════════════════ */
:as_w5
insert into t.v select 'e1', public.submit_patient_review('00000000-0000-0000-0000-0000000000a4', 5, 'A calm visit and a clear explanation.', 'Eva', true, null, 'en');
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a5', 5, 'A calm visit and a clear explanation.', 'Eva', true, null, 'en');
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a6', 5, 'A calm visit and a clear explanation.', 'Eva', true, null, 'en');
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a7', 5, 'A calm visit and a clear explanation.', 'Eva', true, null, 'en');
select 'four new reviews are fine', (select count(*) = 4 from public.my_reviews());
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a8', 5, 'A calm visit and a clear explanation.', 'Eva', true, null, 'en');
select 'too_many: the sixth new review in a day', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a9', 5, 'A calm visit and a clear explanation.', 'Eva', true, null, 'en')$$) = 'too_many';
select 'edits do not count: the fifth can be edited again and again', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a8', 4, 'A calm visit and a clear explanation, edited.', 'Eva', true, null, 'en')$$) = 'NO ERROR'
   and t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a4', 3, 'A calm visit and a clear explanation, edited.', 'Eva', true, null, 'en')$$) = 'NO ERROR';
select 'delete: my own review goes', public.delete_my_review((select v::uuid from t.v where k = 'e1'));
select 'delete again: nothing left, false, no error', not public.delete_my_review((select v::uuid from t.v where k = 'e1'));
select 'deleting and posting again does not reset the limit', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a4', 5, 'A calm visit and a clear explanation again.', 'Eva', true, null, 'en')$$) = 'too_many';
select 'and the deleted review is gone', (select count(*) = 4 from public.my_reviews());
:as_w4
select 'delete: not someone else''s review', not public.delete_my_review((select v::uuid from t.v where k = 'e1')) and not public.delete_my_review((select v::uuid from t.v where k = 'r1'));
:as_su
select 'the other review was untouched', (select count(*) = 1 from public.patient_reviews where id = (select v::uuid from t.v where k = 'r1'));
update public.patient_review_submissions set created_at = now() - interval '25 hours' where user_id = '00000000-0000-0000-0000-000000000005';
:as_w5
select 'after a day the limit lets go', t.msg($$select public.submit_patient_review('00000000-0000-0000-0000-0000000000a4', 5, 'A calm visit and a clear explanation again.', 'Eva', true, null, 'en')$$) = 'NO ERROR';
:as_nobody
select 'sign_in: delete', t.msg($$select public.delete_my_review('00000000-0000-0000-0000-000000000001')$$) = 'sign_in';
select 'sign_in: my reviews', t.msg('select * from public.my_reviews()') = 'sign_in';
select 'sign_in: my review', t.msg($$select * from public.my_review('00000000-0000-0000-0000-0000000000a1')$$) = 'sign_in';

-- The race: two sessions submit at once for an account that has four submissions already. The lock lets one in.
:as_su
create extension dblink;
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-000000000006', 'fede@example.com', now()) on conflict do nothing;
insert into public.patient_review_submissions (user_id) select '00000000-0000-0000-0000-000000000006' from generate_series(1, 4);
create function t.slow_submit(p uuid) returns text language plpgsql as $$
begin
    perform set_config('test.uid', '00000000-0000-0000-0000-000000000006', true);
    set local role authenticated;
    perform public.submit_patient_review(p, 5, 'A calm visit and a clear explanation.', 'Fede', true, null, 'en');
    perform pg_sleep(2);
    return 'ok';
end $$;
grant execute on function t.slow_submit(uuid) to authenticated;
select 'dblink connected', dblink_connect('c1', 'dbname=postgres user=postgres') = 'OK' and dblink_connect('c2', 'dbname=postgres user=postgres') = 'OK';
select dblink_send_query('c1', $$select t.slow_submit('00000000-0000-0000-0000-0000000000a4')$$);
select pg_sleep(0.7);
select dblink_send_query('c2', $$select t.slow_submit('00000000-0000-0000-0000-0000000000a5')$$);
create temp table race (c text, result text);
do $$
declare r text;
begin
    begin select x into r from dblink_get_result('c1') as d(x text); insert into race values ('c1', r); exception when others then insert into race values ('c1', sqlerrm); end;
    begin select x into r from dblink_get_result('c2') as d(x text); insert into race values ('c2', r); exception when others then insert into race values ('c2', sqlerrm); end;
end $$;
select 'the race: one submit got in and the other was refused too_many', (select count(*) filter (where result = 'ok') = 1 and count(*) filter (where result like 'too_many%') = 1 from race);
select 'the race: five submissions, not six', (select count(*) = 5 from public.patient_review_submissions where user_id = '00000000-0000-0000-0000-000000000006');
select dblink_disconnect('c1'), dblink_disconnect('c2');

/* ═══ 6. The doctor's side ═════════════════════════════════════════════ */
:as_nobody
select 'sign_in: owner list', t.msg($$select * from public.owner_reviews('00000000-0000-0000-0000-0000000000a1')$$) = 'sign_in';
:as_w1
select 'not_owner: a patient cannot read the doctor''s list', t.msg($$select * from public.owner_reviews('00000000-0000-0000-0000-0000000000a1')$$) = 'not_owner';
select 'not_owner: nor reply', t.msg(format($$select public.owner_review_reply(%L, 'Thank you for coming.')$$, (select v from t.v where k = 'r1'))) = 'not_owner';
:as_o1
select 'not_owner: an owner cannot read another listing''s reviews', t.msg($$select * from public.owner_reviews('00000000-0000-0000-0000-0000000000a2')$$) = 'not_owner';
select 'the owner sees published reviews of the listing', (select count(*) = 4 from public.owner_reviews('00000000-0000-0000-0000-0000000000a1'));
select 'the owner sees the reduced name, never the e-mail', (select not (string_agg(o::text, ' ') like '%example.com%') and not (string_agg(o::text, ' ') like '%Secret%') from public.owner_reviews('00000000-0000-0000-0000-0000000000a1') o);
select 'bad_body: reply too short', t.msg(format($$select public.owner_review_reply(%L, ' a ')$$, (select v from t.v where k = 'r1'))) = 'bad_body';
select 'bad_body: reply too long', t.msg(format($$select public.owner_review_reply(%L, %L)$$, (select v from t.v where k = 'r1'), repeat('x', 1501))) = 'bad_body';
select 'not_found: a reply to no review', t.msg($$select public.owner_review_reply('00000000-0000-0000-0000-0000000000ee', 'Thank you.')$$) = 'not_found';
select public.owner_review_reply((select v::uuid from t.v where k = 'r1'), E'  Thank you for coming, we are glad.\n');
:as_anon
select 'a reply waits: not public yet', (select reply_body is null from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 4);
:as_o1
select 'the owner sees their reply is pending', (select reply_status = 'pending' and reply_body = 'Thank you for coming, we are glad.' from public.owner_reviews('00000000-0000-0000-0000-0000000000a1') where rating = 4);
:as_w1
select 'the writer does not see a reply that is not published', (select reply_body is null from public.my_reviews() where rating = 4);
:as_su
select 'the team is told about the reply', (select count(*) >= 1 from public.review_emails where kind = 'team_waiting' and sent_at is null);

-- Reply moderation, with the "seen" guard.
:as_su
create temp table seen (k text primary key, v text);
grant all on seen to public;
:as_admin
insert into seen select 'reply', (a.j->>'reply_at') from public.admin_reviews('replies') r, jsonb_array_elements(r->'rows') a(j) where a.j->>'id' = (select v from t.v where k = 'r1');
select 'the reply queue lists it with the reply', (select count(*) = 1 from public.admin_reviews('replies') r, jsonb_array_elements(r->'rows') a(j) where a.j->>'reply_status' = 'pending' and a.j->>'reply_body' like 'Thank you%');
:as_su
select 'reply_at survives the JSON round trip exactly', (select v::timestamptz = (select reply_at from public.patient_reviews where id = (select v::uuid from t.v where k = 'r1')) from seen where k = 'reply');
:as_admin
:as_o1
select public.owner_review_reply((select v::uuid from t.v where k = 'r1'), 'Thank you for coming, we hope to see you again.');
:as_admin
select 'changed: the doctor edited the reply after the admin loaded it', t.msg(format($$select public.admin_review_reply_decide(%L, 'publish', null, %L)$$, (select v from t.v where k = 'r1'), (select v from seen where k = 'reply'))) = 'changed';
select 'the stale decision published nothing', (select count(*) = 0 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where reply_body is not null);
select 'bad_reason for a reply', t.msg(format($$select public.admin_review_reply_decide(%L, 'reject', 'nope')$$, (select v from t.v where k = 'r1'))) = 'bad_reason';
select 'not_found: a reply decision on a review with no reply', t.msg(format($$select public.admin_review_reply_decide(%L, 'publish', null)$$, (select v from t.v where k = 'r3'))) = 'not_found';
select public.admin_review_reply_decide((select v::uuid from t.v where k = 'r1'), 'reject', 'other_person',
       (select (a.j->>'reply_at')::timestamptz from public.admin_reviews('replies') r, jsonb_array_elements(r->'rows') a(j) where a.j->>'id' = (select v from t.v where k = 'r1')));
:as_o1
select 'the owner sees why the reply was not published', (select reply_status = 'rejected' and reply_reject_reason = 'other_person' from public.owner_reviews('00000000-0000-0000-0000-0000000000a1') where rating = 4);
:as_su
select 'both owners are told about the rejected reply, nobody else', (select count(*) = 2 and count(distinct user_id) = 2 from public.review_emails where kind = 'owner_reply_rejected' and review_id = (select v::uuid from t.v where k = 'r1'));
:as_admin
select public.admin_review_reply_decide((select v::uuid from t.v where k = 'r1'), 'reject', 'other_person');
:as_su
select 'rejecting a reply the same way twice queues nothing new', (select count(*) = 2 from public.review_emails where kind = 'owner_reply_rejected' and review_id = (select v::uuid from t.v where k = 'r1'));
:as_o2
select public.owner_review_reply((select v::uuid from t.v where k = 'r1'), 'Thank you for coming, we hope to see you again, truly.');
select 'editing a rejected reply puts it back to pending and clears the reason', (select reply_status = 'pending' and reply_reject_reason is null from public.owner_reviews('00000000-0000-0000-0000-0000000000a1') where rating = 4);
:as_admin
select public.admin_review_reply_decide((select v::uuid from t.v where k = 'r1'), 'publish', null);
select public.admin_review_reply_decide((select v::uuid from t.v where k = 'r1'), 'publish', null);
:as_anon
select 'a reply to the current text has no mark', (select not reply_outdated from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 4);
select 'a published reply shows with the review', (select reply_body = 'Thank you for coming, we hope to see you again, truly.' and reply_at is not null from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 4);
:as_su
select 'publishing a reply twice told the writer once', (select count(*) = 1 from public.review_emails where kind = 'writer_reply' and review_id = (select v::uuid from t.v where k = 'r1'));
:as_w1
select 'the writer sees the published reply', (select reply_body like 'Thank you%' and reply_at is not null from public.my_reviews() where rating = 4);
-- the same words again: nothing to check twice
:as_o1
select public.owner_review_reply((select v::uuid from t.v where k = 'r1'), 'Thank you for coming, we hope to see you again, truly.');
select 'the same words again keep the published reply', (select reply_status = 'published' from public.owner_reviews('00000000-0000-0000-0000-0000000000a1') where rating = 4);
select public.owner_review_reply((select v::uuid from t.v where k = 'r1'), 'Thank you for coming, we hope to see you again, all of you.');
:as_anon
select 'changing a published reply sends it back to pending and hides it', (select reply_body is null from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 4);
:as_admin
select public.admin_review_reply_decide((select v::uuid from t.v where k = 'r1'), 'publish', null);
-- An edit of the review hides the reply with the review, and keeps it.
:as_w1
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 4, 'A calm visit and a clear explanation, edited.', 'María Gonzalez', true, null, 'es');
:as_anon
select 'an edited review hides its reply too', (select count(*) = 3 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1')) and not exists (select 1 from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where reply_body is not null);
:as_w1
select 'and the writer''s own list hides it meanwhile', (select reply_body is null and status = 'pending' from public.my_reviews() where provider_id = '00000000-0000-0000-0000-0000000000a1');
:as_su
select 'the reply is kept', (select reply_body like '%all of you%' and reply_status = 'published' from public.patient_reviews where id = (select v::uuid from t.v where k = 'r1'));
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'r1'), 'publish', null);
:as_anon
select 'when the review is published again the reply is back', (select reply_body like '%all of you%' from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 4);
select 'and is marked as written before the edit', (select reply_outdated from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating = 4);
select 'no mark on a review without a reply', (select not bool_or(reply_outdated) from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1') where rating <> 4);
:as_o1
select 'the owner sees the same mark', (select reply_outdated from public.owner_reviews('00000000-0000-0000-0000-0000000000a1') where rating = 4);
-- A blank reply removes it.
:as_s1
select 'not_owner: staff cannot speak as the listing (reply)', t.msg(format($$select public.owner_review_reply(%L, 'Thank you for coming.')$$, (select v from t.v where k = 'r1'))) = 'not_owner';
select 'not_owner: staff cannot remove a reply either', t.msg(format($$select public.owner_review_reply(%L, ' ')$$, (select v from t.v where k = 'r1'))) = 'not_owner';
select 'staff may read the doctor''s list', (select count(*) = 4 from public.owner_reviews('00000000-0000-0000-0000-0000000000a1'));
select 'staff may report a review', t.msg(format($$select public.report_review(%L, 'other', null)$$, (select v from t.v where k = 'r2'))) = 'NO ERROR';
:as_o2
select public.owner_review_reply((select v::uuid from t.v where k = 'r1'), E'  \n ');
:as_su
select 'a blank reply removes it (an owner may)', (select reply_body is null and reply_status is null and reply_at is null and reply_by is null from public.patient_reviews where id = (select v::uuid from t.v where k = 'r1'));
:as_o1
select 'not_found: replying to a review that is not published', (select t.msg(format($$select public.owner_review_reply(%L, 'Thank you, we are sorry.')$$, v)) = 'not_found' from t.v where k = 'e1');

/* ═══ 7. Reports ═══════════════════════════════════════════════════════ */
:as_u0
select 'confirm_email: an unconfirmed account cannot report', t.msg(format($$select public.report_review(%L, 'other', null)$$, (select v from t.v where k = 'r3'))) = 'confirm_email';
:as_w2
select 'bad_reason: a report', t.msg(format($$select public.report_review(%L, 'rude', null)$$, (select v from t.v where k = 'r3'))) = 'bad_reason';
select 'bad_body: a note over 500 characters', t.msg(format($$select public.report_review(%L, 'other', %L)$$, (select v from t.v where k = 'r3'), repeat('n', 501))) = 'bad_body';
select 'not_found: a review that is not published', t.msg(format($$select public.report_review(%L, 'other', null)$$, (select v from t.v where k = 'e1'))) = 'not_found';
select public.report_review((select v::uuid from t.v where k = 'r3'), 'advert', '  looks like an advert ');
select public.report_review((select v::uuid from t.v where k = 'r3'), 'insult', 'it is rude');
:as_su
select 'a report from the same account once: the repeat overwrites', (select count(*) = 1 and bool_and(reason = 'insult' and note = 'it is rude') from public.patient_review_reports where review_id = (select v::uuid from t.v where k = 'r3'));
:as_w1
select public.report_review((select v::uuid from t.v where k = 'r3'), 'other', null);
:as_o1
select 'the owner sees it was reported', (select reported from public.owner_reviews('00000000-0000-0000-0000-0000000000a1') where rating = 5);
select 'and an unreported review is not', (select not reported from public.owner_reviews('00000000-0000-0000-0000-0000000000a1') where rating = 4);
select 'an owner may report too', t.msg(format($$select public.report_review(%L, 'private_info', null)$$, (select v from t.v where k = 'r2'))) = 'NO ERROR';
:as_admin
select 'the report queue lists the reported reviews, newest report first', (select (r->'counts'->>'reported')::int = 2 and jsonb_array_length(r->'rows') = 2 and r->'rows'->0->>'id' = (select v from t.v where k = 'r2') from public.admin_reviews('reported') r);
select 'each reported row carries its open reports', (select jsonb_array_length(a.j->'reports') = 2 from public.admin_reviews('reported') r, jsonb_array_elements(r->'rows') a(j) where a.j->>'id' = (select v from t.v where k = 'r3'));
select public.admin_review_reports_resolve((select v::uuid from t.v where k = 'r3'));
select 'resolving closes the open reports', (select (r->'counts'->>'reported')::int = 1 from public.admin_reviews('reported') r);
select public.admin_review_reports_resolve((select v::uuid from t.v where k = 'r2'));
:as_w2
select public.report_review((select v::uuid from t.v where k = 'r3'), 'insult', 'it is rude');
:as_admin
select 'same words: stays resolved', (select (r->'counts'->>'reported')::int = 0 from public.admin_reviews('reported') r);
:as_w2
select public.report_review((select v::uuid from t.v where k = 'r3'), 'insult', 'it is very rude');
:as_admin
select 'new words: reopened', (select (r->'counts'->>'reported')::int = 1 from public.admin_reviews('reported') r);
select public.admin_review_reports_resolve((select v::uuid from t.v where k = 'r3'));

/* ═══ 8. The admin list ════════════════════════════════════════════════ */
select 'bad_view', t.msg($$select public.admin_reviews('everything')$$) = 'bad_view';
select 'the list never carries an e-mail address', (select not (admin_reviews::text like '%@%') from public.admin_reviews('all'));
select 'the list carries what the admin needs', (select (a.j ?& array['id','provider_id','provider_name','provider_city','author_name','show_name','rating','body','language','visit_month','visit_confirmed','status','reject_reason','created_at','updated_at','published_at','reply_body','reply_status','reply_reject_reason','reply_at','writer_account_created_at','writer_reviews','reports'])
   from public.admin_reviews('all') r, jsonb_array_elements(r->'rows') a(j) limit 1);
select 'the real name is shown to the admin even when hidden from the public', (select a.j->>'author_name' = 'Secret Person' and (a.j->>'show_name')::boolean = false from public.admin_reviews('all') r, jsonb_array_elements(r->'rows') a(j) where a.j->>'id' = (select v from t.v where k = 'r2'));
select 'the counts say how many wait', (select (r->'counts') ?& array['waiting','replies','reported','failed_emails'] from public.admin_reviews() r);
select 'the waiting view holds only what waits, oldest first', (select (r->'counts'->>'waiting')::int = jsonb_array_length(r->'rows') and not exists (select 1 from jsonb_array_elements(r->'rows') a(j) where a.j->>'status' <> 'pending') from public.admin_reviews('waiting') r);
select 'the limit is applied', (select jsonb_array_length(r->'rows') = 2 from public.admin_reviews('all', 2) r);
select 'writer_reviews counts the writer''s reviews', (select (a.j->>'writer_reviews')::int = 3 from public.admin_reviews('all', 500) r, jsonb_array_elements(r->'rows') a(j) where a.j->>'id' = (select v from t.v where k = 'r2'));

-- The "seen" guard on reviews: the admin loads a waiting review, the writer edits, the admin decides on what they saw.
:as_w3
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'Dr. Lopez explained every step, edited once.', 'Carla Ruiz', true, null, 'en');
:as_admin
insert into seen select 'review', (a.j->>'updated_at') from public.admin_reviews('waiting') r, jsonb_array_elements(r->'rows') a(j) where a.j->>'id' = (select v from t.v where k = 'r3');
:as_su
select 'updated_at survives the JSON round trip exactly', (select v::timestamptz = (select updated_at from public.patient_reviews where id = (select v::uuid from t.v where k = 'r3')) from seen where k = 'review');
:as_admin
:as_w3
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'Dr. Lopez explained every step, edited twice.', 'Carla Ruiz', true, null, 'en');
:as_admin
select 'changed: the writer edited after the admin loaded it', t.msg(format($$select public.admin_review_decide(%L, 'publish', null, %L)$$, (select v from t.v where k = 'r3'), (select v from seen where k = 'review'))) = 'changed';
select 'changed: also for a rejection', t.msg(format($$select public.admin_review_decide(%L, 'reject', 'advert', %L)$$, (select v from t.v where k = 'r3'), (select v from seen where k = 'review'))) = 'changed';
:as_su
select 'the stale decision decided nothing', (select status = 'pending' from public.patient_reviews where id = (select v::uuid from t.v where k = 'r3'));
:as_admin
insert into seen select 'review2', (a.j->>'updated_at') from public.admin_reviews('waiting') r, jsonb_array_elements(r->'rows') a(j) where a.j->>'id' = (select v from t.v where k = 'r3');
select 'with what they saw now, it goes through', t.msg(format($$select public.admin_review_decide(%L, 'publish', null, %L)$$, (select v from t.v where k = 'r3'),
        (select (a.j->>'updated_at') from public.admin_reviews('waiting') r, jsonb_array_elements(r->'rows') a(j) where a.j->>'id' = (select v from t.v where k = 'r3')))) = 'NO ERROR';
:as_su
select 'an admin decision does not move updated_at', (select updated_at = (select v::timestamptz from seen where k = 'review2') from public.patient_reviews where id = (select v::uuid from t.v where k = 'r3'));
:as_admin
select 'a null p_seen skips the guard', t.msg(format($$select public.admin_review_decide(%L, 'publish', null)$$, (select v from t.v where k = 'r3'))) = 'NO ERROR';

/* ═══ 9. The e-mails ═══════════════════════════════════════════════════ */
:as_su
delete from public.review_emails;
delete from public.patient_reviews where user_id in ('00000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-000000000008');
-- Whatever still waits from the sections above is decided, so the team e-mail has something to be stale about later.
update public.patient_reviews set status = 'published', published_at = now(), first_published_at = coalesce(first_published_at, now()), reject_reason = null where status <> 'published';
update public.patient_reviews set reply_status = 'published' where reply_status = 'pending';
select 'take returns no review or reply text, only what the mailer needs',
       pg_get_function_result('public.review_emails_take(integer)'::regprocedure) = 'TABLE(id uuid, kind text, attempts integer, recipients text[], language text, provider_name text, provider_country text, provider_id uuid, rating integer, reason text)';

-- 9a. a new review: team once, then on publishing the writer and each owner once.
:as_w7
insert into t.v select 'm1', public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 2, 'The visit was fine but the wait was long.', 'Gina Perez', true, null, 'es');
:as_su
select 'a new review queues one team e-mail', (select count(*) = 1 from public.review_emails where kind = 'team_waiting' and sent_at is null);
:as_svc
create temp table took as select * from public.review_emails_take(10);
select 'the first take returns the team e-mail, leased, attempt 1, nobody to name', (select count(*) = 1 and bool_and(kind = 'team_waiting' and attempts = 1 and recipients = '{}') from took);
select 'a second take straight after returns nothing (leased)', (select count(*) = 0 from public.review_emails_take(10));
select public.review_emails_done((select id from took where kind = 'team_waiting'), true, 'msg-1', null);
:as_su
select 'sent: marked, lease released', (select sent_at is not null and ghl_message_id = 'msg-1' and leased_until is null from public.review_emails where kind = 'team_waiting');
:as_w8
insert into t.v select 'm2', public.submit_patient_review('00000000-0000-0000-0000-0000000000a2', 5, 'Very kind staff and a very clean office.', 'Hugo Diaz', true, null, 'en');
:as_su
select 'after one was sent, the next waiting review queues a new team e-mail', (select count(*) = 2 and count(*) filter (where sent_at is null) = 1 from public.review_emails where kind = 'team_waiting');

:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'm1'), 'publish', null);
select public.admin_review_decide((select v::uuid from t.v where k = 'm2'), 'publish', null);
:as_su
select 'publishing queues writer_published per review', (select count(*) = 2 from public.review_emails where kind = 'writer_published');
select 'owners: two rows for the claimed listing, none for the unclaimed one', (select count(*) = 2 and count(distinct user_id) = 2 and bool_and(review_id = (select v::uuid from t.v where k = 'm1')) from public.review_emails where kind = 'owner_new_review');
:as_svc
drop table took;
create temp table took as select * from public.review_emails_take(20);
select 'take: the writer''s mail goes to the writer, in the review''s language', (select count(*) = 1 and bool_and(recipients = array['gina@example.com'] and language = 'es' and rating = 2 and provider_name = 'Clinica <b>Uno</b>' and provider_country = 'MX' and provider_id = '00000000-0000-0000-0000-0000000000a1' and reason is null) from took t2 where t2.kind = 'writer_published' and t2.provider_country = 'MX');
select 'take: the US listing''s writer mail', (select count(*) = 1 and bool_and(recipients = array['hugo@example.com'] and language = 'en' and provider_country = 'US') from took where kind = 'writer_published' and provider_country = 'US');
select 'take: one owner e-mail per owner, each to that owner only, no language (both)', (select count(*) = 2 and array_agg(recipients[1] order by recipients[1]) = array['owner1@example.com', 'owner2@example.com'] and bool_and(array_length(recipients, 1) = 1 and language is null) from took where kind = 'owner_new_review');
select 'take: the staff member got nothing', (select count(*) = 0 from took where 'staff1@example.com' = any (recipients));

-- 9b. one owner fails, the other is sent: a retry mails only the failed one; five failures park the row.
select public.review_emails_done((select id from took where recipients = array['owner2@example.com']), true, 'msg-o2', null);
select public.review_emails_done((select id from took where recipients = array['owner1@example.com']), false, null, 'GHL send 401: invalid token');
select public.review_emails_done(id, true, 'msg', null) from took where kind = 'writer_published';
:as_su
select 'a failure keeps the error and frees the lease', (select last_error like 'GHL send 401%' and sent_at is null and leased_until is null and attempts = 1 from public.review_emails where user_id = '00000000-0000-0000-0000-000000000011' and kind = 'owner_new_review');
:as_svc
select 'retry: only the owner that failed comes back, on attempt 2', (select count(*) = 1 and bool_and(recipients = array['owner1@example.com'] and attempts = 2) from public.review_emails_take(10));
select 'lease: a row leased and not yet done is not handed out twice', (select count(*) = 0 from public.review_emails_take(10));
:as_su
update public.review_emails set leased_until = now() - interval '1 second' where user_id = '00000000-0000-0000-0000-000000000011' and kind = 'owner_new_review';
:as_svc
select 'lease: an expired lease is handed out again, attempt 3', (select count(*) = 1 and bool_and(attempts = 3) from public.review_emails_take(10));
:as_su
update public.review_emails set leased_until = null, attempts = 4 where user_id = '00000000-0000-0000-0000-000000000011' and kind = 'owner_new_review';
:as_svc
create temp table last_try as select * from public.review_emails_take(10);
select 'the fifth attempt is the last one handed out', (select count(*) = 1 and bool_and(attempts = 5) from last_try);
select public.review_emails_done((select id from last_try), false, null, 'GHL send 401: invalid token');
select 'five failed attempts park the row: not handed out again', (select count(*) = 0 from public.review_emails_take(10));
:as_admin
select 'the parked row shows in the admin count of failed e-mails', (select (r->'counts'->>'failed_emails')::int = 1 from public.admin_reviews() r);
:as_su
select 'the owner that was sent is done and was not retried', (select sent_at is not null and attempts = 1 from public.review_emails where user_id = '00000000-0000-0000-0000-000000000012' and kind = 'owner_new_review');
delete from public.review_emails;

-- 9c. stale rows are dropped, not mailed.
:as_su
delete from public.patient_reviews where user_id = '00000000-0000-0000-0000-000000000007';
:as_w7
insert into t.v select 'm3', public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'Everything went well and I felt looked after.', 'Gina Perez', true, null, 'es');
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'm3'), 'publish', null);
:as_w7
-- the writer edits before the mailer runs
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'Everything went well and I felt very looked after.', 'Gina Perez', true, null, 'es');
:as_svc
create temp table s1 as select * from public.review_emails_take(20);
select 'edited before sending: writer_published and the owner e-mails are dropped', (select count(*) = 0 from s1 where kind in ('writer_published', 'owner_new_review'));
:as_su
select 'the dropped rows are marked skipped, not sent', (select count(*) = 3 and bool_and(sent_at is null and skipped_at is not null) from public.review_emails where kind in ('writer_published', 'owner_new_review'));
select 'the team e-mail is still wanted (the edit waits)', (select count(*) = 1 from s1 where kind = 'team_waiting');
delete from public.review_emails;
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'm3'), 'reject', 'other_person');
select public.admin_review_decide((select v::uuid from t.v where k = 'm3'), 'publish', null);
:as_su
select 'rejected then published before sending: the rejection mail is stale', (select count(*) = 1 from public.review_emails where kind = 'writer_rejected');
:as_svc
create temp table s2 as select * from public.review_emails_take(20);
select 'writer_rejected is dropped when it is published again', (select count(*) = 0 from s2 where kind = 'writer_rejected');
select 'and writer_published is sent', (select count(*) = 1 from s2 where kind = 'writer_published' and recipients = array['gina@example.com']);
select 'no owner mail the second time the review is published', (select count(*) = 0 from s2 where kind = 'owner_new_review');
select public.review_emails_done(id, true, 'm', null) from s2;
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'm3'), 'publish', null);
select public.admin_review_decide((select v::uuid from t.v where k = 'm3'), 'reject', 'advert');
:as_svc
create temp table s3 as select * from public.review_emails_take(20);
select 'rejected, published, rejected again before sending: only the last word is mailed, once', (select count(*) = 1 and bool_and(kind = 'writer_rejected' and reason = 'advert' and recipients = array['gina@example.com'] and language = 'es') from s3 where kind like 'writer%');
select public.review_emails_done(id, true, 'm', null) from s3;

-- writer_reply and owner_reply_rejected follow their own state.
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'm3'), 'publish', null);
:as_o1
select public.owner_review_reply((select v::uuid from t.v where k = 'm3'), 'Thank you for your kind words.');
:as_admin
select public.admin_review_reply_decide((select v::uuid from t.v where k = 'm3'), 'publish', null);
:as_svc
create temp table s4 as select * from public.review_emails_take(20);
select 'writer_reply: goes to the writer while the reply is published', (select count(*) = 1 from s4 where kind = 'writer_reply' and recipients = array['gina@example.com']);
select public.review_emails_done(id, true, 'm', null) from s4;
:as_admin
select public.admin_review_reply_decide((select v::uuid from t.v where k = 'm3'), 'reject', 'private_info');
:as_o1
-- the doctor edits the rejected reply before the mail is sent: stale
select public.owner_review_reply((select v::uuid from t.v where k = 'm3'), 'Thank you, we wish you well.');
:as_svc
create temp table s5 as select * from public.review_emails_take(20);
select 'owner_reply_rejected: dropped once the reply was edited', (select count(*) = 0 from s5 where kind = 'owner_reply_rejected');
select public.review_emails_done(id, true, 'm', null) from s5;
:as_admin
select public.admin_review_reply_decide((select v::uuid from t.v where k = 'm3'), 'reject', 'insult');
:as_svc
create temp table s6 as select * from public.review_emails_take(20);
select 'owner_reply_rejected: while still rejected, with the fixed reason, to each owner', (select count(*) = 2 and bool_and(reason = 'insult' and language is null and array_length(recipients, 1) = 1) from s6 where kind = 'owner_reply_rejected');
select public.review_emails_done(id, true, 'm', null) from s6;
:as_admin
select public.admin_review_reply_decide((select v::uuid from t.v where k = 'm3'), 'publish', null);
:as_w7
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'Everything went well and I felt extremely looked after.', 'Gina Perez', true, null, 'es');
:as_svc
create temp table s7 as select * from public.review_emails_take(20);
select 'writer_reply: dropped when the review is hidden again before sending', (select count(*) = 0 from s7 where kind = 'writer_reply');
select public.review_emails_done(id, true, 'm', null) from s7;

-- an unconfirmed or missing address is never mailed.
:as_su
update auth.users set email_confirmed_at = null where id = '00000000-0000-0000-0000-000000000007';
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'm3'), 'publish', null);
:as_svc
create temp table s8 as select * from public.review_emails_take(20);
select 'a writer whose e-mail is not confirmed gets no mail', (select count(*) = 0 from s8 where kind = 'writer_published');
:as_su
update auth.users set email_confirmed_at = now() where id = '00000000-0000-0000-0000-000000000007';
delete from public.review_emails;

-- team_waiting: dropped when nothing waits any more; parked rows do not block the next one.
:as_w7
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'Everything went well and I felt really looked after.', 'Gina Perez', true, null, 'es');
:as_su
select 'a waiting review queues a team e-mail', (select count(*) = 1 from public.review_emails where kind = 'team_waiting' and sent_at is null and skipped_at is null);
:as_admin
select public.admin_review_decide((select v::uuid from t.v where k = 'm3'), 'publish', null);
select public.admin_review_decide((select v::uuid from t.v where k = 'm2'), 'publish', null);
:as_su
select 'nothing waits after the team decided: the team e-mail is stale', (select count(*) = 0 from public.patient_reviews where status = 'pending' or (reply_status = 'pending' and status = 'published'));
:as_svc
create temp table s9 as select * from public.review_emails_take(20);
select 'team_waiting is dropped when nothing waits', (select count(*) = 0 from s9 where kind = 'team_waiting');
:as_su
delete from public.review_emails;
:as_w7
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'Everything went well and I felt entirely looked after.', 'Gina Perez', true, null, 'es');
:as_su
update public.review_emails set attempts = 5, last_error = 'GHL send 401' where kind = 'team_waiting';
:as_w7
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a1', 5, 'Everything went well and I felt wholly looked after.', 'Gina Perez', true, null, 'es');
:as_su
select 'a parked team e-mail does not block the next one', (select count(*) = 2 and count(*) filter (where attempts < 5) = 1 from public.review_emails where kind = 'team_waiting' and sent_at is null);
-- at most one unsent team row, enforced by the index itself
select 'the database refuses a second unsent team e-mail', t.state($$insert into public.review_emails (kind, review_id) values ('team_waiting', (select id from public.patient_reviews limit 1))$$) = '23505';
select 'and there is an e-mail kind check', t.state($$insert into public.review_emails (kind, review_id) values ('news', (select id from public.patient_reviews limit 1))$$) = '23514';
select 'an e-mail has a review or an inquiry, not both and not neither', t.state($$insert into public.review_emails (kind) values ('writer_published')$$) = '23514';
delete from public.review_emails;
delete from public.patient_reviews where user_id in ('00000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-000000000008');

/* ═══ 10. Asking patients for a review ═════════════════════════════════ */
:as_su
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000b1', 'pat1@example.com', now()), ('00000000-0000-0000-0000-0000000000b2', 'pat2@example.com', now())
  on conflict do nothing;
delete from public.patient_inquiries;
insert into public.patient_inquiries (id, provider_id, practitioner_id, provider_name, patient_name, contact, message, language, user_id, appointment_on) values
  -- queued: asked 3 days ago, unclaimed live listing
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a2', null, 'Dr Two', 'Hugo', 'h@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-000000000008', (now() at time zone 'utc')::date - 3),
  -- a second question by the same patient to the same listing: only one request
  ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a2', null, 'Dr Two', 'Hugo', 'h@x.x', 'Hello again', 'en', '00000000-0000-0000-0000-000000000008', (now() at time zone 'utc')::date - 5),
  -- queued: exactly 14 days ago, and exactly 1 day ago
  ('10000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000a4', null, 'Four', 'Ines', 'i@x.x', 'Hello there', 'es', '00000000-0000-0000-0000-000000000009', (now() at time zone 'utc')::date - 14),
  ('10000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000a6', null, 'Six', 'Ines', 'i@x.x', 'Hello there', null, '00000000-0000-0000-0000-000000000009', (now() at time zone 'utc')::date - 1),
  -- not yet (today), too late (15 days), no date
  ('10000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-0000000000a7', null, 'Seven', 'Ines', 'i@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-000000000009', (now() at time zone 'utc')::date),
  ('10000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-0000000000a8', null, 'Eight', 'Ines', 'i@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-000000000009', (now() at time zone 'utc')::date - 15),
  ('10000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-0000000000a9', null, 'Nine', 'Ines', 'i@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-000000000009', null),
  -- unconfirmed e-mail, guest account, no account
  ('10000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-0000000000a2', null, 'Dr Two', 'Una', 'u@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-000000000021', (now() at time zone 'utc')::date - 2),
  ('10000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-0000000000a2', null, 'Dr Two', 'Guest', 'g@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-000000000022', (now() at time zone 'utc')::date - 2),
  ('10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a2', null, 'Dr Two', 'Nobody', 'n@x.x', 'Hello there', 'en', null, (now() at time zone 'utc')::date - 2),
  -- a listing that is not live, a listing the patient owns, a listing the patient already reviewed
  ('10000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000a3', null, 'Hidden', 'Pat', 'p@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-0000000000b1', (now() at time zone 'utc')::date - 2),
  ('10000000-0000-0000-0000-00000000000c', '00000000-0000-0000-0000-0000000000a1', null, 'Clinica Uno', 'Owner', 'o@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-000000000011', (now() at time zone 'utc')::date - 2),
  ('10000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-0000000000a1', null, 'Clinica Uno', 'Maria', 'm@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-000000000001', (now() at time zone 'utc')::date - 2),
  -- a question to a clinic about one of its doctors: the request is for the doctor
  ('10000000-0000-0000-0000-00000000000e', '00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000a5', 'Four', 'Pat', 'p@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-0000000000b2', (now() at time zone 'utc')::date - 2);
-- marked a no-show: never asked how the visit was
insert into public.patient_inquiries (id, provider_id, provider_name, patient_name, contact, message, language, user_id, appointment_on, visit_outcome, visit_outcome_on) values
  ('10000000-0000-0000-0000-00000000000f', '00000000-0000-0000-0000-0000000000a7', 'Seven', 'Pat', 'p@x.x', 'Hello there', 'en', '00000000-0000-0000-0000-0000000000b1', (now() at time zone 'utc')::date - 2, 'no_show', (now() at time zone 'utc')::date - 2);
select 'a patient who reviewed the listing exists', (select count(*) = 1 from public.patient_reviews where user_id = '00000000-0000-0000-0000-000000000001' and provider_id = '00000000-0000-0000-0000-0000000000a1');
:as_w1
select 'only the service role queues requests', t.state('select public.review_requests_enqueue()') = '42501';
:as_svc
create temp table n1 as select public.review_requests_enqueue() as n;
select 'enqueue queues the right questions and no others (3 days, 14 days, 1 day, the doctor)', (select n = 4 from n1);
select 'enqueue again queues nothing: once per question', (select public.review_requests_enqueue() = 0);
:as_su
select 'the second question of the same patient to the same listing was not asked about', (select count(*) = 1 from public.review_emails where kind = 'review_request' and inquiry_id in ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002'));
select 'a request has an inquiry, no review and no user', (select bool_and(inquiry_id is not null and review_id is null and user_id is null) from public.review_emails where kind = 'review_request');
select 'the database refuses two requests for one question', t.state($$insert into public.review_emails (kind, inquiry_id) values ('review_request', '10000000-0000-0000-0000-000000000003')$$) = '23505';
:as_svc
:as_su
update public.patient_inquiries set visit_outcome = 'no_show', visit_outcome_on = appointment_on where id = '10000000-0000-0000-0000-000000000003';
begin;
select 'take: a request is dropped when the visit was marked a no-show meanwhile', (select count(*) = 0 from public.review_emails_take(20) where provider_id = '00000000-0000-0000-0000-0000000000a4');
rollback;
update public.patient_inquiries set visit_outcome = null, visit_outcome_on = null where id = '10000000-0000-0000-0000-000000000003';
:as_svc
create temp table q1 as select * from public.review_emails_take(20);
select 'take: the patient is mailed in the language they asked in, for the listing', (select count(*) = 1 and bool_and(recipients = array['hugo@example.com'] and language = 'en' and provider_id = '00000000-0000-0000-0000-0000000000a2' and provider_name = 'Dr Two' and provider_country = 'US' and rating is null and reason is null) from q1 where recipients = array['hugo@example.com']);
select 'take: a patient with no language on the question gets English', (select language = 'en' from q1 where provider_id = '00000000-0000-0000-0000-0000000000a6');
select 'take: Spanish stays Spanish', (select language = 'es' from q1 where provider_id = '00000000-0000-0000-0000-0000000000a4');
select 'take: a question to a doctor at a clinic asks about the doctor', (select count(*) = 1 and bool_and(recipients = array['pat2@example.com']) from q1 where provider_id = '00000000-0000-0000-0000-0000000000a5');
select public.review_emails_done(id, true, 'm', null) from q1 where provider_id <> '00000000-0000-0000-0000-0000000000a2';
-- the patient reviews before the request goes out: drop it
:as_su
update public.review_emails set leased_until = null where kind = 'review_request' and sent_at is null;
:as_w8
select public.submit_patient_review('00000000-0000-0000-0000-0000000000a2', 5, 'Very kind staff and a very clean office again.', 'Hugo Diaz', true, null, 'en');
:as_svc
select 'if the review exists by send time, the request is dropped', (select count(*) = 0 from public.review_emails_take(20) where kind = 'review_request');
:as_su
select 'the dropped request stays as a record, so it is not asked again', (select count(*) = 1 and bool_and(skipped_at is not null) from public.review_emails where kind = 'review_request' and inquiry_id = '10000000-0000-0000-0000-000000000001');
:as_svc
select 'and enqueue does not ask again', (select public.review_requests_enqueue() = 0);
:as_su
insert into public.provider_owners (provider_id, user_id, role) values ('00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000b2', 'owner');
update public.review_emails set sent_at = null, leased_until = null, attempts = 0, skipped_at = null where inquiry_id = '10000000-0000-0000-0000-00000000000e';
:as_svc
select 'a request for a listing the patient now owns is dropped', (select count(*) = 0 from public.review_emails_take(20) where kind = 'review_request' and provider_id = '00000000-0000-0000-0000-0000000000a5');
:as_su
delete from public.provider_owners where user_id = '00000000-0000-0000-0000-0000000000b2';

/* ═══ 11. Leaving ══════════════════════════════════════════════════════ */
:as_su
insert into public.review_emails (kind, review_id, user_id) select 'owner_reply_rejected', (select v::uuid from t.v where k = 'r1'), '00000000-0000-0000-0000-000000000011';
create temp table before_delete as select
    (select count(*) from public.patient_reviews where user_id = '00000000-0000-0000-0000-000000000005') as reviews,
    (select count(*) from public.patient_review_submissions where user_id = '00000000-0000-0000-0000-000000000005') as subs;
select 'the account has reviews and submissions before it goes', (select reviews > 0 and subs > 0 from before_delete);
insert into public.patient_review_reports (review_id, user_id, reason) values ((select id from public.patient_reviews where user_id = '00000000-0000-0000-0000-000000000005' limit 1), '00000000-0000-0000-0000-000000000002', 'other');
insert into public.review_emails (kind, review_id) select 'writer_published', id from public.patient_reviews where user_id = '00000000-0000-0000-0000-000000000005' limit 1;
delete from auth.users where id = '00000000-0000-0000-0000-000000000005';
select 'deleting the account deletes its reviews, reports on them, submissions and queued mail',
       (select count(*) = 0 from public.patient_reviews where user_id = '00000000-0000-0000-0000-000000000005')
   and (select count(*) = 0 from public.patient_review_submissions where user_id = '00000000-0000-0000-0000-000000000005')
   and (select count(*) = 0 from public.patient_review_reports r where not exists (select 1 from public.patient_reviews x where x.id = r.review_id))
   and (select count(*) = 0 from public.review_emails e where e.review_id is not null and not exists (select 1 from public.patient_reviews x where x.id = e.review_id));
delete from auth.users where id = '00000000-0000-0000-0000-000000000011';
select 'deleting an owner deletes only their queued rows', (select count(*) = 0 from public.review_emails where user_id = '00000000-0000-0000-0000-000000000011');
delete from auth.users where id = '00000000-0000-0000-0000-00000000000a';
select 'deleting the admin keeps the reviews they decided, with no decider', (select count(*) > 0 and bool_and(decided_by is null) from public.patient_reviews where decided_at is not null);
insert into public.patient_reviews (provider_id, user_id, rating, body, author_name, language) values ('00000000-0000-0000-0000-0000000000a9', '00000000-0000-0000-0000-000000000010', 5, 'A calm visit and a clear explanation.', 'Jose', 'en');
delete from public.providers where id = '00000000-0000-0000-0000-0000000000a9';
select 'removing a listing removes its reviews', (select count(*) = 0 from public.patient_reviews where provider_id = '00000000-0000-0000-0000-0000000000a9');
delete from public.patient_inquiries;
select 'removing the questions removes their requests', (select count(*) = 0 from public.review_emails where inquiry_id is not null);

/* ═══ 12. The rules in the table itself ════════════════════════════════ */
select 'the table refuses a rating of 6', t.state($$insert into public.patient_reviews (provider_id, user_id, rating, body, author_name, language) values ('00000000-0000-0000-0000-0000000000a8', '00000000-0000-0000-0000-000000000010', 6, 'A calm visit and a clear explanation.', 'x', 'en')$$) = '23514';
select 'the table refuses a published review with no published time', t.state($$insert into public.patient_reviews (provider_id, user_id, rating, body, author_name, language, status) values ('00000000-0000-0000-0000-0000000000a8', '00000000-0000-0000-0000-000000000010', 5, 'A calm visit and a clear explanation.', 'x', 'en', 'published')$$) = '23514';
select 'the table refuses a rejection with no reason', t.state($$insert into public.patient_reviews (provider_id, user_id, rating, body, author_name, language, status) values ('00000000-0000-0000-0000-0000000000a8', '00000000-0000-0000-0000-000000000010', 5, 'A calm visit and a clear explanation.', 'x', 'en', 'rejected')$$) = '23514';
select 'the table refuses a visit month that is not the first', t.state($$insert into public.patient_reviews (provider_id, user_id, rating, body, author_name, language, visit_month) values ('00000000-0000-0000-0000-0000000000a8', '00000000-0000-0000-0000-000000000010', 5, 'A calm visit and a clear explanation.', 'x', 'en', date '2026-03-15')$$) = '23514';
select 'one review per listing and writer', t.state($$insert into public.patient_reviews (provider_id, user_id, rating, body, author_name, language) select provider_id, user_id, 5, 'A calm visit and a clear explanation.', 'x', 'en' from public.patient_reviews limit 1$$) = '23505';

/* ═══ 13. Applying it again, with data in place ════════════════════════ */
create temp table counts_before as select
    (select count(*) from public.patient_reviews) as reviews, (select count(*) from public.patient_review_submissions) as subs,
    (select count(*) from public.patient_review_reports) as reports;
\i /migrations/0090_patient_reviews.sql
select 'applying the migration again changes no data', (select b.reviews = (select count(*) from public.patient_reviews) and b.subs = (select count(*) from public.patient_review_submissions) and b.reports = (select count(*) from public.patient_review_reports) from counts_before b);
:as_anon
select 'and the doors are still shut afterwards', t.state('select * from public.patient_reviews') = '42501' and t.msg($$select * from public.patient_reviews_public('00000000-0000-0000-0000-0000000000a1')$$) = 'NO ERROR';
:as_w1
select 'and the service functions still refuse the browser roles', t.state('select * from public.review_emails_take(1)') = '42501';
