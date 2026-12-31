-- Appointments (ADR 0025): a patient asks a clinic for a time it has open, the clinic confirms
-- it. They stand on their own: no conversation is needed for one, and none is made. They are
-- kept in this database, not in Supabase, because an appointment says something about a
-- person's health; the privacy notice, alerts, audit log and deletion rules of 0001 hold here too.
--
-- What each clinic sets up (booking_*, save_booking()):
--   booking_types      what it takes appointments for (a check-up, an X-ray), how long each
--                      takes, the time left free after it, and whether one is needed at all
--                      or patients just walk in;
--   booking_calendars  who or what has the time: the clinic as a whole, a doctor, a department.
--                      Each may have its own weekly hours and how many patients at once;
--   booking_closures   days off, of one calendar or of everyone;
--   booking_openings   single days with hours of their own: a specialist who comes one
--                      Saturday a month. A day off still wins over one.
-- A clinic that has set nothing up has one type, a consultation, with the clinic as a whole or
-- one of its doctors.
--
-- A calendar is named by its `ref`: the listing's own id for the clinic, the doctor's listing
-- id for a doctor, and an id of its own for a department.
--
-- Safe to run twice. Needs 0001_messaging.sql.

-- ---------------------------------------------------------------- the privacy notice

-- The notice of 30 Dec covers appointments as well as messages. Messaging is on for the public
-- while this is released, and the site that shows the new words comes a little after this
-- database. So an earlier wording still counts for messages until the newer one's `only_from`:
-- a week after this file is first applied, so a release that is put off or undone stops nobody
-- from writing. Appointments need the new one from the start.
alter table messaging.privacy_notices add column if not exists only_from timestamptz not null default '-infinity';
insert into messaging.privacy_notices (version, only_from) values ('2026-12-30', now() + interval '7 days') on conflict do nothing;

-- The notice in force: the oldest wording that still counts.
create or replace function messaging.current_notice()
returns text language sql stable security definer set search_path = messaging, pg_temp
as $$
    select version from messaging.privacy_notices where only_from <= now() order by version desc limit 1;
$$;

-- This person agreed to that wording or a newer one, which still counts, and has not withdrawn since.
create or replace function messaging.agreed_to(p_version text)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select coalesce((select c.kind = 'given' and c.notice_version >= greatest(p_version, messaging.current_notice())
                       from messaging.consents c
                      where c.user_id = messaging.app_user()
                      order by c.id desc limit 1), false);
$$;
create or replace function messaging.has_consent()
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$ select messaging.agreed_to(messaging.current_notice()) $$;
-- The first notice that speaks of appointments, or a newer one.
create or replace function messaging.has_booking_consent()
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$ select messaging.agreed_to('2026-12-30') $$;

-- As in 0001, for any wording that counts now. Someone who agreed to an earlier one agrees to the
-- newer one on top; agreeing to one they are already past keeps what is there.
create or replace function messaging.give_consent(p_version text, p_language text)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me uuid := messaging.app_user();
begin
    if me is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    if p_language is null or p_language not in ('en', 'es')
       or not exists (select 1 from messaging.privacy_notices where version = p_version and version >= messaging.current_notice()) then
        raise exception 'not the notice in force' using errcode = '22023';
    end if;
    if messaging.agreed_to(p_version) then
        return;
    end if;
    insert into messaging.consents (user_id, kind, notice_version, language) values (me, 'given', p_version, p_language);
end $$;

-- ---------------------------------------------------------------- who may do what

-- Sees and answers a clinic's appointments: its team and every doctor there (as ADR 0022).
create or replace function messaging.runs_appointments(clinic uuid)
returns boolean language sql stable
as $$ select messaging.is_team(clinic) or messaging.is_clinic_doctor(clinic) $$;

-- Changes a clinic's appointment settings: its team, or the doctor whose own listing it is.
create or replace function messaging.sets_booking(clinic uuid)
returns boolean language sql stable
as $$ select messaging.is_team(clinic) or messaging.is_linked_doctor(clinic, clinic) $$;

-- ---------------------------------------------------------------- settings

create table if not exists messaging.booking_settings (
    provider_id   uuid primary key,
    -- Goes up with every change, so a save from an out-of-date screen is refused. 0: never set up.
    version       integer not null default 0,
    -- Whether patients can ask for an appointment here. Off until the clinic sets its appointments up and saves them.
    accepting     boolean not null default false,
    -- The earliest day a patient can ask for: 0 today, 1 tomorrow, and so on.
    notice_days   integer not null default 1 check (notice_days between 0 and 60),
    months_ahead  integer not null default 12 check (months_ahead between 1 and 12),
    time_zone     text not null check (time_zone in ('America/Denver', 'America/Tijuana')),
    updated_at    timestamptz not null default now(),
    constraint booking_settings_set_up_first check (version > 0 or not accepting)
);

create table if not exists messaging.booking_calendars (
    provider_id  uuid not null references messaging.booking_settings (provider_id) on delete cascade,
    ref          uuid not null,
    kind         text not null check (kind in ('clinic', 'doctor', 'department')),
    -- A department's name. A doctor's and the clinic's are their listings' names.
    name         text check (char_length(name) between 1 and 80),
    -- {"mon": [["09:00","14:00"],["16:00","19:00"]], "sun": []}, as providers.hours in Supabase.
    -- null: the clinic's hours; for the clinic itself, the opening hours on its listing.
    -- {}: none in a usual week, only on the days in booking_openings.
    hours        jsonb check (hours is null or jsonb_typeof(hours) = 'object'),
    -- How many patients at the same time.
    capacity     integer not null default 1 check (capacity between 1 and 50),
    -- Taken out of use. Kept: appointments still name it.
    archived_at  timestamptz,
    primary key (provider_id, ref),
    constraint booking_calendars_clinic check ((kind = 'clinic') = (ref = provider_id)),
    constraint booking_calendars_name check ((kind = 'department') = (name is not null))
);

