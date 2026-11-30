-- My trips, phase T4 (docs/roadmap/trip-itinerary.md), decided with the user on
-- 29 November 2026:
--
-- 1. Confirmed appointment dates. Clinics don't see patient requests (the team
--    contacts them for the patient), so the MedSociety team records the date
--    the clinic gave, in Admin. Every trip item linked to that request then
--    shows it, as "confirmed": a trigger keeps the item's day and time equal
--    to the request's, so nobody can type a "confirmed" date of their own.
-- 2. Things to do: a short list per city that the team writes and publishes in
--    Admin (trip_activities). Drafts are invisible to the public.
-- 3. Companions who can edit. The owner makes an invite link (no e-mail is
--    sent: the owner shares it), the companion signs in and accepts, and can
--    then add, change and remove items. Only the owner can rename the trip,
--    change its dates, share it, invite, or delete it.
--
-- Needs 0062, 0063 and 0064.

/* ─── 1. Confirmed dates ───────────────────────────────────────────────── */

alter table public.patient_inquiries add column if not exists appointment_on date;
alter table public.patient_inquiries add column if not exists appointment_time time;
alter table public.patient_inquiries add column if not exists appointment_note text check (appointment_note is null or char_length(appointment_note) <= 300);
alter table public.patient_inquiries add column if not exists appointment_set_at timestamptz;

alter table public.trip_items drop constraint if exists trip_items_source_check;
alter table public.trip_items add constraint trip_items_source_check check (source in ('manual', 'booked', 'requested', 'confirmed'));

-- An item linked to a request takes the request's confirmed date, and only
-- such an item can be "confirmed".
create or replace function public.trip_items_confirmed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_day date;
    v_time time;
begin
    if new.inquiry_id is not null then
        select i.appointment_on, i.appointment_time into v_day, v_time from public.patient_inquiries i where i.id = new.inquiry_id;
        if v_day is not null then
            new.source := 'confirmed';
            new.kind := 'visit';
            new.on_day := v_day;
            new.at_time := v_time;
        elsif new.source = 'confirmed' then
            new.source := 'requested';
        end if;
    elsif new.source = 'confirmed' then
        raise exception 'only a request the clinic confirmed can be confirmed' using errcode = 'check_violation';
    end if;
    return new;
end
$$;

drop trigger if exists trip_items_confirmed on public.trip_items;
create trigger trip_items_confirmed before insert or update on public.trip_items for each row execute function public.trip_items_confirmed();

-- my_patient_inquiries() now also says when the clinic confirmed.
drop function if exists public.my_patient_inquiries();
create function public.my_patient_inquiries()
returns table (id uuid, provider_id uuid, provider_name text, practitioner_id uuid, status text, created_at timestamptz,
               appointment_on date, appointment_time time, appointment_note text)
language sql
stable
security definer
set search_path = ''
as $$
    select i.id, i.provider_id, i.provider_name, i.practitioner_id, i.status, i.created_at,
           i.appointment_on, i.appointment_time, i.appointment_note
      from public.patient_inquiries i
     where (select auth.uid()) is not null
       and i.user_id = (select auth.uid())
     order by i.created_at desc
     limit 100
$$;
revoke all on function public.my_patient_inquiries() from public, anon;
grant execute on function public.my_patient_inquiries() to authenticated;

