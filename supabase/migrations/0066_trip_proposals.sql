-- AI trip planner (docs/roadmap/ai-trip-planner.md): a proposal is a list of
-- changes to a trip that an AI suggested, which the traveller accepts in whole
-- or in part. Nothing here books or pays for anything.
--
--   trip_proposals      one proposal: for an existing trip (trip_id) or for a
--                       new one (trip_id null, new_trip holds its city and dates).
--                       `ops` is the validated list of changes, made by the
--                       server (api/agent.ts route=trip-plan) or an MCP client
--                       acting for the signed-in traveller. The traveller's
--                       typed request is NOT stored.
--   trip_items.proposal_id   the proposal an item came from ("From the AI plan").
--   apply_trip_proposal(p_id, p_ops)   writes the chosen changes in one go, as
--                       the caller (security invoker), so the trips and
--                       trip_items policies decide exactly as for a typed-in
--                       change. Only typed-in items can be changed or removed;
--                       booked, requested and clinic-confirmed items never.
--
-- Needs 0062-0065. Re-runnable.

create table if not exists public.trip_proposals (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
    trip_id     uuid references public.trips (id) on delete cascade,
    via         text not null default 'site' check (via in ('site', 'mcp')),
    region      text check (region in ('sandiego-tijuana', 'elpaso-juarez')),
    new_trip    jsonb,
    ops         jsonb not null default '[]'::jsonb check (jsonb_typeof(ops) = 'array' and jsonb_array_length(ops) <= 60),
    summary     text not null default '' check (char_length(summary) <= 600),
    status      text not null default 'pending' check (status in ('pending', 'applied', 'dismissed')),
    created_at  timestamptz not null default now(),
    applied_at  timestamptz,
    check (trip_id is not null or new_trip is not null),
    check (pg_column_size(ops) <= 60000)
);

create index if not exists trip_proposals_user on public.trip_proposals (user_id, created_at desc);
create index if not exists trip_proposals_trip on public.trip_proposals (trip_id, created_at desc) where trip_id is not null;

alter table public.trip_items add column if not exists proposal_id uuid references public.trip_proposals (id) on delete set null;

-- At most 20 proposals a day per person (each one is a paid model call), and
-- only pending ones can change; an applied proposal keeps its record.
create or replace function public.trip_proposals_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if tg_op = 'INSERT' then
        if (select count(*) from public.trip_proposals
             where user_id = new.user_id and created_at > now() - interval '1 day') >= 20 then
            raise exception 'too many proposals today' using errcode = 'check_violation';
        end if;
        new.status := 'pending';
        new.applied_at := null;
        new.created_at := now();
    else
        if old.status <> 'pending' then
            raise exception 'this proposal is closed' using errcode = 'check_violation';
        end if;
        -- Only the status (and, on applying a new-trip proposal, the trip it made) may change.
        new.user_id := old.user_id; new.via := old.via; new.ops := old.ops; new.new_trip := old.new_trip;
        new.summary := old.summary; new.region := old.region; new.created_at := old.created_at;
        if old.trip_id is not null then new.trip_id := old.trip_id; end if;
    end if;
    return new;
end
$$;

-- Trigger-only: nobody needs to call it (triggers fire without the EXECUTE check).
revoke all on function public.trip_proposals_guard() from public, anon, authenticated;

drop trigger if exists trip_proposals_guard on public.trip_proposals;
create trigger trip_proposals_guard before insert or update on public.trip_proposals
    for each row execute function public.trip_proposals_guard();

alter table public.trip_proposals enable row level security;
revoke all on public.trip_proposals from public, anon, authenticated;
grant select, insert, update, delete on public.trip_proposals to authenticated;
grant all on public.trip_proposals to service_role;

-- The person who asked sees theirs; everyone who can edit the trip sees its proposals.
drop policy if exists trip_proposals_read on public.trip_proposals;
create policy trip_proposals_read on public.trip_proposals for select to authenticated
    using (user_id = (select auth.uid()) or (trip_id is not null and public.can_edit_trip(trip_id)));
drop policy if exists trip_proposals_insert on public.trip_proposals;
create policy trip_proposals_insert on public.trip_proposals for insert to authenticated
    with check (user_id = (select auth.uid()) and (trip_id is null or public.can_edit_trip(trip_id)));
drop policy if exists trip_proposals_update on public.trip_proposals;
create policy trip_proposals_update on public.trip_proposals for update to authenticated
    using (user_id = (select auth.uid()) or (trip_id is not null and public.can_edit_trip(trip_id)))
    with check (user_id = (select auth.uid()) or (trip_id is not null and public.can_edit_trip(trip_id)));
drop policy if exists trip_proposals_delete on public.trip_proposals;
create policy trip_proposals_delete on public.trip_proposals for delete to authenticated
    using (user_id = (select auth.uid()));

