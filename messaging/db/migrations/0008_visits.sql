-- Appointments, second version (docs/appointments-architecture-plan.md, sections 4 to 6). No screen uses
-- it yet: the released appointments (0002 to 0006) work as before, on their own tables, until the switch.
--
-- What a clinic sets up
--   schedules          one row per clinic: its clock, whether patients can ask online, how soon and how far ahead
--   calendars          whose time it is: a doctor, by their listing's id (the same at every clinic they
--                      work at), or a room with a name
--   services           what it offers
--   service_calendars  who does what
--   calendar_hours     when someone does one service: every week, or on one date. Different services may share hours
--   days_off           of one person or the whole clinic, for some services or all
--
-- What happens
--   patients           someone who comes to one clinic, with or without an account. Two clinics have a
--                      row each, and neither learns of the other
--   visits             an appointment
--   visit_choices      the times a patient asked for: a first choice and up to two backups
--   held_time          the time a confirmed one takes. By person, across clinics: nobody is in two places.
--                      THE DATABASE REFUSES TWO THAT OVERLAP. No one can read it: a clinic finds a time
--                      taken, never where
--   openings           the free times, kept ready. A copy for looking: giving a time never trusts it
--   visit_steps        who did what to an appointment, and when. Ids only
--
-- Giving a time: lock (lock_time), check hours, days off and what is held (time_state), hold it, work
-- that day's openings out again (give_time). Locks are always taken in this order, so nobody waits in a
-- circle: a clinic's row (lock_setup) or the patient's, then appointments (the older first), then calendars (by id).
--
-- jit = off on some: Postgres would compile these short queries for 100 ms or more each time, to run for 1.
--
-- Google Calendar is not looked at here: busy times are never stored (ADR 0026). The API asks Google before
-- it calls these.
--
-- Safe to run twice. Needs 0007_live_updates.sql.

create extension if not exists btree_gist;

-- ---------------------------------------------------------------- what a clinic sets up

create table if not exists messaging.schedules (
    provider_id   uuid primary key,
    time_zone     text not null check (time_zone in ('America/Denver', 'America/Tijuana')),
    -- Whether patients can ask for a time themselves. The clinic can always book for them.
    taking        boolean not null default false,
    -- The earliest day a patient can ask for: 0 today, 1 tomorrow, and so on.
    notice_days   integer not null default 1 check (notice_days between 0 and 60),
    months_ahead  integer not null default 12 check (months_ahead between 1 and 12),
    -- The last day whose openings are ready (extend_openings()).
    built_to      date,
    updated_at    timestamptz not null default now()
);

create table if not exists messaging.calendars (
    provider_id  uuid not null references messaging.schedules (provider_id) on delete cascade,
    -- A doctor: their listing's id (the clinic's own, when it is one doctor's practice). A room: an id of its own.
    calendar_id  uuid not null,
    kind         text not null check (kind in ('doctor', 'room')),
    -- A room's. A doctor's is their listing's.
    name         text check (char_length(name) between 1 and 80),
    -- Taken out of use. Kept: appointments still name it.
    archived_at  timestamptz,
    primary key (provider_id, calendar_id),
    constraint calendars_name check ((kind = 'room') = (name is not null))
);
-- The same doctor at every clinic.
create index if not exists calendars_whose_idx on messaging.calendars (calendar_id);

create table if not exists messaging.services (
    id                 uuid primary key default gen_random_uuid(),
    provider_id        uuid not null references messaging.schedules (provider_id) on delete cascade,
    -- What kind it is, in words both languages have; `name` when the clinic uses its own.
    kind               text not null check (kind in ('consultation', 'checkup', 'followup', 'xray', 'ultrasound', 'lab', 'cleaning', 'vaccine', 'procedure', 'surgery', 'other')),
    name               text check (char_length(name) between 1 and 80),
    minutes            integer not null check (minutes between 5 and 600),
    -- Left free after each one before the next can start.
    gap_minutes        integer not null default 0 check (gap_minutes between 0 and 120),
    -- false: patients walk in while it is offered.
    needs_appointment  boolean not null default true,
    -- What the patient should know before coming ("Don't eat for 8 hours").
    note               text check (char_length(note) between 1 and 300),
    position           integer not null default 0,
    archived_at        timestamptz,
    constraint services_other_named check (kind <> 'other' or name is not null),
    constraint services_of_clinic unique (provider_id, id)
);

create table if not exists messaging.service_calendars (
    provider_id  uuid not null,
    service_id   uuid not null,
    calendar_id  uuid not null,
    primary key (provider_id, service_id, calendar_id),
    foreign key (provider_id, service_id) references messaging.services (provider_id, id) on delete cascade,
    foreign key (provider_id, calendar_id) references messaging.calendars (provider_id, calendar_id) on delete cascade
);
create index if not exists service_calendars_calendar_idx on messaging.service_calendars (provider_id, calendar_id);

-- One stretch of hours; a lunch break is the gap between two. Minutes of the day on the clinic's clock.
create table if not exists messaging.calendar_hours (
    id           bigint generated always as identity primary key,
    provider_id  uuid not null,
    service_id   uuid not null,
    calendar_id  uuid not null,
    -- Every week on that day (1 Monday to 7 Sunday), or on one date: a date with hours of its own for a
    -- service has only those, for that service.
    weekday      smallint check (weekday between 1 and 7),
    day          date,
    from_minute  smallint not null check (from_minute between 0 and 1435),
    to_minute    smallint not null check (to_minute between 5 and 1440),
    foreign key (provider_id, service_id, calendar_id) references messaging.service_calendars (provider_id, service_id, calendar_id) on delete cascade,
    constraint calendar_hours_when check (num_nonnulls(weekday, day) = 1),
    constraint calendar_hours_order check (from_minute < to_minute),
    -- Two stretches of the same service can't overlap: its times would be offered twice.
    constraint calendar_hours_week_once exclude using gist (
        provider_id with =, service_id with =, calendar_id with =, weekday with =, int4range(from_minute, to_minute) with &&) where (weekday is not null),
    constraint calendar_hours_day_once exclude using gist (
        provider_id with =, service_id with =, calendar_id with =, day with =, int4range(from_minute, to_minute) with &&) where (day is not null)
);
create index if not exists calendar_hours_whose_idx on messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, day);

create table if not exists messaging.days_off (
    id           bigint generated always as identity primary key,
    provider_id  uuid not null references messaging.schedules (provider_id) on delete cascade,
    -- null: the whole clinic.
    calendar_id  uuid,
    -- null: every service.
    service_ids  uuid[] check (cardinality(service_ids) between 1 and 100),
    from_day     date not null,
    to_day       date not null,
    foreign key (provider_id, calendar_id) references messaging.calendars (provider_id, calendar_id) on delete cascade,
    constraint days_off_order check (to_day >= from_day)
);
create index if not exists days_off_whose_idx on messaging.days_off (provider_id, calendar_id, to_day);

-- ---------------------------------------------------------------- what happens

