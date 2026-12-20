\pset format unaligned
\pset fieldsep ' | '
\pset tuples_only on
select '0087 keeps the checked customer', public.badge(2) = 'true ' || public.today();
select '0087 clears plan badges without a check', public.badge(3) = 'false -' and public.badge(9) = 'false -';
select 'every badge now has a stored, matching check', not exists (select 1 from public.providers p where p.verified and not exists (select 1 from public.licence_checks c where c.provider_id = p.id and c.result = 'match' and c.withdrawn_at is null and c.checked_on = p.licence_checked_on));
select 'plan tiers are unchanged', (select tier from public.providers where id = public.u(3)) = 'featured';
select public.recompute_provider_plan(public.u(9)) as "x" \gset
select 'a plan ending does not bring an old badge back', public.badge(9) = 'false -' and (select tier from public.providers where id = public.u(9)) = 'basic';
update public.provider_subscriptions set status = 'canceled', paid_through = now() - interval '90 days' where provider_id = public.u(2);
select public.recompute_provider_plan(public.u(2)) as "x" \gset
select 'a plan ending keeps a checked badge', public.badge(2) = 'true ' || public.today() and (select tier from public.providers where id = public.u(2)) = 'basic';
update public.licence_checks set checked_by = null where provider_id = public.u(2);
select 'a check without its account still names the checker', checked_by_email = 'checker@example.com' from public.licence_checks where provider_id = public.u(2);
