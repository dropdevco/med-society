-- The 5-minute directory refresh does nothing when no listing changed.
--
-- refresh_directory_snapshot (0057) rebuilt the JSON of all 12,600 listings every
-- 5 minutes, only to find it equal to the stored copy: about half of all the
-- database's query time since July, and enough memory traffic to push other data
-- out (see 0077). Listings change on few of those runs.
--
-- Now every statement that writes to public.providers leaves a row in
-- public.directory_changes, and the refresh rebuilds only when it finds one.
-- provider_list reads no other table. If it ever joins another one, that table
-- needs the same trigger.
--
--   * Edits still show within 5 minutes, as before.
--   * An hourly full rebuild covers what a trigger cannot see, such as a new
--     definition of provider_list. To apply one at once after such a migration:
--     select public.refresh_directory_snapshot(true);
--   * checked_at still moves on every run; the API reads it to know the copy is
--     being looked after.
--
-- Rollback: drop trigger directory_changes_note on public.providers;
--   drop trigger directory_changes_note_truncate on public.providers;
--   drop function public.note_directory_change();
--   select cron.unschedule('refresh-directory-snapshot-full');
--   drop function public.refresh_directory_snapshot(boolean); drop table public.directory_changes;
--   then re-run refresh_directory_snapshot, its comment and its revoke from 0057.

-- One row per writing statement rather than one flag: a shared flag would make
-- two people saving at once wait for each other.
create table public.directory_changes (
    id bigint generated always as identity primary key,
    at timestamptz not null default now()
);
comment on table public.directory_changes is
    'Writes to providers not yet in directory_snapshot. Filled by a trigger, emptied by refresh_directory_snapshot(). Migration 0079.';
alter table public.directory_changes enable row level security;
revoke all on public.directory_changes from public, anon, authenticated;

create function public.note_directory_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    insert into public.directory_changes default values;
    return null;
end $$;
revoke all on function public.note_directory_change() from public, anon, authenticated;

create trigger directory_changes_note
    after insert or update or delete on public.providers
    for each statement execute function public.note_directory_change();
create trigger directory_changes_note_truncate
    after truncate on public.providers
    for each statement execute function public.note_directory_change();

-- So the first run after this migration rebuilds.
insert into public.directory_changes default values;

drop function public.refresh_directory_snapshot();

create function public.refresh_directory_snapshot(p_full boolean default false)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    changed integer;
    noted   integer;
    stamp   timestamptz := clock_timestamp();
begin
    -- One rebuild at a time; a run that finds another in progress skips.
    if not pg_try_advisory_xact_lock(hashtext('public.refresh_directory_snapshot')) then
        return -1;
    end if;

    -- Before reading the listings, never after: a write that commits in between is
    -- either in the rows read below or keeps its note for the next run. If this run
    -- fails, the notes come back with it.
    delete from public.directory_changes;
    get diagnostics noted = row_count;

    if noted = 0 and not p_full and exists (select from public.directory_snapshot) then
        update public.directory_snapshot set checked_at = stamp;
        return 0;
    end if;

    with regions as (
        select distinct region from public.provider_list where region is not null
    ), slots as (
        select r.region, g.part::smallint as part
        from regions r cross join generate_series(0, 7) g(part)
    ), built as (
        select v.region,
               ((position(left(v.id::text, 1) in '0123456789abcdef') - 1) / 2)::smallint as part,
               jsonb_agg(to_jsonb(v) order by v.id) as rows
        from public.provider_list v
        where v.region is not null
        group by 1, 2
    ), fresh as (
        select s.region, s.part, coalesce(b.rows, '[]'::jsonb) as rows
        from slots s left join built b using (region, part)
    ), written as (
        insert into public.directory_snapshot as d (region, part, rows, row_count, built_at, checked_at)
        select region, part, rows, jsonb_array_length(rows), stamp, stamp from fresh
        on conflict (region, part) do update
            set rows = excluded.rows, row_count = excluded.row_count, built_at = excluded.built_at
            where d.rows is distinct from excluded.rows
        returning 1
    )
    select count(*) into changed from written;

    -- Unchanged rows keep their stored jsonb (no rewrite); only the check time moves.
    update public.directory_snapshot set checked_at = stamp
    where region in (select distinct region from public.provider_list where region is not null);
    delete from public.directory_snapshot
    where region not in (select distinct region from public.provider_list where region is not null);

    return changed;
end;
$$;

comment on function public.refresh_directory_snapshot(boolean) is
    'Rebuilds directory_snapshot from provider_list when listings changed, or always with true; returns the parts whose rows changed (-1: another run holds the lock). Run by pg_cron. Migrations 0057, 0079.';

revoke all on function public.refresh_directory_snapshot(boolean) from public, anon, authenticated;

-- The 5-minute job of 0057 keeps its schedule: `select refresh_directory_snapshot()`
-- still resolves. Guarded so a Postgres without pg_cron (the local test) still applies.
do $$
begin
    if exists (select from pg_extension where extname = 'pg_cron') then
        perform cron.schedule('refresh-directory-snapshot-full', '2 * * * *',
                              'select public.refresh_directory_snapshot(true)');
    else
        raise notice 'pg_cron not available: no hourly full refresh here';
    end if;
end $$;
