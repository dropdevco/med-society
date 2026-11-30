-- Reservations made on the site (hotels and flights), so a traveller can find
-- them again under "My reservations" (docs/travel-booking.md).
--
-- Written only by the server (api/booking-record.ts, service role) after it has
-- asked the supplier about the booking. No passenger birthdays, passports,
-- phone numbers or card details are kept: only what the ticket shows, plus the
-- e-mail the booking was made with.
--
-- A signed-in person reads their own rows through my_travel_bookings(): those
-- made while signed in, and those made with the e-mail address they have
-- confirmed. Nobody reads the table directly.

create table if not exists public.travel_bookings (
    id                  uuid primary key default gen_random_uuid(),
    user_id             uuid references auth.users (id) on delete set null,
    email               text not null check (email = lower(email) and char_length(email) between 3 and 160),
    kind                text not null check (kind in ('flight', 'hotel')),
    supplier_booking_id text not null check (char_length(supplier_booking_id) between 4 and 80),
    reference           text not null default '' check (char_length(reference) <= 60),
    status              text not null default '' check (char_length(status) <= 40),
    is_test             boolean not null default true,
    details             jsonb not null default '{}' check (jsonb_typeof(details) = 'object' and pg_column_size(details) <= 8000),
    total               numeric(10, 2) check (total >= 0),
    currency            text not null default 'USD' check (char_length(currency) = 3),
    -- Lets the owner check the status of this one booking, or cancel it.
    manage_token        text not null,
    emailed_at          timestamptz,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now(),
    unique (kind, supplier_booking_id)
);

create index if not exists travel_bookings_user on public.travel_bookings (user_id);
create index if not exists travel_bookings_email on public.travel_bookings (email);

alter table public.travel_bookings enable row level security;
-- No policies: anon and authenticated can neither read nor write the table.
revoke all on public.travel_bookings from public, anon, authenticated;
grant select, insert, update on public.travel_bookings to service_role;

create or replace function public.my_travel_bookings()
returns table (
    id uuid, kind text, supplier_booking_id text, reference text, status text, is_test boolean,
    details jsonb, total numeric, currency text, manage_token text, email text, created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
    select b.id, b.kind, b.supplier_booking_id, b.reference, b.status, b.is_test,
           b.details, b.total, b.currency, b.manage_token, b.email, b.created_at
      from public.travel_bookings b
     where (select auth.uid()) is not null
       and (b.user_id = (select auth.uid())
            or b.email = (select lower(u.email) from auth.users u
                           where u.id = (select auth.uid()) and u.email_confirmed_at is not null))
     order by b.created_at desc
     limit 200
$$;

revoke all on function public.my_travel_bookings() from public, anon;
grant execute on function public.my_travel_bookings() to authenticated;

notify pgrst, 'reload schema';
