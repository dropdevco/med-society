-- 0066: AI trip proposals. Runs after exercise.sql (Ana owns trip ...0d with a
-- clinic-confirmed visit 40..0a and a typed-in meal; Ben is no longer on it).
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
insert into public.trip_proposals (id, trip_id, region, ops, summary) values
  ('50000000-0000-0000-0000-00000000000a', '30000000-0000-0000-0000-00000000000d', 'sandiego-tijuana',
   jsonb_build_array(
     jsonb_build_object('op', 'add', 'item', jsonb_build_object('kind', 'hotel', 'on_day', current_date + 30, 'until_day', current_date + 33, 'title', 'Hotel Uno', 'place', 'Zona Rio')),
     jsonb_build_object('op', 'add', 'item', jsonb_build_object('kind', 'crossing', 'on_day', current_date + 30, 'at_time', '09:00', 'title', 'Cross at San Ysidro')),
     jsonb_build_object('op', 'update', 'item_id', (select id from public.trip_items where title = 'Tacos'), 'patch', jsonb_build_object('at_time', '19:30'))
   ), 'Two nights near the clinic');
select 'a proposal starts pending and counts toward today', (select status from public.trip_proposals where id = '50000000-0000-0000-0000-00000000000a') = 'pending' and public.my_trip_proposals_today() = 1;

-- Changing a confirmed visit or a booked item is refused, and the whole apply rolls back.
insert into public.trip_proposals (id, trip_id, ops) values
  ('50000000-0000-0000-0000-00000000000b', '30000000-0000-0000-0000-00000000000d',
   jsonb_build_array(
     jsonb_build_object('op', 'add', 'item', jsonb_build_object('kind', 'note', 'on_day', current_date + 31, 'title', 'Should not stay')),
     jsonb_build_object('op', 'update', 'item_id', '40000000-0000-0000-0000-00000000000a', 'patch', jsonb_build_object('on_day', current_date + 32))));
do $$ begin perform public.apply_trip_proposal('50000000-0000-0000-0000-00000000000b'); raise exception 'moved a confirmed visit'; exception when check_violation then raise notice 'ok: a proposal cannot change a confirmed visit'; end $$;
select 'nothing of the refused proposal was written', not exists (select 1 from public.trip_items where title = 'Should not stay')
   and (select status from public.trip_proposals where id = '50000000-0000-0000-0000-00000000000b') = 'pending';
insert into public.trip_proposals (id, trip_id, ops) values
  ('50000000-0000-0000-0000-00000000000c', '30000000-0000-0000-0000-00000000000d',
   jsonb_build_array(jsonb_build_object('op', 'remove', 'item_id', '40000000-0000-0000-0000-00000000000a')));
do $$ begin perform public.apply_trip_proposal('50000000-0000-0000-0000-00000000000c'); raise exception 'removed a confirmed visit'; exception when check_violation then raise notice 'ok: a proposal cannot remove a confirmed visit'; end $$;

-- Someone else can neither see nor apply it.
set test.uid = '00000000-0000-0000-0000-00000000000b';
select 'a stranger sees no proposals', (select count(*) from public.trip_proposals) = 0;
do $$ begin perform public.apply_trip_proposal('50000000-0000-0000-0000-00000000000a'); raise exception 'stranger applied'; exception when no_data_found then raise notice 'ok: a stranger cannot apply a proposal'; end $$;
do $$ begin insert into public.trip_proposals (trip_id, ops) values ('30000000-0000-0000-0000-00000000000d', '[]'); raise exception 'stranger proposed'; exception when insufficient_privilege then raise notice 'ok: a stranger cannot propose for the trip of someone else'; end $$;

