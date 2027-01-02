-- Live updates: open screens are told that something changed instead of asking every few seconds
-- (docs/appointments-architecture-plan.md, section 7).
--
--   changes    one row each time something an open screen shows is saved, written by triggers in the same
--              transaction: nothing is announced that didn't happen. Ids only, never what was written.
--   presence   who has a conversation open and who is typing in it. It was in one API server's memory; here
--              every server sees it. Seconds old, never a record of anything.
--
-- The API tells a screen "this conversation changed", and the screen asks for it the usual way, so who may
-- read what is still decided by the rules of 0001 and 0002. Neither table can be read by the API's role:
-- only through the functions below.
--
-- Safe to run twice. Needs 0002_appointments.sql.

-- ---------------------------------------------------------------- what changed

create table if not exists messaging.changes (
    id              bigint generated always as identity primary key,
    -- The transaction that saved it, for changes_since().
    xid             xid8 not null default pg_current_xact_id(),
    at              timestamptz not null default clock_timestamp(),
    provider_id     uuid not null,
    patient_user_id uuid not null,
    -- thread: messages, history, care team, status. appointment. read: somebody read a conversation.
    -- typing: a colleague started a reply.
    kind            text not null check (kind in ('thread', 'appointment', 'read', 'typing')),
    -- The conversation, except for an appointment (found by its clinic and patient).
    conversation_id uuid,
    -- The patient is not told, not even that something happened: a team note, closing, an urgent flag.
    clinic_only     boolean not null default false,
    -- read: whose reading it was, the only one told. typing: who is typing, the only one not told.
    user_id         uuid,
    constraint changes_conversation check ((conversation_id is null) = (kind = 'appointment')),
    constraint changes_user check ((user_id is not null) = (kind in ('read', 'typing')))
);
create index if not exists changes_xid_idx on messaging.changes (xid);
alter table messaging.changes enable row level security;

-- Every change committed since `p_seen` was taken, and what to ask with next time. By transaction and not
-- by id: two savings can finish in another order than they began, and "newer than the last id" would skip
-- the one that finished late. Each change comes exactly once. Without `p_seen`: the last 10 seconds.
create or replace function messaging.changes_since(p_seen pg_snapshot default null)
returns table (seen text, changes jsonb)
language sql stable security definer set search_path = messaging, pg_temp
as $$
    select pg_current_snapshot()::text,
           coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'clinic', c.provider_id, 'patient', c.patient_user_id,
                                                         'thread', c.conversation_id, 'clinicOnly', c.clinic_only, 'user', c.user_id) order by c.id)
                       from messaging.changes c
                      where case when p_seen is null then c.at > clock_timestamp() - interval '10 seconds'
                                 else c.xid >= pg_snapshot_xmin(p_seen) and not pg_visible_in_snapshot(c.xid, p_seen) end), '[]'::jsonb);
$$;

create or replace function messaging.tell_thread(p_conv uuid, p_clinic_only boolean, p_kind text default 'thread', p_user uuid default null)
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    insert into messaging.changes (provider_id, patient_user_id, kind, conversation_id, clinic_only, user_id)
    select c.provider_id, c.patient_user_id, p_kind, c.id, p_clinic_only, p_user from messaging.conversations c where c.id = p_conv;
$$;

create or replace function messaging.changed()
returns trigger language plpgsql security definer set search_path = messaging, pg_temp
as $$
begin
    case tg_table_name
        when 'messages' then perform messaging.tell_thread(new.conversation_id, new.team_only);
        -- The same kinds the patient can't read (conversation_events_select in 0001).
        when 'conversation_events' then perform messaging.tell_thread(new.conversation_id, new.kind in ('closed', 'reopened', 'flagged', 'unflagged', 'ask_done'));
        when 'read_markers' then perform messaging.tell_thread(new.conversation_id, false, 'read', new.user_id);
        when 'conversations' then
            -- Deleted, at the patient's request, or the patient changed the name they go by.
            insert into messaging.changes (provider_id, patient_user_id, kind, conversation_id) values (old.provider_id, old.patient_user_id, 'thread', old.id);
        when 'appointments' then
            if tg_op = 'DELETE' then
                new := old;
            end if;
            insert into messaging.changes (provider_id, patient_user_id, kind) values (new.provider_id, new.patient_user_id, 'appointment');
        -- The summary decides what the clinic is offered in the conversation ("Close: care finished").
        when 'summary_entries' then
            perform messaging.tell_thread(c.id, true) from messaging.patient_summaries s
              join messaging.conversations c on c.provider_id = s.provider_id and c.patient_user_id = s.patient_user_id where s.id = new.summary_id;
    end case;
    return null;