create table if not exists messaging.booking_types (
    id                 uuid primary key,
    provider_id        uuid not null references messaging.booking_settings (provider_id) on delete cascade,
    -- What kind it is, in words both languages have; `name` when the clinic uses its own.
    kind               text not null check (kind in ('consultation', 'checkup', 'followup', 'xray', 'ultrasound', 'lab', 'cleaning', 'vaccine', 'procedure', 'surgery', 'other')),
    name               text check (char_length(name) between 1 and 80),
    minutes            integer not null check (minutes between 5 and 600),
    -- Left free after each one (to clean the room, to write notes) before the next can start.
    gap_minutes        integer not null default 0 check (gap_minutes between 0 and 120),
    -- false: patients come without one, while its calendars are open.
    needs_appointment  boolean not null default true,
    -- What the patient should know before coming ("Don't eat for 8 hours").
    note               text check (char_length(note) between 1 and 300),
    -- The calendars it can be with, one or more (refs). The patient picks one, or any.
    calendars          uuid[] not null check (cardinality(calendars) between 1 and 200),
    position           integer not null default 0,
    archived_at        timestamptz,
    constraint booking_types_other_named check (kind <> 'other' or name is not null)
);
create index if not exists booking_types_provider_idx on messaging.booking_types (provider_id);

create table if not exists messaging.booking_closures (
    id           bigint generated always as identity primary key,
    provider_id  uuid not null references messaging.booking_settings (provider_id) on delete cascade,
    -- null: every calendar.
    ref          uuid,
    from_day     date not null,
    to_day       date not null,
    constraint booking_closures_order check (to_day >= from_day)
);
create index if not exists booking_closures_provider_idx on messaging.booking_closures (provider_id, to_day);

-- One day with its own hours, in place of the usual ones that day.
create table if not exists messaging.booking_openings (
    id           bigint generated always as identity primary key,
    provider_id  uuid not null references messaging.booking_settings (provider_id) on delete cascade,
    -- null: every calendar. One calendar's own day wins over it.
    ref          uuid,
    day          date not null,
    -- [["09:00","14:00"]], as one day of booking_calendars.hours.
    spans        jsonb not null check (jsonb_typeof(spans) = 'array' and jsonb_array_length(spans) between 1 and 2),
    constraint booking_openings_once unique nulls not distinct (provider_id, ref, day)
);

-- ---------------------------------------------------------------- appointments

create table if not exists messaging.appointments (
    id               uuid primary key default gen_random_uuid(),
    provider_id      uuid not null,
    patient_user_id  uuid not null,
    patient_name     text not null check (char_length(patient_name) between 1 and 120),
    type_id          uuid not null references messaging.booking_types (id),
    -- The type as it was when the patient asked: later changes to it don't rewrite this.
    kind             text not null,
    type_name        text,
    minutes          integer not null,
    gap_minutes      integer not null default 0,
    note             text,
    -- With whom. null: the patient has no preference; settled when the clinic confirms.
    calendar         uuid,
    -- What the patient asked for: their first choice, then up to two others.
    times            timestamptz[] not null check (cardinality(times) between 1 and 3),
    -- The one the clinic confirmed.
    starts_at        timestamptz,
    time_zone        text not null,
    -- requested: the clinic hasn't answered
    -- confirmed: it is booked
    -- declined:  the clinic has none of those times
    -- cancelled: either side called it off (cancelled_by)
    -- replaced:  a newer request, or the appointment it was moved to, took its place
    status           text not null default 'requested' check (status in ('requested', 'confirmed', 'declined', 'cancelled', 'replaced')),
    cancelled_by     text check (cancelled_by in ('patient', 'clinic')),
    -- The confirmed appointment this is to take the place of. That one stands until this is confirmed.
    moves_id         uuid references messaging.appointments (id) on delete cascade,
    -- Made by the screen for each request, so a retried one is stored once.
    client_id        uuid not null,
    created_at       timestamptz not null default now(),
    updated_at       timestamptz not null default now(),
    -- Who took the last step; only they record the alert about it.
    updated_by       uuid not null,
    constraint appointments_client unique (patient_user_id, client_id),
    constraint appointments_confirmed_time check (status <> 'confirmed' or (starts_at is not null and calendar is not null)),
    constraint appointments_cancelled_by check ((status = 'cancelled') = (cancelled_by is not null))
);
create index if not exists appointments_provider_idx on messaging.appointments (provider_id, status, starts_at);
-- What is over at a clinic, latest first: the last 50 without reading all the rest.
create index if not exists appointments_over_idx on messaging.appointments (provider_id, coalesce(starts_at, updated_at) desc) where status <> 'replaced';
-- One person's: their day, month and what is next, and whether there is still room.
create index if not exists appointments_calendar_idx on messaging.appointments (provider_id, calendar, starts_at) where status = 'confirmed';
create index if not exists appointments_patient_idx on messaging.appointments (patient_user_id, created_at desc);
create index if not exists appointments_moves_idx on messaging.appointments (moves_id) where moves_id is not null;
create index if not exists appointments_type_idx on messaging.appointments (type_id);

-- Asking for deletion calls off what is still ahead, there and then: the clinic has the days
-- until the deletion to see which appointment it was, instead of it vanishing from its list.
-- Taking the deletion back doesn't bring them back. ask_appointment() takes none meanwhile, so
-- nothing is ahead when the deletion runs. The lock is the one ask_appointment() holds.
create or replace function messaging.cancel_for_erasure()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    perform pg_advisory_xact_lock(hashtextextended('messaging.appointments:' || new.user_id::text, 0));
    -- One by one, the older first: see confirm_appointment().
    perform 1 from messaging.appointments where patient_user_id = new.user_id and status in ('requested', 'confirmed') order by created_at, id for update;
    update messaging.appointments set status = 'cancelled', cancelled_by = 'patient', updated_at = now(), updated_by = new.user_id
     where patient_user_id = new.user_id and (status = 'requested' or (status = 'confirmed' and starts_at > now()));
    return new;
end $$;
drop trigger if exists erasure_requests_cancel_appointments on messaging.erasure_requests;
create trigger erasure_requests_cancel_appointments
    after insert on messaging.erasure_requests
    for each row execute function messaging.cancel_for_erasure();

