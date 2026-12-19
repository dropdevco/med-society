\pset format unaligned
\pset fieldsep ' | '
\pset tuples_only on
create function public.refused(q text, want text) returns boolean language plpgsql as $$
begin execute q; return false; exception when others then return sqlerrm like '%' || want || '%' or sqlstate = want; end $$;
create function public.badge(n int) returns text language sql stable as $$ select verified || ' ' || coalesce(licence_checked_on::text, '-') from public.providers where id = public.u(n) $$;
create function public.today() returns date language sql stable as $$ select (now() at time zone 'America/Tijuana')::date $$;

-- Straight after 0086
select '0086 alone changes no badge', (select string_agg(id::text, ',' order by id) from public.providers where verified) = (select string_agg(id::text, ',' order by id) from public.before where verified);

-- Who may call what
select set_config('test.uid', public.u(903)::text, false) is not null as "x" \gset
select 'a doctor cannot record a check', public.refused($$select public.admin_licence_check_record(public.u(1), '1234567', 'Ana Prueba Uno', 'match')$$, '42501');
select 'a doctor cannot read the checks', public.refused($$select public.admin_licence_overview()$$, '42501');
select 'a doctor cannot withdraw a check', public.refused($$select public.admin_licence_check_withdraw(public.u(1), 'a reason long enough')$$, '42501');
select 'nobody but the service role reads the table', not has_table_privilege('anon', 'public.licence_checks', 'select') and not has_table_privilege('authenticated', 'public.licence_checks', 'select') and has_table_privilege('service_role', 'public.licence_checks', 'select');
select 'no role writes the table directly', not bool_or(has_table_privilege(r, 'public.licence_checks', p)) from unnest(array['anon','authenticated','service_role']) r, unnest(array['insert','update','delete']) p;
select 'anon cannot call the admin functions', not has_function_privilege('anon', 'public.admin_licence_overview()', 'execute') and not has_function_privilege('anon', 'public.admin_licence_check_record(uuid,text,text,text,date,text)', 'execute') and not has_function_privilege('anon', 'public.admin_licence_check_withdraw(uuid,text)', 'execute');
select 'the internal functions are not callable', not bool_or(has_function_privilege(r, f, 'execute')) from unnest(array['anon','authenticated']) r, unnest(array['public.licence_checked_date(uuid,text,text)','public.providers_verified_trg()','public.licence_checks_apply_trg()','public.claim_licence_check_trg()']) f;
select 'the public can read the date', has_column_privilege('anon', 'public.providers', 'licence_checked_on', 'select');

-- Nothing but a check sets the badge
set role service_role;
update public.providers set verified = true, licence_checked_on = '2026-01-01' where id = public.u(1);
insert into public.providers (id, name, verified, licence_checked_on) values (public.u(50), 'Dr. Importado', true, '2026-01-01');
reset role;
select 'a script that writes verified is overruled', public.badge(1) = 'false -';
select 'an import that inserts verified is overruled', public.badge(50) = 'false -';

-- Plans
insert into public.provider_subscriptions (provider_id, plan, paid_through) values (public.u(8), 'promoted', now() + interval '20 days');
select public.recompute_provider_plan(public.u(8)) as "x" \gset
select 'buying a plan sets the tier', tier = 'promoted' and promoted from public.providers where id = public.u(8);
select 'buying a plan does not set the badge', public.badge(8) = 'false -';

-- Recording
select set_config('test.uid', public.u(901)::text, false) is not null as "x" \gset
select 'a match gives the badge and its date', public.admin_licence_check_record(public.u(1), ' 123 4567 ', 'ANA PRUEBA UNO', 'match') = jsonb_build_object('verified', true, 'checked_on', public.today());
select 'and the listing shows both', public.badge(1) = 'true ' || public.today();
select 'it stores who, when, which registry, number and result', (checked_by, checked_by_email, checked_on, registry, licence_number, result) = (public.u(901), 'checker@example.com', public.today(), 'sep', '1234567', 'match') from public.licence_checks where provider_id = public.u(1);
select 'the directory is told to refresh', (select count(*) from public.directory_changes) > 0;
select 'a clinic is refused', public.refused($$select public.admin_licence_check_record(public.u(3), '1234567', 'Clínica', 'match')$$, 'not_a_doctor');
select 'a listing with doctors of its own is refused', public.refused($$select public.admin_licence_check_record(public.u(4), '1234567', 'Clínica', 'match')$$, 'not_a_doctor');
select 'a US listing is refused', public.refused($$select public.admin_licence_check_record(public.u(6), '1234567', 'US Six', 'match')$$, 'not_a_sep_listing');
select 'a bad number is refused', public.refused($$select public.admin_licence_check_record(public.u(5), '12-34', 'Reclama Cinco', 'match')$$, 'bad_licence_number');
select 'no registry name is refused', public.refused($$select public.admin_licence_check_record(public.u(5), '1234567', ' ', 'match')$$, 'registry_name_required');
select 'an unknown result is refused', public.refused($$select public.admin_licence_check_record(public.u(5), '1234567', 'Reclama Cinco', 'ok')$$, 'bad_result') and public.refused($$select public.admin_licence_check_record(public.u(5), '1234567', 'Reclama Cinco', null)$$, 'bad_result');
select 'a future date is refused', public.refused($$select public.admin_licence_check_record(public.u(5), '1234567', 'Reclama Cinco', 'match', public.today() + 1)$$, 'bad_date');
select 'a mismatch gives no badge', public.admin_licence_check_record(public.u(5), '1234567', 'Otra Persona', 'mismatch') ->> 'verified' = 'false';