end $$;

drop trigger if exists messages_changed on messaging.messages;
create trigger messages_changed after insert on messaging.messages for each row execute function messaging.changed();
-- Taken back. An urgent flag is told by its event, to the clinic only.
drop trigger if exists messages_taken_back_changed on messaging.messages;
create trigger messages_taken_back_changed after update on messaging.messages
    for each row when (old.taken_back_at is distinct from new.taken_back_at) execute function messaging.changed();
drop trigger if exists conversation_events_changed on messaging.conversation_events;
create trigger conversation_events_changed after insert on messaging.conversation_events for each row execute function messaging.changed();
drop trigger if exists read_markers_changed on messaging.read_markers;
create trigger read_markers_changed after insert or update on messaging.read_markers for each row execute function messaging.changed();
drop trigger if exists conversations_renamed on messaging.conversations;
create trigger conversations_renamed after update on messaging.conversations
    for each row when (old.patient_display_name is distinct from new.patient_display_name) execute function messaging.changed();
drop trigger if exists conversations_deleted on messaging.conversations;
create trigger conversations_deleted after delete on messaging.conversations for each row execute function messaging.changed();
drop trigger if exists appointments_changed on messaging.appointments;
create trigger appointments_changed after insert or update or delete on messaging.appointments for each row execute function messaging.changed();
drop trigger if exists summary_entries_changed on messaging.summary_entries;
create trigger summary_entries_changed after insert on messaging.summary_entries for each row execute function messaging.changed();

-- ---------------------------------------------------------------- who is looking, who is typing

-- Not written to the log (unlogged): after a crash it starts empty, which only means nobody is known to be looking.
-- No foreign key: checking it would make an open screen wait for whoever is writing in that conversation.
create unlogged table if not exists messaging.presence (
    conversation_id uuid not null,
    user_id         uuid not null,
    side            text not null check (side in ('patient', 'clinic')),
    -- The listings they answer for there: the listing itself for its front desk, their own for a doctor.
    acts_for        uuid[] not null default '{}',
    -- Their screen last asked for the conversation's news: proof that they had it in view.
    seen_at         timestamptz,
    -- They have a live connection with it open. Only a hint: a laptop that was closed stays "open" for a while.
    open_until      timestamptz,
    typing_until    timestamptz,
    typing_name     text,
    primary key (conversation_id, user_id)
);
alter table messaging.presence enable row level security;

-- This person's screen has just asked for the conversation's news.
create or replace function messaging.note_seen(p_conv uuid, p_acts uuid[])
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    insert into messaging.presence as p (conversation_id, user_id, side, acts_for, seen_at)
    select c.id, messaging.app_user(), case when c.patient_user_id = messaging.app_user() then 'patient' else 'clinic' end, p_acts, clock_timestamp()
      from messaging.conversations c where c.id = p_conv and messaging.reads_thread(p_conv)
    on conflict (conversation_id, user_id) do update set side = excluded.side, acts_for = excluded.acts_for, seen_at = excluded.seen_at;
$$;

-- The conversations open on one API server's live connections: [{thread, user, side, actsFor}]. It repeats
-- this every 10 seconds, so those of a server that stopped are forgotten in 25. In a fixed order, so two
-- servers never wait for each other.
create or replace function messaging.note_open(p_open jsonb)
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    insert into messaging.presence as p (conversation_id, user_id, side, acts_for, open_until)
    select o.thread, o."user", o.side, o."actsFor", clock_timestamp() + interval '25 seconds'
      from jsonb_to_recordset(p_open) as o(thread uuid, "user" uuid, side text, "actsFor" uuid[]) order by 1, 2
    on conflict (conversation_id, user_id) do update set side = excluded.side, acts_for = excluded.acts_for, open_until = excluded.open_until;
