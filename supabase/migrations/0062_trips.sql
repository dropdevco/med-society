-- My trips (docs/roadmap/trip-itinerary.md, phase T1): a trip is a city and
-- dates, and its items are the doctor's visit, hotel, flights, crossing, rides,
-- meals, activities and notes on a day-by-day timeline.
--
-- An item is either typed in by the traveller (source 'manual') or points at a
-- reservation they made on the site (source 'booked', booking_id). A booked
-- item keeps no copy of the ticket: the page reads it through
-- my_travel_bookings(), so a cancelled booking shows as cancelled.
--
-- Only the owner reads or writes their trips. A booked item can only point at
-- a booking that my_travel_bookings() would show the same person.
--
-- Needs 0061_travel_bookings.

create table if not exists public.trips (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
    name        text not null check (char_length(btrim(name)) between 1 and 80),
    region      text check (region in ('sandiego-tijuana', 'elpaso-juarez')),
    starts_on   date not null,
    ends_on     date not null,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now(),
    check (ends_on >= starts_on and ends_on - starts_on <= 60)
);

create index if not exists trips_user on public.trips (user_id, starts_on desc);

create table if not exists public.trip_items (
    id            uuid primary key default gen_random_uuid(),
    trip_id       uuid not null references public.trips (id) on delete cascade,
    kind          text not null check (kind in ('visit', 'hotel', 'flight', 'crossing', 'ride', 'activity', 'meal', 'note')),
    source        text not null default 'manual' check (source in ('manual', 'booked', 'requested')),
    booking_id    uuid references public.travel_bookings (id) on delete cascade,
    inquiry_id    uuid references public.patient_inquiries (id) on delete set null,
    -- A listing the visit is with. No foreign key, as in patient_inquiries: a removed listing keeps its history.
    provider_id   uuid,
    on_day        date not null,
    at_time       time,
    until_day     date,
    until_time    time,
    title         text not null default '' check (char_length(title) <= 120),
    place         text not null default '' check (char_length(place) <= 200),
    confirmation  text not null default '' check (char_length(confirmation) <= 60),
    notes         text not null default '' check (char_length(notes) <= 1000),
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now(),
    check ((source = 'booked') = (booking_id is not null)),
    check (source = 'booked' or char_length(btrim(title)) > 0),
    check (until_day is null or until_day >= on_day)
);

create index if not exists trip_items_trip on public.trip_items (trip_id, on_day, at_time);
-- A reservation sits in one trip at most.
create unique index if not exists trip_items_one_trip_per_booking on public.trip_items (booking_id) where booking_id is not null;

-- Whether the signed-in person may see this reservation (the same rule as my_travel_bookings()).
create or replace function public.owns_travel_booking(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from public.travel_bookings b
         where b.id = p_id
           and (select auth.uid()) is not null
           and (b.user_id = (select auth.uid())
                or b.email = (select lower(u.email) from auth.users u
                               where u.id = (select auth.uid()) and u.email_confirmed_at is not null)))
$$;

create or replace function public.owns_patient_inquiry(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (select 1 from public.patient_inquiries i where i.id = p_id and i.user_id = (select auth.uid()))
$$;

revoke all on function public.owns_travel_booking(uuid) from public, anon;
revoke all on function public.owns_patient_inquiry(uuid) from public, anon;
grant execute on function public.owns_travel_booking(uuid) to authenticated;
grant execute on function public.owns_patient_inquiry(uuid) to authenticated;

-- Keeps one person's trips to a sensible size, and stamps updated_at.
create or replace function public.trips_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    new.updated_at := now();
    -- Nested ifs: plpgsql would read new.trip_id on a trips row otherwise.
    if tg_op = 'INSERT' then
        if tg_table_name = 'trips' then
            if (select count(*) from public.trips where user_id = new.user_id) >= 50 then
                raise exception 'too many trips' using errcode = 'check_violation';
            end if;
        else
            if (select count(*) from public.trip_items where trip_id = new.trip_id) >= 200 then
                raise exception 'too many items in this trip' using errcode = 'check_violation';
            end if;
        end if;
    end if;
    return new;
end
$$;

drop trigger if exists trips_guard on public.trips;
create trigger trips_guard before insert or update on public.trips for each row execute function public.trips_guard();
drop trigger if exists trip_items_guard on public.trip_items;
create trigger trip_items_guard before insert or update on public.trip_items for each row execute function public.trips_guard();

alter table public.trips enable row level security;
alter table public.trip_items enable row level security;
revoke all on public.trips, public.trip_items from public, anon, authenticated;
grant select, insert, update, delete on public.trips, public.trip_items to authenticated;
grant select, insert, update, delete on public.trips, public.trip_items to service_role;

drop policy if exists trips_owner on public.trips;
create policy trips_owner on public.trips for all to authenticated
    using (user_id = (select auth.uid()))
    with check (user_id = (select auth.uid()));

drop policy if exists trip_items_owner on public.trip_items;
create policy trip_items_owner on public.trip_items for all to authenticated
    using (exists (select 1 from public.trips t where t.id = trip_id and t.user_id = (select auth.uid())))
    with check (
        exists (select 1 from public.trips t where t.id = trip_id and t.user_id = (select auth.uid()))
        and (booking_id is null or public.owns_travel_booking(booking_id))
        and (inquiry_id is null or public.owns_patient_inquiry(inquiry_id))
    );

notify pgrst, 'reload schema';