-- An appointment asked for while that patient's data is being deleted waits, and is deleted
-- with the rest or comes after; the deletion itself takes their appointments too, in the same
-- transaction as everything else (erase_one() in 0001 sets completed_at last).
drop trigger if exists appointments_wait_for_erasure on messaging.appointments;
create trigger appointments_wait_for_erasure
    before insert on messaging.appointments
    for each row execute function messaging.conversations_wait_for_erasure();

create or replace function messaging.erase_appointments()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    delete from messaging.appointments where patient_user_id = new.user_id;
    return new;
end $$;
drop trigger if exists erasure_requests_appointments on messaging.erasure_requests;
create trigger erasure_requests_appointments
    after update of completed_at on messaging.erasure_requests
    for each row when (old.completed_at is null and new.completed_at is not null)
    execute function messaging.erase_appointments();

-- ---------------------------------------------------------------- alerts and audit

-- An alert is about a conversation or about an appointment. An appointment's says no more
-- than any other: that something is waiting.
alter table messaging.alerts alter column conversation_id drop not null;
alter table messaging.alerts add column if not exists appointment_id uuid references messaging.appointments (id) on delete cascade;
alter table messaging.alerts drop constraint if exists alerts_about_one;
alter table messaging.alerts add constraint alerts_about_one check ((conversation_id is null) <> (appointment_id is null));
alter table messaging.alerts drop constraint if exists alerts_reason_check;
alter table messaging.alerts add constraint alerts_reason_check check (reason in (
    'patient_wrote', 'clinic_wrote', 'mentioned', 'connected', 'urgent', 'appointment_patient', 'appointment_clinic', 'appointment_doctor'));
create index if not exists alerts_appointment_idx on messaging.alerts (appointment_id) where appointment_id is not null;

alter table messaging.audit_log add column if not exists appointment_id uuid;
-- Every action the audit log holds, those of 0003 included. Each run applies every file again, so
-- a list here without them would be refused as soon as one had happened: an action a later
-- migration adds goes in this list as well as its own.
alter table messaging.audit_log drop constraint if exists audit_log_action_check;
alter table messaging.audit_log add constraint audit_log_action_check check (action in (
    'conversation.list', 'conversation.open', 'conversation.create',
    'conversation.overview', 'conversation.connect_doctor',
    'conversation.disconnect_doctor', 'conversation.set_status', 'message.flag', 'conversation.ask_done',
    'conversation.mark_read', 'message.create', 'message.take_back',
    'summary.open', 'summary.history', 'summary.add_entry', 'summary.check_entry',
    'alerts.open', 'alerts.contact_add', 'alerts.contact_remove', 'alerts.contact_urgent',
    'consent.give', 'consent.withdraw',
    'patient.export', 'patient.erasure_request', 'patient.erasure_cancel',
    'appointment.list', 'appointment.ask', 'appointment.confirm', 'appointment.decline', 'appointment.cancel',
    'booking.settings', 'booking.google_connect', 'booking.google_disconnect', 'booking.google_match',
    'doctor.google_connect', 'doctor.google_disconnect', 'doctor.google_choose',
    'access.refused'));
create index if not exists audit_log_appointment_idx on messaging.audit_log (actor_user_id, appointment_id, at desc)
    where action = 'appointment.list' and appointment_id is not null;

-- As in 0001, and whose appointment it was.
create or replace function messaging.audit_fill()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    new.at := now();
    new.patient_user_id := coalesce(messaging.audit_patient(new.conversation_id, new.summary_id),
        (select a.patient_user_id from messaging.appointments a where a.id = new.appointment_id), new.patient_user_id);
    return new;
end $$;

-- A list of appointments shows who is coming and what for: each one shown is recorded under
-- its patient, at most once an hour per person looking (as audit_list() does for conversations).
create or replace function messaging.audit_appointments(p_ids uuid[], p_request text)
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    insert into messaging.audit_log (actor_user_id, action, appointment_id, provider_id, request_id)
    select messaging.app_user(), 'appointment.list', v.id, v.provider_id, p_request
      from messaging.appointments v
     where v.id = any (p_ids) and messaging.app_user() is not null
       and (v.patient_user_id = messaging.app_user() or messaging.runs_appointments(v.provider_id))
       and not exists (select 1 from messaging.audit_log a
                        where a.action = 'appointment.list' and a.actor_user_id = messaging.app_user()
                          and a.appointment_id = v.id and a.at > now() - interval '1 hour');
$$;

-- ---------------------------------------------------------------- settings: reading and saving

-- A clinic's settings exist from the first time someone looks at them: one type, a
-- consultation, with the clinic as a whole. They are where its settings screen starts, and
-- nobody can ask for anything until it saves them. The API asks only for a listing that exists.
-- p_zone: its listing's clock. If our team corrects where the listing is, the settings follow at the
-- next look: 9:00 is 9:00 there. What was asked for or booked before keeps its moment and the clock
-- both sides were told it in.
create or replace function messaging.booking_ready(p_provider uuid, p_zone text, p_doctors uuid[] default '{}')
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    if messaging.app_user() is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    insert into messaging.booking_settings (provider_id, time_zone) values (p_provider, p_zone) on conflict do nothing;
    if found then
        insert into messaging.booking_calendars (provider_id, ref, kind) values (p_provider, p_provider, 'clinic');
        insert into messaging.booking_types (id, provider_id, kind, minutes, calendars)
        values (gen_random_uuid(), p_provider, 'consultation', 30, array[p_provider]);
    else
        update messaging.booking_settings set time_zone = p_zone, updated_at = now() where provider_id = p_provider and time_zone <> p_zone;
    end if;
    -- Until the clinic sets anything up itself, its doctors are part of where it starts.
    perform 1 from messaging.booking_settings where provider_id = p_provider and version = 0 for update;
    if found and cardinality(p_doctors) > 0 then
        insert into messaging.booking_calendars (provider_id, ref, kind)
        select p_provider, d, 'doctor' from unnest(p_doctors) d where d <> p_provider on conflict do nothing;
        update messaging.booking_types t
           set calendars = (select array_agg(x order by x <> p_provider, x) from (select distinct unnest(t.calendars || p_doctors) as x) y)
         where t.provider_id = p_provider and t.archived_at is null and not p_doctors <@ t.calendars;
    end if;
