-- The clinic's calendar, second version (docs/appointments-architecture-plan.md, step 4): what its screens ask
-- that 0008 can't answer. No clinic uses it yet.
--
-- Finding a patient   by part of a name, a phone or an e-mail, among the clinic's own: whoever it booked or wrote
--                     down, and whoever writes to it. The team finds everyone's, a doctor those who are theirs.
--                     Nobody is ever found who only uses MedSociety with another clinic
-- To book again       who cancelled or didn't come, and has no new date
-- visit_views         who looked at which appointments, and when. Ids only
--
-- Safe to run twice. Needs 0009_hours_and_services.sql.

-- ---------------------------------------------------------------- finding a patient

-- As fold() in the API's name-search.ts: accents and case don't matter.
create or replace function messaging.folded(p_text text)
returns text language sql immutable strict parallel safe
as $$ select lower(regexp_replace(normalize(p_text, NFD), '[\u0300-\u036f]', '', 'g')) $$;

alter table messaging.patients add column if not exists search_name  text generated always as (messaging.folded(name)) stored;
alter table messaging.patients add column if not exists phone_digits text generated always as (regexp_replace(phone, '[^0-9]', '', 'g')) stored;
create index if not exists patients_name_idx on messaging.patients (provider_id, search_name);

-- p_by: 'name' (any part of it, or of their e-mail before the @), 'phone' (digits), 'email', or 'same' (the whole name).
create or replace function messaging.is_like(p messaging.patients, p_by text, p_text text)
returns boolean language sql immutable
as $$
    select case p_by when 'name' then strpos(p.search_name, p_text) > 0 or strpos(split_part(lower(p.email), '@', 1), p_text) > 0
                     when 'phone' then strpos(p.phone_digits, p_text) > 0
                     when 'email' then strpos(lower(p.email), p_text) > 0
                     when 'same' then p.search_name = p_text else false end;
$$;

-- Whom the clinic can book for, a page at a time, by name. `patient` is null for someone who writes to the clinic and has never
-- had an appointment there (patient_of_account() gives them a row). `alike`: somebody else here has the same name.
-- p_born, with 'same': only those born that day, or with no date of birth yet.
create or replace function messaging.find_patients(p_provider uuid, p_by text, p_text text, p_born date, p_limit integer, p_skip integer)
returns table (patient uuid, account uuid, name text, phone text, email text, born date, last_visit timestamptz, next_visit timestamptz, alike boolean)
language sql stable security definer set search_path = messaging, pg_temp set jit = off
as $$
    with asking as (
        select messaging.app_user() as me, messaging.is_team(p_provider) as team where messaging.runs_appointments(p_provider) and p_text <> ''),
    here as (
        select p.id, p.user_id, p.name, p.phone, p.email, p.born, p.search_name from asking a cross join messaging.patients p
         where p.provider_id = p_provider and p.user_id is distinct from a.me and messaging.is_like(p, p_by, p_text)
           and (p_by <> 'same' or p_born is null or p.born is null or p.born = p_born)
           and (a.team or messaging.knows_patient(p.provider_id, p.id, p.user_id, p.created_by))
        union all
        select null, c.patient_user_id, c.patient_display_name, null, null, null, f.n from asking a cross join messaging.conversations c
         cross join lateral (select messaging.folded(c.patient_display_name) as n) f
         where c.provider_id = p_provider and c.patient_user_id <> a.me and ((p_by = 'name' and strpos(f.n, p_text) > 0) or (p_by = 'same' and f.n = p_text))
           and not exists (select 1 from messaging.patients x where x.provider_id = p_provider and x.user_id = c.patient_user_id)),
    page as (select * from here order by search_name, id, user_id limit p_limit offset p_skip)
    select p.id, p.user_id, p.name, p.phone, p.email, p.born,
           (select max(v.starts_at) from messaging.visits v where v.patient_id = p.id and v.status = 'confirmed' and v.starts_at <= now()),
           (select min(v.starts_at) from messaging.visits v where v.patient_id = p.id and v.status = 'confirmed' and v.starts_at > now()),
           exists (select 1 from messaging.patients q where q.provider_id = p_provider and q.search_name = p.search_name and q.id is distinct from p.id
                      and (a.team or messaging.knows_patient(q.provider_id, q.id, q.user_id, q.created_by)))
           or exists (select 1 from messaging.conversations c where c.provider_id = p_provider and c.patient_user_id is distinct from p.user_id and messaging.folded(c.patient_display_name) = p.search_name
                         and not exists (select 1 from messaging.patients x where x.provider_id = p_provider and x.user_id = c.patient_user_id))
      from page p cross join asking a order by p.search_name, p.id, p.user_id;
$$;

