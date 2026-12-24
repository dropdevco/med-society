-- 0101: one database call for a profile page instead of three.
--
-- The readable profile page that crawlers get (/providers/:id without
-- Sec-Fetch-Dest, api/agent.ts providerPage) asked the API three times per
-- page: provider_public, provider_team and provider_reviews. On 18 Dec 2026 a
-- crawler walked thousands of different profiles, each one a cache miss, and
-- those three calls ran about 950 times an hour for 14 hours until the database
-- stopped answering (docs/crawler-load.md). Each call is a separate trip
-- through the API server, its connection pool and a transaction of its own, on
-- the same small machine as Postgres.
--
-- provider_page(id, reviews) answers with all three in one go:
--   { "provider": provider_public(id), "team": provider_team(id), "reviews": [...] }
--
-- It adds no new door to anything:
--   * It runs as the caller (no SECURITY DEFINER) and only calls the three
--     functions the caller may already call, so it can read exactly what they
--     can and nothing more.
--   * The provider comes from provider_public, so the per-IP throttle of 0032
--     still counts every read, and contact data still comes one provider at a
--     time (AGENTS.md: contact data never comes from bulk reads).
--   * Team and reviews are asked only for a live listing, as before; a
--     pending listing shown to the people who manage it gets neither.
--   * p_reviews = 0 skips the reviews (the API's provider lookup has no use
--     for them); anything above 20 is cut to 20 by provider_reviews itself.
--
-- Until this is applied the site keeps making the three calls (api/agent.ts
-- falls back when the function is missing), so it can be applied any time.
--
-- Re-runnable. Undo: drop function public.provider_page(uuid, integer);

create or replace function public.provider_page(p_id uuid, p_reviews integer default 5)
returns jsonb
language plpgsql
volatile          -- provider_public writes its throttle counter
set search_path = public, pg_temp
as $$
declare
    v_provider jsonb := public.provider_public(p_id);
    v_team     jsonb;
    v_reviews  jsonb := '[]'::jsonb;
begin
    if v_provider is null or v_provider ->> 'status' is distinct from 'live' then
        return jsonb_build_object('provider', v_provider, 'team', null, 'reviews', v_reviews);
    end if;

    v_team := public.provider_team(p_id);

    if coalesce(p_reviews, 0) > 0 then
        select coalesce(jsonb_agg(to_jsonb(r) - 'n' order by r.n), '[]'::jsonb)
          into v_reviews
          from public.provider_reviews(p_id, p_reviews)
               with ordinality as r(author_label, rating, published_at, body, body_es, body_en, source_lang, n);
    end if;

    return jsonb_build_object('provider', v_provider, 'team', v_team, 'reviews', v_reviews);
end;
$$;

revoke all on function public.provider_page(uuid, integer) from public;
grant execute on function public.provider_page(uuid, integer) to anon, authenticated;
