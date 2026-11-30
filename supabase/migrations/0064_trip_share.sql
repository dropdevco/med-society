-- My trips, phase T3 (docs/roadmap/trip-itinerary.md): a read-only link to a
-- trip, for family, that needs no account.
--
-- The owner turns it on and off with trip_share_set(). The link carries a
-- 64-character random token; switching it off and on again makes a new one,
-- so an old link stops working. It also stops working a week after the trip.
--
-- shared_trip(token) is the only way in, and it leaves things out:
--   * always: booking numbers, prices, e-mail, manage tokens, room details, and
--     the confirmation numbers typed into items
--   * unless the owner chose to show them: who the doctor's visit is with,
--     where it is, the clinic's listing, and every item's notes (notes are
--     where people write things like "bring the X-rays")
--
-- Needs 0062_trips and 0063_trip_requests.

alter table public.trips add column if not exists share_token text unique
    check (share_token is null or share_token ~ '^[0-9a-f]{64}$');
alter table public.trips add column if not exists share_medical boolean not null default false;

-- Turns the owner's link on (keeping the token it has) or off, and says whether
-- the doctor's visit is shown in full. Returns the token, or null when off.
create or replace function public.trip_share_set(p_trip uuid, p_on boolean, p_medical boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_token text;
begin
    update public.trips t
       set share_token = case when p_on then coalesce(t.share_token, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')) end,
           share_medical = coalesce(p_medical, false)
     where t.id = p_trip and t.user_id = (select auth.uid())
    returning t.share_token into v_token;
    if not found then
        raise exception 'not your trip' using errcode = 'insufficient_privilege';
    end if;
    return v_token;
end
$$;

revoke all on function public.trip_share_set(uuid, boolean, boolean) from public, anon;
grant execute on function public.trip_share_set(uuid, boolean, boolean) to authenticated;

create or replace function public.shared_trip(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    with t as (
        select * from public.trips
         where p_token ~ '^[0-9a-f]{64}$' and share_token = p_token and current_date <= ends_on + 7
    ), i as (
        select it.*, (it.kind = 'visit' and not t.share_medical) as hide, t.share_medical as med
          from public.trip_items it join t on t.id = it.trip_id
    )
    select jsonb_build_object(
        'trip', (select jsonb_build_object('id', t.id, 'name', t.name, 'region', t.region, 'starts_on', t.starts_on, 'ends_on', t.ends_on, 'share_medical', t.share_medical) from t),
        'items', coalesce((select jsonb_agg(jsonb_build_object(
            'id', i.id, 'trip_id', i.trip_id, 'kind', i.kind, 'source', i.source, 'booking_id', i.booking_id,
            'inquiry_id', null, 'provider_id', case when i.hide then null else i.provider_id end,
            'on_day', i.on_day, 'at_time', i.at_time, 'until_day', i.until_day, 'until_time', i.until_time,
            'title', case when i.hide then '' else i.title end,
            'place', case when i.hide then '' else i.place end,
            'confirmation', '',
            'notes', case when i.med then i.notes else '' end
        ) order by i.on_day nulls first, i.at_time) from i), '[]'::jsonb),
        'bookings', coalesce((select jsonb_agg(jsonb_build_object(
            'id', b.id, 'kind', b.kind, 'reference', '', 'status', b.status, 'is_test', b.is_test,
            'details', jsonb_strip_nulls(jsonb_build_object(
                'title', b.details->'title', 'address', b.details->'address', 'city', b.details->'city',
                'checkin', b.details->'checkin', 'checkout', b.details->'checkout', 'photo', b.details->'photo',
                'legs', (select jsonb_agg(jsonb_build_object('from', l->'from', 'to', l->'to', 'depart', l->'depart', 'arrive', l->'arrive', 'airline', l->'airline', 'flight', l->'flight'))
                           from jsonb_array_elements(coalesce(b.details->'legs', '[]'::jsonb)) l)
            ))
        )) from public.travel_bookings b where b.id in (select booking_id from i where booking_id is not null)), '[]'::jsonb)
    )
    where exists (select 1 from t)
$$;

revoke all on function public.shared_trip(text) from public;
grant execute on function public.shared_trip(text) to anon, authenticated;

notify pgrst, 'reload schema';
