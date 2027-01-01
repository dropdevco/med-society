-- 0104: a clinic's roster stops handing out Google's copied rating.
--
-- provider_team(id) (0049) is the public list of a clinic's doctors, and of the
-- clinics a doctor practises at. It returns each listing's stored rating and
-- review count, and the clinic page (ClinicView) draws them as stars. For a
-- Google-only listing (source = 'google') those figures are Google's, copied at
-- import (issue #79). Google's terms let us keep the place ID only, and every
-- other surface already hides the copy: the profile (#139), the search cards
-- (#209), the dashboard (#212) and the JSON-LD. This is the last one that
-- still shows it to a visitor.
--
-- Same function, same shape. For a Google-only listing, rating and reviewCount
-- are null, so the copy never leaves the database. ClinicView already draws no
-- stars when the rating is null or 0, so the page needs no change. Every other
-- listing keeps its figures. provider_page (0101) calls this function, so the
-- profile's one-call read gets the same answer.
--
-- Display only: ranking still reads the copy (#79 step 4). Needs 0049. Safe to
-- run twice.

create or replace function public.provider_team(p_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'practitioners', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'id', p.id, 'name', p.name, 'specialty', p.specialty, 'imageUrl', p."imageUrl",
                       'city', p.city,
                       'rating', case when p.source = 'google' then null else p.rating end,
                       'reviewCount', case when p.source = 'google' then null else p."reviewCount" end,
                       'badges', p.badges, 'serviceNames', p.service_names)
                   order by l.sort, p.name)
              from public.clinic_practitioners l
              join public.providers p on p.id = l.practitioner_id and p.status = 'live'
             where l.clinic_id = p_id and l.status = 'active'), '[]'::jsonb),
        'clinics', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'id', c.id, 'name', c.name, 'city', c.city, 'imageUrl', c."imageUrl",
                       'specialty', c.specialty,
                       'rating', case when c.source = 'google' then null else c.rating end,
                       'reviewCount', case when c.source = 'google' then null else c."reviewCount" end)
                   order by c.name)
              from public.clinic_practitioners l
              join public.providers c on c.id = l.clinic_id and c.status = 'live'
             where l.practitioner_id = p_id and l.status = 'active'), '[]'::jsonb)
    )
    where exists (select 1 from public.providers where id = p_id and status = 'live');
$$;

revoke all on function public.provider_team(uuid) from public;
grant execute on function public.provider_team(uuid) to anon, authenticated;

-- Rollback: re-run section 6 of 0049_clinic_listings.sql (provider_team as it was).