create table if not exists messaging.patients (
    id           uuid primary key default gen_random_uuid(),
    provider_id  uuid not null references messaging.schedules (provider_id) on delete cascade,
    -- Their account, once they have one here. What the API says of it to a clinic: nothing but that they are connected.
    user_id      uuid,
    name         text not null check (char_length(name) between 1 and 120),
    phone        text check (char_length(phone) between 3 and 40),
    email        text check (char_length(email) between 3 and 254),
    -- Tells apart two people with one name.
    born         date check (born > '1900-01-01' and born < '2100-01-01'),
    created_by   uuid not null,
    -- As in visits, for one the clinic wrote down.
    client_id    uuid,
    created_at   timestamptz not null default now(),
    constraint patients_client unique (created_by, client_id),
    constraint patients_of_clinic unique (provider_id, id)
);
create unique index if not exists patients_account_idx on messaging.patients (provider_id, user_id) where user_id is not null;
create index if not exists patients_user_idx on messaging.patients (user_id) where user_id is not null;
create index if not exists patients_email_idx on messaging.patients (provider_id, lower(email)) where email is not null;

create table if not exists messaging.visits (
    id            uuid primary key default gen_random_uuid(),
    provider_id   uuid not null,
    patient_id    uuid not null,
    service_id    uuid not null,
    -- With whom. null: any of those who do it; settled when it is confirmed.
    calendar_id   uuid,
    -- The service as it was then: later changes to it don't rewrite this.
    kind          text not null,
    service_name  text,
    minutes       integer not null,
    gap_minutes   integer not null,
    note          text,
    -- Of a request: the patient's first choice, and with whom. All of them are in visit_choices.
    starts_at     timestamptz not null,
    time_zone     text not null,
    -- requested: the patient asked and the clinic hasn't answered. It holds no time
    -- confirmed: it is booked. Once its time has passed it is done, unless marked otherwise
    -- declined:  the clinic said no
    -- cancelled: either side called it off (cancelled_by)
    -- no_show:   it was confirmed and the patient didn't come
    -- replaced:  another took its place: a newer request, or the one it was moved to
    status        text not null check (status in ('requested', 'confirmed', 'declined', 'cancelled', 'no_show', 'replaced')),
    cancelled_by  text check (cancelled_by in ('patient', 'clinic')),
    -- The patient asks to move this confirmed one, which stands until the clinic confirms the new time.
    moves_id      uuid references messaging.visits (id) on delete cascade,
    -- Given when it is confirmed (visit_number()).
    number        text check (number ~ '^[2-9B-DF-HJKMNP-TV-Z]{4}-[2-9B-DF-HJKMNP-TV-Z]{4}$'),
    created_by    uuid not null,
    -- Made by the screen each time, so one sent twice is stored once.
    client_id     uuid not null,
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now(),
    updated_by    uuid not null,
    foreign key (provider_id, patient_id) references messaging.patients (provider_id, id) on delete cascade,
    -- Checked at the end: a clinic that is removed takes its appointments along in any order. What it has ahead is
    -- called off first (cancel_visit), which gives its doctors their time back at other clinics.
    foreign key (provider_id, service_id) references messaging.services (provider_id, id) deferrable initially deferred,
    foreign key (provider_id, calendar_id) references messaging.calendars (provider_id, calendar_id) deferrable initially deferred,
    constraint visits_client unique (created_by, client_id),
    constraint visits_settled check (status not in ('confirmed', 'no_show') or (calendar_id is not null and number is not null)),
    constraint visits_cancelled_by check ((status = 'cancelled') = (cancelled_by is not null))
);
create index if not exists visits_calendar_idx on messaging.visits (provider_id, calendar_id, starts_at);
create index if not exists visits_status_idx on messaging.visits (provider_id, status, starts_at);
create index if not exists visits_patient_idx on messaging.visits (patient_id, starts_at desc);
create index if not exists visits_service_idx on messaging.visits (provider_id, service_id);
create index if not exists visits_moves_idx on messaging.visits (moves_id) where moves_id is not null;
create unique index if not exists visits_number_idx on messaging.visits (number) where moves_id is null;
-- To find one by its number, and for visit_number() with each booking: the one above leaves some out.
create index if not exists visits_find_number_idx on messaging.visits (number) where number is not null;

create table if not exists messaging.visit_choices (
    provider_id  uuid not null,
    visit_id     uuid not null references messaging.visits (id) on delete cascade,
    position     smallint not null check (position between 1 and 3),
    -- null: any of those who do it.
    calendar_id  uuid,
    starts_at    timestamptz not null,
    primary key (visit_id, position),
    constraint visit_choices_once unique (visit_id, starts_at),
    foreign key (provider_id, calendar_id) references messaging.calendars (provider_id, calendar_id) deferrable initially deferred
);
create index if not exists visit_choices_calendar_idx on messaging.visit_choices (provider_id, calendar_id);

create table if not exists messaging.held_time (
    -- Checked at the end: a time is held first, and its appointment stored after.
    visit_id     uuid primary key references messaging.visits (id) on delete cascade deferrable initially deferred,
    calendar_id  uuid not null,
    -- Its length and the time left free after it.
    during       tstzrange not null check (not isempty(during) and lower_inc(during) and not upper_inc(during)),
    constraint held_time_once exclude using gist (calendar_id with =, during with &&)
);

create table if not exists messaging.openings (
    provider_id  uuid not null,
    service_id   uuid not null,
    calendar_id  uuid not null,
    day          date not null,
    -- When one can start, in minutes of that day on the clinic's clock. A day with none has no row.
    minutes      smallint[] not null check (cardinality(minutes) > 0),
    primary key (provider_id, service_id, calendar_id, day),
    foreign key (provider_id, service_id, calendar_id) references messaging.service_calendars (provider_id, service_id, calendar_id) on delete cascade
);
-- "Any doctor", and the first day with something free.
create index if not exists openings_day_idx on messaging.openings (provider_id, service_id, day);
create index if not exists openings_calendar_idx on messaging.openings (provider_id, calendar_id, day);

-- Not in audit_log: 0002 and 0003 put back its list of actions each time the migrations run, and would
-- refuse to once there was one of these. No words, no times, no names.
create table if not exists messaging.visit_steps (
    id           bigint generated always as identity primary key,
    visit_id     uuid not null,
    provider_id  uuid not null,
    patient_id   uuid not null,
    -- The status it got, or 'moved': another time or person, still confirmed.
    step         text not null check (step in ('requested', 'confirmed', 'declined', 'cancelled', 'no_show', 'replaced', 'moved')),
    by_user      uuid not null,
    at           timestamptz not null default clock_timestamp()
);
create index if not exists visit_steps_visit_idx on messaging.visit_steps (visit_id, id);

-- ---------------------------------------------------------------- who may do what

-- This person's own rows, at every clinic they go to.
create or replace function messaging.my_patient_ids()
returns uuid[] language sql stable security definer set search_path = messaging, pg_temp
as $$ select coalesce(array_agg(id), '{}') from messaging.patients where user_id = messaging.app_user() $$;

-- Books, moves and answers on that calendar: the clinic's team on anyone's, a doctor on their own.
create or replace function messaging.keeps_calendar(p_provider uuid, p_calendar uuid)
returns boolean language sql stable
as $$ select messaging.app_user() is not null and (messaging.is_team(p_provider) or messaging.is_linked_doctor(p_provider, p_calendar)) $$;

