-- Checks for 0075 after it has been applied (twice) to the rows in stubs.sql.
-- Every line prints "<label> | t"; run.sh fails on any "f" or empty value.
\pset format unaligned
\pset tuples_only on
\pset fieldsep ' | '
create function pg_temp.r(suffix text) returns boolean language sql as $$
    select public.provider_replies_within_day(('00000000-0000-0000-0000-0000000000' || suffix)::uuid) $$;

select '3 of 3 answered inside a day', pg_temp.r('a1') is true;
select '2 of 3 inside a day is "usually"', pg_temp.r('a2') is true;
select '1 of 3 inside a day is not', pg_temp.r('a3') is false;
select 'two questions are too few to say', pg_temp.r('a4') is false;
select 'questions older than 180 days do not count', pg_temp.r('a5') is false;
select 'questions under 24 h old are not judged yet', pg_temp.r('a6') is false;
select 'closed without an answer counts as not answered', pg_temp.r('a7') is false;
select 'no questions at all', pg_temp.r('a8') is false;
select 'a reply stamped before the question does not count as fast', pg_temp.r('a9') is false;
select 'never null (the profile shows nothing on false)', pg_temp.r('ff') is not null;

-- What the public key can and cannot do.
set role anon;
select 'anon can ask', public.provider_replies_within_day('00000000-0000-0000-0000-0000000000a1'::uuid) is true;
select 'anon still cannot read the questions', not has_table_privilege('anon', 'public.patient_inquiries', 'select');
reset role;
select 'the function returns a boolean only',
    (select pg_get_function_result('public.provider_replies_within_day(uuid)'::regprocedure)) = 'boolean';
