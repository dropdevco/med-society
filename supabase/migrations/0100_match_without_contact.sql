-- 0100: the listing matcher stops matching on phone and e-mail.
--
-- bh_match_providers (0005d) is open to visitors and scored a listing up when
-- the phone or e-mail typed in was the listing's own, and said so in
-- `reasons`. So anyone with the public key could ask "whose phone is this?"
-- and get the listing back, which undoes 0032 (contact data never comes from
-- bulk reads). Now it matches on name, organization and city only, for every
-- caller.
--
-- The signature stays as it is: browsers still running the old survey code
-- send p_phone and p_email, and PostgREST would turn the call down if the
-- function no longer took them. They are accepted and ignored.
--
-- Callers: the border health survey (src/components/borderhealth/onboarding/
-- logic.ts, no longer sends them) and the clinic team search (src/lib/team.ts,
-- name only). admin_doctor_lookup (0069) has its own query and does not call
-- this. The claim review keeps comparing the claimant's phone with the
-- listing's (0047 phone_matches_listing), which only the team sees.
--
-- Re-runnable. Undo: re-apply 0005d_borderhealth_match_materialize.sql.

create or replace function public.bh_match_providers(
    p_name  text,
    p_org   text,
    p_phone text default null,   -- ignored since 0100
    p_email text default null,   -- ignored since 0100
    p_city  text default null
)
returns table (
    id         uuid,
    name       text,
    address    text,
    city       text,
    country    text,
    specialty  text[],
    "imageUrl" text,
    owned      boolean,
    score      real,
    reasons    text[]
)
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
    -- materialized: otherwise the planner inlines q and re-runs unaccent on
    -- the query strings once per listing, which is most of the cost.
    with q as materialized (
        select nullif(public.bh_norm(p_name), '')  as n,
               nullif(public.bh_norm(p_org), '')   as o,
               public.bh_norm(p_city)                as c
    ),
    scored as (
        select p.*,
               greatest(
                   coalesce(extensions.similarity(p.name_norm, q.n), 0),
                   coalesce(extensions.similarity(p.name_norm, q.o), 0),
                   case when length(q.n) >= 5 then coalesce(extensions.strict_word_similarity(q.n, p.name_norm), 0) * 0.9 else 0 end,
                   case when length(q.o) >= 5 then coalesce(extensions.strict_word_similarity(q.o, p.name_norm), 0) * 0.9 else 0 end
               )                                                                as m_name,
               (q.c <> '' and p.city_norm <> '' and (p.city_norm like '%' || q.c || '%'
                               or q.c like '%' || p.city_norm || '%')) as m_city
        from public.providers p, q
        where p.status = 'live'
    ),
    ranked as (
        select s.id, s.name, s.address, s.city, s.country, s.specialty, s."imageUrl",
               exists (select 1 from public.provider_owners o where o.provider_id = s.id) as owned,
               (s.m_name + case when s.m_city then 0.1 else 0 end)::real as score,
               array_remove(array[
                   'name',
                   case when s.m_city then 'city' end
               ], null) as reasons
        from scored s
        where s.m_name >= 0.5
    ),
    -- The directory holds a few Google/Doctoralia duplicates of one clinic;
    -- show each place once, preferring a copy that is already owned.
    deduped as (
        select distinct on (lower(r.name), lower(r.address)) r.*
        from ranked r
        order by lower(r.name), lower(r.address), r.owned desc, r.score desc
    )
    select * from deduped
    order by score desc
    limit 5;
$$;

revoke all on function public.bh_match_providers(text, text, text, text, text) from public;
grant execute on function public.bh_match_providers(text, text, text, text, text) to anon, authenticated;