-- This person is a doctor it is with, or who could be the one: a request names up to three, or leaves it open.
create or replace function messaging.is_my_visit(v messaging.visits)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select messaging.is_linked_doctor(v.provider_id, v.calendar_id)
        or (v.status = 'requested' and exists (
            select 1 from messaging.visit_choices c
             where c.visit_id = v.id and (messaging.is_linked_doctor(v.provider_id, c.calendar_id)
                or (c.calendar_id is null and exists (select 1 from messaging.service_calendars d
                     where d.provider_id = v.provider_id and d.service_id = v.service_id and messaging.is_linked_doctor(d.provider_id, d.calendar_id))))));
$$;

-- Whose name, phone, e-mail and date of birth someone at the clinic sees: the team, everyone's; a doctor who isn't
-- on it, those who come to them or are waiting to (not one whose request came to nothing, answered or not), who write to the clinic (every doctor there reads that, ADR 0022) or whom they wrote down.
create or replace function messaging.knows_patient(p_provider uuid, p_patient uuid, p_user uuid, p_created_by uuid)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select messaging.app_user() is not null and (messaging.is_team(p_provider) or (messaging.is_clinic_doctor(p_provider) and (
        p_created_by = messaging.app_user()
        or exists (select 1 from messaging.visits v where v.provider_id = p_provider and v.patient_id = p_patient
                     and (v.number is not null or (v.status = 'requested' and exists (select 1 from messaging.visit_choices h where h.visit_id = v.id and h.starts_at > now())))
                     and messaging.is_my_visit(v))
        or exists (select 1 from messaging.conversations c where c.provider_id = p_provider and c.patient_user_id = p_user))));
$$;

-- ---------------------------------------------------------------- what is free

-- One after the other, whoever gives or frees a time of these. By id, and all at once.
create or replace function messaging.lock_time(p_calendars uuid[])
returns void language plpgsql set search_path = messaging, pg_temp
as $$
declare
    c uuid;
begin
    for c in select distinct x from unnest(p_calendars) x where x is not null order by x loop
        perform pg_advisory_xact_lock(hashtextextended('messaging.time:' || c::text, 0));
    end loop;
end $$;

-- What someone keeps for a service on a day: that date's own hours or else the week's, and nothing on a day off.
create or replace function messaging.hours_on(p_provider uuid, p_service uuid, p_calendar uuid, p_day date)
returns table (from_minute smallint, to_minute smallint) language sql stable rows 3 security definer set search_path = messaging, pg_temp
as $$
    select h.from_minute, h.to_minute from messaging.calendar_hours h
     where h.provider_id = p_provider and h.service_id = p_service and h.calendar_id = p_calendar
       and (h.day = p_day
            or (h.weekday = extract(isodow from p_day)
                and not exists (select 1 from messaging.calendar_hours o
                                 where o.provider_id = p_provider and o.service_id = p_service and o.calendar_id = p_calendar and o.day = p_day)))
       and not exists (select 1 from messaging.days_off f
                        where f.provider_id = p_provider and (f.calendar_id is null or f.calendar_id = p_calendar)
                          and (f.service_ids is null or p_service = any (f.service_ids)) and p_day between f.from_day and f.to_day);
$$;

