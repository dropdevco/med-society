-- Made-up people and bookings. Every select prints t when the rule holds.
insert into auth.users values
  ('00000000-0000-0000-0000-000000000001', 'Ana@Example.com', now()),
  ('00000000-0000-0000-0000-000000000002', 'ben@example.com', null),
  ('00000000-0000-0000-0000-000000000003', 'cy@example.com', now());

set role service_role;
insert into public.travel_bookings (user_id, email, kind, supplier_booking_id, manage_token) values
  (null, 'ana@example.com', 'hotel', 'H-1001', 'x'),
  (null, 'ben@example.com', 'flight', 'F-2001', 'x'),
  ('00000000-0000-0000-0000-000000000003', 'someone@example.com', 'flight', 'F-3001', 'x');
reset role;

set role authenticated;
set test.uid = '00000000-0000-0000-0000-000000000001';
select 'confirmed e-mail finds its booking, whatever its case', count(*) = 1 and min(supplier_booking_id) = 'H-1001' from public.my_travel_bookings();
set test.uid = '00000000-0000-0000-0000-000000000002';
select 'an unconfirmed e-mail finds nothing', count(*) = 0 from public.my_travel_bookings();
set test.uid = '00000000-0000-0000-0000-000000000003';
select 'booked while signed in, with another e-mail', count(*) = 1 and min(supplier_booking_id) = 'F-3001' from public.my_travel_bookings();
set test.uid = '';
select 'nobody signed in, nothing', count(*) = 0 from public.my_travel_bookings();
do $$ begin perform 1 from public.travel_bookings; raise exception 'read the table'; exception when insufficient_privilege then raise notice 'ok: authenticated cannot read the table'; end $$;
do $$ begin insert into public.travel_bookings (email, kind, supplier_booking_id, manage_token) values ('a@b.co', 'hotel', 'H-9999', 'x'); raise exception 'wrote the table'; exception when insufficient_privilege then raise notice 'ok: authenticated cannot write the table'; end $$;
reset role;

set role anon;
do $$ begin perform 1 from public.my_travel_bookings(); raise exception 'anon ran it'; exception when insufficient_privilege then raise notice 'ok: anon cannot call the function'; end $$;
reset role;

do $$ begin insert into public.travel_bookings (email, kind, supplier_booking_id, manage_token) values ('ana@example.com', 'hotel', 'H-1001', 'x'); raise exception 'recorded twice'; exception when unique_violation then raise notice 'ok: one row per booking'; end $$;
do $$ begin insert into public.travel_bookings (email, kind, supplier_booking_id, manage_token) values ('Ana@example.com', 'hotel', 'H-1002', 'x'); raise exception 'mixed case'; exception when check_violation then raise notice 'ok: e-mail is stored in lower case'; end $$;
delete from auth.users where id = '00000000-0000-0000-0000-000000000003';
select 'deleting the account keeps the record, unlinked', user_id is null from public.travel_bookings where supplier_booking_id = 'F-3001';
