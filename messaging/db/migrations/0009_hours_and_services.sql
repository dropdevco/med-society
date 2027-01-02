-- Setting up appointments, second version (docs/appointments-architecture-plan.md, step 3): the only way the
-- tables of 0008 that say what a clinic offers, with whom and when are changed.
--
--   the team, or the doctor whose own listing it is   everything
--   a doctor at the clinic                            their own hours and days off, what they do, and a new service
--                                                     for the clinic, which starts with them alone
--
-- Every change starts with lock_setup() and ends with the free times made again, in the same step, so patients never
-- see a time that isn't there. Only what changed is made again: a year of one service takes a doctor milliseconds.
--
-- Two people with the same thing open: what is read carries a stamp, and a save with an older one is refused (55000).
--
-- What is booked stands, whatever changes. Whoever saves is told how many are outside the new hours.
--
-- Who works at a clinic is Supabase's to say, and the API asks it: setup_ready() is told, and only people it put here
-- can be given hours. A doctor's time is theirs at every clinic, so one must not be able to fill a stranger's.
--
-- Safe to run twice. Needs 0008_visits.sql.

-- ---------------------------------------------------------------- what is there

-- A clinic's row, and its people as they are now: p_people is every doctor there. One who left is taken out of use,
-- with their hours kept in case they return. A clinic without doctors yet is booked as itself, and stays so beside
-- the first ones it adds until nothing is done in its own name. p_zone: null when the listing's place is only a guess.
-- Called before the setup is read or changed; nearly always there is nothing to do, and nothing is locked.
create or replace function messaging.setup_ready(p_provider uuid, p_zone text, p_people uuid[])
returns void language plpgsql security definer set search_path = messaging, pg_temp set jit = off
as $$
declare
    people uuid[] := coalesce((select array_agg(distinct x) from unnest(p_people) x where x is not null), '{}');
    zone   text;
    came   uuid[];
    gone   uuid[];
    moved  boolean;
begin
    if not messaging.runs_appointments(p_provider) then
        raise exception 'not yours' using errcode = '42501';
    end if;
    if exists (select 1 from messaging.service_calendars where provider_id = p_provider and calendar_id = p_provider) then
        people := (select array_agg(distinct x) from unnest(people || p_provider) x);
    end if;
    select s.time_zone into zone from messaging.schedules s where s.provider_id = p_provider;
    if zone is not null and zone = coalesce(p_zone, zone)
       and people = coalesce((select array_agg(c.calendar_id order by c.calendar_id) from messaging.calendars c
                               where c.provider_id = p_provider and c.kind = 'doctor' and c.archived_at is null), '{}') then
        return;
    end if;
    -- Its year is ready from the start: there is nothing in it yet.
    insert into messaging.schedules (provider_id, time_zone, built_to)
    values (p_provider, coalesce(p_zone, 'America/Denver'), ((now() at time zone coalesce(p_zone, 'America/Denver'))::date + interval '12 months')::date)
    on conflict do nothing;
    perform messaging.lock_setup(p_provider, people || coalesce((select array_agg(calendar_id) from messaging.calendars where provider_id = p_provider), '{}'));
    with z as (update messaging.schedules set time_zone = p_zone, updated_at = now() where provider_id = p_provider and time_zone <> p_zone returning 1)
    select exists (select 1 from z) into moved;
    with g as (update messaging.calendars set archived_at = now()
                where provider_id = p_provider and kind = 'doctor' and archived_at is null and calendar_id <> all (people) returning calendar_id)
    select array_agg(calendar_id) into gone from g;
    delete from messaging.openings where provider_id = p_provider and calendar_id = any (gone);
    with c as (insert into messaging.calendars (provider_id, calendar_id, kind) select p_provider, x, 'doctor' from unnest(people) x
               on conflict (provider_id, calendar_id) do update set archived_at = null where calendars.archived_at is not null and calendars.kind = 'doctor'
               returning calendar_id)
    select array_agg(calendar_id) into came from c;
    perform messaging.build_openings(p_provider, c.calendar_id, current_date - 1, s.built_to)
       from messaging.calendars c join messaging.schedules s using (provider_id)
      where c.provider_id = p_provider and c.archived_at is null and (moved or c.calendar_id = any (came));