-- Whether that time can be given: 'free', 'closed' (not in their hours, or they don't do it) or 'taken'. From the
-- hours and what is held, never from `openings`. p_except: the one being moved, whose time doesn't count.
create or replace function messaging.time_state(p_provider uuid, p_service uuid, p_calendar uuid, p_start timestamptz, p_minutes integer, p_gap integer, p_except uuid default null)
returns text language sql stable security definer set search_path = messaging, pg_temp
as $$
    select case
        when not exists (
            select 1 from messaging.schedules s
              join messaging.service_calendars d on d.provider_id = s.provider_id and d.service_id = p_service and d.calendar_id = p_calendar
              join messaging.calendars c on c.provider_id = s.provider_id and c.calendar_id = p_calendar and c.archived_at is null
              cross join lateral (select p_start at time zone s.time_zone as wall) w
              cross join lateral messaging.hours_on(s.provider_id, p_service, p_calendar, w.wall::date) h
             where s.provider_id = p_provider
               and h.from_minute <= extract(hour from w.wall) * 60 + extract(minute from w.wall)
               and extract(hour from w.wall) * 60 + extract(minute from w.wall) + p_minutes <= h.to_minute) then 'closed'
        when exists (
            select 1 from messaging.held_time t
             where t.calendar_id = p_calendar and t.visit_id is distinct from p_except
               and t.during && tstzrange(p_start, p_start + make_interval(mins => p_minutes + p_gap))) then 'taken'
        else 'free' end;
$$;

-- The times someone can be booked at, worked out from the start. They are as far apart as one takes, between
-- a quarter of an hour and an hour, as stepOf() in the API's slots.ts.
create or replace function messaging.free_starts(p_provider uuid, p_calendar uuid, p_from date, p_to date, p_service uuid default null)
returns table (service_id uuid, day date, minutes smallint[]) language sql stable rows 30 security definer set search_path = messaging, pg_temp
as $$
    with does as (
        select v.id, v.minutes, v.minutes + v.gap_minutes as busy, s.time_zone
          from messaging.schedules s
          join messaging.calendars c on c.provider_id = s.provider_id and c.calendar_id = p_calendar and c.archived_at is null
          join messaging.service_calendars d on d.provider_id = s.provider_id and d.calendar_id = p_calendar
          join messaging.services v on v.id = d.service_id and v.archived_at is null and v.needs_appointment and (p_service is null or v.id = p_service)
         where s.provider_id = p_provider),
    starts as (
        select v.id, x.day, m.m, v.busy, v.time_zone, (x.day + make_interval(mins => m.m)) at time zone v.time_zone as at
          from does v
          cross join lateral (select p_from + i as day from generate_series(0, p_to - p_from) i) x
          cross join lateral messaging.hours_on(p_provider, v.id, p_calendar, x.day) h
          cross join lateral generate_series(h.from_minute, h.to_minute - v.minutes, least(60, greatest(15, v.busy))) m (m))
    select s.id, s.day, array_agg(s.m::smallint order by s.m) from starts s
     -- The hour the clock skips in spring is nobody's.
     where s.at at time zone s.time_zone = s.day + make_interval(mins => s.m)
       and not exists (select 1 from messaging.held_time t
                        where t.calendar_id = p_calendar and t.during && tstzrange(s.at, s.at + make_interval(mins => s.busy)))
     group by s.id, s.day;
$$;

-- First thing in any transaction that changes a clinic's hours, services, days off or people: then the changes,
-- then build_openings() for each of them. p_calendars: everyone it touches. Changing first and waiting for the
-- calendars after could wait in a circle with a booking; and without the clinic's row, extend_openings()
-- could pass over somebody being added.
create or replace function messaging.lock_setup(p_provider uuid, p_calendars uuid[])
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    perform 1 from messaging.schedules where provider_id = p_provider for no key update;
    perform messaging.lock_time(p_calendars);
end $$;

-- Openings again, for those days of one person at one clinic: for everything they do, or one service when only that
-- changed. After a change to what is set up: lock_setup().
create or replace function messaging.build_openings(p_provider uuid, p_calendar uuid, p_from date, p_to date, p_service uuid default null)
returns void language plpgsql security definer set search_path = messaging, pg_temp set jit = off
as $$
declare
    a date;
    b date;
begin
    perform messaging.lock_time(array[p_calendar]);
    select greatest(p_from, (now() at time zone s.time_zone)::date), least(p_to, s.built_to) into a, b from messaging.schedules s where s.provider_id = p_provider;
    if a is null or b is null or a > b then
        return;
    end if;
    delete from messaging.openings where provider_id = p_provider and calendar_id = p_calendar and day between a and b and (p_service is null or service_id = p_service);
    insert into messaging.openings (provider_id, service_id, calendar_id, day, minutes)
    select p_provider, f.service_id, p_calendar, f.day, f.minutes from messaging.free_starts(p_provider, p_calendar, a, b, p_service) f;
end $$;

-- A time of theirs was taken or freed: the days it touches, at every clinic they work at. One that
-- starts late the day before can run into it by the time left free after it, 2 hours at most.
create or replace function messaging.time_changed(p_calendar uuid, p_during tstzrange)
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    select messaging.build_openings(c.provider_id, p_calendar, ((lower(p_during) - interval '2 hours') at time zone s.time_zone)::date, (upper(p_during) at time zone s.time_zone)::date)
      from messaging.calendars c join messaging.schedules s on s.provider_id = c.provider_id
     where c.calendar_id = p_calendar and c.archived_at is null;
$$;

-- Each day a new day comes into range, a year ahead; those that have passed go. One clinic and at most a month
-- in each transaction: taking several clinics' calendars together could wait in a circle with a booking, and a
-- large clinic's first year would hold up its bookings for seconds. The API calls it every hour until it returns false. A clinic another server is on is left to it.
create or replace function messaging.extend_openings()
returns boolean language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    s     record;
    cals  uuid[];
    since date;
    until date;
begin
    -- "no key": someone being booked there at the same moment doesn't wait for this.
    select x.provider_id, x.built_to, t.today, (t.today + interval '12 months')::date as wanted into s
      from messaging.schedules x cross join lateral (select (now() at time zone x.time_zone)::date as today) t
     where x.built_to is null or x.built_to < (t.today + interval '12 months')::date
     order by x.provider_id limit 1 for no key update of x skip locked;
    if not found then
        return false;
    end if;
    select array_agg(calendar_id) into cals from messaging.calendars where provider_id = s.provider_id and archived_at is null;
    perform messaging.lock_time(cals);
    since := greatest(s.built_to + 1, s.today);
    until := least(since + 30, s.wanted);
    update messaging.schedules set built_to = until where provider_id = s.provider_id;
    perform messaging.build_openings(s.provider_id, c, since, until) from unnest(cals) c;
    delete from messaging.openings where provider_id = s.provider_id and day < s.today;
    return true;
end $$;

-- ---------------------------------------------------------------- giving and freeing a time

-- Of those who can, the one with the most room that day (any of them: only the time mattered to the patient).
create or replace function messaging.who_is_free(p_provider uuid, p_service uuid, p_calendars uuid[], p_start timestamptz, p_minutes integer, p_gap integer, p_except uuid default null)
returns uuid language sql stable security definer set search_path = messaging, pg_temp set jit = off
as $$
    select c from unnest(p_calendars) c
     where messaging.time_state(p_provider, p_service, c, p_start, p_minutes, p_gap, p_except) = 'free'
     order by (select cardinality(o.minutes) from messaging.openings o join messaging.schedules s on s.provider_id = o.provider_id
                where o.provider_id = p_provider and o.service_id = p_service and o.calendar_id = c
                  and o.day = (p_start at time zone s.time_zone)::date) desc nulls last, c
     limit 1;
$$;

-- Holds the time of an appointment for one of p_calendars, and says for whom. lock_time() comes first, for
-- all of them. Refused: 'taken' (23P01), or 'closed' (22023) when none of them is in then.
create or replace function messaging.give_time(p_visit uuid, p_provider uuid, p_service uuid, p_calendars uuid[], p_start timestamptz, p_minutes integer, p_gap integer)
returns uuid language plpgsql security definer set search_path = messaging, pg_temp set jit = off
as $$
declare
    who  uuid := messaging.who_is_free(p_provider, p_service, p_calendars, p_start, p_minutes, p_gap, p_visit);
    span tstzrange := tstzrange(p_start, p_start + make_interval(mins => p_minutes + p_gap));
    old  messaging.held_time%rowtype;
begin
    if who is null then
        if exists (select 1 from unnest(p_calendars) c where messaging.time_state(p_provider, p_service, c, p_start, p_minutes, p_gap, p_visit) = 'taken') then
            raise exception 'taken' using errcode = '23P01';
        end if;
        raise exception 'closed' using errcode = '22023';
    end if;
    select * into old from messaging.held_time where visit_id = p_visit;
    begin
        insert into messaging.held_time (visit_id, calendar_id, during) values (p_visit, who, span)
        on conflict (visit_id) do update set calendar_id = excluded.calendar_id, during = excluded.during;
    exception when exclusion_violation then
        -- Never seen past the lock. Said again without the other one's time, which the database's own words name.
        raise exception 'taken' using errcode = '23P01';
    end;
    if old.visit_id is not null then
        perform messaging.time_changed(old.calendar_id, old.during);
    end if;
    perform messaging.time_changed(who, span);
    return who;
end $$;

create or replace function messaging.free_time(p_visit uuid)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    old messaging.held_time%rowtype;
begin
    delete from messaging.held_time where visit_id = p_visit returning * into old;
    if old.visit_id is not null then
        perform messaging.time_changed(old.calendar_id, old.during);
    end if;
end $$;

-- ---------------------------------------------------------------- appointments

-- As confirmation_number() in 0006, for these: one number is one appointment, among the released ones too.
create or replace function messaging.visit_number()
returns text language plpgsql volatile security definer set search_path = messaging, pg_temp
as $$
declare
    letters constant text := '23456789BCDFGHJKMNPQRSTVWXYZ';
    drawn   text;
begin
    loop
        select string_agg(substr(letters, 1 + floor(random() * length(letters))::int, 1), '') into drawn from generate_series(1, 8);
        drawn := left(drawn, 4) || '-' || right(drawn, 4);
        exit when not exists (select 1 from messaging.visits where number = drawn) and not exists (select 1 from messaging.appointments where number = drawn);
    end loop;
    return drawn;
end $$;

-- This person's steps one after the other (a double tap, two tabs), and none while their information is being
-- deleted. The locks are those of ask_appointment() and erase_one().
create or replace function messaging.lock_patient(p_user uuid)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    if p_user is null then
        return;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('messaging.appointments:' || p_user::text, 0));
    perform pg_advisory_xact_lock_shared(messaging.erasure_lock(p_user));
    if exists (select 1 from messaging.erasure_requests r where r.user_id = p_user and r.cancelled_at is null and r.completed_at is null) then
        raise exception 'deleting' using errcode = '55006';
    end if;
end $$;

