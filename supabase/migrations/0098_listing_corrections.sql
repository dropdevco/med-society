-- Our team corrects a listing's specialties, address or map pin from /admin → Clinic lookup,
-- and every correction says who made it and when. See docs/listing-corrections.md.
--
-- WHY
--   A wrong specialty or pin needed a developer and a hand-typed database command, and left no
--   trace. Owners can change their specialties and address themselves, but not the pin.
--
-- THE RULES
--   - Admins only (public.app_admins).
--   - Only specialty, address, postalCode, lat and lng. Not the phone or e-mail: a claim is
--     checked by calling the phone we hold. Not the name: a licence check belongs to a name.
--   - The admin sends what they saw as well as what they want. If the listing changed in
--     between, nothing is written, so an owner's own change is never overwritten unseen.
--   - A correction and its history row are one transaction: neither exists without the other.
--   - Undo writes the old values back, only while the corrected ones still stand, and is itself
--     a row in the history.
--
-- Changes nothing on its own: no listing is touched until an admin corrects one.
-- ORDER: any time after 0026. Run in: Supabase dashboard -> SQL editor (or apply_migration).
-- Check production's schema_migrations for the number first. Re-runnable.
-- Tested by: bash supabase/tests/listing-corrections/run.sh
-- Rollback (the history goes with it; corrected listings keep their corrected values):
--   drop function public.admin_listing_correct(uuid, jsonb, jsonb, text), public.admin_listing_undo(uuid),
--     public.admin_listing_corrections(uuid, integer), public._listing_fields(public.providers), public._listing_write(uuid, jsonb, jsonb, text, uuid);
--   drop table public.listing_corrections;

begin;

create table if not exists public.listing_corrections (
    id               uuid primary key default gen_random_uuid(),
    provider_id      uuid not null references public.providers (id) on delete cascade,
    before           jsonb not null,   -- only the fields that changed
    after            jsonb not null,
    note             text check (length(note) <= 300),
    undoes           uuid unique references public.listing_corrections (id) on delete cascade,
    changed_by       uuid references auth.users (id) on delete set null,
    changed_by_email text not null,    -- kept if the account goes
    changed_at       timestamptz not null default now()
);
comment on table public.listing_corrections is
    'One row per correction our team made to a listing (/admin, Clinic lookup). Private: read through admin_listing_corrections. Migration 0098.';
create index if not exists listing_corrections_provider on public.listing_corrections (provider_id, changed_at desc);
create index if not exists listing_corrections_recent on public.listing_corrections (changed_at desc);
alter table public.listing_corrections enable row level security;
revoke all on public.listing_corrections from public, anon, authenticated;

/* ─── Inside only: nobody outside calls these two ──────────────────────── */

create or replace function public._listing_fields(p public.providers)
returns jsonb language sql immutable set search_path = pg_temp
as $$
    select jsonb_build_object('specialty', to_jsonb(p.specialty), 'address', p.address, 'postalCode', p."postalCode", 'lat', p.lat, 'lng', p.lng);
$$;