end $$;

-- Whether anything someone is about to change was changed since they read it. Of one service: itself and who does it.
create or replace function messaging.service_stamp(p_provider uuid, p_service uuid)
returns text language sql stable security definer set search_path = messaging, pg_temp
as $$
    select md5(concat_ws('|', v.kind, coalesce(v.name, '-'), v.minutes, v.gap_minutes, v.needs_appointment, coalesce(v.note, '-'), v.archived_at,
               (select string_agg(d.calendar_id::text, ',' order by d.calendar_id) from messaging.service_calendars d where d.provider_id = v.provider_id and d.service_id = v.id)))
      from messaging.services v where v.provider_id = p_provider and v.id = p_service;
$$;

-- Of someone's hours for one service: whether they do it, every week, on dates of their own, and the single days it is closed.
create or replace function messaging.hours_stamp(p_provider uuid, p_service uuid, p_calendar uuid)
returns text language sql stable security definer set search_path = messaging, pg_temp
as $$
    select md5(concat_ws('|',
        exists (select 1 from messaging.service_calendars d where d.provider_id = p_provider and d.service_id = p_service and d.calendar_id = p_calendar),
        (select string_agg(concat_ws(' ', coalesce(h.day::text, h.weekday::text), h.from_minute, h.to_minute), ',' order by h.weekday, h.day, h.from_minute)
           from messaging.calendar_hours h where h.provider_id = p_provider and h.service_id = p_service and h.calendar_id = p_calendar),
        '-',
        (select string_agg(f.from_day::text, ',' order by f.from_day)
           from messaging.days_off f where f.provider_id = p_provider and f.calendar_id = p_calendar and f.service_ids = array[p_service] and f.from_day = f.to_day)));
$$;

-- Booked with them for it, still ahead, at a time that isn't in their hours.
create or replace function messaging.booked_outside(p_provider uuid, p_service uuid, p_calendar uuid)
returns uuid[] language sql stable security definer set search_path = messaging, pg_temp
as $$
    select coalesce(array_agg(v.id), '{}') from messaging.visits v
      join messaging.schedules s on s.provider_id = v.provider_id
      cross join lateral (select v.starts_at at time zone s.time_zone as wall) w
     where v.provider_id = p_provider and v.service_id = p_service and v.calendar_id = p_calendar and v.status = 'confirmed' and v.starts_at > now()
       and not exists (select 1 from messaging.hours_on(p_provider, p_service, p_calendar, w.wall::date) h
                        where h.from_minute <= extract(hour from w.wall) * 60 + extract(minute from w.wall)
                          and extract(hour from w.wall) * 60 + extract(minute from w.wall) + v.minutes <= h.to_minute);
$$;

-- ---------------------------------------------------------------- what the clinic offers

-- A service, new or changed, and who does it. p_stamp: null for a new one, whose id the screen makes, so one sent twice is
-- made once. Somebody taken off it loses the hours they had for it. A doctor can only add one, done by them alone.
create or replace function messaging.save_service(p_provider uuid, p_id uuid, p_stamp text, p_kind text, p_name text, p_minutes integer, p_gap integer,
                                                  p_needs boolean, p_note text, p_people uuid[])
returns void language plpgsql security definer set search_path = messaging, pg_temp set jit = off
as $$
declare
    whole  boolean := messaging.sets_booking(p_provider);
    people uuid[] := coalesce((select array_agg(distinct x) from unnest(p_people) x), '{}');
    old    messaging.services%rowtype;
    before uuid[];
    again  uuid[];