-- The service as patients and the clinic can book it now, and who of p_calendar (null: anyone) does it.
create or replace function messaging.bookable(p_provider uuid, p_service uuid, p_calendar uuid, out service messaging.services, out who uuid[])
language plpgsql stable security definer set search_path = messaging, pg_temp
as $$
begin
    select * into service from messaging.services where provider_id = p_provider and id = p_service and archived_at is null and needs_appointment;
    select array_agg(d.calendar_id order by d.calendar_id) into who
      from messaging.service_calendars d join messaging.calendars c on c.provider_id = d.provider_id and c.calendar_id = d.calendar_id and c.archived_at is null
     where d.provider_id = p_provider and d.service_id = p_service and (p_calendar is null or d.calendar_id = p_calendar);
    if service.id is null or who is null then
        raise exception 'changed' using errcode = '55000';
    end if;
end $$;

-- Any whole minute: a 17-minute service is offered at 9:17.
create or replace function messaging.check_start(p_start timestamptz)
returns void language plpgsql stable set search_path = messaging, pg_temp
as $$
begin
    if p_start <= now() then
        raise exception 'passed' using errcode = '22008';
    end if;
    if p_start is null or p_start > now() + interval '13 months' or extract(epoch from p_start)::numeric % 60 <> 0 then
        raise exception 'time' using errcode = '22023';
    end if;
end $$;

-- Who somebody says they are, before it is stored: refused by the table itself, the whole row would be in the
-- database's log.
create or replace function messaging.check_person(p_name text, p_phone text, p_email text, p_born date, p_client uuid)
returns void language plpgsql stable set search_path = messaging, pg_temp
as $$
begin
    if coalesce(char_length(p_name), 0) not between 1 and 120 or char_length(p_phone) not between 3 and 40 or char_length(p_email) not between 3 and 254
       or p_born <= '1900-01-01' or p_born > current_date or p_client is null then
        raise exception 'person' using errcode = '22023';
    end if;
end $$;

-- The patient asks for a time, with up to two backups, in the order they prefer them: [{"at", "calendar"}], the
-- calendar being with whom, or null for any. p_moves: their confirmed one it is to take the place of. It holds
-- nothing: the clinic's answer settles it.
create or replace function messaging.ask_visit(p_provider uuid, p_service uuid, p_choices jsonb, p_moves uuid, p_name text, p_client uuid)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me    uuid := messaging.app_user();
    s     messaging.schedules%rowtype;
    b     record;
    c     record;
    prior uuid;
    pid   uuid;
    vid   uuid := gen_random_uuid();
    today date;
