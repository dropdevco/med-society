-- Google Calendar, read for one thing: when somebody is busy (ADR 0026). Two kinds of connection:
--   a doctor's own (doctor_calendars): theirs alone, used at every clinic they take appointments at;
--   a clinic's (calendar_links): for departments and doctors without an account, with whose is whose.
-- Where a doctor has their own, it is used, and the clinic's choice for them is kept but not asked.
--
-- Kept here: the connection (encrypted by the API; its key is never in the database) and which
-- Google calendars to ask about. Never kept: a busy time, or anything about an event. Nothing of
-- ours is written to Google. A calendar's id is often someone's e-mail address, so only whoever
-- made the connection is ever told one. `account` tells two connections to the same Google account
-- from two to different ones: a fingerprint made with the API's key, never the address; null: not known.
--
-- Safe to run twice. Needs 0002_appointments.sql.

create table if not exists messaging.calendar_links (
    provider_id   uuid primary key references messaging.booking_settings (provider_id) on delete cascade,
    -- What lets the API ask Google, encrypted for this clinic alone (AES-256-GCM).
    token         text not null check (char_length(token) between 20 and 4096),
    connected_by  uuid not null,
    connected_at  timestamptz not null default clock_timestamp(),
    -- Google no longer accepts it (access taken back, or expired): someone has to connect again.
    broken_at     timestamptz,
    account       text check (char_length(account) = 64)
);

create table if not exists messaging.calendar_matches (
    provider_id  uuid not null references messaging.calendar_links (provider_id) on delete cascade,
    ref          uuid not null,
    -- Google's id for the calendar. A person's own is their e-mail address, so patients never see it.
    google_id    text not null check (char_length(google_id) between 1 and 320),
    primary key (provider_id, ref),
    foreign key (provider_id, ref) references messaging.booking_calendars (provider_id, ref) on delete cascade
);

-- A doctor's own. By their listing, which is their ref in every clinic's booking_calendars.
create table if not exists messaging.doctor_calendars (
    doctor_id     uuid primary key,
    -- Encrypted for this doctor alone, never openable as a clinic's.
    token         text not null check (char_length(token) between 20 and 4096),
    -- Only they see its calendars and choose among them.
    connected_by  uuid not null,
    connected_at  timestamptz not null default clock_timestamp(),
    broken_at     timestamptz,
    -- Their calendars that count as busy (work, personal). None: nothing is asked.
    google_ids    text[] not null default '{}' check (cardinality(google_ids) <= 50 and array_position(google_ids, null) is null),
    account       text check (char_length(account) = 64)
);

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

-- ---------------------------------------------------------------- a clinic's

-- How an earlier version of this file, only ever on a developer's computer, had these.
drop function if exists messaging.calendar_connect(uuid, text);
drop function if exists messaging.calendar_connect(uuid, text, text[]);
drop function if exists messaging.doctor_calendar_connect(uuid, text, text[]);
drop function if exists messaging.calendar_has_other(uuid);
drop function if exists messaging.calendar_disconnect(uuid);
drop function if exists messaging.calendar_lookup(uuid);

-- Whether a Google account still has a connection here, once one of that person's has gone. Google
-- forgets everything an account agreed to at once, so it is told only when its last one goes. Where
-- an account isn't known, anything else the same person connected counts as the same one.
create or replace function messaging.calendar_still_used(p_user uuid, p_account text)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select exists (select 1 from (select connected_by, account from messaging.calendar_links
                                  union all select connected_by, account from messaging.doctor_calendars) c
                    where case when c.account is null or p_account is null then c.connected_by = p_user else c.account = p_account end);
$$;

-- What a new connection took the place of, for the API to tell Google (`last`: its account has nothing
-- else here). Null when there was none, or when either account isn't known: it may be the same one,
-- and telling Google would end the new connection too.
create or replace function messaging.calendar_replaced(p_token text, p_user uuid, p_was text, p_now text)
returns jsonb language sql stable security definer set search_path = messaging, pg_temp
as $$
    select case when p_token is not null and p_was is not null and p_now is not null
        then jsonb_build_object('token', p_token, 'last', not messaging.calendar_still_used(p_user, p_was)) end;
$$;

