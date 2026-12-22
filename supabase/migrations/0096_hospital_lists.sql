-- Loading a hospital's doctors from the list the hospital sends us (/admin → Hospital lists).
-- See docs/hospital-lists.md.
--
-- WHY
--   A clinic adds its doctors one at a time, 100 at most (0049). The pilot's hospitals have
--   between 117 and 168 doctors we already know of.
--
-- THE FLOW (admins only, public.app_admins)
--   1. admin_hospital_list_check: a dry run. For each row of the list, which profile of ours it
--      is and how sure we are. Reads only; nothing is written.
--   2. admin_hospital_list_load: writes what the admin chose, row by row, under one run ID.
--   3. admin_hospital_list_undo: takes one load back.
--
-- THE RULES
--   - A licence number (cédula) we already hold, or the same full name plus something of our own
--     that ties the doctor to this hospital, is sure. The same name alone never is (ADR 0004):
--     a person picks it.
--   - A doctor who runs their own profile is asked, as when a clinic adds them: the link waits
--     for their yes. Anyone else is listed at once.
--   - Being listed gives the hospital nothing to edit. Only a profile made from the list is the
--     hospital's to edit, until its doctor claims it (0095), as when a clinic makes one.
--   - A name with a hidden or unreviewed profile is held back, so a load never brings back a
--     profile somebody took down.
--   - Nobody lists a profile they run themselves (0078's rule), and nobody is given an account,
--     an e-mail or an owner.
--   - Kept: what was linked or made, by whom, when, and who sent the list. Not kept: the list,
--     the rows left out, and the cédulas in it.
--
-- ALSO
--   A clinic with a loaded list may have 400 doctors instead of 100, or its team could not add
--   the next one. practitioner_link and practitioner_create read the limit from
--   clinic_doctor_limit(); nothing else in them changes.
--
-- ORDER: after 0078 and 0095. Run in: Supabase dashboard -> SQL editor (or apply_migration).
-- Check production's schema_migrations for the number first. Re-runnable.
-- Tested by: bash supabase/tests/clinic-teams/run.sh
-- Rollback: undo the loads first (admin_hospital_list_undo), then
--   create or replace function public.clinic_doctor_limit(p_clinic uuid) returns integer
--     language sql immutable set search_path = pg_temp as 'select 100';
--   drop function public.admin_hospital_list_check(uuid, jsonb), public.admin_hospital_list_load(uuid, uuid, text, integer, jsonb),
--     public.admin_hospital_list_undo(uuid), public.admin_hospital_lists(uuid), public.admin_hospital_list_known(uuid),
--     public._hospital_list_clinic(uuid);
--   drop table public.hospital_list_rows, public.hospital_lists;

begin;

-- loads pg_trgm, so its threshold can be set on a function below
select extensions.similarity('a', 'a');

create table if not exists public.hospital_lists (
    id           uuid primary key check (substr(id::text, 15, 1) = '7'),  -- the run ID, a UUIDv7
    clinic_id    uuid not null references public.providers (id) on delete cascade,
    sent_by      text not null,      -- who at the hospital sent the list, and when
    rows_in_list integer not null,
    linked       integer not null default 0,
    waiting      integer not null default 0,
    created      integer not null default 0,
    loaded_by    uuid references auth.users (id) on delete set null,
    loaded_at    timestamptz not null default now(),
    undone_by    uuid references auth.users (id) on delete set null,
    undone_at    timestamptz
);
comment on table public.hospital_lists is
    'One row per list of doctors loaded for a hospital (/admin, Hospital lists). Private: read through admin_hospital_lists. Migration 0096.';
create index if not exists hospital_lists_clinic on public.hospital_lists (clinic_id, loaded_at desc);

create table if not exists public.hospital_list_rows (
    run_id      uuid not null references public.hospital_lists (id) on delete cascade,
    provider_id uuid not null references public.providers (id) on delete cascade,
    action      text not null check (action in ('linked', 'created')),
    observed_at timestamptz not null default now(),
    primary key (run_id, provider_id)
);
create index if not exists hospital_list_rows_provider on public.hospital_list_rows (provider_id);

alter table public.hospital_lists enable row level security;
alter table public.hospital_list_rows enable row level security;
revoke all on public.hospital_lists, public.hospital_list_rows from public, anon, authenticated;

/* ─── How many doctors a clinic may list ───────────────────────────────── */

create or replace function public.clinic_doctor_limit(p_clinic uuid)
returns integer language sql stable security definer set search_path = public, pg_temp
as $$
    select case when exists (select 1 from public.hospital_lists where clinic_id = p_clinic and undone_at is null)
                then 400 else 100 end;
$$;
revoke all on function public.clinic_doctor_limit(uuid) from public, anon, authenticated;

-- Edited in place, as 0070 and 0073 did, so whatever else production's copies hold stays.
do $$
declare
    v_def text;
    f     regprocedure;
begin
    foreach f in array array['public.practitioner_link(uuid, uuid)'::regprocedure,
                             'public.practitioner_create(uuid, text, text[])'::regprocedure] loop
        v_def := pg_get_functiondef(f);
        if v_def like '%clinic_doctor_limit(p_clinic)%' then continue; end if;
        if v_def not like '%where clinic_id = p_clinic) >= 100 then%' then
            raise exception '0096: % no longer has the limit of 100 this edits', f;
        end if;
        execute replace(v_def, 'where clinic_id = p_clinic) >= 100 then',
                               'where clinic_id = p_clinic) >= public.clinic_doctor_limit(p_clinic) then');
    end loop;
end $$;

/* ─── The hospital: a live clinic page in Mexico ───────────────────────── */

create or replace function public._hospital_list_clinic(p_clinic uuid)
returns public.providers language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
    v_c public.providers%rowtype;
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    select * into v_c from public.providers where id = p_clinic;
    if v_c.id is null or v_c.status <> 'live' or v_c.kind is distinct from 'clinic' then
        raise exception 'not_a_clinic' using errcode = '22023';
    end if;
    if v_c.country is distinct from 'MX' then
        raise exception 'not_in_mexico' using errcode = '22023';
    end if;
    return v_c;
end;
$$;
revoke all on function public._hospital_list_clinic(uuid) from public, anon, authenticated;

/* ─── 1. The dry run ───────────────────────────────────────────────────── */

-- p_rows: [{ row, name, cedula? }], 100 at most per call.
-- Returns [{ row, state, evidence?, pick?, candidates: [...] }]. state:
--   listed     already one of this hospital's doctors (or asked)
--   sure       one profile, tied by cédula, or by name and our own record of this hospital
--   same_name  one profile with this full name: a person confirms
--   look       several profiles, a similar name, or facts that disagree: a person picks
--   held       only a hidden or unreviewed profile has this name or cédula
--   new        nobody like this
--   unreadable no first and last name
create or replace function public.admin_hospital_list_check(p_clinic uuid, p_rows jsonb)
returns jsonb language plpgsql stable security definer
set search_path = public, extensions, pg_temp
set pg_trgm.similarity_threshold = '0.5'
as $$
declare
    v_c     public.providers%rowtype := public._hospital_list_clinic(p_clinic);
    v_out   jsonb := '[]';
    v_row   jsonb;
    v_name  text;
    v_ced   text;
    v_cands jsonb;
    v_same  jsonb;
    v_byced jsonb;
    v_pick  jsonb;
    v_state text;
    v_why   text;
begin
    if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 100 then
        raise exception 'bad_rows' using errcode = '22023';
    end if;

    for v_row in select value from jsonb_array_elements(p_rows) loop
        v_name := public.bh_norm(left(v_row->>'name', 160));
        v_ced  := case when v_row->>'cedula' ~ '^[0-9]{6,9}$' then v_row->>'cedula' end;
        v_cands := '[]'; v_pick := null; v_why := null;

        if v_name !~ '\S \S' then
            v_out := v_out || jsonb_build_object('row', v_row->'row', 'state', 'unreadable', 'candidates', v_cands);
            continue;
        end if;

        with found as (
            select dl.provider_id as pid, true as ced
              from public.doctor_cedulas c join public.doctor_listings dl on dl.doctor_id = c.doctor_id
             where c.cedula = v_ced
            union all
            select p.id, false from public.providers p
             where p.name_norm % v_name and p.region = v_c.region
        ), one as (
            select pid, bool_or(ced) as ced from found group by pid
        ), facts as (
            select p.id, p.name, p.city, p.region, p.specialty, o.ced,
                   round(similarity(p.name_norm, v_name)::numeric, 2) as sim,
                   exists (select 1 from public.provider_owners w where w.provider_id = p.id and w.role = 'owner') as claimed,
                   (select l.status from public.clinic_practitioners l where l.clinic_id = p_clinic and l.practitioner_id = p.id) as listed,
                   -- The hospital's own directory, read with its permission, names this doctor.
                   exists (select 1 from public.doctor_listings dl
                             join public.doctor_affiliations a on a.doctor_id = dl.doctor_id and a.status = 'confirmed'
                            where dl.provider_id = p.id and a.label <> '' and public.bh_norm(a.label) = v_c.name_norm) as badge,
                   exists (select 1 from public.clinic_practitioner_suggestions s
                            where s.clinic_id = p_clinic and s.practitioner_id = p.id and s.status = 'open') as address,
                   v_ced is not null and not o.ced
                       and exists (select 1 from public.doctor_listings dl join public.doctor_cedulas c on c.doctor_id = dl.doctor_id
                                    where dl.provider_id = p.id) as other_cedula
              from one o join public.providers p on p.id = o.pid
             where p.status = 'live' and p.kind is null and p.country = 'MX' and p.id <> p_clinic
             order by o.ced desc, 7 desc, p.name
             limit 5
        )
        select coalesce(jsonb_agg(to_jsonb(f)), '[]') into v_cands from facts f;

        select coalesce(jsonb_agg(c) filter (where (c->>'sim')::numeric = 1), '[]'),
               coalesce(jsonb_agg(c) filter (where (c->>'ced')::boolean), '[]')
          into v_same, v_byced
          from jsonb_array_elements(v_cands) c;

        if jsonb_array_length(v_byced) = 1 then
            v_pick := v_byced->0;
            -- A cédula is proof, unless the name is nothing like it: then a typo is likelier.
            if (v_pick->>'sim')::numeric >= 0.5 and v_pick->>'region' = v_c.region then
                v_state := 'sure'; v_why := 'cedula';
            else
                v_state := 'look'; v_why := 'cedula_disagrees'; v_pick := null;
            end if;
        elsif jsonb_array_length(v_byced) > 1 then
            v_state := 'look'; v_why := 'several';
        elsif jsonb_array_length(v_same) = 1 then
            v_pick := v_same->0;
            if (v_pick->>'other_cedula')::boolean then
                v_state := 'same_name'; v_why := 'other_cedula';
            elsif (v_pick->>'badge')::boolean then
                v_state := 'sure'; v_why := 'badge';
            elsif (v_pick->>'address')::boolean then
                v_state := 'sure'; v_why := 'address';
            else
                v_state := 'same_name'; v_why := 'name';
            end if;
        elsif jsonb_array_length(v_same) > 1 then
            v_state := 'look'; v_why := 'several';
        elsif exists (select 1 from public.providers p
                       where p.name_norm % v_name and similarity(p.name_norm, v_name) = 1 and p.region = v_c.region
                         and p.status in ('hidden', 'pending') and p.kind is null)
           or exists (select 1 from public.doctor_cedulas c
                        join public.doctor_listings dl on dl.doctor_id = c.doctor_id
                        join public.providers p on p.id = dl.provider_id and p.status in ('hidden', 'pending')
                       where c.cedula = v_ced) then
            v_state := 'held';
        elsif jsonb_array_length(v_cands) > 0 then
            v_state := 'look'; v_why := 'similar';
        else
            v_state := 'new';
        end if;

        if v_pick->>'listed' is not null then
            v_state := 'listed';
        end if;
        v_out := v_out || jsonb_strip_nulls(jsonb_build_object(
            'row', v_row->'row', 'state', v_state, 'evidence', v_why, 'pick', v_pick->'id', 'candidates', v_cands));
    end loop;
    return v_out;
end;
$$;

/* ─── 2. The load ──────────────────────────────────────────────────────── */

-- p_run: a UUIDv7 made by the page, so pressing twice loads once.
-- p_rows: [{ row, action: 'link', provider_id } | { row, action: 'new', name, specialty[], not_them? }]
--   not_them: the admin saw the profiles with this name and said it is somebody else.
-- Returns { run_id, linked, waiting, created, already, refused: [{ row, why }], repeat? }.
create or replace function public.admin_hospital_list_load(p_run uuid, p_clinic uuid, p_sent_by text, p_total integer, p_rows jsonb)
returns jsonb language plpgsql volatile security definer
set search_path = public, extensions, pg_temp
set pg_trgm.similarity_threshold = '0.5'
as $$
declare
    v_uid     uuid := auth.uid();
    v_c       public.providers%rowtype := public._hospital_list_clinic(p_clinic);
    v_by      text := btrim(coalesce(p_sent_by, ''));
    v_have    integer;
    v_row     jsonb;
    v_pid     uuid;
    v_p       public.providers%rowtype;
    v_name    text;
    v_spec    text[];
    v_doctor  uuid;
    v_owned   boolean;
    v_linked  integer := 0;
    v_waiting integer := 0;
    v_created integer := 0;
    v_already integer := 0;
    v_refused jsonb := '[]';
begin
    if p_run is null or substr(p_run::text, 15, 1) <> '7' then
        raise exception 'bad_run' using errcode = '22023';
    end if;
    if length(v_by) < 5 or length(v_by) > 300 then
        raise exception 'need_sender' using errcode = '22023';
    end if;
    if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 400
       or p_total is null or p_total < jsonb_array_length(p_rows) then
        raise exception 'bad_rows' using errcode = '22023';
    end if;

    -- One load at a time for a hospital.
    perform pg_advisory_xact_lock(hashtext('hospital_list:' || p_clinic::text));
    if exists (select 1 from public.hospital_lists where id = p_run) then
        return (select jsonb_build_object('run_id', id, 'linked', linked, 'waiting', waiting, 'created', created,
                                          'already', 0, 'refused', '[]'::jsonb, 'repeat', true)
                  from public.hospital_lists where id = p_run and clinic_id = p_clinic);
    end if;
    select count(*) into v_have from public.clinic_practitioners where clinic_id = p_clinic;

    insert into public.hospital_lists (id, clinic_id, sent_by, rows_in_list, loaded_by)
    values (p_run, p_clinic, v_by, p_total, v_uid);

    for v_row in select value from jsonb_array_elements(p_rows) loop
        if v_have >= 400 then
            v_refused := v_refused || jsonb_build_object('row', v_row->'row', 'why', 'full');
            continue;
        end if;

        if v_row->>'action' = 'link' then
            begin
                v_pid := (v_row->>'provider_id')::uuid;
            exception when others then
                v_pid := null;
            end;
            select * into v_p from public.providers where id = v_pid;
            if v_p.id is null or v_p.status <> 'live' or v_p.kind is not null or v_p.country is distinct from 'MX'
               or v_p.id = p_clinic then
                v_refused := v_refused || jsonb_build_object('row', v_row->'row', 'why', 'not_a_live_doctor');
                continue;
            end if;
            if exists (select 1 from public.provider_owners where provider_id = v_pid and user_id = v_uid) then
                v_refused := v_refused || jsonb_build_object('row', v_row->'row', 'why', 'your_own');
                continue;
            end if;
            v_owned := exists (select 1 from public.provider_owners where provider_id = v_pid and role = 'owner');
            insert into public.clinic_practitioners (clinic_id, practitioner_id, status, managed, added_by)
            values (p_clinic, v_pid, case when v_owned then 'pending' else 'active' end, false, v_uid)
            on conflict (clinic_id, practitioner_id) do nothing;
            if not found then
                v_already := v_already + 1;
                continue;
            end if;
            delete from public.clinic_practitioner_suggestions where clinic_id = p_clinic and practitioner_id = v_pid;
            insert into public.hospital_list_rows (run_id, provider_id, action) values (p_run, v_pid, 'linked');
            if v_owned then v_waiting := v_waiting + 1; else v_linked := v_linked + 1; end if;

        elsif v_row->>'action' = 'new' then
            v_name := btrim(coalesce(v_row->>'name', ''));
            if length(v_name) > 160 or public.bh_norm(v_name) !~ '\S \S' then
                v_refused := v_refused || jsonb_build_object('row', v_row->'row', 'why', 'bad_name');
                continue;
            end if;
            select coalesce(array_agg(k), '{}') into v_spec
              from jsonb_array_elements_text(case when jsonb_typeof(v_row->'specialty') = 'array' then v_row->'specialty' else '[]' end) k
             where k in ('dentist', 'orthodontist', 'plastic_surgery', 'aesthetician', 'obgyn',
                         'physical_therapy', 'massage', 'optometry', 'general', 'pediatrics',
                         'cardiology', 'urgent_care', 'mental_health', 'pharmacy', 'telehealth',
                         'neurology', 'otolaryngology', 'orthopedics', 'gastroenterology',
                         'thoracic_pulmonology', 'bariatric_surgery', 'general_surgery');
            if cardinality(v_spec) = 0 then
                v_refused := v_refused || jsonb_build_object('row', v_row->'row', 'why', 'need_specialty');
                continue;
            end if;
            -- Never a second page for somebody who has one, whatever its state, unless the admin
            -- saw it and said it is somebody else; and never one that was taken down.
            if exists (select 1 from public.providers p
                        where p.name_norm % public.bh_norm(v_name) and similarity(p.name_norm, public.bh_norm(v_name)) = 1
                          and p.region = v_c.region and p.kind is null
                          and (p.status <> 'live' or not coalesce((v_row->>'not_them')::boolean, false))) then
                v_refused := v_refused || jsonb_build_object('row', v_row->'row', 'why', 'has_a_profile');
                continue;
            end if;
            -- As practitioner_create makes one, at the hospital's address. Languages stay empty:
            -- the hospital's say nothing about this doctor's.
            insert into public.providers (name, specialty, country, city, address, "postalCode", lat, lng, phone,
                                          source, status, updated_at, updated_by)
            values (v_name, v_spec[1:5], v_c.country, v_c.city, v_c.address, v_c."postalCode", v_c.lat, v_c.lng, v_c.phone,
                    'self', 'live', now(), v_uid)
            returning id into v_pid;
            insert into public.doctors (display_name) values (v_name) returning id into v_doctor;
            insert into public.doctor_listings (provider_id, doctor_id, method) values (v_pid, v_doctor, 'new_listing');
            insert into public.clinic_practitioners (clinic_id, practitioner_id, status, managed, added_by)
            values (p_clinic, v_pid, 'active', true, v_uid);
            insert into public.hospital_list_rows (run_id, provider_id, action) values (p_run, v_pid, 'created');
            v_created := v_created + 1;
        else
            v_refused := v_refused || jsonb_build_object('row', v_row->'row', 'why', 'bad_action');
            continue;
        end if;
        v_have := v_have + 1;
    end loop;

    if v_linked + v_waiting + v_created = 0 then
        delete from public.hospital_lists where id = p_run;   -- nothing loaded, nothing to keep
    else
        update public.hospital_lists set linked = v_linked, waiting = v_waiting, created = v_created where id = p_run;
    end if;
    return jsonb_build_object('run_id', p_run, 'linked', v_linked, 'waiting', v_waiting, 'created', v_created,
                              'already', v_already, 'refused', v_refused);
end;
$$;

/* ─── 3. Undo ──────────────────────────────────────────────────────────── */

-- Takes back what one load did and nobody has touched since: a link made again by hand, one a
-- doctor said yes to, and a profile its doctor has claimed all stay.
create or replace function public.admin_hospital_list_undo(p_run uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
    v_l       public.hospital_lists%rowtype;
    v_removed integer;
    v_hidden  integer;
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    select * into v_l from public.hospital_lists where id = p_run for update;
    if v_l.id is null then
        raise exception 'no_such_list' using errcode = 'P0002';
    end if;
    if v_l.undone_at is not null then
        raise exception 'already_undone' using errcode = '22023';
    end if;

    -- Profiles this load made and no doctor has claimed: hidden, not deleted.
    update public.providers p set status = 'hidden', updated_at = now(), updated_by = auth.uid()
      from public.hospital_list_rows r
     where r.run_id = p_run and r.action = 'created' and p.id = r.provider_id and p.status = 'live'
       and not exists (select 1 from public.provider_owners o where o.provider_id = p.id);
    get diagnostics v_hidden = row_count;

    delete from public.clinic_practitioners l
     using public.hospital_list_rows r
     where r.run_id = p_run and l.clinic_id = v_l.clinic_id and l.practitioner_id = r.provider_id
       and l.created_at = v_l.loaded_at
       and (l.status = 'pending'
            or not exists (select 1 from public.provider_owners o where o.provider_id = l.practitioner_id and o.role = 'owner'));
    get diagnostics v_removed = row_count;

    update public.hospital_lists set undone_at = now(), undone_by = auth.uid() where id = p_run;
    return jsonb_build_object('removed', v_removed, 'hidden', v_hidden);
end;
$$;

/* ─── What was loaded, and the directory we already hold ───────────────── */

create or replace function public.admin_hospital_lists(p_clinic uuid)
returns jsonb language plpgsql stable security definer set search_path = public, auth, pg_temp
as $$
begin
    perform public._hospital_list_clinic(p_clinic);
    return jsonb_build_object(
        'active', (select count(*) from public.clinic_practitioners where clinic_id = p_clinic and status = 'active'),
        'waiting', (select count(*) from public.clinic_practitioners where clinic_id = p_clinic and status = 'pending'),
        'limit', 400,
        'lists', coalesce((
            select jsonb_agg(jsonb_build_object('id', h.id, 'sent_by', h.sent_by, 'rows_in_list', h.rows_in_list,
                       'linked', h.linked, 'waiting', h.waiting, 'created', h.created, 'loaded_at', h.loaded_at,
                       'loaded_by', u.email, 'undone_at', h.undone_at) order by h.loaded_at desc)
              from public.hospital_lists h left join auth.users u on u.id = h.loaded_by
             where h.clinic_id = p_clinic), '[]'::jsonb));
end;
$$;

-- The doctors in the hospital's own directory, where the hospital gave us permission to read it
-- (docs/sources/README.md): a list to try the dry run with before the hospital sends its own.
create or replace function public.admin_hospital_list_known(p_clinic uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
    v_c public.providers%rowtype := public._hospital_list_clinic(p_clinic);
begin
    return coalesce((
        select jsonb_agg(jsonb_build_object('name', t.display_name, 'specialty', t.specialty, 'cedula', t.cedula) order by t.display_name)
          from (select distinct on (d.id) d.id, d.display_name,
                       array_to_string(e.specialties, '; ') as specialty,
                       (select min(c.cedula) from public.doctor_cedulas c where c.doctor_id = d.id) as cedula
                  from public.doctor_affiliations a
                  join public.doctors d on d.id = a.doctor_id
                  left join public.source_entries e on e.id = a.evidence_entry_id
                 where a.status = 'confirmed' and a.label <> '' and public.bh_norm(a.label) = v_c.name_norm
                 order by d.id) t), '[]'::jsonb);
end;
$$;

do $$
declare f text;
begin
    foreach f in array array['admin_hospital_list_check(uuid, jsonb)', 'admin_hospital_list_load(uuid, uuid, text, integer, jsonb)',
                             'admin_hospital_list_undo(uuid)', 'admin_hospital_lists(uuid)', 'admin_hospital_list_known(uuid)'] loop
        execute format('revoke all on function public.%s from public, anon', f);
        execute format('grant execute on function public.%s to authenticated', f);
    end loop;
end $$;

commit;