begin
    if me is null or not messaging.has_booking_consent() or messaging.runs_appointments(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    perform messaging.lock_patient(me);
    -- Again after waiting: a deletion that has just finished took their agreement with it.
    if not messaging.has_booking_consent() then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    select id into prior from messaging.visits where created_by = me and client_id = p_client;
    if prior is not null then
        return jsonb_build_object('id', prior, 'changed', false);
    end if;
    select * into s from messaging.schedules where provider_id = p_provider;
    if not coalesce(s.taking, false) then
        raise exception 'changed' using errcode = '55000';
    end if;
    perform messaging.check_person(p_name, null, null, null, p_client);
    today := (now() at time zone s.time_zone)::date;
    if coalesce(jsonb_typeof(p_choices), '') <> 'array' or jsonb_array_length(p_choices) not between 1 and 3
       or (select count(distinct x."at") from jsonb_to_recordset(p_choices) x ("at" timestamptz)) <> jsonb_array_length(p_choices) then
        raise exception 'time' using errcode = '22023';
    end if;
    if p_moves is not null then
        perform 1 from messaging.visits v
          where v.id = p_moves and v.provider_id = p_provider and v.patient_id = any (messaging.my_patient_ids()) and v.status = 'confirmed' and v.starts_at > now() for update;
        if not found then
            raise exception 'changed' using errcode = '55000';
        end if;
    end if;
    for c in select x."at", x.calendar from jsonb_to_recordset(p_choices) x ("at" timestamptz, calendar uuid) loop
        b := messaging.bookable(p_provider, p_service, c.calendar);
        perform messaging.check_start(c."at");
        if (c."at" at time zone s.time_zone)::date not between today + s.notice_days and (today + make_interval(months => s.months_ahead))::date then
            raise exception 'time' using errcode = '22023';
        end if;
        if messaging.who_is_free(p_provider, p_service, b.who, c."at", (b.service).minutes, (b.service).gap_minutes, p_moves) is null then
            raise exception 'taken' using errcode = '23P01';
        end if;
    end loop;
    insert into messaging.patients (provider_id, user_id, name, created_by) values (p_provider, me, p_name, me)
    on conflict (provider_id, user_id) where user_id is not null do nothing;
    select id into pid from messaging.patients where provider_id = p_provider and user_id = me;
    -- Asking again about the same one: the newer request counts.
    update messaging.visits set status = 'replaced', updated_at = now(), updated_by = me where moves_id = p_moves and status = 'requested';
    -- Five waiting at one clinic is enough for anyone; it can't be flooded from one account.
    if (select count(*) from messaging.visits v where v.provider_id = p_provider and v.patient_id = pid and v.status = 'requested'
           and exists (select 1 from messaging.visit_choices x where x.visit_id = v.id and x.starts_at > now())) >= 5 then
        raise exception 'too many' using errcode = '54000';
    end if;
    -- Any of them, where only one does it, is that one.
    select array_agg(d.calendar_id) into b.who from messaging.service_calendars d join messaging.calendars k using (provider_id, calendar_id)
     where d.provider_id = p_provider and d.service_id = p_service and k.archived_at is null;
    insert into messaging.visits (id, provider_id, patient_id, service_id, calendar_id, kind, service_name, minutes, gap_minutes, note, starts_at, time_zone,
                                  status, moves_id, created_by, client_id, updated_by)
    select vid, p_provider, pid, p_service, coalesce((p_choices->0->>'calendar')::uuid, case when cardinality(b.who) = 1 then b.who[1] end), (b.service).kind, (b.service).name,
           (b.service).minutes, (b.service).gap_minutes, (b.service).note, (p_choices->0->>'at')::timestamptz, s.time_zone, 'requested', p_moves, me, p_client, me;
    insert into messaging.visit_choices (provider_id, visit_id, position, calendar_id, starts_at)
    select p_provider, vid, x.n, coalesce((x.v->>'calendar')::uuid, case when cardinality(b.who) = 1 then b.who[1] end), (x.v->>'at')::timestamptz
      from jsonb_array_elements(p_choices) with ordinality x (v, n);
    return jsonb_build_object('id', vid, 'changed', true);
end $$;

-- The clinic writes down somebody who has no account, or none it knows of.
create or replace function messaging.add_patient(p_provider uuid, p_name text, p_phone text, p_email text, p_born date, p_client uuid)
returns uuid language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    pid uuid;
begin
    if messaging.app_user() is null or not messaging.runs_appointments(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    perform messaging.check_person(p_name, p_phone, p_email, p_born, p_client);
    insert into messaging.patients (provider_id, name, phone, email, born, created_by, client_id)
    values (p_provider, p_name, p_phone, p_email, p_born, messaging.app_user(), p_client)
    on conflict (created_by, client_id) do nothing returning id into pid;
    -- Sent twice: the one already there.
    return coalesce(pid, (select id from messaging.patients where created_by = messaging.app_user() and client_id = p_client and provider_id = p_provider));
end $$;

-- The account (or null) of a patient this person may book for; refused for any other, before anything else is said of them.
create or replace function messaging.account_to_book(p_provider uuid, p_patient uuid)
returns uuid language plpgsql stable security definer set search_path = messaging, pg_temp
as $$
declare
    p messaging.patients%rowtype;
begin
    select * into p from messaging.patients where provider_id = p_provider and id = p_patient;
    if not found or p.user_id = messaging.app_user() or not messaging.knows_patient(p.provider_id, p.id, p.user_id, p.created_by) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    return p.user_id;
end $$;

-- The clinic books for a patient of its own: confirmed there and then. p_calendar null: any of those who do it
-- (for a doctor who isn't on the team, themself).
create or replace function messaging.book_visit(p_provider uuid, p_patient uuid, p_service uuid, p_calendar uuid, p_start timestamptz, p_client uuid)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me    uuid := messaging.app_user();
    b     record;
    prior messaging.visits%rowtype;
    cals  uuid[];
    vid   uuid := gen_random_uuid();
    who   uuid;
begin
    if me is null or not messaging.runs_appointments(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    if p_client is null then
        raise exception 'client' using errcode = '22023';
    end if;
    -- Sent twice: the second waits here for the first, and is told the same, whatever has changed since.
    perform pg_advisory_xact_lock(hashtextextended('messaging.booking_sent:' || me::text || ':' || p_client::text, 0));
    select * into prior from messaging.visits where created_by = me and client_id = p_client and provider_id = p_provider;
    if prior.id is not null then
        return jsonb_build_object('id', prior.id, 'changed', false, 'calendar', prior.calendar_id, 'number', prior.number);
    end if;
    perform messaging.lock_patient(messaging.account_to_book(p_provider, p_patient));
    -- Again after waiting: a deletion may have finished meanwhile.
    perform messaging.account_to_book(p_provider, p_patient);
    b := messaging.bookable(p_provider, p_service, p_calendar);
    select array_agg(c) into cals from unnest(b.who) c where messaging.keeps_calendar(p_provider, c);
    if cals is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    perform messaging.check_start(p_start);
    perform messaging.lock_time(cals);
    -- The clinic may have changed the service while this waited.
    if messaging.bookable(p_provider, p_service, p_calendar) is distinct from b then
        raise exception 'changed' using errcode = '55000';
    end if;
    who := messaging.give_time(vid, p_provider, p_service, cals, p_start, (b.service).minutes, (b.service).gap_minutes);
    insert into messaging.visits (id, provider_id, patient_id, service_id, calendar_id, kind, service_name, minutes, gap_minutes, note, starts_at, time_zone,
                                  status, number, created_by, client_id, updated_by)
    select vid, p_provider, p_patient, p_service, who, (b.service).kind, (b.service).name, (b.service).minutes, (b.service).gap_minutes,
           (b.service).note, p_start, s.time_zone, 'confirmed', messaging.visit_number(), me, p_client, me
      from messaging.schedules s where s.provider_id = p_provider
    returning * into prior;
    return jsonb_build_object('id', vid, 'changed', true, 'calendar', prior.calendar_id, 'number', prior.number);
end $$;

-- An appointment, locked, for whoever answers it on the clinic's side: the team, or a doctor whose it is or could be.
-- Anyone else is refused, and so is its own patient.
create or replace function messaging.visit_of_clinic(p_id uuid)
returns messaging.visits language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v messaging.visits%rowtype;
begin
    select * into v from messaging.visits where id = p_id for update;
    if not found or messaging.app_user() is null or v.patient_id = any (messaging.my_patient_ids()) or not (messaging.is_team(v.provider_id) or messaging.is_my_visit(v)) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    return v;
end $$;

-- The clinic says yes to a request. p_choice: which of the patient's times. p_calendar: with whom, when they chose
-- nobody for it (null: whoever has the most room). One it moves ends now, not before, and passes on its number; one
-- that has started or was called off meanwhile keeps its own, and this is another appointment.
create or replace function messaging.confirm_visit(p_id uuid, p_choice integer default 1, p_calendar uuid default null)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me   uuid := messaging.app_user();
    v    messaging.visits%rowtype;
    old  messaging.visits%rowtype;
    c    messaging.visit_choices%rowtype;
    b    record;
    cals uuid[];
    who  uuid;
    num  text;
begin
    -- The older first: a patient cancelling that one at the same moment waits, or is waited for.
    select * into old from messaging.visits where id = (select r.moves_id from messaging.visits r where r.id = p_id) for update;
    v := messaging.visit_of_clinic(p_id);
    select * into c from messaging.visit_choices where visit_id = v.id and position = p_choice;
    if v.status = 'confirmed' and c.starts_at = v.starts_at and (p_calendar is null or p_calendar = v.calendar_id) then
        return jsonb_build_object('id', v.id, 'changed', false, 'calendar', v.calendar_id, 'number', v.number);
    end if;
    if v.status <> 'requested' then
        raise exception 'changed' using errcode = '55000';
    end if;
    if c.visit_id is null or (p_calendar is not null and p_calendar <> c.calendar_id) then
        raise exception 'choice' using errcode = '22023';
    end if;
    if c.starts_at <= now() then
        raise exception 'passed' using errcode = '22008';
    end if;
    b := messaging.bookable(v.provider_id, v.service_id, coalesce(p_calendar, c.calendar_id));
    select array_agg(w) into cals from unnest(b.who) w where messaging.keeps_calendar(v.provider_id, w);
    if cals is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    perform messaging.lock_time(cals || old.calendar_id);
    -- The clinic may have changed the service while this waited.
    if messaging.bookable(v.provider_id, v.service_id, coalesce(p_calendar, c.calendar_id)) is distinct from b then
        raise exception 'changed' using errcode = '55000';
    end if;
    num := messaging.visit_number();
    if old.status = 'confirmed' and old.starts_at > now() then
        num := old.number;
        update messaging.visits set status = 'replaced', updated_at = now(), updated_by = me where id = old.id;
        perform messaging.free_time(old.id);
    end if;
    who := messaging.give_time(v.id, v.provider_id, v.service_id, cals, c.starts_at, v.minutes, v.gap_minutes);
    update messaging.visits set status = 'confirmed', calendar_id = who, starts_at = c.starts_at, number = num, updated_at = now(), updated_by = me
     where id = v.id returning * into v;
    return jsonb_build_object('id', v.id, 'changed', true, 'calendar', who, 'number', v.number);
end $$;

-- None of those times. A doctor only for a request that is theirs alone: a colleague may still take the others.
create or replace function messaging.decline_visit(p_id uuid)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v messaging.visits%rowtype := messaging.visit_of_clinic(p_id);
begin
    if exists (select 1 from messaging.visit_choices c where c.visit_id = v.id and not messaging.keeps_calendar(v.provider_id, c.calendar_id)) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    if v.status = 'declined' then
        return jsonb_build_object('id', v.id, 'changed', false);
    end if;
    if v.status <> 'requested' then
        raise exception 'changed' using errcode = '55000';
    end if;
    update messaging.visits set status = 'declined', updated_at = now(), updated_by = messaging.app_user() where id = v.id;
    return jsonb_build_object('id', v.id, 'changed', true);
end $$;

-- The clinic gives a confirmed one another time, or somebody else. It keeps its number. Both its times are
-- settled in one go: refused, it stays where it was. A request of the patient's to move it is answered by this.
create or replace function messaging.move_visit(p_id uuid, p_calendar uuid, p_start timestamptz)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v messaging.visits%rowtype := messaging.visit_of_clinic(p_id);
    b record;
begin
    if v.status <> 'confirmed' then
        raise exception 'changed' using errcode = '55000';
    end if;
    if v.starts_at <= now() then
        raise exception 'passed' using errcode = '22008';
    end if;
    if v.calendar_id = p_calendar and v.starts_at = p_start then
        return jsonb_build_object('id', v.id, 'changed', false);
    end if;
    b := messaging.bookable(v.provider_id, v.service_id, p_calendar);
    if p_calendar is null or not messaging.keeps_calendar(v.provider_id, p_calendar) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    perform messaging.check_start(p_start);
    update messaging.visits set status = 'replaced', updated_at = now(), updated_by = messaging.app_user() where moves_id = v.id and status = 'requested';
    perform messaging.lock_time(array[v.calendar_id, p_calendar]);
    -- The clinic may have changed the service while this waited.
    if messaging.bookable(v.provider_id, v.service_id, p_calendar) is distinct from b then
        raise exception 'changed' using errcode = '55000';
    end if;
    perform messaging.give_time(v.id, v.provider_id, v.service_id, array[p_calendar], p_start, v.minutes, v.gap_minutes);
    update messaging.visits set calendar_id = p_calendar, starts_at = p_start, updated_at = now(), updated_by = messaging.app_user() where id = v.id;
    return jsonb_build_object('id', v.id, 'changed', true);
end $$;

-- Calls it off. The patient: a request not answered yet, or a confirmed one still ahead, and with it any request to
-- move it; also after taking back their agreement to the notice. The clinic: a confirmed one still ahead.
create or replace function messaging.cancel_visit(p_id uuid)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me   uuid := messaging.app_user();
    v    messaging.visits%rowtype;
    mine boolean;
begin
    select patient_id = any (messaging.my_patient_ids()) into mine from messaging.visits where id = p_id;
    if coalesce(mine, false) then
        select * into v from messaging.visits where id = p_id for update;
    else
        v := messaging.visit_of_clinic(p_id);
    end if;
    if v.status = 'cancelled' then
        return jsonb_build_object('id', v.id, 'changed', false);
    end if;
    if v.status <> 'confirmed' and not (mine and v.status = 'requested') then
        raise exception 'changed' using errcode = '55000';
    end if;
    if v.status = 'confirmed' and v.starts_at <= now() then
        raise exception 'passed' using errcode = '22008';
    end if;
    update messaging.visits set status = 'cancelled', cancelled_by = case when mine then 'patient' else 'clinic' end, updated_at = now(), updated_by = me where id = v.id;
    if mine then
        update messaging.visits set status = 'replaced', updated_at = now(), updated_by = me where moves_id = v.id and status = 'requested';
    end if;
    if v.status = 'confirmed' then
        perform messaging.lock_time(array[v.calendar_id]);
        perform messaging.free_time(v.id);
    end if;
    return jsonb_build_object('id', v.id, 'changed', true);
end $$;

-- They didn't come, or (p_came) they did after all. Nobody says so: they came. From the moment it starts.
create or replace function messaging.mark_no_show(p_id uuid, p_came boolean default false)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v    messaging.visits%rowtype := messaging.visit_of_clinic(p_id);
    want text := case when p_came then 'confirmed' else 'no_show' end;
    span tstzrange := tstzrange(v.starts_at, v.starts_at + make_interval(mins => v.minutes + v.gap_minutes));
begin
    if v.status not in ('confirmed', 'no_show') then
        raise exception 'changed' using errcode = '55000';
    end if;
    if v.starts_at > now() then
        raise exception 'not yet' using errcode = '22008';
    end if;
    if v.status = want then
        return jsonb_build_object('id', v.id, 'changed', false);
    end if;
    update messaging.visits set status = want, updated_at = now(), updated_by = messaging.app_user() where id = v.id;
    -- What is left of their time is free for somebody else; undone, it is theirs again, unless somebody has it by then.
    perform messaging.lock_time(array[v.calendar_id]);
    if p_came then
        insert into messaging.held_time (visit_id, calendar_id, during) values (v.id, v.calendar_id, span) on conflict do nothing;
        perform messaging.time_changed(v.calendar_id, span);
    else
        perform messaging.free_time(v.id);
    end if;
    return jsonb_build_object('id', v.id, 'changed', true);
end $$;

-- ---------------------------------------------------------------- when a patient asks for deletion

-- As for appointments in 0002: what is ahead is called off at once, and everything goes when the deletion
-- runs. lock_patient() lets nothing new in meanwhile.
create or replace function messaging.cancel_visits_for_erasure()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    mine uuid[];
    ids  uuid[];
    cals uuid[];
begin
    perform pg_advisory_xact_lock(hashtextextended('messaging.appointments:' || new.user_id::text, 0));
    select array_agg(id) into mine from messaging.patients where user_id = new.user_id;
    perform 1 from messaging.visits where patient_id = any (mine) and status in ('requested', 'confirmed') order by created_at, id for update;
    select array_agg(id), array_agg(calendar_id) into ids, cals from messaging.visits
     where patient_id = any (mine) and (status = 'requested' or (status = 'confirmed' and starts_at > now()));
    update messaging.visits set status = 'cancelled', cancelled_by = 'patient', updated_at = now(), updated_by = new.user_id where id = any (ids);
    perform messaging.lock_time(cals);
    perform messaging.free_time(x) from unnest(ids) x;
    return null;
end $$;
drop trigger if exists erasure_requests_cancel_visits on messaging.erasure_requests;
create trigger erasure_requests_cancel_visits
    after insert on messaging.erasure_requests
    for each row execute function messaging.cancel_visits_for_erasure();

create or replace function messaging.erase_visits()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    delete from messaging.patients where user_id = new.user_id;
    return null;
end $$;
drop trigger if exists erasure_requests_visits on messaging.erasure_requests;
create trigger erasure_requests_visits
    after update of completed_at on messaging.erasure_requests
    for each row when (old.completed_at is null and new.completed_at is not null)
    execute function messaging.erase_visits();

-- ---------------------------------------------------------------- telling open screens, and the record of steps

alter table messaging.changes alter column patient_user_id drop not null;
alter table messaging.changes add column if not exists visit_id uuid;
alter table messaging.changes drop constraint if exists changes_kind_check;
alter table messaging.changes add constraint changes_kind_check check (kind in ('thread', 'appointment', 'read', 'typing', 'visit'));
alter table messaging.changes drop constraint if exists changes_conversation;
alter table messaging.changes add constraint changes_conversation check ((conversation_id is null) = (kind in ('appointment', 'visit')));
alter table messaging.changes drop constraint if exists changes_visit;
-- Only a visit's patient may have no account.
alter table messaging.changes add constraint changes_visit check ((visit_id is not null) = (kind = 'visit') and (patient_user_id is not null or kind = 'visit'));

-- As in 0007, with the visit.
create or replace function messaging.changes_since(p_seen pg_snapshot default null)
returns table (seen text, changes jsonb)
language sql stable security definer set search_path = messaging, pg_temp
as $$
    select pg_current_snapshot()::text,
           coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'clinic', c.provider_id, 'patient', c.patient_user_id,
                                                         'thread', c.conversation_id, 'visit', c.visit_id, 'clinicOnly', c.clinic_only, 'user', c.user_id) order by c.id)
                       from messaging.changes c
                      where case when p_seen is null then c.at > clock_timestamp() - interval '10 seconds'
                                 else c.xid >= pg_snapshot_xmin(p_seen) and not pg_visible_in_snapshot(c.xid, p_seen) end), '[]'::jsonb);