-- Admin: recent requests, without the message or contact details.
create or replace function public.admin_trip_requests(p_limit integer default 100)
returns table (id uuid, created_at timestamptz, provider_id uuid, provider_name text, patient_name text, status text,
               appointment_on date, appointment_time time, appointment_note text, in_trip boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    if not public.is_app_admin() then
        raise exception 'admins only' using errcode = 'insufficient_privilege';
    end if;
    return query
    select i.id, i.created_at, i.provider_id, i.provider_name, i.patient_name, i.status,
           i.appointment_on, i.appointment_time, i.appointment_note,
           exists (select 1 from public.trip_items t where t.inquiry_id = i.id)
      from public.patient_inquiries i
     order by i.created_at desc
     limit least(greatest(coalesce(p_limit, 100), 1), 500);
end
$$;
revoke all on function public.admin_trip_requests(integer) from public, anon;
grant execute on function public.admin_trip_requests(integer) to authenticated;

-- Admin: record (or clear, with a null day) the date the clinic gave.
create or replace function public.admin_request_confirm(p_id uuid, p_day date, p_time time, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    if not public.is_app_admin() then
        raise exception 'admins only' using errcode = 'insufficient_privilege';
    end if;
    update public.patient_inquiries
       set appointment_on = p_day,
           appointment_time = case when p_day is null then null else p_time end,
           appointment_note = case when p_day is null then null else nullif(btrim(left(coalesce(p_note, ''), 300)), '') end,
           appointment_set_at = case when p_day is null then null else now() end,
           status = case when p_day is not null and status = 'new' then 'contacted' else status end
     where id = p_id;
    if not found then
        raise exception 'no such request' using errcode = 'no_data_found';
    end if;
    -- Touch the linked items so the trigger copies (or drops) the date.
    update public.trip_items set updated_at = now() where inquiry_id = p_id;
end
$$;
revoke all on function public.admin_request_confirm(uuid, date, time, text) from public, anon;
grant execute on function public.admin_request_confirm(uuid, date, time, text) to authenticated;

/* ─── 2. Things to do ──────────────────────────────────────────────────── */

create table if not exists public.trip_activities (
    id          uuid primary key default gen_random_uuid(),
    region      text not null check (region in ('sandiego-tijuana', 'elpaso-juarez')),
    kind        text not null default 'activity' check (kind in ('activity', 'meal')),
    name        text not null check (char_length(btrim(name)) between 2 and 120),
    blurb_en    text not null default '' check (char_length(blurb_en) <= 300),
    blurb_es    text not null default '' check (char_length(blurb_es) <= 300),
    place       text not null default '' check (char_length(place) <= 200),
    lat         double precision check (lat between -90 and 90),
    lng         double precision check (lng between -180 and 180),
    link        text check (link is null or link ~ '^https://'),
    family      boolean not null default false,
    status      text not null default 'draft' check (status in ('draft', 'live')),
    sort        integer not null default 100,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now()
);
create index if not exists trip_activities_region on public.trip_activities (region, status, sort);

alter table public.trip_activities enable row level security;
revoke all on public.trip_activities from public, anon, authenticated;
grant select on public.trip_activities to anon, authenticated;
grant insert, update, delete on public.trip_activities to authenticated;
grant all on public.trip_activities to service_role;

drop policy if exists trip_activities_public on public.trip_activities;
create policy trip_activities_public on public.trip_activities for select to anon, authenticated using (status = 'live');
drop policy if exists trip_activities_admin_read on public.trip_activities;
create policy trip_activities_admin_read on public.trip_activities for select to authenticated using (public.is_app_admin());
drop policy if exists trip_activities_admin_write on public.trip_activities;
create policy trip_activities_admin_write on public.trip_activities for all to authenticated
    using (public.is_app_admin()) with check (public.is_app_admin());

-- A first few, as drafts: the team checks the wording, adds the map position,
-- and publishes them in Admin. Only added to an empty table.
insert into public.trip_activities (region, kind, name, blurb_en, blurb_es, family, sort)
select * from (values
    ('sandiego-tijuana', 'activity', 'Avenida Revolución', 'Tijuana''s best-known street: shops, cafés and murals.', 'La calle más conocida de Tijuana: tiendas, cafés y murales.', false, 10),
    ('sandiego-tijuana', 'activity', 'Centro Cultural Tijuana (CECUT)', 'Museum, domed cinema and gardens in Zona Río.', 'Museo, cine domo y jardines en la Zona Río.', true, 20),
    ('sandiego-tijuana', 'activity', 'Playas de Tijuana boardwalk', 'A seaside walk where the border meets the Pacific.', 'Un paseo junto al mar donde la frontera llega al Pacífico.', true, 30),
    ('sandiego-tijuana', 'meal', 'Caesar''s Restaurant', 'On Avenida Revolución, known for the Caesar salad made at the table.', 'En la Avenida Revolución, conocido por la ensalada César hecha en la mesa.', false, 40),
    ('sandiego-tijuana', 'meal', 'Telefónica Gastro Park', 'Food trucks and local beer in an open-air park.', 'Food trucks y cerveza local en un parque al aire libre.', true, 50),
    ('elpaso-juarez', 'activity', 'Museo de la Revolución en la Frontera (MUREF)', 'History museum in the old customs building, downtown.', 'Museo de historia en el antiguo edificio de la aduana, en el centro.', true, 10),
    ('elpaso-juarez', 'activity', 'Misión de Guadalupe and the Cathedral', 'A 17th-century mission beside the cathedral, downtown.', 'Una misión del siglo XVII junto a la catedral, en el centro.', false, 20),
    ('elpaso-juarez', 'activity', 'Parque Central', 'A large park with a lake and walking paths.', 'Un parque grande con lago y senderos para caminar.', true, 30)
) as v(region, kind, name, blurb_en, blurb_es, family, sort)
where not exists (select 1 from public.trip_activities);

/* ─── 3. Companions ────────────────────────────────────────────────────── */

create table if not exists public.trip_members (
    id           uuid primary key default gen_random_uuid(),
    trip_id      uuid not null references public.trips (id) on delete cascade,
    user_id      uuid references auth.users (id) on delete cascade,
    -- What the owner calls them ("Mom"), so a pending invite can be told apart.
    label        text not null default '' check (char_length(label) <= 60),
    -- Until accepted; cleared when used, so a link works once.
    invite_token text unique check (invite_token is null or invite_token ~ '^[0-9a-f]{64}$'),
    created_at   timestamptz not null default now(),
    accepted_at  timestamptz,
    unique (trip_id, user_id)
);
create index if not exists trip_members_user on public.trip_members (user_id);

create or replace function public.is_trip_owner(p_trip uuid)
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.trips t where t.id = p_trip and t.user_id = (select auth.uid()))
$$;
create or replace function public.is_trip_member(p_trip uuid)
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.trip_members m where m.trip_id = p_trip and m.user_id = (select auth.uid()) and m.accepted_at is not null)
$$;
create or replace function public.can_edit_trip(p_trip uuid)
returns boolean language sql stable security definer set search_path = '' as $$
    select public.is_trip_owner(p_trip) or public.is_trip_member(p_trip)