-- All of them, for a search among appointments.
create or replace function messaging.patients_like(p_provider uuid, p_by text, p_text text)
returns uuid[] language sql stable security definer set search_path = messaging, pg_temp set jit = off
as $$
    with asking as (select messaging.is_team(p_provider) as team where messaging.runs_appointments(p_provider) and p_text <> '')
    select coalesce(array_agg(p.id), '{}') from asking a cross join messaging.patients p
     where p.provider_id = p_provider and messaging.is_like(p, p_by, p_text) and (a.team or messaging.knows_patient(p.provider_id, p.id, p.user_id, p.created_by));
$$;

-- Someone who writes to the clinic, as a patient it can book for.
create or replace function messaging.patient_of_account(p_provider uuid, p_account uuid)
returns uuid language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    pid uuid;
begin
    if messaging.app_user() is null or p_account = messaging.app_user() or not messaging.runs_appointments(p_provider)
       or not exists (select 1 from messaging.conversations where provider_id = p_provider and patient_user_id = p_account) then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    -- Not while their information is being deleted: it would be a new trace of them.
    perform messaging.lock_patient(p_account);
    insert into messaging.patients (provider_id, user_id, name, created_by)
    select p_provider, p_account, c.patient_display_name, messaging.app_user() from messaging.conversations c where c.provider_id = p_provider and c.patient_user_id = p_account
    on conflict (provider_id, user_id) where user_id is not null do nothing;
    select id into pid from messaging.patients where provider_id = p_provider and user_id = p_account;
    if pid is null then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    return pid;
end $$;

-- ---------------------------------------------------------------- requests

-- Waiting for this person's answer: the team, all of them; a doctor, those that are or could be theirs.
create or replace function messaging.waiting_visits(p_provider uuid)
returns setof uuid language sql stable security definer set search_path = messaging, pg_temp
as $$
    select v.id from messaging.visits v
     where v.provider_id = p_provider and v.status = 'requested' and messaging.runs_appointments(p_provider) and v.patient_id <> all (messaging.my_patient_ids())
       and exists (select 1 from messaging.visit_choices c where c.visit_id = v.id and c.starts_at > now())
       and (messaging.is_team(p_provider) or messaging.is_my_visit(v));
$$;

-- Who is free at each time of a request, of those this person books for.
create or replace function messaging.who_can(p_visit uuid)
returns table ("position" smallint, calendar uuid) language sql stable security definer set search_path = messaging, pg_temp set jit = off
as $$
    select c.position, d.calendar_id from messaging.visits v
      join messaging.visit_choices c on c.visit_id = v.id and c.starts_at > now()
      join messaging.service_calendars d on d.provider_id = v.provider_id and d.service_id = v.service_id and (c.calendar_id is null or c.calendar_id = d.calendar_id)
     where v.id = p_visit and v.status = 'requested' and (messaging.is_team(v.provider_id) or messaging.is_my_visit(v)) and messaging.keeps_calendar(v.provider_id, d.calendar_id)
       and messaging.time_state(v.provider_id, v.service_id, d.calendar_id, c.starts_at, v.minutes, v.gap_minutes, v.moves_id) = 'free';
$$;

-- ---------------------------------------------------------------- to book again

-- "They don't want a new date."
alter table messaging.visits add column if not exists let_go_at timestamptz;
-- Where it stands in the history: when it was called off, or else when it was.
alter table messaging.visits add column if not exists sorted_at timestamptz generated always as (case when status = 'cancelled' then updated_at else starts_at end) stored;
create index if not exists visits_history_idx on messaging.visits (provider_id, status, sorted_at desc, id desc);

-- Whether n is somebody's new date after v, which was called off or missed: still ahead, later than it was, or since
-- then. An earlier one that stood all along counts only when it was for the same.
create or replace function messaging.is_new_date(n messaging.visits, v messaging.visits)
returns boolean language sql stable
as $$ select n.status = 'confirmed' and (n.starts_at > now() or n.starts_at > v.starts_at or (n.starts_at > v.sorted_at and (n.created_at > v.sorted_at or n.service_id = v.service_id))) $$;

-- Who cancelled or didn't come in the last year, and has no new date: the last one of each. Newest first, from p_before on.
-- Nobody whose information is being deleted: they can't be booked.
create or replace function messaging.book_again(p_provider uuid, p_calendar uuid, p_service uuid, p_patients uuid[], p_before timestamptz, p_before_id uuid, p_limit integer)
returns table (id uuid, sorted_at timestamptz) language sql stable security definer set search_path = messaging, pg_temp set jit = off
as $$
    select v.id, v.sorted_at from messaging.visits v
     where messaging.runs_appointments(p_provider) and v.provider_id = p_provider and v.status in ('cancelled', 'no_show') and v.sorted_at > now() - interval '1 year'
       and v.number is not null and v.let_go_at is null and v.patient_id <> all (messaging.my_patient_ids())
       and (messaging.is_team(p_provider) or messaging.is_linked_doctor(p_provider, v.calendar_id))
       and (p_calendar is null or v.calendar_id = p_calendar) and (p_service is null or v.service_id = p_service) and (p_patients is null or v.patient_id in (select unnest(p_patients)))
       and (p_before is null or (v.sorted_at, v.id) < (p_before, p_before_id))
       and not exists (select 1 from messaging.visits n where n.patient_id = v.patient_id and n.id <> v.id and (
                messaging.is_new_date(n, v)
             or (n.status = 'requested' and exists (select 1 from messaging.visit_choices c where c.visit_id = n.id and c.starts_at > now()))
             or (n.status in ('cancelled', 'no_show') and n.number is not null and (n.sorted_at, n.id) > (v.sorted_at, v.id))))
       and not exists (select 1 from messaging.patients p join messaging.erasure_requests r on r.user_id = p.user_id and r.cancelled_at is null and r.completed_at is null where p.id = v.patient_id)
     order by v.sorted_at desc, v.id desc limit p_limit;
