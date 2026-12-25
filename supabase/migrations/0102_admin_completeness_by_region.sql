-- 0102: how complete live listings are, one row per region.
--
-- Admin → Directory has a Region filter, and the card "What we know about each
-- live clinic" sits under it, but admin_site_overview (0026) counts filled-in
-- fields across every region at once. Choosing San Diego–Tijuana, the pilot,
-- left that card showing the whole directory. This function answers the same
-- counts per region, with two more that decide whether a profile converts:
--   prices    a published service with a price in pesos (services[].priceMxn)
--   licensed  a licence number was published on the source profile, or a
--             person checked it (verified; ADR 0005)
-- Every other count uses 0026's exact rule, so the "all regions" totals match.
--
-- Counts only: no name, contact field or id leaves the function.
-- Access is 0026's: SECURITY DEFINER behind _admin_guard(), so only a
-- confirmed e-mail in app_admins gets an answer; anon may not call it.
--
-- Until this is applied the card keeps 0026's all-region figures and says so
-- (src/components/admin/SitePanel.tsx), so it can be applied any time.
--
-- Re-runnable. Undo: drop function public.admin_completeness_by_region();

create or replace function public.admin_completeness_by_region()
returns jsonb
language plpgsql stable security definer
set search_path = public, auth
as $$
declare r jsonb;
begin
    perform public._admin_guard();

    select coalesce(jsonb_agg(to_jsonb(x) order by x.region), '[]'::jsonb) into r
    from (
        select coalesce(region, '(none)') as region,
               count(*) as live,
               count(*) filter (where coalesce(phone, '') <> '') as phone,
               count(*) filter (where coalesce(website, '') <> '') as website,
               count(*) filter (where coalesce(email, '') <> '') as email,
               count(*) filter (where coalesce(address, '') <> '') as address,
               count(*) filter (where hours is not null and hours::text not in ('null', '{}', '[]')) as hours,
               count(*) filter (where coalesce(description, '') <> '') as description,
               count(*) filter (where coalesce("imageUrl", '') <> '' or coalesce(array_length("galleryUrls", 1), 0) > 0) as photo,
               count(*) filter (where coalesce(array_length(languages, 1), 0) > 0) as languages,
               count(*) filter (where coalesce(array_length(insurances, 1), 0) > 0) as insurances,
               count(*) filter (where services is not null and services::text not in ('null', '[]', '{}')) as services,
               count(*) filter (where exists (
                   select 1 from jsonb_array_elements(case when jsonb_typeof(services) = 'array' then services else '[]'::jsonb end) s
                    where jsonb_typeof(s->'priceMxn') = 'number')) as prices,
               count(*) filter (where socials is not null and socials::text not in ('null', '{}', '[]')) as socials,
               count(*) filter (where lat is not null and lng is not null) as coordinates,
               count(*) filter (where coalesce("reviewCount", 0) > 0) as reviews,
               count(*) filter (where licensed or verified) as licensed,
               count(*) filter (where exists (select 1 from public.provider_details d where d.provider_id = providers.id)) as detail_profile
          from public.providers
         where status = 'live'
         group by 1
    ) x;

    return r;
end;
$$;
revoke all on function public.admin_completeness_by_region() from public, anon;
grant execute on function public.admin_completeness_by_region() to authenticated;
