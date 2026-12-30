-- A clinic's Google Calendar, read for one thing: when its people are busy (ADR 0026).
--
-- Kept here: the connection (encrypted by the API; its key is never in the database) and which
-- Google calendar belongs to which doctor or department. Never kept: a busy time, or anything
-- about an event. Nothing of ours is written to Google.
--
-- Safe to run twice. Needs 0002_appointments.sql.

create table if not exists messaging.calendar_links (
    provider_id   uuid primary key references messaging.booking_settings (provider_id) on delete cascade,
    -- What lets the API ask Google, encrypted for this clinic alone (AES-256-GCM).
    token         text not null check (char_length(token) between 20 and 4096),
    connected_by  uuid not null,
    connected_at  timestamptz not null default clock_timestamp(),
    -- Google no longer accepts it (access taken back, or expired): someone has to connect again.
    broken_at     timestamptz
);

create table if not exists messaging.calendar_matches (
    provider_id  uuid not null references messaging.calendar_links (provider_id) on delete cascade,
    ref          uuid not null,
    -- Google's id for the calendar. A person's own is their e-mail address, so patients never see it.
    google_id    text not null check (char_length(google_id) between 1 and 320),
    primary key (provider_id, ref),
    foreign key (provider_id, ref) references messaging.booking_calendars (provider_id, ref) on delete cascade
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
    'access.refused'));

-- Connect, or connect again: what was matched before stays matched.
create or replace function messaging.calendar_connect(p_provider uuid, p_token text)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    if messaging.app_user() is null or not messaging.sets_booking(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    insert into messaging.calendar_links as l (provider_id, token, connected_by) values (p_provider, p_token, messaging.app_user())
    on conflict (provider_id) do update
       set token = excluded.token, connected_by = excluded.connected_by, connected_at = clock_timestamp(), broken_at = null;
end $$;

-- Take the connection and its matches away. Returns what was kept, so the API can tell Google
-- too; null when there was none.
create or replace function messaging.calendar_disconnect(p_provider uuid)
returns text language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    was text;
begin
    if messaging.app_user() is null or not messaging.sets_booking(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    delete from messaging.calendar_links where provider_id = p_provider returning token into was;
    return was;
end $$;

-- Which Google calendar is one doctor's, department's or the clinic's own. null: none. One at a
-- time, so two people matching different doctors never undo each other. False: already so.
create or replace function messaging.calendar_match(p_provider uuid, p_ref uuid, p_google text)
returns boolean language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    if messaging.app_user() is null or not messaging.sets_booking(p_provider) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    perform 1 from messaging.calendar_links where provider_id = p_provider for share;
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

-- What the API needs to ask Google when a clinic's people are busy. Asked while answering a
-- patient too, so it is for anyone signed in; the API keeps it to itself, and the token means
-- nothing without the API's key. Only calendars in use that see one patient at a time.
create or replace function messaging.calendar_lookup(p_provider uuid)
returns table (token text, connected_at timestamptz, broken boolean, ref uuid, google_id text)
language sql stable security definer set search_path = messaging, pg_temp
as $$
    select l.token, l.connected_at, l.broken_at is not null, m.ref, m.google_id
      from messaging.calendar_links l
      join messaging.calendar_matches m on m.provider_id = l.provider_id
      join messaging.booking_calendars b on b.provider_id = m.provider_id and b.ref = m.ref
     where messaging.app_user() is not null and l.provider_id = p_provider and b.archived_at is null and b.capacity = 1;
$$;

-- The connection itself, for whoever keeps the clinic's settings: to list its calendars to them.
create or replace function messaging.calendar_token(p_provider uuid)
returns text language sql stable security definer set search_path = messaging, pg_temp
as $$
    select token from messaging.calendar_links
     where messaging.app_user() is not null and messaging.sets_booking(p_provider) and provider_id = p_provider;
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

-- ---------------------------------------------------------------- who sees what

alter table messaging.calendar_links   enable row level security;
alter table messaging.calendar_matches enable row level security;

drop policy if exists calendar_links_select on messaging.calendar_links;
create policy calendar_links_select on messaging.calendar_links for select to messaging_app using (messaging.sets_booking(provider_id));
drop policy if exists calendar_matches_select on messaging.calendar_matches;
create policy calendar_matches_select on messaging.calendar_matches for select to messaging_app using (messaging.sets_booking(provider_id));

revoke all on messaging.calendar_links, messaging.calendar_matches from public, messaging_app;
-- Whether it is connected and still works; the token only through the functions above.
grant select (provider_id, connected_at, broken_at) on messaging.calendar_links to messaging_app;
grant select on messaging.calendar_matches to messaging_app;

revoke all on function
    messaging.calendar_connect(uuid, text), messaging.calendar_disconnect(uuid), messaging.calendar_match(uuid, uuid, text),
    messaging.calendar_lookup(uuid), messaging.calendar_token(uuid), messaging.calendar_broken(uuid, timestamptz)
    from public;
grant execute on function
    messaging.calendar_connect(uuid, text), messaging.calendar_disconnect(uuid), messaging.calendar_match(uuid, uuid, text),
    messaging.calendar_lookup(uuid), messaging.calendar_token(uuid), messaging.calendar_broken(uuid, timestamptz)
    to messaging_app;
