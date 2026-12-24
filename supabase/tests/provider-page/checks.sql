-- provider_page (0101) answers exactly what the three calls it replaces answer, as the browser key, through the throttle.
-- Each check prints t.
\pset tuples_only on
\pset format unaligned
\pset fieldsep ' | '

-- As PostgREST sets it for a call through the API: the anon role, its claims and the caller's headers.
create function pg_temp.as_api(ip text) returns void language sql as $$
    select set_config('role', 'anon', false),
           set_config('request.jwt.claims', '{"role":"anon"}', false),
           set_config('request.headers', jsonb_build_object('cf-connecting-ip', ip)::text, false),
           set_config('test.uid', '', false);
$$;
create function pg_temp.reads(ip text) returns integer language sql security definer as $$
    select coalesce(sum(n), 0)::int from public.provider_read_throttle where provider_read_throttle.ip = reads.ip $$;

select pg_temp.as_api('203.0.113.1');

-- 1. A live clinic: the provider is provider_public's answer, the team is provider_team's.
select 'clinic: provider as provider_public',
       public.provider_page('00000000-0000-4000-8000-0000000000c1') -> 'provider'
       = public.provider_public('00000000-0000-4000-8000-0000000000c1');
select 'clinic: team as provider_team',
       public.provider_page('00000000-0000-4000-8000-0000000000c1') -> 'team'
       = public.provider_team('00000000-0000-4000-8000-0000000000c1');
select 'clinic: one practitioner (the pending one is not public)',
       jsonb_array_length(public.provider_page('00000000-0000-4000-8000-0000000000c1') -> 'team' -> 'practitioners') = 1;
select 'clinic: no reviews, an empty list',
       public.provider_page('00000000-0000-4000-8000-0000000000c1') -> 'reviews' = '[]'::jsonb;

-- 2. A live doctor with reviews: same reviews, same order, same limit as provider_reviews.
select 'doctor: 5 reviews by default',
       jsonb_array_length(public.provider_page('00000000-0000-4000-8000-0000000000d1') -> 'reviews') = 5;
select 'doctor: reviews as provider_reviews, in its order',
       public.provider_page('00000000-0000-4000-8000-0000000000d1', 8) -> 'reviews'
       = (select jsonb_agg(to_jsonb(r)) from public.provider_reviews('00000000-0000-4000-8000-0000000000d1', 8) r);
select 'doctor: newest first, ties by id (review 3 before its same-day twin)',
       (public.provider_page('00000000-0000-4000-8000-0000000000d1', 4) -> 'reviews' -> 2 ->> 'body') = 'Muy buena atencion, numero 3'
   and (public.provider_page('00000000-0000-4000-8000-0000000000d1', 4) -> 'reviews' -> 3 ->> 'body') = 'Misma fecha que la tercera';
select 'doctor: at most 20 reviews',
       jsonb_array_length(public.provider_page('00000000-0000-4000-8000-0000000000d1', 500) -> 'reviews') = 20;
select 'doctor: 0 asks for no reviews',
       public.provider_page('00000000-0000-4000-8000-0000000000d1', 0) -> 'reviews' = '[]'::jsonb;
select 'doctor: author reduced to first name and initial',
       public.provider_page('00000000-0000-4000-8000-0000000000d1', 1) -> 'reviews' -> 0 ->> 'author_label' = 'Paciente 1.';
select 'doctor: translations travel with the review',
       (select count(*) from jsonb_array_elements(public.provider_page('00000000-0000-4000-8000-0000000000d1', 20) -> 'reviews') x
         where x ->> 'body_en' = 'Very good care') > 0;
select 'doctor: the clinic it practises at',
       public.provider_page('00000000-0000-4000-8000-0000000000d1') -> 'team' -> 'clinics' -> 0 ->> 'name' = 'Clinica Inventada';

-- 3. Not live, or unknown: nothing for a visitor.
select 'pending: no provider, team or reviews for a visitor',
       public.provider_page('00000000-0000-4000-8000-0000000000d2')
       = '{"provider": null, "team": null, "reviews": []}'::jsonb;
select 'hidden: nothing for a visitor',
       public.provider_page('00000000-0000-4000-8000-0000000000d3')
       = '{"provider": null, "team": null, "reviews": []}'::jsonb;
select 'unknown id: nothing',
       public.provider_page('00000000-0000-4000-8000-00000000ffff')
       = '{"provider": null, "team": null, "reviews": []}'::jsonb;

-- 4. The throttle of 0032 counts one read per page, as provider_public alone did.
select pg_temp.as_api('203.0.113.2');
select 'throttle: one page, one read counted',
       (select pg_temp.reads('203.0.113.2') = 0)
   and (public.provider_page('00000000-0000-4000-8000-0000000000d1') is not null)
   and (select pg_temp.reads('203.0.113.2') = 1);
reset role;
insert into public.provider_read_throttle (ip, minute, n) values ('203.0.113.3', date_trunc('minute', now()), 90);
select pg_temp.as_api('203.0.113.3');
do $$
begin
    perform public.provider_page('00000000-0000-4000-8000-0000000000d1');
    raise exception 'the 91st read in a minute was not refused';
exception when sqlstate 'PT429' then
    raise notice 'ok: the 91st read in a minute is refused (PT429)';
end $$;
select 'throttle: still refused once over the limit, no data handed out', true;

-- 5. The person who manages the pending listing sees its row, still without team or reviews.
reset role;
select set_config('role', 'authenticated', false), set_config('test.uid', '00000000-0000-4000-8000-00000000aaaa', false),
       set_config('request.jwt.claims', '{"role":"authenticated"}', false),
       set_config('request.headers', '{"cf-connecting-ip":"203.0.113.4"}', false) \g /dev/null
select 'manager: sees the pending row as provider_public shows it',
       public.provider_page('00000000-0000-4000-8000-0000000000d2') -> 'provider'
       = public.provider_public('00000000-0000-4000-8000-0000000000d2')
   and public.provider_page('00000000-0000-4000-8000-0000000000d2') -> 'provider' ->> 'name' = 'Dr. Pendiente Dos';
select 'manager: no team or reviews for a listing that is not live',
       public.provider_page('00000000-0000-4000-8000-0000000000d2') -> 'team' = 'null'::jsonb
   and public.provider_page('00000000-0000-4000-8000-0000000000d2') -> 'reviews' = '[]'::jsonb;

-- 6. No new door: it runs as the caller, and the caller still cannot read contact columns in bulk.
reset role;
select 'runs as the caller (not security definer)',
       not prosecdef from pg_proc where oid = 'public.provider_page(uuid, integer)'::regprocedure;
select 'anon and authenticated may call it',
       has_function_privilege('anon', 'public.provider_page(uuid, integer)', 'execute')
   and has_function_privilege('authenticated', 'public.provider_page(uuid, integer)', 'execute');
select 'anon still cannot read phone or e-mail columns directly',
       not has_column_privilege('anon', 'public.providers', 'phone', 'select')
   and not has_column_privilege('anon', 'public.providers', 'email', 'select');
select 'anon still cannot read the throttle table',
       not has_table_privilege('anon', 'public.provider_read_throttle', 'select');