-- Connect, or connect again. What was matched stays matched; but when somebody else connects in
-- the first one's place, only the calendars that they see too (p_known): the rest aren't theirs.
-- Returns what it took the place of (calendar_replaced()).
create or replace function messaging.calendar_connect(p_provider uuid, p_token text, p_known text[], p_account text default null)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    me  uuid := messaging.app_user();
    was messaging.calendar_links%rowtype;
begin
    if me is null or not messaging.sets_booking(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    select * into was from messaging.calendar_links where provider_id = p_provider for update;
    insert into messaging.calendar_links as l (provider_id, token, connected_by, account) values (p_provider, p_token, me, p_account)
    on conflict (provider_id) do update
       set token = excluded.token, connected_by = excluded.connected_by, account = excluded.account, connected_at = clock_timestamp(), broken_at = null;
    if was.connected_by <> me then
        delete from messaging.calendar_matches where provider_id = p_provider and not google_id = any (coalesce(p_known, '{}'));
    end if;
    return messaging.calendar_replaced(was.token, was.connected_by, was.account, p_account);
end $$;

-- Take the connection and its matches away, whoever at the clinic made it. Returns what was kept,
-- so the API can tell Google too (`last`: its account has nothing else here); null when there was none.
create or replace function messaging.calendar_disconnect(p_provider uuid)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    was messaging.calendar_links%rowtype;
begin
    if messaging.app_user() is null or not messaging.sets_booking(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    delete from messaging.calendar_links where provider_id = p_provider returning * into was;
    if not found then
        return null;
    end if;
    return jsonb_build_object('token', was.token, 'last', not messaging.calendar_still_used(was.connected_by, was.account));
end $$;

-- Which Google calendar is one doctor's, department's or the clinic's own. null: none. One at a
-- time, so choosing one never undoes another. False: already so. Only by whoever connected it.
create or replace function messaging.calendar_match(p_provider uuid, p_ref uuid, p_google text)
returns boolean language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    if messaging.app_user() is null or not messaging.sets_booking(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    perform 1 from messaging.calendar_links where provider_id = p_provider and connected_by = messaging.app_user() for share;
    if not found then
        raise exception 'changed' using errcode = '55000';
    end if;
    if p_google is null then
        delete from messaging.calendar_matches where provider_id = p_provider and ref = p_ref;
        return found;
    end if;
    -- Someone who sees several patients at once isn't full because one thing is in a calendar.
    perform 1 from messaging.booking_calendars where provider_id = p_provider and ref = p_ref and archived_at is null and capacity = 1;
    if not found then
        raise exception 'changed' using errcode = '55000';
    end if;
    insert into messaging.calendar_matches as m (provider_id, ref, google_id) values (p_provider, p_ref, p_google)
    on conflict (provider_id, ref) do update set google_id = excluded.google_id where m.google_id <> excluded.google_id;
    return found;
end $$;

-- The clinic's connection as its settings page shows it: nothing when there is none.
create or replace function messaging.calendar_state(p_provider uuid)
returns table (connected_at timestamptz, broken boolean, mine boolean) language sql stable security definer set search_path = messaging, pg_temp
as $$
    select l.connected_at, l.broken_at is not null, l.connected_by = messaging.app_user() from messaging.calendar_links l
     where messaging.app_user() is not null and messaging.sets_booking(p_provider) and l.provider_id = p_provider;
$$;

-- Where each person's busy times come from, for the settings page. google_id: only for whoever
-- connected the clinic's. own: a doctor there (p_there, as the API knows them now) uses their own,
-- and whether it still works; never which calendars, or how many.
create or replace function messaging.calendar_people(p_provider uuid, p_there uuid[])
returns table (ref uuid, matched boolean, google_id text, own text) language sql stable security definer set search_path = messaging, pg_temp
as $$
    select b.ref, m.ref is not null, case when l.connected_by = messaging.app_user() then m.google_id end,
           case when d.doctor_id is null then null when d.broken_at is null then 'on' else 'broken' end
      from messaging.booking_calendars b
      left join messaging.calendar_matches m on m.provider_id = b.provider_id and m.ref = b.ref
      left join messaging.calendar_links l on l.provider_id = m.provider_id
      left join messaging.doctor_calendars d on d.doctor_id = b.ref and cardinality(d.google_ids) > 0 and (b.ref = p_provider or b.ref = any (p_there))
     where messaging.app_user() is not null and messaging.sets_booking(p_provider) and b.provider_id = p_provider and b.archived_at is null
       and (m.ref is not null or d.doctor_id is not null);
$$;

-- The connection itself, for whoever made it: to list its calendars to them.
create or replace function messaging.calendar_token(p_provider uuid)
returns text language sql stable security definer set search_path = messaging, pg_temp
as $$
    select token from messaging.calendar_links
     where connected_by = messaging.app_user() and messaging.sets_booking(p_provider) and provider_id = p_provider;
$$;

-- Google refused the connection made at that moment. One made since is left alone.
create or replace function messaging.calendar_broken(p_provider uuid, p_connected_at timestamptz)
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    update messaging.calendar_links set broken_at = now()
     where messaging.app_user() is not null and provider_id = p_provider and broken_at is null
       -- The API's clock keeps thousandths of a second; the database keeps millionths.
       and date_trunc('milliseconds', connected_at) = date_trunc('milliseconds', p_connected_at);
$$;

-- ---------------------------------------------------------------- a doctor's own

-- Only that doctor (is_doctor()): a clinic that manages their listing can't connect, change or
-- take away their calendar.
-- Returns what it took the place of, as calendar_connect().
create or replace function messaging.doctor_calendar_connect(p_doctor uuid, p_token text, p_google_ids text[], p_account text default null)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    was messaging.doctor_calendars%rowtype;
begin
    if messaging.app_user() is null or not messaging.is_doctor(p_doctor) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    select * into was from messaging.doctor_calendars where doctor_id = p_doctor for update;
    insert into messaging.doctor_calendars (doctor_id, token, connected_by, google_ids, account) values (p_doctor, p_token, messaging.app_user(), p_google_ids, p_account)
    on conflict (doctor_id) do update
       set token = excluded.token, connected_by = excluded.connected_by, google_ids = excluded.google_ids, account = excluded.account, connected_at = clock_timestamp(), broken_at = null;
    return messaging.calendar_replaced(was.token, was.connected_by, was.account, p_account);
end $$;

-- As calendar_disconnect(). Also for a new owner of the listing: what someone else connected is theirs to end.
create or replace function messaging.doctor_calendar_disconnect(p_doctor uuid)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    was messaging.doctor_calendars%rowtype;
begin
    if messaging.app_user() is null or not messaging.is_doctor(p_doctor) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    delete from messaging.doctor_calendars where doctor_id = p_doctor returning * into was;
    if not found then
        return null;
    end if;
    return jsonb_build_object('token', was.token, 'last', not messaging.calendar_still_used(was.connected_by, was.account));
end $$;

-- One calendar counts as busy, or no longer. False: already so.
create or replace function messaging.doctor_calendar_choose(p_doctor uuid, p_google text, p_on boolean)
returns boolean language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    now_on boolean;
begin
    if messaging.app_user() is null or not messaging.is_doctor(p_doctor) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    select p_google = any (google_ids) into now_on from messaging.doctor_calendars
     where doctor_id = p_doctor and connected_by = messaging.app_user() for update;
    if not found or p_google is null or char_length(p_google) not between 1 and 320 then
        raise exception 'changed' using errcode = '55000';
    end if;
    if now_on = p_on then
        return false;
    end if;
    update messaging.doctor_calendars set google_ids = case when p_on then array_append(google_ids, p_google) else array_remove(google_ids, p_google) end
     where doctor_id = p_doctor;
    return true;
end $$;

-- The doctor's own connection, as their page shows it: which calendars count, and the connection
-- itself for the API to list them, only when they are the one who made it.
create or replace function messaging.doctor_calendar_state(p_doctor uuid)
returns table (connected_at timestamptz, broken boolean, mine boolean, google_ids text[], token text)
language sql stable security definer set search_path = messaging, pg_temp
as $$
    select d.connected_at, d.broken_at is not null, x.mine, case when x.mine then d.google_ids else '{}' end, case when x.mine then d.token end
      from messaging.doctor_calendars d cross join lateral (select d.connected_by = messaging.app_user() as mine) x
     where messaging.app_user() is not null and messaging.is_doctor(p_doctor) and d.doctor_id = p_doctor;
$$;

-- As calendar_broken().
create or replace function messaging.doctor_calendar_broken(p_doctor uuid, p_connected_at timestamptz)
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    update messaging.doctor_calendars set broken_at = now()
     where messaging.app_user() is not null and doctor_id = p_doctor and broken_at is null
       and date_trunc('milliseconds', connected_at) = date_trunc('milliseconds', p_connected_at);
$$;

-- ---------------------------------------------------------------- when they are busy

-- What the API needs to ask Google when a clinic's people are busy. Asked while answering a
-- patient too, so it is for anyone signed in; the API keeps it to itself, and a token means
-- nothing without the API's key. Only calendars in use that see one patient at a time.
-- p_there: the doctors who work there now, so a doctor who left is no longer looked up there.
create or replace function messaging.calendar_lookup(p_provider uuid, p_there uuid[])
returns table (personal boolean, owner uuid, token text, connected_at timestamptz, broken boolean, ref uuid, google_id text)
language sql stable security definer set search_path = messaging, pg_temp
as $$
    with cals as (
        select b.ref from messaging.booking_calendars b
         where messaging.app_user() is not null and b.provider_id = p_provider and b.archived_at is null and b.capacity = 1
    ), own as (
        select d.* from messaging.doctor_calendars d join cals c on c.ref = d.doctor_id
         where cardinality(d.google_ids) > 0 and (d.doctor_id = p_provider or d.doctor_id = any (p_there))
    )
    select true, o.doctor_id, o.token, o.connected_at, o.broken_at is not null, o.doctor_id, g
      from own o cross join lateral unnest(o.google_ids) g
    union all
    select false, l.provider_id, l.token, l.connected_at, l.broken_at is not null, m.ref, m.google_id
      from messaging.calendar_links l
      join messaging.calendar_matches m on m.provider_id = l.provider_id
      join cals c on c.ref = m.ref
     where l.provider_id = p_provider and not exists (select 1 from own o where o.doctor_id = m.ref);
$$;

-- ---------------------------------------------------------------- who sees what

-- Only through the functions above: none of these tables can be read.
alter table messaging.calendar_links   enable row level security;
alter table messaging.calendar_matches enable row level security;
alter table messaging.doctor_calendars enable row level security;
drop policy if exists calendar_links_select on messaging.calendar_links;
drop policy if exists calendar_matches_select on messaging.calendar_matches;
revoke all on messaging.calendar_links, messaging.calendar_matches, messaging.doctor_calendars from public, messaging_app;
revoke select (provider_id, connected_at, broken_at) on messaging.calendar_links from messaging_app;

revoke all on function
    messaging.calendar_still_used(uuid, text), messaging.calendar_replaced(text, uuid, text, text),
    messaging.calendar_connect(uuid, text, text[], text), messaging.calendar_disconnect(uuid), messaging.calendar_match(uuid, uuid, text),
    messaging.calendar_state(uuid), messaging.calendar_people(uuid, uuid[]), messaging.calendar_token(uuid), messaging.calendar_broken(uuid, timestamptz),
    messaging.doctor_calendar_connect(uuid, text, text[], text), messaging.doctor_calendar_disconnect(uuid), messaging.doctor_calendar_choose(uuid, text, boolean),
    messaging.doctor_calendar_state(uuid), messaging.doctor_calendar_broken(uuid, timestamptz),
    messaging.calendar_lookup(uuid, uuid[])
    from public;
-- calendar_still_used() and calendar_replaced() are for the functions above only.
grant execute on function
    messaging.calendar_connect(uuid, text, text[], text), messaging.calendar_disconnect(uuid), messaging.calendar_match(uuid, uuid, text),
    messaging.calendar_state(uuid), messaging.calendar_people(uuid, uuid[]), messaging.calendar_token(uuid), messaging.calendar_broken(uuid, timestamptz),
    messaging.doctor_calendar_connect(uuid, text, text[], text), messaging.doctor_calendar_disconnect(uuid), messaging.doctor_calendar_choose(uuid, text, boolean),
    messaging.doctor_calendar_state(uuid), messaging.doctor_calendar_broken(uuid, timestamptz),
    messaging.calendar_lookup(uuid, uuid[])
    to messaging_app;
