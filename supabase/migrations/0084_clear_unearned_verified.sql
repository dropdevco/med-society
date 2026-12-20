-- 0084: take the Verified badge off free listings. Nobody checked their licence.
--
-- Verified means a named person checked the doctor's licence at the official
-- registry, on a recorded date (docs/adr/0005-meaning-of-verified.md). No such
-- check is stored anywhere yet, so no free listing has earned it. The ones that
-- show it got it from the importer, which set `verified` whenever a licence
-- number was printed on the Doctoralia profile. 0002 cleared that once; the
-- Tijuana import came after it and set it again.
--
-- On 18 Dec 2026 production had 3,962 of them: 3,958 live (3,957 in Tijuana,
-- 1 in Juárez) and 4 hidden. All have `licensed` set, and none of the live ones
-- has an owner. They then show `licensed` instead: "Licence published".
--
-- Not touched:
--   - listings on a plan, paid or complimentary. Billing (0029) sets their
--     badge, and customers are told before that changes;
--   - `licensed`, `tier`, ranking and everything else.
--
-- Apply after PR 146 is live, for two reasons: it gives `licensed` a label and
-- an icon that cannot be read as "verified", and it stops the importer setting
-- the badge again.
--
-- Every cleared listing is logged in verified_cleared_0084, so it can be undone
-- exactly; see the end. Once the log exists, running this file again changes
-- nothing: by then a free listing may hold a badge that a person's check earned.
--
-- The directory shows the change within 5 minutes (trigger from 0079).

do $$
declare
    cleared integer;
begin
    if to_regclass('public.verified_cleared_0084') is not null then
        raise notice '0084 was already applied: nothing changed';
        return;
    end if;

    create table public.verified_cleared_0084 (
        provider_id uuid primary key,
        cleared_at  timestamptz not null default now()
    );
    alter table public.verified_cleared_0084 enable row level security;  -- no policies: server only
    revoke all on public.verified_cleared_0084 from public, anon, authenticated;
    comment on table public.verified_cleared_0084 is
        'Free listings whose Verified badge 0084 removed. Kept to undo it exactly; drop once ADR 0005 is fully built.';

    -- One statement, so a listing that changes plan meanwhile is judged once and
    -- the log holds exactly the rows that changed. The subscription test is a
    -- second guard: a listing with a plan that counts today is never cleared,
    -- even if its tier has not caught up.
    with gone as (
        update public.providers p
        set verified = false
        where p.verified
          and p.tier = 'basic'
          and not exists (select from public.provider_subscriptions s
                          where s.provider_id = p.id and public.sub_grants_access(s))
        returning p.id
    )
    insert into public.verified_cleared_0084 (provider_id) select id from gone;

    get diagnostics cleared = row_count;
    raise notice '0084 cleared the Verified badge on % free listings', cleared;
end $$;

-- Preview without changing anything (run before applying; read-only). Expect
-- about 3,958 live and 4 hidden, all licensed. Stop and look if it differs much.
-- preview begin
--   select p.status, p.region, p.source, p.licensed, count(*) as listings
--   from public.providers p
--   where p.verified and p.tier = 'basic'
--     and not exists (select from public.provider_subscriptions s
--                     where s.provider_id = p.id and public.sub_grants_access(s))
--   group by 1, 2, 3, 4 order by 5 desc;
-- preview end
--
-- Rollback (exact, from the log; puts back badges nobody earned):
-- rollback begin
--   update public.providers p set verified = true
--   from public.verified_cleared_0084 l where l.provider_id = p.id;
--   drop table public.verified_cleared_0084;
-- rollback end