begin
    if not coalesce(whole or (p_stamp is null and cardinality(people) = 1 and messaging.is_clinic_doctor(p_provider) and messaging.is_linked_doctor(p_provider, people[1])), false) then
        raise exception 'not yours' using errcode = '42501';
    end if;
    perform messaging.lock_setup(p_provider, null);
    select * into old from messaging.services where id = p_id;
    if found and old.provider_id <> p_provider then
        raise exception 'not yours' using errcode = '42501';
    elsif p_stamp is null and found then
        return;
    elsif not exists (select 1 from messaging.schedules where provider_id = p_provider) or (p_stamp is not null and (old.id is null or old.archived_at is not null or messaging.service_stamp(p_provider, p_id) <> p_stamp))
       or exists (select 1 from unnest(people) x where not exists (select 1 from messaging.calendars c where c.provider_id = p_provider and c.calendar_id = x and c.archived_at is null)) then
        raise exception 'changed' using errcode = '55000';
    end if;
    -- Two with one name couldn't be told apart.
    if exists (select 1 from messaging.services v where v.provider_id = p_provider and v.archived_at is null and v.id <> p_id
                  and case when p_name is null then v.name is null and v.kind = p_kind else lower(v.name) = lower(p_name) end) then
        raise exception 'same_name' using errcode = '22023';
    end if;
    if p_stamp is null and (select count(*) from messaging.services where provider_id = p_provider and archived_at is null) >= 100 then
        raise exception 'too many' using errcode = '54000';
    end if;
    -- Those who no longer work there keep theirs, as setup_ready() left it.
    select coalesce(array_agg(d.calendar_id), '{}') into before from messaging.service_calendars d join messaging.calendars c using (provider_id, calendar_id)
     where d.provider_id = p_provider and d.service_id = p_id and c.archived_at is null;
    perform messaging.lock_time(before || people);
    begin
        insert into messaging.services (id, provider_id, kind, name, minutes, gap_minutes, needs_appointment, note, position)
        values (p_id, p_provider, p_kind, p_name, p_minutes, p_gap, p_needs, p_note, (select coalesce(max(position) + 1, 0) from messaging.services where provider_id = p_provider))
        on conflict (id) do update set kind = excluded.kind, name = excluded.name, minutes = excluded.minutes, gap_minutes = excluded.gap_minutes,
            needs_appointment = excluded.needs_appointment, note = excluded.note;
    exception when check_violation or not_null_violation then
        raise exception 'service' using errcode = '22023';
    end;
    delete from messaging.service_calendars where provider_id = p_provider and service_id = p_id and calendar_id = any (before) and calendar_id <> all (people);
    insert into messaging.service_calendars (provider_id, service_id, calendar_id) select p_provider, p_id, x from unnest(people) x on conflict do nothing;
    -- Somebody new to it has no hours yet, so only a service that now takes another time, or none, changes what is free.
    if old.id is not null and (old.minutes, old.gap_minutes, old.needs_appointment) is distinct from (p_minutes, p_gap, p_needs) then
        select array_agg(x) into again from unnest(people) x where x = any (before);
        perform messaging.build_openings(p_provider, x, current_date - 1, s.built_to, p_id) from unnest(again) x cross join messaging.schedules s where s.provider_id = p_provider;
    end if;
end $$;

-- No longer offered. What is booked stands, and keeps its name.
create or replace function messaging.remove_service(p_provider uuid, p_id uuid, p_stamp text)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    if not messaging.sets_booking(p_provider) then
        raise exception 'not yours' using errcode = '42501';
    end if;
    perform messaging.lock_setup(p_provider, null);
    perform messaging.lock_time((select array_agg(calendar_id) from messaging.service_calendars where provider_id = p_provider and service_id = p_id));
    if messaging.service_stamp(p_provider, p_id) is distinct from p_stamp then
        raise exception 'changed' using errcode = '55000';
    end if;
    update messaging.services set archived_at = now() where provider_id = p_provider and id = p_id and archived_at is null;
    delete from messaging.openings where provider_id = p_provider and service_id = p_id;
end $$;

-- Whether patients can ask for a time themselves, how soon, and how far ahead.
create or replace function messaging.save_online(p_provider uuid, p_taking boolean, p_notice integer, p_months integer)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    if not messaging.sets_booking(p_provider) then
        raise exception 'not yours' using errcode = '42501';
    end if;
    update messaging.schedules set taking = p_taking, notice_days = p_notice, months_ahead = p_months, updated_at = now() where provider_id = p_provider;
exception when check_violation or not_null_violation then
    raise exception 'online' using errcode = '22023';