end $$;

-- Save all of a clinic's settings at once. p_version: the one the screen started from; if
-- someone else has saved since, nothing is changed (55000). What is no longer in the list is
-- taken out of use, not deleted, since appointments may name it. Returns the new version.
create or replace function messaging.save_booking(p_provider uuid, p_version integer, p_config jsonb)
returns integer language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    s    messaging.booking_settings%rowtype;
    refs uuid[];
    ids  uuid[];
    t    jsonb;
    cals uuid[];
    n    integer := 0;
begin
    if messaging.app_user() is null or not messaging.sets_booking(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    select * into s from messaging.booking_settings where provider_id = p_provider for update;
    if not found or s.version <> p_version then
        raise exception 'changed' using errcode = '55000';
    end if;

    select array_agg((c->>'ref')::uuid) into refs from jsonb_array_elements(p_config->'calendars') c;
    if refs is null or not p_provider = any (refs) or cardinality(refs) > 200 then
        raise exception 'calendars' using errcode = '22023';
    end if;
    insert into messaging.booking_calendars as b (provider_id, ref, kind, name, hours, capacity)
    select p_provider, (c->>'ref')::uuid, c->>'kind', c->>'name', nullif(c->'hours', 'null'::jsonb), (c->>'capacity')::int
      from jsonb_array_elements(p_config->'calendars') c
    on conflict (provider_id, ref) do update
       set kind = excluded.kind, name = excluded.name, hours = excluded.hours, capacity = excluded.capacity, archived_at = null;
    update messaging.booking_calendars set archived_at = now()
     where provider_id = p_provider and archived_at is null and not ref = any (refs);

    select coalesce(array_agg((x->>'id')::uuid), '{}') into ids from jsonb_array_elements(p_config->'types') x;
    if cardinality(ids) > 40 then
        raise exception 'types' using errcode = '22023';
    end if;
    for t in select * from jsonb_array_elements(p_config->'types') loop
        select array_agg(distinct r::uuid) into cals from jsonb_array_elements_text(t->'calendars') r;
        if cals is null or not cals <@ refs then
            raise exception 'calendars' using errcode = '22023';
        end if;
        insert into messaging.booking_types as b (id, provider_id, kind, name, minutes, gap_minutes, needs_appointment, note, calendars, position)
        values ((t->>'id')::uuid, p_provider, t->>'kind', t->>'name', (t->>'minutes')::int, coalesce((t->>'gapMinutes')::int, 0),
                (t->>'needsAppointment')::boolean, t->>'note', cals, n)
        on conflict (id) do update
           set kind = excluded.kind, name = excluded.name, minutes = excluded.minutes, gap_minutes = excluded.gap_minutes,
               needs_appointment = excluded.needs_appointment, note = excluded.note, calendars = excluded.calendars, position = excluded.position, archived_at = null
         where b.provider_id = p_provider;
        -- Another clinic's type.
        if not found then
            raise exception 'not allowed' using errcode = '42501';
        end if;
        n := n + 1;
    end loop;
    update messaging.booking_types set archived_at = now()
     where provider_id = p_provider and archived_at is null and not id = any (ids);

    delete from messaging.booking_closures where provider_id = p_provider;
    insert into messaging.booking_closures (provider_id, ref, from_day, to_day)
    select p_provider, (c->>'ref')::uuid, (c->>'from')::date, (c->>'to')::date
      from jsonb_array_elements(p_config->'closures') c
     where c->>'ref' is null or (c->>'ref')::uuid = any (refs);
    delete from messaging.booking_openings where provider_id = p_provider;
    insert into messaging.booking_openings (provider_id, ref, day, spans)
    select p_provider, (o->>'ref')::uuid, (o->>'day')::date, o->'spans'
      from jsonb_array_elements(coalesce(p_config->'openings', '[]'::jsonb)) o
     where o->>'ref' is null or (o->>'ref')::uuid = any (refs);

    update messaging.booking_settings
       set accepting = (p_config->>'accepting')::boolean, notice_days = (p_config->>'noticeDays')::int,
           months_ahead = (p_config->>'monthsAhead')::int, version = version + 1, updated_at = now()
     where provider_id = p_provider;
    return s.version + 1;
end $$;

-- The clinics patients can ask for an appointment at: set up by the clinic, taking requests, and
-- with something to come for. The one thing here that needs no sign-in: a clinic's public page
-- shows the booking button by it.
create or replace function messaging.booking_open()
returns setof uuid language sql stable security definer set search_path = messaging, pg_temp
as $$
    select s.provider_id from messaging.booking_settings s
     where s.accepting and exists (select 1 from messaging.booking_types t where t.provider_id = s.provider_id and t.archived_at is null);
$$;

-- When a clinic's calendars are taken: confirmed appointments only, and nothing about whose.
-- `minutes` is how long each keeps its calendar busy: its length and the time left free after it.
-- p_except: the caller's own appointment, when they are choosing another time for it.
create or replace function messaging.booking_taken(p_provider uuid, p_from timestamptz, p_to timestamptz, p_except uuid default null)
returns table (ref uuid, starts_at timestamptz, minutes integer) language sql stable security definer set search_path = messaging, pg_temp
as $$
    select v.calendar, v.starts_at, v.minutes + v.gap_minutes from messaging.appointments v
     where messaging.app_user() is not null and v.provider_id = p_provider and v.status = 'confirmed'
       and v.starts_at < p_to and v.starts_at > p_from - interval '12 hours'
       and (v.id is distinct from p_except or v.patient_user_id <> messaging.app_user());
$$;

-- The most appointments a calendar has at any one moment between two, the time left free after each
-- included: two short ones in a row are one at a time, not two. The API counts the same way (isFull()
-- in slots.ts). p_except: the one being moved. None keeps a calendar busy for more than 12 hours (10, and
-- 2 left free), so what began earlier is never read, however long the clinic has been here.
create or replace function messaging.booked_at_once(p_provider uuid, p_ref uuid, p_from timestamptz, p_to timestamptz, p_except uuid)
returns integer language sql stable security definer set search_path = messaging, pg_temp
as $$
    with there as materialized (
        select greatest(o.starts_at, p_from) as since, o.starts_at + make_interval(mins => o.minutes + o.gap_minutes) as until
          from messaging.appointments o
         where o.provider_id = p_provider and o.calendar = p_ref and o.status = 'confirmed' and o.id is distinct from p_except
           and o.starts_at < p_to and o.starts_at > p_from - interval '12 hours' and o.starts_at + make_interval(mins => o.minutes + o.gap_minutes) > p_from)
    -- It is fullest as one of them starts.
    select coalesce(max((select count(*) from there y where y.since <= x.since and y.until > x.since)), 0)::integer from there x;
$$;

-- ---------------------------------------------------------------- asking and answering

-- The patient asks for a time (and up to two others that also suit them). p_calendar: with
-- whom, or null for no preference. p_moves: their confirmed appointment this is to take the
-- place of. Whether the clinic is open then is the API's check, in the same transaction.
create or replace function messaging.ask_appointment(p_provider uuid, p_type uuid, p_calendar uuid, p_times timestamptz[],
                                                     p_moves uuid, p_name text, p_client uuid)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me    uuid := messaging.app_user();
    s     messaging.booking_settings%rowtype;
    t     messaging.booking_types%rowtype;
    prior uuid;
    vid   uuid;
begin
    if me is null or not messaging.has_booking_consent() or messaging.runs_appointments(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    -- A person's requests one after the other: a double tap, or two tabs, can't both count.
    perform pg_advisory_xact_lock(hashtextextended('messaging.appointments:' || me::text, 0));
    select id into prior from messaging.appointments where patient_user_id = me and client_id = p_client;
    if prior is not null then
        return jsonb_build_object('id', prior, 'changed', false);
    end if;
    -- Their data is to be deleted: a new appointment would vanish with it.
    if exists (select 1 from messaging.erasure_requests r where r.user_id = me and r.cancelled_at is null and r.completed_at is null) then
        raise exception 'deleting' using errcode = '55006';
    end if;
    select * into s from messaging.booking_settings where provider_id = p_provider;
    select * into t from messaging.booking_types where id = p_type and provider_id = p_provider and archived_at is null;
    if not coalesce(s.accepting, false) or t.id is null or not t.needs_appointment then
        raise exception 'changed' using errcode = '55000';
    end if;
    if p_calendar is not null and not exists (
            select 1 from messaging.booking_calendars c
             where c.provider_id = p_provider and c.ref = p_calendar and c.ref = any (t.calendars) and c.archived_at is null) then
        raise exception 'changed' using errcode = '55000';
    end if;
    if p_times is null or cardinality(p_times) not between 1 and 3 or array_position(p_times, null) is not null
       or (select count(distinct x) from unnest(p_times) x) <> cardinality(p_times)
       or exists (select 1 from unnest(p_times) x where x <= now() or x > now() + interval '13 months') then
        raise exception 'times' using errcode = '22023';
    end if;
    if p_moves is not null then
        perform 1 from messaging.appointments v
          where v.id = p_moves and v.patient_user_id = me and v.provider_id = p_provider and v.status = 'confirmed' and v.starts_at > now() for update;
        if not found then
            raise exception 'changed' using errcode = '55000';
        end if;
        -- Asking again for the same one: the newer request is the one that counts.
        update messaging.appointments set status = 'replaced', updated_at = now(), updated_by = me
         where moves_id = p_moves and status = 'requested';
    end if;
    -- Five waiting at one clinic is enough for anyone; it can't be flooded from one account.
    if (select count(*) from messaging.appointments v where v.patient_user_id = me and v.provider_id = p_provider and v.status = 'requested'
           and exists (select 1 from unnest(v.times) x where x > now())) >= 5 then
        raise exception 'too many' using errcode = '54000';
    end if;
    insert into messaging.appointments (provider_id, patient_user_id, patient_name, type_id, kind, type_name, minutes, gap_minutes, note, calendar, times,
                                        time_zone, moves_id, client_id, updated_by)
    values (p_provider, me, p_name, t.id, t.kind, t.name, t.minutes, t.gap_minutes, t.note,
            coalesce(p_calendar, case when cardinality(t.calendars) = 1 then t.calendars[1] end), p_times, s.time_zone, p_moves, p_client, me)
    returning id into vid;
    return jsonb_build_object('id', vid, 'changed', true);
end $$;

-- An appointment, locked, for someone on the clinic's side of it; anyone else is refused.
create or replace function messaging.clinic_appointment(p_id uuid)
returns messaging.appointments language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v messaging.appointments%rowtype;
begin
    select * into v from messaging.appointments where id = p_id for update;
    if not found or messaging.app_user() is null or v.patient_user_id = messaging.app_user() or not messaging.runs_appointments(v.provider_id) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    return v;
end $$;

-- The clinic confirms one of the times asked for. p_calendar: with whom, when the patient had
-- no preference (null: the first one free). Whether they are in then is the API's check, in
-- the same transaction. Refused (23P01) when that calendar is full then,
-- so two patients can't be given the same time. An appointment this one moves ends now, not before.
-- Whoever needs both locks the older one first, as here: a patient cancelling it at the same moment
-- waits, or is waited for, and is told what became of it.
create or replace function messaging.confirm_appointment(p_id uuid, p_time timestamptz, p_calendar uuid)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v     messaging.appointments%rowtype;
    c     messaging.booking_calendars%rowtype;
    cals  uuid[];
    found_ref uuid;
begin
    perform 1 from messaging.appointments o where o.id = (select r.moves_id from messaging.appointments r where r.id = p_id) for update;
    v := messaging.clinic_appointment(p_id);
    if v.status = 'confirmed' and v.starts_at = p_time and (p_calendar is null or p_calendar = v.calendar) then
        return jsonb_build_object('id', v.id, 'changed', false);
    end if;
    if v.status <> 'requested' then
        raise exception 'changed' using errcode = '55000';
    end if;
    if p_time is null or not p_time = any (v.times) then
        raise exception 'time' using errcode = '22023';
    end if;
    if p_time <= now() then
        raise exception 'passed' using errcode = '22008';
    end if;
    select case when v.calendar is null then t.calendars else array[v.calendar] end into cals from messaging.booking_types t where t.id = v.type_id;
    if p_calendar is not null then
        if not p_calendar = any (cals) then
            raise exception 'calendar' using errcode = '22023';
        end if;
        cals := array[p_calendar];
    end if;
    -- A clinic's confirmations one after the other, so two can't both find the last place free.
    perform pg_advisory_xact_lock(hashtextextended('messaging.booking:' || v.provider_id::text, 0));
    for c in select b.* from messaging.booking_calendars b where b.provider_id = v.provider_id and b.ref = any (cals)
              order by array_position(cals, b.ref) loop
        if messaging.booked_at_once(v.provider_id, c.ref, p_time, p_time + make_interval(mins => v.minutes + v.gap_minutes), v.moves_id) < c.capacity then
            found_ref := c.ref;
            exit;
        end if;
    end loop;
    if found_ref is null then
        raise exception 'taken' using errcode = '23P01';
    end if;
    update messaging.appointments set status = 'confirmed', starts_at = p_time, calendar = found_ref, updated_at = now(), updated_by = messaging.app_user()
     where id = v.id;
    update messaging.appointments set status = 'replaced', updated_at = now(), updated_by = messaging.app_user()
     where id = v.moves_id and status = 'confirmed' and starts_at > now();
    return jsonb_build_object('id', v.id, 'changed', true);
end $$;

-- The clinic has none of those times. p_close: days among them that are full or closed: no
-- one else is offered them, for whoever this one could have been with. When that is everyone who
-- takes anything there, it is one day off for the whole clinic; days in a row are one row. No more
-- than 2,000 days off still ahead (22023): as many as the settings can be saved with (CLOSURES_MAX in
-- appointments.ts), so declining never leaves settings that can't be saved.
create or replace function messaging.decline_appointment(p_id uuid, p_close date[] default '{}')
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v    messaging.appointments%rowtype;
    cals uuid[];
begin
    v := messaging.clinic_appointment(p_id);
    if v.status = 'declined' then
        return jsonb_build_object('id', v.id, 'changed', false);
    end if;
    if v.status <> 'requested' then
        raise exception 'changed' using errcode = '55000';
    end if;
    if exists (select 1 from unnest(p_close) d where d is null or not d = any (select (x at time zone v.time_zone)::date from unnest(v.times) x)) then
        raise exception 'closeDays' using errcode = '22023';
    end if;
    select case when v.calendar is null then t.calendars else array[v.calendar] end into cals from messaging.booking_types t where t.id = v.type_id;
    if cardinality(p_close) > 0 then
        perform 1 from messaging.booking_settings where provider_id = v.provider_id for update;
        if cardinality(cals) > 1 and not exists (select 1 from messaging.booking_types t
                where t.provider_id = v.provider_id and t.archived_at is null and not t.calendars <@ cals) then
            cals := array[null::uuid];
        end if;
        insert into messaging.booking_closures (provider_id, ref, from_day, to_day)
        select v.provider_id, x.c, min(x.d), max(x.d)
          from (select c, d, d - (row_number() over (partition by c order by d))::integer as run
                  from unnest(cals) c cross join (select distinct u from unnest(p_close) u) days (d)
                 where not exists (select 1 from messaging.booking_closures b
                                    where b.provider_id = v.provider_id and (b.ref is null or b.ref = c) and d between b.from_day and b.to_day)) x
         group by x.c, x.run;
        if (select count(*) from messaging.booking_closures b
             where b.provider_id = v.provider_id and b.to_day >= (now() at time zone v.time_zone)::date) > 2000 then
            raise exception 'closeDays' using errcode = '22023';
        end if;
        update messaging.booking_settings set version = version + 1, updated_at = now() where provider_id = v.provider_id;
    end if;
    update messaging.appointments set status = 'declined', updated_at = now(), updated_by = messaging.app_user() where id = v.id;
    return jsonb_build_object('id', v.id, 'changed', true);
end $$;

-- Calls it off. The patient: a request not answered yet, or a confirmed one still ahead (and
-- with it any request to move it). The clinic: a confirmed one still ahead; a request to move
-- it still stands. A patient can do this even after taking back their agreement to the notice.
create or replace function messaging.cancel_appointment(p_id uuid)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me   uuid := messaging.app_user();
    v    messaging.appointments%rowtype;
    mine boolean;
begin
    select * into v from messaging.appointments where id = p_id for update;
    mine := v.patient_user_id = me;
    if not found or me is null or not (mine or messaging.runs_appointments(v.provider_id)) then
        raise exception 'not allowed' using errcode = '42501';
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
    update messaging.appointments set status = 'cancelled', cancelled_by = case when mine then 'patient' else 'clinic' end, updated_at = now(), updated_by = me
     where id = v.id;
    if mine then
        update messaging.appointments set status = 'replaced', updated_at = now(), updated_by = me where moves_id = v.id and status = 'requested';
    end if;
    return jsonb_build_object('id', v.id, 'changed', true);
end $$;

-- ---------------------------------------------------------------- telling the other side

-- This user is that doctor: the owner of the doctor's own listing (the API makes a doctor link for
-- nobody else). Not a clinic that manages the listing for them: that is is_team().
create or replace function messaging.is_doctor(doctor uuid)
returns boolean language sql stable
as $$ select doctor is not null and exists (select 1 from unnest(messaging.app_doctor_links()) l where split_part(l, ':', 2) = doctor::text) $$;

-- The step this person just took with an appointment: the only thing they may tell anyone about.
create or replace function messaging.appointment_step(p_id uuid)
returns messaging.appointments language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me uuid := messaging.app_user();
    v  messaging.appointments%rowtype;
begin
    select * into v from messaging.appointments where id = p_id for update;
    if not found or me is null or v.updated_by <> me or v.updated_at < now() - interval '1 minute'
       or not (v.patient_user_id = me or messaging.runs_appointments(v.provider_id)) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    return v;
end $$;

-- Record one alert about an appointment. Where it goes and the ceilings are those of queue_alert()
-- in 0001: the recipient's own alert contacts, else its public phone and e-mail (p_listing;
-- 'needs_listing' asks the API for them), or MedSociety's team in its place (p_team); the
-- patient's account e-mail.
create or replace function messaging.tell_appointment(v messaging.appointments, who text, rid uuid, why text, p_listing jsonb, p_team text)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    places jsonb;
    lk     bigint;
    n      int;
    base   jsonb := jsonb_build_object('listingId', rid, 'clinicId', v.provider_id);
    stamp  timestamptz := clock_timestamp();