-- The name it was checked for
select set_config('test.uid', public.u(903)::text, false) is not null as "x" \gset
set role authenticated;
update public.providers set name = 'DRA. ANA PRUEBA UNO' where id = public.u(1);
reset role;
select 'accents, case and titles keep the badge', public.badge(1) = 'true ' || public.today();
set role authenticated;
update public.providers set name = 'Dr. Otro Doctor' where id = public.u(1);
reset role;
select 'renaming to another doctor drops the badge', public.badge(1) = 'false -';
select 'an owner cannot write the badge or its date', not has_column_privilege('authenticated', 'public.providers', 'verified', 'update') and not has_column_privilege('authenticated', 'public.providers', 'licence_checked_on', 'update');
select set_config('test.uid', public.u(901)::text, false) is not null as "x" \gset
select 'the renamed listing waits for a new check', (select q ->> 'reason' from jsonb_array_elements(public.admin_licence_overview() -> 'to_check') q where q ->> 'provider_id' = public.u(1)::text) = 'renamed';
update public.providers set name = 'Dra. Ana Prueba Uno' where id = public.u(1);
select 'the right name brings it back', public.badge(1) = 'true ' || public.today();
update public.providers set kind = 'clinic' where id = public.u(1);
select 'turning into a clinic drops it', public.badge(1) = 'false -';
update public.providers set kind = null where id = public.u(1);

-- Later checks and withdrawing
select 'an older match does not beat a newer one', public.admin_licence_check_record(public.u(1), '1234567', 'Ana Prueba Uno', 'match', public.today() - 30) ->> 'checked_on' = public.today()::text;
select 'a later failed check drops the badge', public.admin_licence_check_record(public.u(1), '1234567', 'Ana Prueba Uno', 'not_found') ->> 'verified' = 'false';
select 'withdrawing needs a reason', public.refused(format('select public.admin_licence_check_withdraw(%L, %L)', (select id from public.licence_checks where provider_id = public.u(1) and result = 'not_found'), 'short'), 'reason_required');
select 'withdrawing the failed check brings the match back', public.admin_licence_check_withdraw((select id from public.licence_checks where provider_id = public.u(1) and result = 'not_found'), 'Typed the wrong number') ->> 'verified' = 'true';
select public.admin_licence_check_withdraw(id, 'Recorded on the wrong listing') is not null as "x" from public.licence_checks where provider_id = public.u(1) and result = 'match' and withdrawn_at is null order by checked_on desc limit 1 \gset
select 'the older match then decides, with its own date', public.badge(1) = 'true ' || (public.today() - 30);
select 'a withdrawn check is kept, with who and why', count(*) = 2 and bool_and(withdrawn_by = public.u(901) and char_length(withdrawn_reason) >= 10) from public.licence_checks where provider_id = public.u(1) and withdrawn_at is not null;

-- Claims, through the real admin_claim_decide
select 'rejecting a claim still works', public.admin_claim_decide(public.u(112), 'reject', 'We could not confirm it') ->> 'status' = 'rejected';
select 'a rejected claim saves no check', not exists (select 1 from public.licence_checks where claim_id = public.u(112));
delete from public.licence_checks where provider_id = public.u(5);
select 'approving a doctor''s claim still works', public.admin_claim_decide(public.u(105), 'approve', null, null, '{"id_matches_name": true, "credential_verified": true, "contact_confirmed": true}') ->> 'status' = 'approved';
select 'and gives the badge', public.badge(5) = 'true ' || public.today();
select 'the check names the reviewer and the claim', (checked_by_email, licence_number, registry_name, claim_id) = ('checker@example.com', '1234567', 'Reclama Cinco Pérez', public.u(105)) from public.licence_checks where provider_id = public.u(5);
select public.admin_claim_decide(public.u(106), 'approve', null, null, '{"id_matches_name": true, "credential_verified": true, "contact_confirmed": true}') as "x" \gset
select 'a US claim is approved without a badge', public.badge(6) = 'false -' and (select status from public.provider_claims where id = public.u(106)) = 'approved';
select public.admin_claim_decide(public.u(110), 'approve', null, null, '{"id_matches_name": true, "credential_verified": true, "contact_confirmed": true}') as "x" \gset
select 'a clinic owner''s claim is approved without a badge', public.badge(10) = 'false -' and (select status from public.provider_claims where id = public.u(110)) = 'approved';
update public.provider_claims set status = 'approved', reviewer_checks = '{"credential_verified": true}' where id = public.u(111);
select 'an approval with no person behind it gives no badge', public.badge(11) = 'false -';

-- What is waiting
select 'the queue lists plan badges and ticked claims', (select string_agg((q ->> 'name') || ':' || (q ->> 'reason'), ',' order by q ->> 'name') from jsonb_array_elements(public.admin_licence_overview() -> 'to_check') q) = 'Clínica Plan Tres:plan,Dr. Aprobado Antes:claim,Dr. Paga Plan Dos:plan,Dr. Plan Vencido:plan';
select 'a plan badge shows the claim''s cédula to check', (select q ->> 'licence_number' from jsonb_array_elements(public.admin_licence_overview() -> 'to_check') q where q ->> 'name' = 'Dr. Paga Plan Dos') = '2222222';

-- The paying customer's path: check first, then 0087
select 'a check on a paying customer keeps the badge', public.admin_licence_check_record(public.u(2), '2222222', 'Paga Plan Dos', 'match') ->> 'verified' = 'true';
