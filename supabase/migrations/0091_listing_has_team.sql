-- The "Claim it" link on a profile follows who runs the listing, not its plan.
--
-- WHY
--   The profile showed "Is this your clinic? Claim it" (and, on a clinic with no
--   doctors listed, "Run this clinic? Claim it and add your doctors") whenever the
--   listing was on the free plan (tier = 'basic'). A listing someone already runs
--   stays on the free plan until they pay, so on 21 Dec 2026 five owned listings
--   still invited strangers to claim them. Who runs a listing is in provider_owners,
--   which the browser cannot read for someone else's listing (RLS), so the page
--   could not ask.
--
-- WHAT CHANGES
--   listing_has_team(p_id): true when anyone (owner or staff) is on the listing's
--   team. It says only that, never who, and is callable without signing in. A
--   listing with a team is joined by its admin's invite, not by a second claim
--   (open-questions.md, Isaac 16 Dec), so the profile hides the link for it.
--   Nothing else changes; the site falls back to the plan check until this is
--   applied (src/hooks/useListingHasTeam.ts).
--
-- Run in: Supabase dashboard -> SQL editor (or apply_migration). Check
-- production's schema_migrations for the number first. Re-runnable.
-- Tested by: bash supabase/tests/listing-has-team/run.sh

begin;

create or replace function public.listing_has_team(p_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
    select exists (select 1 from public.provider_owners where provider_id = p_id);
$$;

revoke all on function public.listing_has_team(uuid) from public;
grant execute on function public.listing_has_team(uuid) to anon, authenticated, service_role;

commit;