$$;

-- Off that list, or (p_back) on it again. The patient isn't told.
create or replace function messaging.let_go(p_id uuid, p_back boolean default false)
returns jsonb language plpgsql security definer set search_path = messaging, pg_temp
as $$
declare
    v messaging.visits%rowtype := messaging.visit_of_clinic(p_id);
begin
    if v.status not in ('cancelled', 'no_show') then
        raise exception 'changed' using errcode = '55000';
    end if;
    if (v.let_go_at is null) = p_back then
        return jsonb_build_object('id', v.id, 'changed', false);
    end if;
    update messaging.visits set let_go_at = case when p_back then null else now() end where id = v.id;
    insert into messaging.changes (provider_id, patient_user_id, kind, visit_id, clinic_only)
    select v.provider_id, p.user_id, 'visit', v.id, true from messaging.patients p where p.id = v.patient_id;
    return jsonb_build_object('id', v.id, 'changed', true);
end $$;

-- ---------------------------------------------------------------- Google Calendar

-- As calendar_lookup() in 0003, for the people set up in 0008: a doctor's own calendar first, else the one the clinic chose for them.
create or replace function messaging.people_lookup(p_provider uuid, p_there uuid[])
returns table (personal boolean, owner uuid, token text, connected_at timestamptz, broken boolean, ref uuid, google_id text)
language sql stable security definer set search_path = messaging, pg_temp
as $$
    with cals as (
        select c.calendar_id as ref from messaging.calendars c where messaging.app_user() is not null and c.provider_id = p_provider and c.archived_at is null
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

-- ---------------------------------------------------------------- who looked

-- Not in audit_log, for the reason visit_steps isn't (0008). A row is one look: the appointments in it that this
-- person hadn't been shown in the last hour.
create table if not exists messaging.visit_views (
    id           bigint generated always as identity primary key,
    actor        uuid not null,
    provider_id  uuid not null,
    visits       uuid[] not null check (cardinality(visits) > 0),
    request_id   text not null,
    at           timestamptz not null default now()
);
create index if not exists visit_views_actor_idx on messaging.visit_views (actor, at);
alter table messaging.visit_views enable row level security;
revoke all on messaging.visit_views from public, messaging_app;

create or replace function messaging.audit_visits(p_provider uuid, p_ids uuid[], p_request text)
returns void language sql security definer set search_path = messaging, pg_temp
as $$
    insert into messaging.visit_views (actor, provider_id, visits, request_id)
    select messaging.app_user(), p_provider, array_agg(x.id), p_request
      from (select unnest(p_ids) as id
            except select unnest(w.visits) from messaging.visit_views w where w.actor = messaging.app_user() and w.at > now() - interval '1 hour') x
     where messaging.runs_appointments(p_provider)
    having count(*) > 0;
$$;

revoke all on function
    messaging.folded(text), messaging.is_like(messaging.patients, text, text), messaging.is_new_date(messaging.visits, messaging.visits), messaging.find_patients(uuid, text, text, date, integer, integer), messaging.patients_like(uuid, text, text),
    messaging.patient_of_account(uuid, uuid), messaging.waiting_visits(uuid), messaging.who_can(uuid), messaging.book_again(uuid, uuid, uuid, uuid[], timestamptz, uuid, integer),
    messaging.let_go(uuid, boolean), messaging.people_lookup(uuid, uuid[]), messaging.audit_visits(uuid, uuid[], text)
    from public;
grant execute on function
    messaging.is_new_date(messaging.visits, messaging.visits), messaging.find_patients(uuid, text, text, date, integer, integer), messaging.patients_like(uuid, text, text),
    messaging.patient_of_account(uuid, uuid), messaging.waiting_visits(uuid), messaging.who_can(uuid), messaging.book_again(uuid, uuid, uuid, uuid[], timestamptz, uuid, integer),
    messaging.let_go(uuid, boolean), messaging.people_lookup(uuid, uuid[]), messaging.audit_visits(uuid, uuid[], text)
    to messaging_app;
