-- 0082: the GHA and JCI badges show the accreditor's own seal instead of initials: GHA's for the
-- program the badge names, JCI's Gold Seal, Accredited or Certified (facts.seal,
-- public/logos/orgs/<org>/<seal>.png). With no seal known, the organization's logo shows.
--
-- Logo use confirmed by Emilio, 18 Dec 2026 (docs/sources/README.md, Logo use).
-- logo_permission_at is the day it was recorded, as in 0045 and 0067.
-- Needs 0058, and the files public/logos/orgs/gha.png, jci.png, gha/*.png and jci/*.png deployed first
-- (until then a tile falls back to its initials). Safe to run twice.
-- Run in: Supabase dashboard -> SQL editor (or apply_migration).

update public.organizations
set logo_url = '/logos/orgs/' || slug || '.png',
    logo_permission_at = timestamptz '2026-12-18 00:00:00+00'
where slug in ('gha', 'jci');

-- Both adapters read the seal from now on. Records loaded before that have none, so set
-- it for the one program our listings hold: GHA showed this seal on all four of its cards on 18 Dec 2026.
update public.source_entries set facts = facts || '{"seal":"medical-travel"}'
where source_slug = 'gha' and label = 'Ambulatory Center Accreditation for Medical Travel';
update public.listing_affiliations set facts = coalesce(facts, '{}'::jsonb) || '{"seal":"medical-travel"}'
where source_slug = 'gha' and label = 'Ambulatory Center Accreditation for Medical Travel';

-- Every JCI record loaded so far with an accreditation; certifications were not read before this.
update public.source_entries set facts = facts || '{"seal":"accredited"}'
where source_slug = 'jci' and facts ? 'accreditations';
update public.listing_affiliations set facts = facts || '{"seal":"accredited"}'
where source_slug = 'jci' and facts ? 'accreditations';

-- Badges cache the logo and the facts, so rebuild the listings that hold one of these two.
select public.refresh_listing_badges(coalesce(array_agg(id), '{}'::uuid[]))
from public.providers
where badges @> '[{"org":"gha"}]' or badges @> '[{"org":"jci"}]';

-- Rollback:
--     update public.organizations set logo_url = null, logo_permission_at = null where slug in ('gha', 'jci');
--     update public.source_entries set facts = facts - 'seal' where source_slug in ('gha', 'jci');
--     update public.listing_affiliations set facts = facts - 'seal' where source_slug in ('gha', 'jci');
--     then rebuild badges with the select above.