$$;
-- Whether an existing item already points at this booking and request, so a
-- companion can edit an item the owner linked without owning the booking.
create or replace function public.trip_item_keeps_links(p_item uuid, p_booking uuid, p_inquiry uuid)
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.trip_items x where x.id = p_item
                   and x.booking_id is not distinct from p_booking and x.inquiry_id is not distinct from p_inquiry)
$$;
revoke all on function public.is_trip_owner(uuid), public.is_trip_member(uuid), public.can_edit_trip(uuid),
    public.trip_item_keeps_links(uuid, uuid, uuid) from public, anon;
grant execute on function public.is_trip_owner(uuid), public.is_trip_member(uuid), public.can_edit_trip(uuid),
    public.trip_item_keeps_links(uuid, uuid, uuid) to authenticated;

-- Trips: companions read; only the owner writes.
drop policy if exists trips_owner on public.trips;
drop policy if exists trips_read on public.trips;
create policy trips_read on public.trips for select to authenticated
    using (user_id = (select auth.uid()) or public.is_trip_member(id));
drop policy if exists trips_insert on public.trips;
create policy trips_insert on public.trips for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists trips_update on public.trips;
create policy trips_update on public.trips for update to authenticated
    using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists trips_delete on public.trips;
create policy trips_delete on public.trips for delete to authenticated using (user_id = (select auth.uid()));

-- Items: the owner and companions.
drop policy if exists trip_items_owner on public.trip_items;
create policy trip_items_owner on public.trip_items for all to authenticated
    using (public.can_edit_trip(trip_id))
    with check (
        public.can_edit_trip(trip_id)
        and (booking_id is null or public.owns_travel_booking(booking_id) or public.trip_item_keeps_links(id, booking_id, inquiry_id))
        and (inquiry_id is null or public.owns_patient_inquiry(inquiry_id) or public.trip_item_keeps_links(id, booking_id, inquiry_id))
    );

