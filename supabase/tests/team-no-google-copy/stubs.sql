-- Stand-ins for the production objects provider_team touches, in a throwaway Postgres.
-- provider_team below is 0049's definition, which production still runs (read with
-- pg_get_functiondef on 24 Dec 2026, see supabase/tests/provider-page/stubs.sql).
-- The tables carry only the columns the function reads.
create role anon; create role authenticated;
grant usage on schema public to anon, authenticated;

create table public.providers (
    id uuid primary key, name text, specialty text[] default '{}', city text default 'Tijuana',
    "imageUrl" text, rating numeric, "reviewCount" integer, badges jsonb default '[]', service_names text[] default '{}',
    status text not null default 'live', source text);
create table public.clinic_practitioners (
    clinic_id uuid, practitioner_id uuid, status text default 'active', sort integer default 0,
    primary key (clinic_id, practitioner_id));

create or replace function public.provider_team(p_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'practitioners', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'id', p.id, 'name', p.name, 'specialty', p.specialty, 'imageUrl', p."imageUrl",
                       'city', p.city, 'rating', p.rating, 'reviewCount', p."reviewCount",
                       'badges', p.badges, 'serviceNames', p.service_names)
                   order by l.sort, p.name)
              from public.clinic_practitioners l
              join public.providers p on p.id = l.practitioner_id and p.status = 'live'
             where l.clinic_id = p_id and l.status = 'active'), '[]'::jsonb),
        'clinics', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'id', c.id, 'name', c.name, 'city', c.city, 'imageUrl', c."imageUrl",
                       'specialty', c.specialty, 'rating', c.rating, 'reviewCount', c."reviewCount")
                   order by c.name)
              from public.clinic_practitioners l
              join public.providers c on c.id = l.clinic_id and c.status = 'live'
             where l.practitioner_id = p_id and l.status = 'active'), '[]'::jsonb)
    )
    where exists (select 1 from public.providers where id = p_id and status = 'live');
$$;
revoke all on function public.provider_team(uuid) from public;
grant execute on function public.provider_team(uuid) to anon, authenticated;