begin
    if (select count(distinct (a.appointment_id, a.created_at)) from messaging.alerts a
         where a.recipient_kind = who and a.recipient_id = rid and a.provider_id = v.provider_id and a.appointment_id is not null
           and a.created_at > now() - interval '1 hour') >= 60 then
        return base || '{"status":"capped"}';
    end if;

    if who = 'listing' and p_team is not null then
        places := jsonb_build_array(jsonb_build_object('channel', 'email', 'value', p_team, 'source', 'team'));
    else
        select jsonb_agg(jsonb_build_object('channel', c.channel, 'value', c.value, 'source', case when who = 'patient' then 'account' else 'settings' end))
          into places from messaging.alert_contacts c where c.owner_kind = who and c.owner_id = rid;
        if places is null and who = 'listing' then
            if p_listing is null then
                return base || '{"status":"needs_listing"}';
            end if;
            select jsonb_agg(jsonb_build_object('channel', f->>'channel', 'value', f->>'value', 'source', 'listing')) into places
              from jsonb_array_elements(p_listing) f
             where f->>'channel' in ('phone', 'email') and char_length(f->>'value') between 3 and 254;
        end if;
    end if;
    -- Every number and inbox taken in turn first, in one order, as queue_alert() does.
    for lk in select distinct messaging.destination_lock(messaging.destination_key(f->>'channel', f->>'value'))
                from jsonb_array_elements(coalesce(places, '[]'::jsonb)) f order by 1 loop
        perform pg_advisory_xact_lock(lk);
    end loop;
    insert into messaging.alerts (appointment_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, queued_by, created_at)
    select v.id, v.provider_id, who, rid, why, f->>'channel', f->>'value', f->>'source', messaging.app_user(), stamp
      from jsonb_array_elements(coalesce(places, '[]'::jsonb)) f
     where messaging.destination_has_room(v.provider_id, f->>'channel', f->>'value', false);
    get diagnostics n = row_count;
    return base || jsonb_build_object('status', case when n > 0 then 'queued' else 'nowhere' end,
        'limited', n < jsonb_array_length(coalesce(places, '[]'::jsonb)),
        'alerts', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'channel', a.channel, 'to', a.destination, 'reason', a.reason))
                              from messaging.alerts a
                             where a.appointment_id = v.id and a.recipient_kind = who and a.recipient_id = rid and a.created_at = stamp
                               and a.sent_at is null and a.send_error is null), '[]'::jsonb));