$$;

-- Somebody on the clinic's side is typing a reply: it lasts 8 seconds and their screen says so every 3.
-- Colleagues' screens are told once, when it starts.
create or replace function messaging.note_typing(p_conv uuid, p_name text)
returns void language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    already boolean;
begin
    if not messaging.answers_thread(p_conv) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    select typing_until > clock_timestamp() into already from messaging.presence where conversation_id = p_conv and user_id = messaging.app_user();
    insert into messaging.presence (conversation_id, user_id, side, typing_until, typing_name)
    values (p_conv, messaging.app_user(), 'clinic', clock_timestamp() + interval '8 seconds', p_name)
    on conflict (conversation_id, user_id) do update set typing_until = excluded.typing_until, typing_name = excluded.typing_name;
    if already is not true then
        perform messaging.tell_thread(p_conv, true, 'typing', messaging.app_user());
    end if;
end $$;

create or replace function messaging.stopped_typing(p_conv uuid)
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    update messaging.presence set typing_until = null, typing_name = null
     where conversation_id = p_conv and user_id = messaging.app_user() and typing_until is not null;
$$;

-- The others typing there (null: a colleague with no name on their account). Nobody, for the patient.
create or replace function messaging.typing_others(p_conv uuid)
returns setof text language sql stable security definer set search_path = messaging, pg_temp
as $$
    select p.typing_name from messaging.presence p
     where p.conversation_id = p_conv and p.user_id <> messaging.app_user() and p.typing_until > clock_timestamp()
       and messaging.answers_thread(p_conv)
     order by p.user_id;
$$;

-- Whether somebody on that side seems to have it open (with `p_listing`, somebody who answers for it there).
create or replace function messaging.seems_open(p_conv uuid, p_side text, p_listing uuid default null)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select exists (select 1 from messaging.presence p
                    where p.conversation_id = p_conv and p.side = p_side and (p_listing is null or p_listing = any (p.acts_for))
                      and (p.open_until > clock_timestamp() or p.seen_at > clock_timestamp() - interval '12 seconds'));
$$;

-- Whether one of them has really had it in view since then.
create or replace function messaging.seen_since(p_conv uuid, p_side text, p_listing uuid, p_since timestamptz)
returns boolean language sql stable security definer set search_path = messaging, pg_temp
as $$
    select exists (select 1 from messaging.presence p
                    where p.conversation_id = p_conv and p.side = p_side and (p_listing is null or p_listing = any (p.acts_for)) and p.seen_at > p_since);
$$;

-- Both are of use for seconds. Run every hour; returns how many changes went.
create or replace function messaging.forget_old_changes()
returns integer language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    n integer;
begin
    delete from messaging.presence where greatest(seen_at, open_until, typing_until, '-infinity') < clock_timestamp() - interval '1 hour';
    delete from messaging.changes where at < clock_timestamp() - interval '1 hour';
    get diagnostics n = row_count;
    return n;
end $$;

-- changed() and tell_thread() are for the triggers and functions above only.
revoke all on function messaging.changes_since(pg_snapshot), messaging.tell_thread(uuid, boolean, text, uuid), messaging.changed(),
    messaging.note_seen(uuid, uuid[]), messaging.note_open(jsonb), messaging.note_typing(uuid, text),
    messaging.stopped_typing(uuid), messaging.typing_others(uuid), messaging.seems_open(uuid, text, uuid),
    messaging.seen_since(uuid, text, uuid, timestamptz), messaging.forget_old_changes() from public;
grant execute on function messaging.changes_since(pg_snapshot), messaging.note_seen(uuid, uuid[]), messaging.note_open(jsonb),
    messaging.note_typing(uuid, text), messaging.stopped_typing(uuid), messaging.typing_others(uuid),
    messaging.seems_open(uuid, text, uuid), messaging.seen_since(uuid, text, uuid, timestamptz), messaging.forget_old_changes() to messaging_app;