end $$;

-- ---------------------------------------------------------------- hours

-- All of somebody's hours for one service, in place of what was there, which makes them do it if they didn't.
--   week   [[1 to 7, from, to], ...]   every week, in minutes of the day
--   dates  [["2027-01-08", from, to], ...]   only on that date, instead of the week's
--   closed ["2027-01-09", ...]   not on that date, for this service
-- p_hours null: they no longer do it. Dates that have passed are left out.
-- Answers how many appointments were in their hours before and aren't now.
create or replace function messaging.save_hours(p_provider uuid, p_service uuid, p_calendar uuid, p_stamp text, p_hours jsonb)
returns integer language plpgsql security definer set search_path = messaging, pg_temp set jit = off
as $$
declare
    today   date;
    until   date;
    outside uuid[];
begin
    if not coalesce(messaging.keeps_calendar(p_provider, p_calendar), false) then
        raise exception 'not yours' using errcode = '42501';
    end if;
    perform messaging.lock_setup(p_provider, array[p_calendar]);
    select (now() at time zone s.time_zone)::date, s.built_to into today, until from messaging.schedules s where s.provider_id = p_provider;
    if messaging.hours_stamp(p_provider, p_service, p_calendar) is distinct from p_stamp
       or not exists (select 1 from messaging.services where provider_id = p_provider and id = p_service and archived_at is null)
       or not exists (select 1 from messaging.calendars where provider_id = p_provider and calendar_id = p_calendar and archived_at is null) then
        raise exception 'changed' using errcode = '55000';
    end if;
    outside := messaging.booked_outside(p_provider, p_service, p_calendar);
    delete from messaging.days_off where provider_id = p_provider and calendar_id = p_calendar and service_ids = array[p_service] and from_day = to_day;
    if p_hours is null then
        delete from messaging.service_calendars where provider_id = p_provider and service_id = p_service and calendar_id = p_calendar;
    else
        insert into messaging.service_calendars (provider_id, service_id, calendar_id) values (p_provider, p_service, p_calendar) on conflict do nothing;
        delete from messaging.calendar_hours where provider_id = p_provider and service_id = p_service and calendar_id = p_calendar;
        begin
            insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute)
            select p_provider, p_service, p_calendar, (x->>0)::smallint, (x->>1)::smallint, (x->>2)::smallint from jsonb_array_elements(p_hours->'week') x;
            insert into messaging.calendar_hours (provider_id, service_id, calendar_id, day, from_minute, to_minute)
            select p_provider, p_service, p_calendar, (x->>0)::date, (x->>1)::smallint, (x->>2)::smallint from jsonb_array_elements(p_hours->'dates') x where (x->>0)::date >= today;
            insert into messaging.days_off (provider_id, calendar_id, service_ids, from_day, to_day)
            select distinct p_provider, p_calendar, array[p_service], x::date, x::date from jsonb_array_elements_text(p_hours->'closed') x where x::date >= today;
        exception when integrity_constraint_violation or data_exception then
            -- Two stretches that overlap, or an end before its start.
            raise exception 'hours' using errcode = '22023';
        end;
    end if;
    perform messaging.build_openings(p_provider, p_calendar, today, until, p_service);
    return (select count(*) from unnest(messaging.booked_outside(p_provider, p_service, p_calendar)) x where x <> all (outside));
end $$;

-- ---------------------------------------------------------------- days off

-- p_calendar null: the whole clinic. p_services null: all of them. The same one sent twice is one.
create or replace function messaging.add_day_off(p_provider uuid, p_calendar uuid, p_services uuid[], p_from date, p_to date)
returns bigint language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    which uuid[] := (select array_agg(distinct x order by x) from unnest(p_services) x);
    today date;
    made  bigint;
