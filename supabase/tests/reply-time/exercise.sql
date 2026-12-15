-- Checks for 0075 after it has been applied (twice) to the rows in rows.sql.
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
select 'a reply stamped up to a minute before the question counts as 0 h, as in the queue', pg_temp.r('a9') is true;
select 'an appointment date recorded inside a day is an answer', pg_temp.r('b1') is true;
select 'the earlier of the date and the written reply is the answer', pg_temp.r('b2') is true;
select 'a date recorded after a day is a slow answer', pg_temp.r('b3') is false;
select 'an answer with no recorded time is left out, as in the queue', pg_temp.r('b4') is true;
select 'questions marked contacted before tracking (no times) are left out', pg_temp.r('c1') is true;
select 'questions closed before tracking (no closed_at, no answer) are left out', pg_temp.r('c2') is true;
select 'questions closed through the queue with no answer still count', pg_temp.r('c3') is false;
select 'leaving out untracked rows does not lower the bar of three', pg_temp.r('c4') is false;
select 'an older contacted row that has a date is not untracked and counts', pg_temp.r('c5') is false;
select 'the queue''s Close on the untracked rows does not cost the line', pg_temp.r('c6') is true;
select 'the close step really ran (closed_at and status_before_close set, no contacted_at)',
    (select bool_and(status = 'closed' and closed_at is not null and status_before_close = 'contacted' and contacted_at is null)
       from public.patient_inquiries
      where provider_id = '00000000-0000-0000-0000-0000000000c6'::uuid and created_at < timestamptz '2026-12-01');
select 'a real contact closed with no answer still counts', pg_temp.r('c7') is false;
select 'untracked rows closed then reopened stay out', pg_temp.r('c8') is true;
select 'rows closed before tracking, then reopened, count as waiting (as the queue lists them late)', pg_temp.r('c9') is false;
select 'untracked rows marked Clinic contacted today count as waiting (as the queue lists them late)', pg_temp.r('ca') is false;
select 'never null (the profile shows nothing on false)', pg_temp.r('ff') is not null;

-- What the public key can and cannot do.
set role anon;
select 'anon can ask', public.provider_replies_within_day('00000000-0000-0000-0000-0000000000a1'::uuid) is true;
select 'anon still cannot read the questions', not has_table_privilege('anon', 'public.patient_inquiries', 'select');
reset role;
select 'the function returns a boolean only',
    (select pg_get_function_result('public.provider_replies_within_day(uuid)'::regprocedure)) = 'boolean';