-- How many proposals the caller has made in the last day (the server checks this before calling the model).
create or replace function public.my_trip_proposals_today()
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
    select count(*)::integer from public.trip_proposals
     where user_id = (select auth.uid()) and created_at > now() - interval '1 day'
$$;

/*
 * Applies the chosen changes of a pending proposal. p_ops are 0-based indexes
 * into ops; null means all. Returns the trip's id (new when the proposal was
 * for a new trip). Runs as the caller: a companion may add and change items
 * but not the trip's dates, exactly as on the trip page.
 *
 * An op is one of
 *   {"op":"add",    "item":{kind,on_day,at_time,until_day,until_time,title,place,notes,provider_id}}
 *   {"op":"update", "item_id":uuid, "patch":{on_day,at_time,until_day,until_time,title,place,notes}}
 *   {"op":"remove", "item_id":uuid}
 *   {"op":"dates",  "starts_on":date, "ends_on":date}
 */
create or replace function public.apply_trip_proposal(p_id uuid, p_ops integer[] default null)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
    p public.trip_proposals;
    v_trip uuid;
    op jsonb;
    it jsonb;
    i integer;
    n integer;
begin
    select * into p from public.trip_proposals where id = p_id for update;
    if not found then raise exception 'no such proposal' using errcode = 'no_data_found'; end if;
    if p.status <> 'pending' then raise exception 'this proposal is closed' using errcode = 'check_violation'; end if;

    v_trip := p.trip_id;
    if v_trip is null then
        insert into public.trips (name, region, starts_on, ends_on)
        values (left(coalesce(nullif(btrim(p.new_trip->>'name'), ''), 'Trip'), 80),
                coalesce(p.new_trip->>'region', p.region),
                (p.new_trip->>'starts_on')::date, (p.new_trip->>'ends_on')::date)
        returning id into v_trip;
    end if;

    for i in 0 .. jsonb_array_length(p.ops) - 1 loop
        continue when p_ops is not null and not (i = any (p_ops));
        op := p.ops->i;
        case op->>'op'
        when 'add' then
            it := op->'item';
            insert into public.trip_items (trip_id, kind, source, provider_id, on_day, at_time, until_day, until_time, title, place, notes, proposal_id)
            values (v_trip, it->>'kind', 'manual', nullif(it->>'provider_id', '')::uuid,
                    (it->>'on_day')::date, nullif(it->>'at_time', '')::time,
                    nullif(it->>'until_day', '')::date, nullif(it->>'until_time', '')::time,
                    left(coalesce(it->>'title', ''), 120), left(coalesce(it->>'place', ''), 200),
                    left(coalesce(it->>'notes', ''), 1000), p.id);
        when 'update' then
            it := op->'patch';
            update public.trip_items x set
                on_day     = case when it ? 'on_day' then (it->>'on_day')::date else x.on_day end,
                at_time    = case when it ? 'at_time' then nullif(it->>'at_time', '')::time else x.at_time end,
                until_day  = case when it ? 'until_day' then nullif(it->>'until_day', '')::date else x.until_day end,
                until_time = case when it ? 'until_time' then nullif(it->>'until_time', '')::time else x.until_time end,
                title      = case when it ? 'title' then left(it->>'title', 120) else x.title end,
                place      = case when it ? 'place' then left(it->>'place', 200) else x.place end,
                notes      = case when it ? 'notes' then left(it->>'notes', 1000) else x.notes end
             where x.id = (op->>'item_id')::uuid and x.trip_id = v_trip and x.source = 'manual';
            get diagnostics n = row_count;
            if n = 0 then raise exception 'change % is for an item that cannot be changed', i using errcode = 'check_violation'; end if;
        when 'remove' then
            delete from public.trip_items x where x.id = (op->>'item_id')::uuid and x.trip_id = v_trip and x.source = 'manual';
            get diagnostics n = row_count;
            if n = 0 then raise exception 'change % is for an item that cannot be removed', i using errcode = 'check_violation'; end if;
        when 'dates' then
            update public.trips set starts_on = (op->>'starts_on')::date, ends_on = (op->>'ends_on')::date where id = v_trip;
            get diagnostics n = row_count;
            if n = 0 then raise exception 'only the owner can change the trip dates' using errcode = 'insufficient_privilege'; end if;
        else
            raise exception 'unknown change %', i using errcode = 'check_violation';
        end case;
    end loop;

    update public.trip_proposals set status = 'applied', applied_at = now(), trip_id = v_trip where id = p.id;
    return v_trip;
end
$$;

revoke all on function public.apply_trip_proposal(uuid, integer[]), public.my_trip_proposals_today() from public, anon;
grant execute on function public.apply_trip_proposal(uuid, integer[]), public.my_trip_proposals_today() to authenticated;

notify pgrst, 'reload schema';