-- Members: the owner sees everyone on the trip, a companion sees their own row.
-- Rows are made and accepted only through the functions below.
alter table public.trip_members enable row level security;
revoke all on public.trip_members from public, anon, authenticated;
grant select, delete on public.trip_members to authenticated;
grant all on public.trip_members to service_role;
drop policy if exists trip_members_read on public.trip_members;
create policy trip_members_read on public.trip_members for select to authenticated
    using (public.is_trip_owner(trip_id) or user_id = (select auth.uid()));
drop policy if exists trip_members_remove on public.trip_members;
create policy trip_members_remove on public.trip_members for delete to authenticated
    using (public.is_trip_owner(trip_id) or user_id = (select auth.uid()));

-- The owner makes an invite link (at most 10 people on a trip).
create or replace function public.trip_invite_create(p_trip uuid, p_label text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
    if not public.is_trip_owner(p_trip) then
        raise exception 'not your trip' using errcode = 'insufficient_privilege';
    end if;
    if (select count(*) from public.trip_members where trip_id = p_trip) >= 10 then
        raise exception 'too many people on this trip' using errcode = 'check_violation';
    end if;
    insert into public.trip_members (trip_id, label, invite_token) values (p_trip, left(btrim(coalesce(p_label, '')), 60), v_token);
    return v_token;
end
$$;
revoke all on function public.trip_invite_create(uuid, text) from public, anon;
grant execute on function public.trip_invite_create(uuid, text) to authenticated;

-- What an invite is for, before accepting it: the trip's name and dates only.
create or replace function public.trip_invite_preview(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    select jsonb_build_object('name', t.name, 'region', t.region, 'starts_on', t.starts_on, 'ends_on', t.ends_on)
      from public.trip_members m join public.trips t on t.id = m.trip_id
     where p_token ~ '^[0-9a-f]{64}$' and m.invite_token = p_token and t.ends_on >= current_date - 7
$$;
revoke all on function public.trip_invite_preview(text) from public;
grant execute on function public.trip_invite_preview(text) to anon, authenticated;

-- The signed-in person takes the invite. Returns the trip's id.
create or replace function public.trip_invite_accept(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.trip_members;
    v_owner uuid;
begin
    if (select auth.uid()) is null then
        raise exception 'sign in first' using errcode = 'insufficient_privilege';
    end if;
    select m.* into v_row from public.trip_members m where p_token ~ '^[0-9a-f]{64}$' and m.invite_token = p_token for update;
    if not found then
        raise exception 'invite not found' using errcode = 'no_data_found';
    end if;
    select t.user_id into v_owner from public.trips t where t.id = v_row.trip_id;
    if v_owner = (select auth.uid()) then
        delete from public.trip_members where id = v_row.id;
        return v_row.trip_id;
    end if;
    if exists (select 1 from public.trip_members m where m.trip_id = v_row.trip_id and m.user_id = (select auth.uid())) then
        delete from public.trip_members where id = v_row.id;
        return v_row.trip_id;
    end if;
    update public.trip_members set user_id = (select auth.uid()), accepted_at = now(), invite_token = null where id = v_row.id;
    return v_row.trip_id;
end
$$;
revoke all on function public.trip_invite_accept(text) from public, anon;
grant execute on function public.trip_invite_accept(text) to authenticated;

-- The reservations in a trip, for whoever may edit it: what the ticket shows,
-- never the manage token, the e-mail or the price.
create or replace function public.trip_bookings(p_trip uuid)
returns table (id uuid, kind text, supplier_booking_id text, reference text, status text, is_test boolean, details jsonb, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
    select b.id, b.kind, b.supplier_booking_id, b.reference, b.status, b.is_test, b.details, b.created_at
      from public.travel_bookings b
     where public.can_edit_trip(p_trip)
       and b.id in (select i.booking_id from public.trip_items i where i.trip_id = p_trip and i.booking_id is not null)
$$;
revoke all on function public.trip_bookings(uuid) from public, anon;
grant execute on function public.trip_bookings(uuid) to authenticated;

notify pgrst, 'reload schema';
