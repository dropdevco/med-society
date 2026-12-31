-- My hours (ADR 0025): a doctor changes their own hours, days off and extra days at each clinic they
-- work at, and which of the clinic's services they do. The clinic's team still changes everyone's, and each side sees who changed what. And
-- hours for one kind of appointment: check-ups in the morning, X-rays in the evening.
--
--   booking_calendars.type_hours  when, in someone's usual week, one of the things they do is offered.
--   save_booking()       the clinic's save, as in 0002, with those hours too.
--   save_doctor_hours()  the doctor's own save. Theirs alone: nobody else's hours or services, nor
--                        what the clinic offers, how soon, or how many patients at once.
--   booking_changes      what was changed, when, and whether by the doctor or by the clinic.
--   booking_hours_kept   each doctor's hours as they were after the last change, to tell what the
--                        next one changes.
--
-- Every way to change them raises the version of the clinic's settings (the clinic's save, closing a
-- day while declining, the doctor's save), so one trigger there sees them all.
--
-- What is booked is never touched. Safe to run twice. Needs 0002_appointments.sql.

-- By the type's id: {"<booking_types.id>": {"mon": [["09:00","13:00"]]}}, as `hours`. What isn't named is
-- offered in all of their hours. Only ever inside those (the API's typeWeek()): a day they stop coming
-- is gone from everything they do. An extra day has the hours it says, for everything.
alter table messaging.booking_calendars add column if not exists type_hours jsonb not null default '{}' check (jsonb_typeof(type_hours) = 'object');

create table if not exists messaging.booking_changes (
    id           bigint generated always as identity primary key,
    provider_id  uuid not null references messaging.booking_settings (provider_id) on delete cascade,
    -- Whose hours: the doctor's listing.
    ref          uuid not null,
    what         text[] not null check (cardinality(what) between 1 and 5 and what <@ array['does', 'hours', 'types', 'off', 'extra']),
    -- The doctor themself, or somebody else at the clinic.
    by_doctor    boolean not null,
    -- For us, if a clinic asks who it was. No screen shows it, and the API can't read it.
    by_user      uuid,
    at           timestamptz not null default now()
);
create index if not exists booking_changes_whose_idx on messaging.booking_changes (provider_id, ref, id desc);

create table if not exists messaging.booking_hours_kept (
    provider_id  uuid not null references messaging.booking_settings (provider_id) on delete cascade,
    ref          uuid not null,
    -- What they do there: booking_types ids.
    does         uuid[] not null,
    hours        jsonb,
    types        jsonb not null,
    closures     jsonb not null,
    openings     jsonb not null,
    primary key (provider_id, ref)
);

-- A week without its closed days, so two ways to write the same one are the same.
create or replace function messaging.open_days(p_hours jsonb)
returns jsonb language sql immutable set search_path = messaging, pg_temp
as $$ select coalesce((select jsonb_object_agg(d.key, d.value) from jsonb_each(p_hours) d where d.value <> '[]'::jsonb), '{}') $$;

-- A clinic's doctors, each with what they do there, their own hours, those of one kind of appointment, and their days
-- off and extra days from today on. One taken out of use has no hours of their own left there.
create or replace function messaging.doctors_hours(p_provider uuid)
returns table (ref uuid, does uuid[], hours jsonb, types jsonb, closures jsonb, openings jsonb) language sql stable security definer set search_path = messaging, pg_temp
as $$
    select c.ref,
           coalesce((select array_agg(x.id order by x.id) from messaging.booking_types x
                      where x.provider_id = c.provider_id and x.archived_at is null and c.ref = any (x.calendars)), '{}'),
           case when c.archived_at is null and c.hours is not null then messaging.open_days(c.hours) end,
           coalesce((select jsonb_object_agg(x.id, messaging.open_days(c.type_hours->x.id::text)) from messaging.booking_types x
                      where c.archived_at is null and x.provider_id = c.provider_id and x.archived_at is null and c.type_hours ? x.id::text), '{}'),
           coalesce((select jsonb_agg(jsonb_build_object('from', x.from_day, 'to', x.to_day) order by x.from_day, x.to_day)
                       from messaging.booking_closures x where x.provider_id = c.provider_id and x.ref = c.ref and x.to_day >= t.today), '[]'),
           coalesce((select jsonb_agg(jsonb_build_object('day', o.day, 'spans', o.spans) order by o.day)
                       from messaging.booking_openings o where o.provider_id = c.provider_id and o.ref = c.ref and o.day >= t.today), '[]')
      from messaging.booking_settings s
      cross join lateral (select (now() at time zone s.time_zone)::date as today) t
      join messaging.booking_calendars c on c.provider_id = s.provider_id and c.kind = 'doctor'
     where s.provider_id = p_provider;
$$;

-- Whose hours aren't as they were kept, and what is different. Days that have passed since don't count as taken out.
create or replace function messaging.hours_changed(p_provider uuid)
returns table (ref uuid, what text[]) language sql stable security definer set search_path = messaging, pg_temp
as $$
    select x.ref, x.what
      from (select h.ref, array_remove(array[
                       case when h.does <> coalesce(k.does, '{}') then 'does' end,
                       case when h.hours is distinct from k.hours then 'hours' end,
                       case when h.types <> coalesce(k.types, '{}') then 'types' end,
                       case when h.closures <> coalesce((select jsonb_agg(c.v order by c.n) from jsonb_array_elements(k.closures) with ordinality c (v, n) where c.v->>'to' >= t.today), '[]') then 'off' end,
                       case when h.openings <> coalesce((select jsonb_agg(o.v order by o.n) from jsonb_array_elements(k.openings) with ordinality o (v, n) where o.v->>'day' >= t.today), '[]') then 'extra' end], null) as what
              from messaging.booking_settings s
              cross join lateral (select (now() at time zone s.time_zone)::date::text as today) t
              cross join lateral messaging.doctors_hours(s.provider_id) h
              left join messaging.booking_hours_kept k on k.provider_id = s.provider_id and k.ref = h.ref
             where s.provider_id = p_provider) x
     where cardinality(x.what) > 0;
$$;

-- Which of one doctor's changes was the last: a save from a screen that shows older hours is refused, and one
-- after a change to anything else at the clinic isn't, nor after midnight, when a day off is over.
-- If old changes are ever deleted, each doctor's newest has to stay.
create or replace function messaging.doctor_hours_stamp(p_provider uuid, p_doctor uuid)
returns text language sql stable security definer set search_path = messaging, pg_temp
as $$ select coalesce(max(id), 0)::text from messaging.booking_changes where provider_id = p_provider and ref = p_doctor $$;

create or replace function messaging.note_hours_changed()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    -- The first save sets a clinic up; nothing was there to change.
    if old.version > 0 then
        insert into messaging.booking_changes (provider_id, ref, what, by_doctor, by_user)
        select new.provider_id, h.ref, h.what, messaging.is_linked_doctor(new.provider_id, h.ref), messaging.app_user()
          from messaging.hours_changed(new.provider_id) h;
    end if;
    insert into messaging.booking_hours_kept as k (provider_id, ref, does, hours, types, closures, openings)
    select new.provider_id, h.ref, h.does, h.hours, h.types, h.closures, h.openings from messaging.doctors_hours(new.provider_id) h
    on conflict (provider_id, ref) do update set does = excluded.does, hours = excluded.hours, types = excluded.types, closures = excluded.closures, openings = excluded.openings
     where (k.does, k.hours, k.types, k.closures, k.openings) is distinct from (excluded.does, excluded.hours, excluded.types, excluded.closures, excluded.openings);
    return null;
end $$;
drop trigger if exists booking_settings_note_hours on messaging.booking_settings;
create trigger booking_settings_note_hours
    after update on messaging.booking_settings
    for each row when (old.version is distinct from new.version)
    execute function messaging.note_hours_changed();

-- Clinics already set up: where they stand now, so their next save isn't read as changing everything.
insert into messaging.booking_hours_kept (provider_id, ref, does, hours, types, closures, openings)
select s.provider_id, h.ref, h.does, h.hours, h.types, h.closures, h.openings
  from messaging.booking_settings s cross join lateral messaging.doctors_hours(s.provider_id) h
 where s.version > 0
on conflict do nothing;

-- The clinic's settings, all at once: 0002's save_booking(), and each calendar's "typeHours". Any later change
-- to it goes in a newer file, from this copy.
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
    insert into messaging.booking_calendars as b (provider_id, ref, kind, name, hours, capacity, type_hours)
    select p_provider, (c->>'ref')::uuid, c->>'kind', c->>'name', nullif(c->'hours', 'null'::jsonb), (c->>'capacity')::int, coalesce(c->'typeHours', '{}')
      from jsonb_array_elements(p_config->'calendars') c
    on conflict (provider_id, ref) do update
       set kind = excluded.kind, name = excluded.name, hours = excluded.hours, capacity = excluded.capacity, archived_at = null,
           -- Not sent: a screen that doesn't know of them yet. They stay.
           type_hours = case when exists (select 1 from jsonb_array_elements(p_config->'calendars') c where (c->>'ref')::uuid = b.ref and c ? 'typeHours') then excluded.type_hours else b.type_hours end;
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
    -- Something it no longer offers has no hours.
    update messaging.booking_calendars b set type_hours = (select coalesce(jsonb_object_agg(h.key, h.value), '{}') from jsonb_each(b.type_hours) h where h.key = any (ids::text[]))
     where b.provider_id = p_provider and exists (select 1 from jsonb_object_keys(b.type_hours) k where not k = any (ids::text[]));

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

-- A doctor saves their own at one clinic: {"does": ["<id>"], "hours": null | {...}, "types": {"<id>": {...}},
-- "closures": [{"from","to"}], "openings": [{"day","spans"}]}. `does`: which of the clinic's services patients
-- can come to them for. `types`: of those services, the ones with hours of their own; the rest is offered in all
-- of their hours. p_stamp: doctor_hours_stamp() as their screen got it. Only at a clinic that has set its
-- appointments up, and not for their own listing, whose settings are theirs already (save_booking()).
-- What the services are stays the clinic's, and so does taking one away: the only one who does it can't leave
-- it with nobody. False: nothing was different.
create or replace function messaging.save_doctor_hours(p_provider uuid, p_doctor uuid, p_stamp text, p_config jsonb)
returns boolean language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    offered uuid[];
    does    uuid[];
begin
    if messaging.app_user() is null or p_provider = p_doctor or not messaging.is_linked_doctor(p_provider, p_doctor) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    perform 1 from messaging.booking_settings where provider_id = p_provider and version > 0 for update;
    if not found or p_stamp is distinct from messaging.doctor_hours_stamp(p_provider, p_doctor) then
        raise exception 'changed' using errcode = '55000';
    end if;
    select coalesce(array_agg(x.id), '{}') into offered from messaging.booking_types x where x.provider_id = p_provider and x.archived_at is null;
    select coalesce(array_agg(d::uuid), '{}') into does from jsonb_array_elements_text(p_config->'does') d;
    -- Something the clinic has since stopped offering, or that somebody else has since stopped doing.
    if not does <@ offered or exists (select 1 from jsonb_object_keys(p_config->'types') k where not k = any (offered::text[]))
       or exists (select 1 from messaging.booking_types x where x.id = any (offered) and x.calendars <@ array[p_doctor] and not x.id = any (does)) then
        raise exception 'changed' using errcode = '55000';
    end if;

    insert into messaging.booking_calendars as b (provider_id, ref, kind, hours, type_hours)
    values (p_provider, p_doctor, 'doctor', nullif(p_config->'hours', 'null'::jsonb), p_config->'types')
    on conflict (provider_id, ref) do update set hours = excluded.hours, type_hours = excluded.type_hours, archived_at = null;
    -- Themself alone, added or taken out; who else does it stays.
    update messaging.booking_types x
       set calendars = case when x.id = any (does) then x.calendars || p_doctor else array_remove(x.calendars, p_doctor) end
     where x.id = any (offered) and (x.id = any (does)) <> (p_doctor = any (x.calendars));
    delete from messaging.booking_closures where provider_id = p_provider and ref = p_doctor;
    insert into messaging.booking_closures (provider_id, ref, from_day, to_day)
    select p_provider, p_doctor, (c->>'from')::date, (c->>'to')::date from jsonb_array_elements(p_config->'closures') c;
    delete from messaging.booking_openings where provider_id = p_provider and ref = p_doctor;
    insert into messaging.booking_openings (provider_id, ref, day, spans)
    select p_provider, p_doctor, (o->>'day')::date, o->'spans' from jsonb_array_elements(p_config->'openings') o;
    if not exists (select 1 from messaging.hours_changed(p_provider) h where h.ref = p_doctor) then
        return false;
    end if;

    -- As many as the clinic's own settings can hold (the API's parseSettings()): more, and it could no longer save them.
    if (select count(*) from messaging.booking_calendars where provider_id = p_provider and archived_at is null) > 200 then
        raise exception 'calendars' using errcode = '22023';
    elsif (select count(*) from messaging.booking_closures b join messaging.booking_settings s using (provider_id)
            where b.provider_id = p_provider and b.to_day >= (now() at time zone s.time_zone)::date) > 2000 then
        raise exception 'closures' using errcode = '22023';
    elsif (select count(*) from messaging.booking_openings b join messaging.booking_settings s using (provider_id)
            where b.provider_id = p_provider and b.day >= (now() at time zone s.time_zone)::date) > 2000 then
        raise exception 'openings' using errcode = '22023';
    end if;
    update messaging.booking_settings set version = version + 1, updated_at = now() where provider_id = p_provider;
    return true;
