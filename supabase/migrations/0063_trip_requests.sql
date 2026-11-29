-- My trips, phase T2 (docs/roadmap/trip-itinerary.md): a question sent to a
-- clinic can sit in a trip as a requested visit before it has a date.
--
-- 1. my_patient_inquiries(): the signed-in person's own inquiries, so My trips
--    can offer to put them in a trip. Only who it was sent to, when, and its
--    status: never the message or the contact details.
-- 2. trip_items.on_day may be empty, but only for a requested visit (the date
--    isn't known until the clinic answers).
--
-- Needs 0062_trips.

create or replace function public.my_patient_inquiries()
returns table (id uuid, provider_id uuid, provider_name text, practitioner_id uuid, status text, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
    select i.id, i.provider_id, i.provider_name, i.practitioner_id, i.status, i.created_at
      from public.patient_inquiries i
     where (select auth.uid()) is not null
       and i.user_id = (select auth.uid())
     order by i.created_at desc
     limit 100
$$;

revoke all on function public.my_patient_inquiries() from public, anon;
grant execute on function public.my_patient_inquiries() to authenticated;

alter table public.trip_items alter column on_day drop not null;
alter table public.trip_items drop constraint if exists trip_items_day_needed;
alter table public.trip_items add constraint trip_items_day_needed
    check (on_day is not null or (source = 'requested' and kind = 'visit'));

notify pgrst, 'reload schema';
