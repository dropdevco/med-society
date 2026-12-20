-- Checks for 0084. Every line prints "<label> | t"; run.sh fails on any "f" or
-- empty value. public.before is a copy of providers taken before 0084 ran.
\pset format unaligned
\pset tuples_only on
\pset fieldsep ' | '
create function pg_temp.id(n int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid $$;
create function pg_temp.badge(n int) returns boolean language sql as $$ select verified from public.providers where id = pg_temp.id(n) $$;

select 'an imported badge is gone', not pg_temp.badge(1);
select 'a hidden listing loses it too', not pg_temp.badge(2);
select 'a listing added by hand loses it too', not pg_temp.badge(3);
select 'a listing whose plan ran out loses it', not pg_temp.badge(9);
select 'a paying customer keeps it', pg_temp.badge(6);
select 'a complimentary plan keeps it', pg_temp.badge(7);
select 'a live subscription keeps it even if the tier lags', pg_temp.badge(8);
select 'nothing else changed on any listing', not exists (
    select from public.providers p join public.before b using (id)
    where to_jsonb(p) - 'verified' is distinct from to_jsonb(b) - 'verified');
select 'every cleared listing still says its licence is published', not exists (
    select from public.providers p join public.verified_cleared_0084 l on l.provider_id = p.id where not p.licensed);
select 'the log holds exactly the listings that changed', (
    select array_agg(provider_id order by provider_id) from public.verified_cleared_0084) =
    (select array_agg(p.id order by p.id) from public.providers p join public.before b using (id) where p.verified is distinct from b.verified);
select 'the log has five rows', (select count(*) from public.verified_cleared_0084) = 5;
select 'the log is closed to the public', not has_table_privilege('anon', 'public.verified_cleared_0084', 'select')
    and not has_table_privilege('authenticated', 'public.verified_cleared_0084', 'select')
    and (select relrowsecurity from pg_class where oid = 'public.verified_cleared_0084'::regclass);
select 'the directory was told to refresh', (select count(*) from public.directory_changes) > 0;

-- A plan bought later and then ended must not bring the old badge back (0029 remembers the one before the plan).
insert into public.provider_subscriptions (provider_id, plan, status, paid_through) values (pg_temp.id(10), 'promoted', 'active', now() + interval '20 days');
select 'billing: the plan switches on', public.recompute_provider_plan(pg_temp.id(10)) = 'promoted';
update public.provider_subscriptions set status = 'lapsed', paid_through = now() - interval '9 days' where provider_id = pg_temp.id(10);
select 'billing: the plan ends', public.recompute_provider_plan(pg_temp.id(10)) = 'basic';
select 'billing: the old badge does not come back', not pg_temp.badge(10);