end $$;

-- ---------------------------------------------------------------- who sees what

alter table messaging.booking_changes    enable row level security;
alter table messaging.booking_hours_kept enable row level security;
-- Whoever keeps the clinic's settings, and the doctor whose hours they are. Not patients, nor other doctors.
drop policy if exists booking_changes_select on messaging.booking_changes;
create policy booking_changes_select on messaging.booking_changes
    for select to messaging_app
    using ((select messaging.app_user()) is not null and (messaging.sets_booking(provider_id) or messaging.is_linked_doctor(provider_id, ref)));

revoke all on messaging.booking_changes, messaging.booking_hours_kept from public, messaging_app;
grant select (id, provider_id, ref, what, by_doctor, at) on messaging.booking_changes to messaging_app;

revoke all on function
    messaging.open_days(jsonb), messaging.doctors_hours(uuid), messaging.hours_changed(uuid), messaging.doctor_hours_stamp(uuid, uuid), messaging.note_hours_changed(),
    messaging.save_doctor_hours(uuid, uuid, text, jsonb)
    from public;
-- doctors_hours(), hours_changed() and note_hours_changed() are for the functions above only.
grant execute on function messaging.doctor_hours_stamp(uuid, uuid), messaging.save_doctor_hours(uuid, uuid, text, jsonb) to messaging_app;