-- A companion sees and applies proposals, but cannot change the dates.
set test.uid = '00000000-0000-0000-0000-00000000000a';
select set_config('test.inv2', public.trip_invite_create('30000000-0000-0000-0000-00000000000d', 'Ben'), false) is not null as invited;
set test.uid = '00000000-0000-0000-0000-00000000000b';
select public.trip_invite_accept(current_setting('test.inv2')) is not null as joined;
select 'the companion sees the trip proposals', (select count(*) from public.trip_proposals where trip_id = '30000000-0000-0000-0000-00000000000d') = 3;
select 'the companion applies two of the three changes', public.apply_trip_proposal('50000000-0000-0000-0000-00000000000a', array[0, 2]) = '30000000-0000-0000-0000-00000000000d';
select 'the chosen changes were written, labelled with the proposal',
   (select count(*) from public.trip_items where proposal_id = '50000000-0000-0000-0000-00000000000a') = 1
   and (select at_time from public.trip_items where title = 'Tacos') = '19:30'
   and not exists (select 1 from public.trip_items where title = 'Cross at San Ysidro');
select 'an applied proposal is closed', (select status from public.trip_proposals where id = '50000000-0000-0000-0000-00000000000a') = 'applied';
do $$ begin perform public.apply_trip_proposal('50000000-0000-0000-0000-00000000000a'); raise exception 'applied twice'; exception when check_violation then raise notice 'ok: a proposal applies once'; end $$;
do $$ begin update public.trip_proposals set status = 'pending' where id = '50000000-0000-0000-0000-00000000000a'; raise exception 'reopened'; exception when check_violation then raise notice 'ok: a closed proposal cannot be reopened'; end $$;
insert into public.trip_proposals (id, trip_id, ops) values
  ('50000000-0000-0000-0000-00000000000d', '30000000-0000-0000-0000-00000000000d',
   jsonb_build_array(jsonb_build_object('op', 'dates', 'starts_on', current_date + 29, 'ends_on', current_date + 34)));
do $$ begin perform public.apply_trip_proposal('50000000-0000-0000-0000-00000000000d'); raise exception 'companion moved the dates'; exception when insufficient_privilege then raise notice 'ok: only the owner can change the trip dates through a proposal'; end $$;

-- A proposal for a new trip makes the trip on apply.
set test.uid = '00000000-0000-0000-0000-00000000000a';
insert into public.trip_proposals (id, region, new_trip, ops) values
  ('50000000-0000-0000-0000-00000000000e', 'elpaso-juarez',
   jsonb_build_object('name', 'Ciudad Juarez, AI', 'region', 'elpaso-juarez', 'starts_on', current_date + 60, 'ends_on', current_date + 62),
   jsonb_build_array(jsonb_build_object('op', 'add', 'item', jsonb_build_object('kind', 'visit', 'on_day', current_date + 61, 'at_time', '10:00', 'title', 'Dr X'))));
select set_config('test.newtrip', public.apply_trip_proposal('50000000-0000-0000-0000-00000000000e')::text, false) is not null as applied;
select 'the new trip belongs to the person, with its item', (select user_id from public.trips where id = current_setting('test.newtrip')::uuid) = '00000000-0000-0000-0000-00000000000a'
   and (select count(*) from public.trip_items where trip_id = current_setting('test.newtrip')::uuid and source = 'manual') = 1
   and (select trip_id from public.trip_proposals where id = '50000000-0000-0000-0000-00000000000e') = current_setting('test.newtrip')::uuid;
do $$ begin insert into public.trip_proposals (user_id, trip_id, ops) values ('00000000-0000-0000-0000-00000000000b', '30000000-0000-0000-0000-00000000000d', '[]'); raise exception 'proposed as someone else'; exception when insufficient_privilege then raise notice 'ok: cannot file a proposal as someone else'; end $$;
reset role;

-- The daily limit.
insert into public.trip_proposals (user_id, trip_id, ops)
  select '00000000-0000-0000-0000-00000000000a', '30000000-0000-0000-0000-00000000000d', '[]' from generate_series(1, 16);
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000a';
select 'twenty proposals today', public.my_trip_proposals_today() = 20;
do $$ begin insert into public.trip_proposals (trip_id, ops) values ('30000000-0000-0000-0000-00000000000d', '[]'); raise exception 'over the limit'; exception when check_violation then raise notice 'ok: at most twenty proposals a day'; end $$;
reset role;
set role anon;
do $$ begin perform 1 from public.trip_proposals; raise exception 'anon read proposals'; exception when insufficient_privilege then raise notice 'ok: anon cannot read proposals'; end $$;
reset role;