$$;

-- Every step, whatever made it. A no-show is the clinic's own note: the patient isn't told.
create or replace function messaging.visit_changed()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    step text := case when tg_op = 'DELETE' then null when tg_op = 'INSERT' or new.status <> old.status then new.status
                      when new.status = 'confirmed' and (new.starts_at, new.calendar_id) is distinct from (old.starts_at, old.calendar_id) then 'moved' end;
begin
    if tg_op = 'DELETE' then
        -- Its patient's row went first: only the clinic is left to tell.
        insert into messaging.changes (provider_id, kind, visit_id, clinic_only) values (old.provider_id, 'visit', old.id, true);
        return null;
    end if;
    if step is null then
        return null;
    end if;
    insert into messaging.visit_steps (visit_id, provider_id, patient_id, step, by_user) values (new.id, new.provider_id, new.patient_id, step, new.updated_by);
    insert into messaging.changes (provider_id, patient_user_id, kind, visit_id, clinic_only)
    select new.provider_id, p.user_id, 'visit', new.id, step = 'no_show' or (tg_op = 'UPDATE' and old.status = 'no_show') from messaging.patients p where p.id = new.patient_id;
    return null;
end $$;
drop trigger if exists visits_changed on messaging.visits;
create trigger visits_changed after insert or update or delete on messaging.visits for each row execute function messaging.visit_changed();