begin
    if not coalesce(case when p_calendar is null then messaging.sets_booking(p_provider) else messaging.keeps_calendar(p_provider, p_calendar) end, false) then
        raise exception 'not yours' using errcode = '42501';
    end if;
    perform messaging.lock_setup(p_provider, case when p_calendar is null
        then (select array_agg(calendar_id) from messaging.calendars where provider_id = p_provider and archived_at is null) else array[p_calendar] end);
    select (now() at time zone time_zone)::date into today from messaging.schedules where provider_id = p_provider;
    if today is null
       or (p_calendar is not null and not exists (select 1 from messaging.calendars where provider_id = p_provider and calendar_id = p_calendar and archived_at is null))
       or exists (select 1 from unnest(which) x where not exists (select 1 from messaging.services where provider_id = p_provider and id = x and archived_at is null)) then
        raise exception 'changed' using errcode = '55000';
    end if;
    if p_from is null or p_to is null or p_to < p_from or p_to < today or p_from > today + 400 or p_to > p_from + 366 or p_services = '{}' then
        raise exception 'days' using errcode = '22023';
    end if;
    select id into made from messaging.days_off
     where provider_id = p_provider and calendar_id is not distinct from p_calendar and service_ids is not distinct from which and from_day = p_from and to_day = p_to;
    if found then
        return made;
    end if;
    if (select count(*) from messaging.days_off where provider_id = p_provider and calendar_id is not distinct from p_calendar and to_day >= today) >= 400 then
        raise exception 'too many' using errcode = '54000';
    end if;
    insert into messaging.days_off (provider_id, calendar_id, service_ids, from_day, to_day) values (p_provider, p_calendar, which, p_from, p_to) returning id into made;
    -- A day off only takes times away, so there is nothing to work out.
    delete from messaging.openings
     where provider_id = p_provider and day between p_from and p_to and (p_calendar is null or calendar_id = p_calendar) and (which is null or service_id = any (which));
    return made;
end $$;

create or replace function messaging.remove_day_off(p_provider uuid, p_id bigint)
returns void language plpgsql security definer set search_path = messaging, pg_temp set jit = off
as $$
declare
    f    messaging.days_off%rowtype;
    cals uuid[];
begin
    -- Whoever may not change it learns nothing of it, and one already removed needs nothing.
    select * into f from messaging.days_off where provider_id = p_provider and id = p_id;
    if not messaging.runs_appointments(p_provider)
       or (found and not coalesce(case when f.calendar_id is null then messaging.sets_booking(p_provider) else messaging.keeps_calendar(p_provider, f.calendar_id) end, false)) then
        raise exception 'not yours' using errcode = '42501';
    end if;
    perform messaging.lock_setup(p_provider, null);
    select array_agg(c.calendar_id) into cals from messaging.calendars c where c.provider_id = p_provider and c.archived_at is null and (f.calendar_id is null or c.calendar_id = f.calendar_id);
    perform messaging.lock_time(cals);
    delete from messaging.days_off where provider_id = p_provider and id = p_id returning * into f;
    if found then
        perform messaging.build_openings(p_provider, c, f.from_day, f.to_day) from unnest(cals) c;
    end if;
end $$;

-- ---------------------------------------------------------------- rights

revoke all on function
    messaging.setup_ready(uuid, text, uuid[]), messaging.service_stamp(uuid, uuid), messaging.hours_stamp(uuid, uuid, uuid), messaging.booked_outside(uuid, uuid, uuid),
    messaging.save_service(uuid, uuid, text, text, text, integer, integer, boolean, text, uuid[]), messaging.remove_service(uuid, uuid, text),
    messaging.save_online(uuid, boolean, integer, integer), messaging.save_hours(uuid, uuid, uuid, text, jsonb),
    messaging.add_day_off(uuid, uuid, uuid[], date, date), messaging.remove_day_off(uuid, bigint)
    from public;
grant execute on function
    messaging.setup_ready(uuid, text, uuid[]), messaging.service_stamp(uuid, uuid), messaging.hours_stamp(uuid, uuid, uuid),
    messaging.save_service(uuid, uuid, text, text, text, integer, integer, boolean, text, uuid[]), messaging.remove_service(uuid, uuid, text),
    messaging.save_online(uuid, boolean, integer, integer), messaging.save_hours(uuid, uuid, uuid, text, jsonb),
    messaging.add_day_off(uuid, uuid, uuid[], date, date), messaging.remove_day_off(uuid, bigint)
    to messaging_app;
