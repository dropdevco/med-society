-- Made-up people, trips and bookings. Every select prints t when the rule holds.
insert into auth.users values
  ('00000000-0000-0000-0000-00000000000a', 'ana@example.com', now()),
  ('00000000-0000-0000-0000-00000000000b', 'ben@example.com', now());
insert into public.patient_inquiries values
  ('10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000a'),
  ('10000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-00000000000b');
set role service_role;
insert into public.travel_bookings (id, user_id, email, kind, supplier_booking_id, manage_token) values
  ('20000000-0000-0000-0000-00000000000a', null, 'ana@example.com', 'hotel', 'H-1001', 'x'),
  ('20000000-0000-0000-0000-00000000000b', null, 'ben@example.com', 'flight', 'F-1001', 'x');
reset role;

set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
insert into public.trips (id, name, region, starts_on, ends_on) values
  ('30000000-0000-0000-0000-00000000000a', 'Tijuana, 12-15 Mar', 'sandiego-tijuana', '2027-03-12', '2027-03-15');
select 'the owner is filled in from the session', user_id = '00000000-0000-0000-0000-00000000000a' from public.trips;
insert into public.trip_items (trip_id, kind, on_day, at_time, title) values
  ('30000000-0000-0000-0000-00000000000a', 'visit', '2027-03-13', '10:00', 'Dentist');
insert into public.trip_items (trip_id, kind, source, booking_id, on_day) values
  ('30000000-0000-0000-0000-00000000000a', 'hotel', 'booked', '20000000-0000-0000-0000-00000000000a', '2027-03-12');
insert into public.trip_items (trip_id, kind, inquiry_id, on_day, title) values
  ('30000000-0000-0000-0000-00000000000a', 'visit', '10000000-0000-0000-0000-00000000000a', '2027-03-14', 'Follow-up');
select 'the owner sees their three items', count(*) = 3 from public.trip_items;
do $$ begin insert into public.trip_items (trip_id, kind, source, booking_id, on_day) values ('30000000-0000-0000-0000-00000000000a', 'flight', 'booked', '20000000-0000-0000-0000-00000000000b', '2027-03-12'); raise exception 'linked a stranger booking'; exception when insufficient_privilege then raise notice 'ok: cannot link a booking of someone else'; end $$;
do $$ begin insert into public.trip_items (trip_id, kind, inquiry_id, on_day, title) values ('30000000-0000-0000-0000-00000000000a', 'visit', '10000000-0000-0000-0000-00000000000b', '2027-03-12', 'x'); raise exception 'linked a stranger inquiry'; exception when insufficient_privilege then raise notice 'ok: cannot link an inquiry of someone else'; end $$;
do $$ begin insert into public.trip_items (trip_id, kind, on_day, title) values ('30000000-0000-0000-0000-00000000000a', 'note', '2027-03-12', '   '); raise exception 'blank title'; exception when check_violation then raise notice 'ok: a typed-in item needs a title'; end $$;
do $$ begin insert into public.trip_items (trip_id, kind, source, on_day) values ('30000000-0000-0000-0000-00000000000a', 'hotel', 'booked', '2027-03-12'); raise exception 'booked without booking'; exception when check_violation then raise notice 'ok: a booked item points at a booking'; end $$;
do $$ begin insert into public.trips (name, starts_on, ends_on) values ('Back to front', '2027-03-15', '2027-03-12'); raise exception 'ends before it starts'; exception when check_violation then raise notice 'ok: a trip cannot end before it starts'; end $$;
do $$ begin insert into public.trips (name, starts_on, ends_on) values ('Too long', '2027-01-01', '2027-06-01'); raise exception 'too long'; exception when check_violation then raise notice 'ok: a trip is at most 60 days'; end $$;
do $$ begin insert into public.trips (user_id, name, starts_on, ends_on) values ('00000000-0000-0000-0000-00000000000b', 'For Ben', '2027-03-12', '2027-03-13'); raise exception 'made a trip for someone else'; exception when insufficient_privilege then raise notice 'ok: cannot make a trip for someone else'; end $$;

set test.uid = '00000000-0000-0000-0000-00000000000b';
select 'another person sees none of it', (select count(*) from public.trips) = 0 and (select count(*) from public.trip_items) = 0;
update public.trips set name = 'mine now';
delete from public.trip_items;
do $$ begin insert into public.trip_items (trip_id, kind, on_day, title) values ('30000000-0000-0000-0000-00000000000a', 'note', '2027-03-12', 'hi'); raise exception 'wrote into another trip'; exception when insufficient_privilege then raise notice 'ok: cannot add to the trip of someone else'; end $$;
reset role;
select 'their update and delete changed nothing', (select name from public.trips) = 'Tijuana, 12-15 Mar' and (select count(*) from public.trip_items) = 3;

set role anon;
do $$ begin perform 1 from public.trips; raise exception 'anon read trips'; exception when insufficient_privilege then raise notice 'ok: anon cannot read trips'; end $$;
reset role;

set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
do $$ begin insert into public.trip_items (trip_id, kind, source, booking_id, on_day) values ('30000000-0000-0000-0000-00000000000a', 'hotel', 'booked', '20000000-0000-0000-0000-00000000000a', '2027-03-12'); raise exception 'same booking twice'; exception when unique_violation then raise notice 'ok: a booking sits in one trip'; end $$;
delete from public.trips;
reset role;
select 'deleting a trip deletes its items', (select count(*) from public.trip_items) = 0;
select 'the booking itself is kept', (select count(*) from public.travel_bookings) = 2;

-- 0063: requested visits without a date, and reading one's own inquiries.
update public.patient_inquiries set provider_name = 'Clinica Uno', message = 'private words', contact = 'ana@example.com' where id = '10000000-0000-0000-0000-00000000000a';
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
select 'one sees only their own inquiries', count(*) = 1 and min(provider_name) = 'Clinica Uno' from public.my_patient_inquiries();
select 'the inquiry list carries no message or contact', pg_get_function_result('public.my_patient_inquiries()'::regprocedure) !~ '(message|contact)';
insert into public.trips (id, name, starts_on, ends_on) values ('30000000-0000-0000-0000-00000000000c', 'Second', '2027-04-01', '2027-04-03');
insert into public.trip_items (trip_id, kind, source, inquiry_id, title) values ('30000000-0000-0000-0000-00000000000c', 'visit', 'requested', '10000000-0000-0000-0000-00000000000a', 'Clinica Uno');
select 'a requested visit can wait for its date', count(*) = 1 and bool_and(on_day is null) from public.trip_items where trip_id = '30000000-0000-0000-0000-00000000000c';
do $$ begin insert into public.trip_items (trip_id, kind, title) values ('30000000-0000-0000-0000-00000000000c', 'note', 'no day'); raise exception 'undated note'; exception when check_violation then raise notice 'ok: only a requested visit can have no date'; end $$;
reset role;
set role anon;
do $$ begin perform 1 from public.my_patient_inquiries(); raise exception 'anon listed inquiries'; exception when insufficient_privilege then raise notice 'ok: anon cannot list inquiries'; end $$;
reset role;