end $$;

-- Record that the other side should be told about the step this person just took: the clinic's
-- front desk about the patient's, the patient about the clinic's. Each step is told once.
create or replace function messaging.queue_appointment_alert(p_id uuid, p_listing jsonb default null, p_team text default null)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v   messaging.appointments%rowtype := messaging.appointment_step(p_id);
    who text := case when v.patient_user_id = messaging.app_user() then 'listing' else 'patient' end;
    rid uuid := case when who = 'listing' then v.provider_id else v.patient_user_id end;
begin
    if exists (select 1 from messaging.alerts a
                where a.appointment_id = v.id and a.recipient_kind = who and a.recipient_id = rid and a.created_at >= v.updated_at) then
        return jsonb_build_object('status', 'waiting', 'listingId', v.provider_id, 'clinicId', v.provider_id);
    end if;
    return messaging.tell_appointment(v, who, rid, case when who = 'listing' then 'appointment_patient' else 'appointment_clinic' end, p_listing, p_team);
end $$;

-- The same for the doctor it is with, when somebody else books, moves or cancels it: a doctor who
-- only looks at their own calendar would miss it. Not for a request nobody has confirmed (that is
-- the clinic's to answer), nor for a department. One that went out in the last hour and that they
-- haven't opened yet still stands, so a front desk confirming a morning's requests sends one.
create or replace function messaging.queue_doctor_alert(p_id uuid, p_listing jsonb default null, p_team text default null)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v    messaging.appointments%rowtype := messaging.appointment_step(p_id);
    base jsonb := jsonb_build_object('listingId', v.calendar, 'clinicId', v.provider_id);
begin
    if v.starts_at is null or v.status not in ('confirmed', 'cancelled', 'replaced') or messaging.is_doctor(v.calendar)
       or not exists (select 1 from messaging.booking_calendars b where b.provider_id = v.provider_id and b.ref = v.calendar and b.kind = 'doctor')
       -- The team has just been told of the patient's step, for this clinic: not twice.
       or (p_team is not null and v.patient_user_id = messaging.app_user()) then
        return base || '{"status":"nothing_new"}';
    end if;
    -- One doctor's alerts one after the other, so two bookings at the same moment send one.
    perform pg_advisory_xact_lock(hashtextextended('messaging.doctor_alert:' || v.provider_id::text || ':' || v.calendar::text, 0));
    if exists (select 1 from messaging.alerts a
                where a.provider_id = v.provider_id and a.recipient_kind = 'listing' and a.recipient_id = v.calendar and a.reason = 'appointment_doctor'
                  and ((a.appointment_id = v.id and a.created_at >= v.updated_at)
                       or (a.cleared_at is null and a.created_at > now() - interval '1 hour'
                           and a.send_error is null and (a.sent_at is not null or a.created_at > now() - interval '2 minutes')))) then
        return base || '{"status":"waiting"}';
    end if;
    return messaging.tell_appointment(v, 'listing', v.calendar, 'appointment_doctor', p_listing, p_team);
end $$;

-- Whoever an alert was for has now looked: their own appointments (p_provider null), or a clinic's,
-- all of them or (p_patient) one patient's.
create or replace function messaging.clear_appointment_alerts(p_provider uuid default null, p_patient uuid default null)
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    update messaging.alerts set cleared_at = now()
     where cleared_at is null and appointment_id is not null and messaging.app_user() is not null
       and case when p_provider is null then recipient_kind = 'patient' and recipient_id = messaging.app_user()
                -- The clinic's, and a doctor's own when it is that doctor who looks.
                else recipient_kind = 'listing' and provider_id = p_provider and messaging.runs_appointments(p_provider)
                     and (recipient_id = p_provider or messaging.is_doctor(recipient_id))
                     and (p_patient is null or exists (select 1 from messaging.appointments v where v.id = appointment_id and v.patient_user_id = p_patient)) end;
$$;

-- ---------------------------------------------------------------- row-level security and grants

alter table messaging.booking_settings   enable row level security;
alter table messaging.booking_calendars  enable row level security;
alter table messaging.booking_types      enable row level security;
alter table messaging.booking_closures   enable row level security;
alter table messaging.booking_openings   enable row level security;
alter table messaging.appointments       enable row level security;

-- What a clinic offers and when it is open is for any signed-in patient to see.
drop policy if exists booking_settings_select on messaging.booking_settings;
create policy booking_settings_select on messaging.booking_settings for select to messaging_app using ((select messaging.app_user()) is not null);
drop policy if exists booking_calendars_select on messaging.booking_calendars;
create policy booking_calendars_select on messaging.booking_calendars for select to messaging_app using ((select messaging.app_user()) is not null);
drop policy if exists booking_types_select on messaging.booking_types;
create policy booking_types_select on messaging.booking_types for select to messaging_app using ((select messaging.app_user()) is not null);
drop policy if exists booking_closures_select on messaging.booking_closures;
create policy booking_closures_select on messaging.booking_closures for select to messaging_app using ((select messaging.app_user()) is not null);
drop policy if exists booking_openings_select on messaging.booking_openings;
create policy booking_openings_select on messaging.booking_openings for select to messaging_app using ((select messaging.app_user()) is not null);

-- Their own patient, or the clinic it is at.
drop policy if exists appointments_select on messaging.appointments;
create policy appointments_select on messaging.appointments
    for select to messaging_app
    using (patient_user_id = (select messaging.app_user()) or messaging.runs_appointments(provider_id));

-- As in 0001, and someone at the clinic who is its patient sees no clinic alert about their own appointment.
drop policy if exists alerts_select on messaging.alerts;
create policy alerts_select on messaging.alerts
    for select to messaging_app
    using ((recipient_kind = 'listing'
            and ((messaging.manages_alerts(recipient_id) and messaging.is_team(provider_id))
                 or (provider_id::text || ':' || recipient_id::text) = any (messaging.app_doctor_links())
                 or (source = 'clinic' and messaging.is_team(provider_id)))
            and not exists (select 1 from messaging.conversations c
                             where c.id = alerts.conversation_id and c.patient_user_id = (select messaging.app_user()))
            and not exists (select 1 from messaging.appointments v
                             where v.id = alerts.appointment_id and v.patient_user_id = (select messaging.app_user())))
           or (recipient_kind = 'patient' and recipient_id = (select messaging.app_user())));

revoke all on messaging.booking_settings, messaging.booking_calendars, messaging.booking_types, messaging.booking_closures,
    messaging.booking_openings, messaging.appointments
    from public, messaging_app;
grant select on messaging.booking_settings, messaging.booking_calendars, messaging.booking_types, messaging.booking_closures,
    messaging.booking_openings, messaging.appointments
    to messaging_app;
grant insert (appointment_id) on messaging.audit_log to messaging_app;

revoke all on function
    messaging.agreed_to(text), messaging.has_booking_consent(),
    messaging.runs_appointments(uuid), messaging.sets_booking(uuid), messaging.erase_appointments(), messaging.cancel_for_erasure(), messaging.audit_appointments(uuid[], text),
    messaging.booking_ready(uuid, text, uuid[]), messaging.save_booking(uuid, integer, jsonb), messaging.booking_open(),
    messaging.booking_taken(uuid, timestamptz, timestamptz, uuid), messaging.booked_at_once(uuid, uuid, timestamptz, timestamptz, uuid),
    messaging.ask_appointment(uuid, uuid, uuid, timestamptz[], uuid, text, uuid), messaging.clinic_appointment(uuid),
    messaging.confirm_appointment(uuid, timestamptz, uuid), messaging.decline_appointment(uuid, date[]), messaging.cancel_appointment(uuid),
    messaging.is_doctor(uuid), messaging.appointment_step(uuid), messaging.tell_appointment(messaging.appointments, text, uuid, text, jsonb, text),
    messaging.queue_appointment_alert(uuid, jsonb, text), messaging.queue_doctor_alert(uuid, jsonb, text), messaging.clear_appointment_alerts(uuid, uuid)
    from public;
-- booked_at_once(), clinic_appointment(), appointment_step(), tell_appointment(), erase_appointments() and cancel_for_erasure() are for the functions above only.
grant execute on function
    messaging.agreed_to(text), messaging.has_booking_consent(),
    messaging.runs_appointments(uuid), messaging.sets_booking(uuid), messaging.audit_appointments(uuid[], text),
    messaging.booking_ready(uuid, text, uuid[]), messaging.save_booking(uuid, integer, jsonb), messaging.booking_open(),
    messaging.booking_taken(uuid, timestamptz, timestamptz, uuid),
    messaging.ask_appointment(uuid, uuid, uuid, timestamptz[], uuid, text, uuid),
    messaging.confirm_appointment(uuid, timestamptz, uuid), messaging.decline_appointment(uuid, date[]), messaging.cancel_appointment(uuid),
    messaging.is_doctor(uuid), messaging.queue_appointment_alert(uuid, jsonb, text), messaging.queue_doctor_alert(uuid, jsonb, text), messaging.clear_appointment_alerts(uuid, uuid)
    to messaging_app;