create or replace function public._listing_write(p_provider uuid, p_before jsonb, p_after jsonb, p_note text, p_undoes uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
    update public.providers set
        specialty    = case when p_after ? 'specialty' then array(select jsonb_array_elements_text(p_after->'specialty')) else specialty end,
        address      = case when p_after ? 'address' then p_after->>'address' else address end,
        "postalCode" = case when p_after ? 'postalCode' then p_after->>'postalCode' else "postalCode" end,
        lat          = case when p_after ? 'lat' then (p_after->>'lat')::float8 else lat end,
        lng          = case when p_after ? 'lng' then (p_after->>'lng')::float8 else lng end,
        updated_at   = now(),
        updated_by   = auth.uid()
     where id = p_provider;
    insert into public.listing_corrections (provider_id, before, after, note, undoes, changed_by, changed_by_email)
    values (p_provider, p_before, p_after, p_note, p_undoes, auth.uid(), (select lower(email) from auth.users where id = auth.uid()))
    returning id into v_id;
    return v_id;
end $$;

/* ─── Correct ──────────────────────────────────────────────────────────── */

-- p_was: the values the admin was looking at. p_set: the values they want, any of
-- { specialty: [..], address, postalCode, lat, lng }; lat and lng travel together.
create or replace function public.admin_listing_correct(p_provider uuid, p_was jsonb, p_set jsonb, p_note text default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare
    v_row    public.providers;
    v_now    jsonb;
    v_set    jsonb := '{}';
    v_before jsonb;
    v_text   text;
    v_lat    float8;
    v_lng    float8;
begin
    perform public._admin_guard();
    if jsonb_typeof(p_set) is distinct from 'object' or jsonb_typeof(p_was) is distinct from 'object'
       or exists (select 1 from jsonb_object_keys(p_set) k where k not in ('specialty', 'address', 'postalCode', 'lat', 'lng'))
       or (p_set ? 'lat') <> (p_set ? 'lng') then
        raise exception 'bad_field' using errcode = '22023';
    end if;
    if length(btrim(p_note)) > 300 then raise exception 'long_note' using errcode = '22023'; end if;

    select * into v_row from public.providers where id = p_provider for update;
    if v_row.id is null then raise exception 'bad_provider' using errcode = '22023'; end if;
    v_now := public._listing_fields(v_row);
    if exists (select 1 from jsonb_object_keys(p_set) k where v_now->k is distinct from coalesce(p_was->k, 'null')) then
        raise exception 'changed_meanwhile' using errcode = '55000';
    end if;

    if p_set ? 'specialty' then
        -- The first one is the main one, so the order is kept as sent.
        if jsonb_typeof(p_set->'specialty') <> 'array' or jsonb_array_length(p_set->'specialty') not between 1 and 22
           or exists (select 1 from jsonb_array_elements(p_set->'specialty') s
                       where jsonb_typeof(s) <> 'string' or s #>> '{}' not in (
                         'dentist', 'orthodontist', 'plastic_surgery', 'aesthetician', 'obgyn',
                         'physical_therapy', 'massage', 'optometry', 'general', 'pediatrics',
                         'cardiology', 'urgent_care', 'mental_health', 'pharmacy', 'telehealth',
                         'neurology', 'otolaryngology', 'orthopedics', 'gastroenterology',
                         'thoracic_pulmonology', 'bariatric_surgery', 'general_surgery'))
           or (select count(*) <> count(distinct s) from jsonb_array_elements(p_set->'specialty') s) then
            raise exception 'bad_specialty' using errcode = '22023';
        end if;
        v_set := v_set || jsonb_build_object('specialty', p_set->'specialty');
    end if;
    if p_set ? 'address' then
        v_text := btrim(regexp_replace(p_set->>'address', '\s+', ' ', 'g'));
        if v_text is null or length(v_text) not between 5 and 300 then raise exception 'bad_address' using errcode = '22023'; end if;
        v_set := v_set || jsonb_build_object('address', v_text);
    end if;
    if p_set ? 'postalCode' then
        v_text := nullif(btrim(p_set->>'postalCode'), '');
        if v_text !~ '^\d{5}$' then raise exception 'bad_postal' using errcode = '22023'; end if;
        v_set := v_set || jsonb_build_object('postalCode', v_text);
    end if;
    if p_set ? 'lat' then
        if jsonb_typeof(p_set->'lat') <> 'number' or jsonb_typeof(p_set->'lng') <> 'number' then raise exception 'bad_pin' using errcode = '22023'; end if;
        v_lat := (p_set->>'lat')::float8;
        v_lng := (p_set->>'lng')::float8;
        -- The two areas we cover: the bounds in shared/region.ts plus 0.1 degree.
        if not ((v_lat between 31.2 and 32.3 and v_lng between -107.0 and -105.9)
             or (v_lat between 32.26 and 33.15 and v_lng between -117.4 and -116.6)) then
            raise exception 'bad_pin' using errcode = '22023';
        end if;
        if v_lat is distinct from v_row.lat or v_lng is distinct from v_row.lng then
            v_set := v_set || jsonb_build_object('lat', v_lat, 'lng', v_lng);
        end if;
    end if;

    -- Only what really changes goes in the history; a moved pin keeps both numbers.
    select coalesce(jsonb_object_agg(e.key, e.value), '{}') into v_set
      from jsonb_each(v_set) e where e.key in ('lat', 'lng') or e.value is distinct from v_now->e.key;
    if v_set = '{}' then raise exception 'nothing_changed' using errcode = '22023'; end if;
    select jsonb_object_agg(k, v_now->k) into v_before from jsonb_object_keys(v_set) k;
    return public._listing_write(p_provider, v_before, v_set, nullif(btrim(p_note), ''), null);
end $$;

/* ─── Undo ─────────────────────────────────────────────────────────────── */

create or replace function public.admin_listing_undo(p_correction uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare
    v_c   public.listing_corrections;
    v_row public.providers;
begin
    perform public._admin_guard();
    select * into v_c from public.listing_corrections where id = p_correction and undoes is null;
    if v_c.id is null then raise exception 'not_found' using errcode = '22023'; end if;
    select * into v_row from public.providers where id = v_c.provider_id for update;
    if exists (select 1 from public.listing_corrections where undoes = v_c.id) then
        raise exception 'already_undone' using errcode = '22023';
    end if;
    if not public._listing_fields(v_row) @> v_c.after or public._listing_fields(v_row)->'specialty' <> coalesce(v_c.after->'specialty', to_jsonb(v_row.specialty)) then
        raise exception 'changed_meanwhile' using errcode = '55000';
    end if;
    return public._listing_write(v_c.provider_id, v_c.after, v_c.before, null, v_c.id);
end $$;

/* ─── The history: one listing's, or the latest anywhere ───────────────── */

create or replace function public.admin_listing_corrections(p_provider uuid default null, lim integer default 20)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
    perform public._admin_guard();
    return coalesce((
        select jsonb_agg(to_jsonb(t) order by t.changed_at desc, t.id)
          from (select c.id, c.provider_id, p.name, p.city, c.before, c.after, c.note, c.changed_by_email as by, c.changed_at,
                       c.undoes is not null as is_undo,
                       (select u.changed_at from public.listing_corrections u where u.undoes = c.id) as undone_at,
                       -- what it changed still stands, so it can be put back
                       public._listing_fields(p) @> c.after
                         and coalesce(c.after->'specialty', to_jsonb(p.specialty)) = to_jsonb(p.specialty) as stands
                  from public.listing_corrections c join public.providers p on p.id = c.provider_id
                 where p_provider is null or c.provider_id = p_provider
                 order by c.changed_at desc, c.id limit least(greatest(coalesce(lim, 20), 1), 100)) t), '[]');
end $$;

revoke all on function public._listing_fields(public.providers), public._listing_write(uuid, jsonb, jsonb, text, uuid) from public, anon, authenticated;
revoke all on function public.admin_listing_correct(uuid, jsonb, jsonb, text), public.admin_listing_undo(uuid),
    public.admin_listing_corrections(uuid, integer) from public, anon;
grant execute on function public.admin_listing_correct(uuid, jsonb, jsonb, text), public.admin_listing_undo(uuid),
    public.admin_listing_corrections(uuid, integer) to authenticated;

commit;
