-- 0082: the GHA and JCI badges show their logos instead of initials.
--
-- Logo use confirmed by Emilio, 18 Dec 2026 (docs/sources/README.md, Logo use).
-- logo_permission_at is the day it was recorded, as in 0045 and 0067.
-- Needs 0058, and the files public/logos/orgs/gha.png and jci.png deployed first
-- (until then a tile falls back to its initials). Safe to run twice.
-- Run in: Supabase dashboard -> SQL editor (or apply_migration).

update public.organizations
set logo_url = '/logos/orgs/' || slug || '.png',
    logo_permission_at = timestamptz '2026-12-18 00:00:00+00'
where slug in ('gha', 'jci');

-- Badges cache the logo, so rebuild the listings that hold one of these two.
select public.refresh_listing_badges(coalesce(array_agg(id), '{}'::uuid[]))
from public.providers
where badges @> '[{"org":"gha"}]' or badges @> '[{"org":"jci"}]';

-- Rollback:
--     update public.organizations set logo_url = null, logo_permission_at = null where slug in ('gha', 'jci');
--     then rebuild badges with the select above.
