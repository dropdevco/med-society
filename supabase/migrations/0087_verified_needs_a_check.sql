-- 0087: take Verified off any listing that still has no stored licence check.
--
-- Run after 0086, and only once the checks for paying customers are recorded and
-- the customers who fail or have none are told (docs/adr/0005-meaning-of-verified.md,
-- docs/licence-checks.md). On 19 Dec 2026 two listings showed the badge through a plan.
--
-- See who would lose it:
--   select name, tier from public.providers where verified and licence_checked_on is null;
--
-- Safe to run twice. Naming the column fires the trigger from 0086, which works
-- the value out from licence_checks.
do $$
begin
    if not exists (select 1 from pg_trigger where tgname = 'providers_verified_from_checks' and not tgisinternal) then
        raise exception 'apply 0086_licence_checks.sql first';
    end if;
    update public.providers set verified = verified where verified and licence_checked_on is null;
end $$;