-- ---------------------------------------------------------------- who sees what

alter table messaging.schedules         enable row level security;
alter table messaging.calendars         enable row level security;
alter table messaging.services          enable row level security;
alter table messaging.service_calendars enable row level security;
alter table messaging.calendar_hours    enable row level security;
alter table messaging.days_off          enable row level security;
alter table messaging.patients          enable row level security;
alter table messaging.visits            enable row level security;
alter table messaging.visit_choices     enable row level security;
alter table messaging.held_time         enable row level security;
alter table messaging.openings          enable row level security;
alter table messaging.visit_steps       enable row level security;

-- What a clinic offers, and when, is for anyone signed in, as in 0002.
do $$
declare
    t text;
begin
    foreach t in array array['schedules', 'calendars', 'services', 'service_calendars', 'calendar_hours', 'days_off', 'openings'] loop
        execute format('drop policy if exists %I on messaging.%I', t || '_select', t);
        execute format('create policy %I on messaging.%I for select to messaging_app using ((select messaging.app_user()) is not null)', t || '_select', t);
    end loop;
end $$;

-- One's own; who someone is, for whoever knows them there; and what is booked, for the whole clinic (ADR 0022).
drop policy if exists patients_select on messaging.patients;
create policy patients_select on messaging.patients
    for select to messaging_app
    using (user_id = (select messaging.app_user()) or messaging.knows_patient(provider_id, id, user_id, created_by));
drop policy if exists visits_select on messaging.visits;
create policy visits_select on messaging.visits
    for select to messaging_app
    using (patient_id = any ((select messaging.my_patient_ids())::uuid[]) or messaging.runs_appointments(provider_id));

-- With its appointment.
drop policy if exists visit_choices_select on messaging.visit_choices;
create policy visit_choices_select on messaging.visit_choices
    for select to messaging_app using (exists (select 1 from messaging.visits v where v.id = visit_id));

revoke all on messaging.schedules, messaging.calendars, messaging.services, messaging.service_calendars, messaging.calendar_hours, messaging.days_off,
    messaging.patients, messaging.visits, messaging.visit_choices, messaging.held_time, messaging.openings, messaging.visit_steps
    from public, messaging_app;
-- Not held_time nor visit_steps, and nothing is written but through the functions.
grant select on messaging.schedules, messaging.calendars, messaging.services, messaging.service_calendars, messaging.calendar_hours, messaging.days_off,
    messaging.patients, messaging.visits, messaging.visit_choices, messaging.openings
    to messaging_app;

revoke all on function
    messaging.my_patient_ids(), messaging.keeps_calendar(uuid, uuid), messaging.knows_patient(uuid, uuid, uuid, uuid), messaging.lock_time(uuid[]), messaging.lock_setup(uuid, uuid[]), messaging.account_to_book(uuid, uuid), messaging.check_person(text, text, text, date, uuid), messaging.hours_on(uuid, uuid, uuid, date),
    messaging.time_state(uuid, uuid, uuid, timestamptz, integer, integer, uuid), messaging.free_starts(uuid, uuid, date, date, uuid),
    messaging.build_openings(uuid, uuid, date, date, uuid), messaging.time_changed(uuid, tstzrange), messaging.extend_openings(),
    messaging.who_is_free(uuid, uuid, uuid[], timestamptz, integer, integer, uuid),
    messaging.is_my_visit(messaging.visits), messaging.give_time(uuid, uuid, uuid, uuid[], timestamptz, integer, integer), messaging.free_time(uuid), messaging.visit_number(),
    messaging.lock_patient(uuid), messaging.bookable(uuid, uuid, uuid), messaging.check_start(timestamptz), messaging.visit_of_clinic(uuid),
    messaging.ask_visit(uuid, uuid, jsonb, uuid, text, uuid), messaging.add_patient(uuid, text, text, text, date, uuid),
    messaging.book_visit(uuid, uuid, uuid, uuid, timestamptz, uuid), messaging.confirm_visit(uuid, integer, uuid), messaging.decline_visit(uuid),
    messaging.move_visit(uuid, uuid, timestamptz), messaging.cancel_visit(uuid), messaging.mark_no_show(uuid, boolean),
    messaging.cancel_visits_for_erasure(), messaging.erase_visits(), messaging.visit_changed()
    from public;
-- The rest are for these only: what they answer could say where else a doctor is.
grant execute on function
    messaging.my_patient_ids(), messaging.keeps_calendar(uuid, uuid), messaging.knows_patient(uuid, uuid, uuid, uuid), messaging.extend_openings(),
    messaging.ask_visit(uuid, uuid, jsonb, uuid, text, uuid), messaging.add_patient(uuid, text, text, text, date, uuid),
    messaging.book_visit(uuid, uuid, uuid, uuid, timestamptz, uuid), messaging.confirm_visit(uuid, integer, uuid), messaging.decline_visit(uuid),
    messaging.move_visit(uuid, uuid, timestamptz), messaging.cancel_visit(uuid), messaging.mark_no_show(uuid, boolean)
    to messaging_app;
