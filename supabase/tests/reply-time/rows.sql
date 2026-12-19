-- Synthetic questions for 0075, written after the real 0009, 0026 and 0072 are
-- applied (run.sh). No real patient, doctor or clinic.
--
-- Rows as they were before 0072 (status 'contacted' or 'closed' with no times)
-- are inserted directly: nothing was backfilled. Everything the team does in
-- Admin → Inquiries after 0072 (Close, Reopen, Clinic contacted) goes through
-- 0072's own admin_inquiry_mark, as the made-up admin from stubs.sql, so the
-- rows carry exactly what the queue writes (closed_at, status_before_close, …).
select set_config('test.uid', '00000000-0000-0000-0000-00000000000a', false);

create function pg_temp.pid(p text) returns uuid language sql immutable as $$
    select ('00000000-0000-0000-0000-0000000000' || p)::uuid $$;

-- One synthetic question. Times after the question are offsets from created_at;
-- null means "not recorded". p_date: the offset at which the team recorded the
-- clinic's appointment date in Trip requests (0065 sets appointment_on,
-- appointment_set_at and contacted_at, never replied_at). p_date_untimed: a date
-- on record with no appointment_set_at. p_closed: the team pressed Close in the
-- queue at that offset; p_status is then the status the row had before Close.
-- p_status 'closed' with no p_closed is a row closed before 0072 (no closed_at).
create function pg_temp.q(p text, p_created timestamptz, p_status text,
                          p_reply interval default null, p_contacted interval default null,
                          p_closed interval default null, p_date interval default null,
                          p_date_untimed boolean default false)
returns void language plpgsql as $$
declare
    v_id uuid;
begin
    insert into public.patient_inquiries (provider_id, created_at, patient_name, contact, message, status,
                                          replied_at, contacted_at, appointment_on, appointment_set_at)
    values (pg_temp.pid(p), p_created, 'Synthetic', 'synthetic@example.com', 'synthetic', p_status,
            p_created + p_reply,
            coalesce(p_created + p_contacted, p_created + p_date),
            case when p_date is not null or p_date_untimed then current_date + 7 end,
            p_created + p_date)
    returning id into v_id;
    if p_closed is not null then
        perform public.admin_inquiry_mark(v_id, 'closed', p_created + p_closed);
    end if;
end $$;

-- A queue button pressed now on every question of listing p sent before p_before.
create function pg_temp.step(p text, p_step text, p_before timestamptz) returns void language plpgsql as $$
declare
    r record;
begin
    for r in select i.id from public.patient_inquiries i
              where i.provider_id = pg_temp.pid(p) and i.created_at < p_before loop
        perform public.admin_inquiry_mark(r.id, p_step);
    end loop;
end $$;

-- a1: 3 of 3 answered inside a day (the third closed in the queue a day later) → true
select pg_temp.q('a1', now() - interval '10 days', 'replied', interval '2 hours');
select pg_temp.q('a1', now() - interval '20 days', 'replied', interval '20 hours');
select pg_temp.q('a1', now() - interval '30 days', 'replied', interval '1 hour', p_closed => interval '1 day');
-- a2: 2 of 3 inside a day (third after 30 h) → true (two thirds)
select pg_temp.q('a2', now() - interval '10 days', 'replied', interval '3 hours');
select pg_temp.q('a2', now() - interval '11 days', 'replied', interval '23 hours');
select pg_temp.q('a2', now() - interval '12 days', 'replied', interval '30 hours');
-- a3: 1 of 3 inside a day; the third was contacted (with a time) and never answered → false
select pg_temp.q('a3', now() - interval '10 days', 'replied', interval '3 hours');
select pg_temp.q('a3', now() - interval '11 days', 'replied', interval '3 days');
select pg_temp.q('a3', now() - interval '12 days', 'contacted', p_contacted => interval '1 hour');
-- a4: only 2 questions, both answered in an hour → false (too few to say "usually")
select pg_temp.q('a4', now() - interval '10 days', 'replied', interval '1 hour');
select pg_temp.q('a4', now() - interval '11 days', 'replied', interval '1 hour');
-- a5: 3 answered fast but all older than 180 days → false
select pg_temp.q('a5', now() - interval '200 days', 'replied', interval '1 hour');
select pg_temp.q('a5', now() - interval '210 days', 'replied', interval '1 hour');
select pg_temp.q('a5', now() - interval '220 days', 'replied', interval '1 hour');
-- a6: 3 answered fast but sent under 24 h ago → false (cannot judge yet)
select pg_temp.q('a6', now() - interval '2 hours', 'replied', interval '1 hour');
select pg_temp.q('a6', now() - interval '3 hours', 'replied', interval '1 hour');
select pg_temp.q('a6', now() - interval '4 hours', 'replied', interval '1 hour');
-- a7: 1 fast, 2 new questions closed in the queue with no answer → false
select pg_temp.q('a7', now() - interval '10 days', 'replied', interval '1 hour');
select pg_temp.q('a7', now() - interval '11 days', 'new', p_closed => interval '2 days');
select pg_temp.q('a7', now() - interval '12 days', 'new', p_closed => interval '2 days');
-- a8: no questions at all → false
-- a9: 1 fast, 1 slow, 1 reply stamped 30 s before the question (admin_inquiry_mark
--     accepts up to 1 minute early) → true: the queue's replyHours counts it as 0 h
select pg_temp.q('a9', now() - interval '10 days', 'replied', interval '1 hour');
select pg_temp.q('a9', now() - interval '11 days', 'replied', interval '3 days');
select pg_temp.q('a9', now() - interval '12 days', 'replied', interval '-30 seconds');

-- Appointment dates are answers, as in the queue's firstAnswer.
-- b1: each of 3 answered with a date recorded 2 h later, no written reply → true
select pg_temp.q('b1', now() - interval '10 days', 'contacted', p_date => interval '2 hours');
select pg_temp.q('b1', now() - interval '11 days', 'contacted', p_date => interval '2 hours');
select pg_temp.q('b1', now() - interval '12 days', 'contacted', p_date => interval '2 hours');
-- b2: date at 3 h, the clinic's message typed up at 30 h (×3) → true (the earlier answer counts)
select pg_temp.q('b2', now() - interval '10 days', 'replied', interval '30 hours', p_date => interval '3 hours');
select pg_temp.q('b2', now() - interval '11 days', 'replied', interval '30 hours', p_date => interval '3 hours');
select pg_temp.q('b2', now() - interval '12 days', 'replied', interval '30 hours', p_date => interval '3 hours');
-- b3: a date recorded at 30 h (×3) → false (a date is an answer, not a free pass)
select pg_temp.q('b3', now() - interval '10 days', 'contacted', p_date => interval '30 hours');
select pg_temp.q('b3', now() - interval '11 days', 'contacted', p_date => interval '30 hours');
select pg_temp.q('b3', now() - interval '12 days', 'contacted', p_date => interval '30 hours');
-- b4: 2 fast, 1 slow, plus 1 date with no recorded time → true: an answer with no
--     time is left out, as replyHours leaves it out (counted as slow it would be 2 of 4)
select pg_temp.q('b4', now() - interval '10 days', 'replied', interval '1 hour');
select pg_temp.q('b4', now() - interval '11 days', 'replied', interval '1 hour');
select pg_temp.q('b4', now() - interval '12 days', 'replied', interval '3 days');
select pg_temp.q('b4', now() - interval '13 days', 'contacted', p_contacted => interval '1 hour', p_date_untimed => true);

-- Rows from before reply tracking (0072 merged 2026-12-12; nothing was backfilled).
-- c1: 3 November questions marked 'contacted' with no times (the queue's "untracked")
--     plus 3 this week answered within an hour → true
select pg_temp.q('c1', timestamptz '2026-11-05 15:00+00', 'contacted');
select pg_temp.q('c1', timestamptz '2026-11-12 15:00+00', 'contacted');
select pg_temp.q('c1', timestamptz '2026-11-19 15:00+00', 'contacted');
select pg_temp.q('c1', now() - interval '2 days', 'replied', interval '1 hour', interval '10 minutes');
select pg_temp.q('c1', now() - interval '3 days', 'replied', interval '1 hour', interval '10 minutes');
select pg_temp.q('c1', now() - interval '4 days', 'replied', interval '1 hour', interval '10 minutes');
-- c2: 3 closed before 0072 (no closed_at, no answer) plus 3 answered fast → true
select pg_temp.q('c2', timestamptz '2026-11-05 15:00+00', 'closed');
select pg_temp.q('c2', timestamptz '2026-11-12 15:00+00', 'closed');
select pg_temp.q('c2', timestamptz '2026-11-19 15:00+00', 'closed');
select pg_temp.q('c2', now() - interval '2 days', 'replied', interval '1 hour');
select pg_temp.q('c2', now() - interval '3 days', 'replied', interval '1 hour');
select pg_temp.q('c2', now() - interval '4 days', 'replied', interval '1 hour');
-- c3: guard: 3 fast plus 3 new questions closed in the queue with no answer → false (3 of 6)
select pg_temp.q('c3', now() - interval '5 days', 'new', p_closed => interval '1 day');
select pg_temp.q('c3', now() - interval '6 days', 'new', p_closed => interval '1 day');
select pg_temp.q('c3', now() - interval '7 days', 'new', p_closed => interval '1 day');
select pg_temp.q('c3', now() - interval '2 days', 'replied', interval '1 hour');
select pg_temp.q('c3', now() - interval '3 days', 'replied', interval '1 hour');
select pg_temp.q('c3', now() - interval '4 days', 'replied', interval '1 hour');
-- c4: guard: 2 fast plus 2 untracked → false (only 2 questions on record: too few)
select pg_temp.q('c4', timestamptz '2026-11-05 15:00+00', 'contacted');
select pg_temp.q('c4', timestamptz '2026-11-12 15:00+00', 'contacted');
select pg_temp.q('c4', now() - interval '2 days', 'replied', interval '1 hour');
select pg_temp.q('c4', now() - interval '3 days', 'replied', interval '1 hour');
-- c5: guard: a November 'contacted' row whose date was recorded at 30 h is answered,
--     so it is not untracked and counts (as slow): 1 fast + 2 such → false (1 of 3)
select pg_temp.q('c5', timestamptz '2026-11-05 15:00+00', 'contacted', p_date => interval '30 hours');
select pg_temp.q('c5', timestamptz '2026-11-12 15:00+00', 'contacted', p_date => interval '30 hours');
select pg_temp.q('c5', now() - interval '2 days', 'replied', interval '1 hour');

-- What the queue's own buttons do to the older rows.
-- c6: c1, then the team closes the 3 untracked November rows from "Older, marked
--     contacted with no time", as the queue asks → still true
select pg_temp.q('c6', timestamptz '2026-11-05 15:00+00', 'contacted');
select pg_temp.q('c6', timestamptz '2026-11-12 15:00+00', 'contacted');
select pg_temp.q('c6', timestamptz '2026-11-19 15:00+00', 'contacted');
select pg_temp.q('c6', now() - interval '2 days', 'replied', interval '1 hour', interval '10 minutes');
select pg_temp.q('c6', now() - interval '3 days', 'replied', interval '1 hour', interval '10 minutes');
select pg_temp.q('c6', now() - interval '4 days', 'replied', interval '1 hour', interval '10 minutes');
select pg_temp.step('c6', 'closed', timestamptz '2026-12-01 00:00+00');
-- c7: guard: 3 fast plus 3 contacted with a recorded time, never answered, then
--     closed in the queue → false (3 of 6): a real contact with no answer counts
select pg_temp.q('c7', now() - interval '5 days', 'contacted', p_contacted => interval '1 hour', p_closed => interval '1 day');
select pg_temp.q('c7', now() - interval '6 days', 'contacted', p_contacted => interval '1 hour', p_closed => interval '1 day');
select pg_temp.q('c7', now() - interval '7 days', 'contacted', p_contacted => interval '1 hour', p_closed => interval '1 day');
select pg_temp.q('c7', now() - interval '2 days', 'replied', interval '1 hour');
select pg_temp.q('c7', now() - interval '3 days', 'replied', interval '1 hour');
select pg_temp.q('c7', now() - interval '4 days', 'replied', interval '1 hour');
-- c8: c6, then those 3 rows are reopened: back to 'contacted' with no time → still true
select pg_temp.q('c8', timestamptz '2026-11-05 15:00+00', 'contacted');
select pg_temp.q('c8', timestamptz '2026-11-12 15:00+00', 'contacted');
select pg_temp.q('c8', timestamptz '2026-11-19 15:00+00', 'contacted');
select pg_temp.q('c8', now() - interval '2 days', 'replied', interval '1 hour');
select pg_temp.q('c8', now() - interval '3 days', 'replied', interval '1 hour');
select pg_temp.q('c8', now() - interval '4 days', 'replied', interval '1 hour');
select pg_temp.step('c8', 'closed', timestamptz '2026-12-01 00:00+00');
select pg_temp.step('c8', 'reopen', timestamptz '2026-12-01 00:00+00');
-- c9: decided: c2, then the 3 rows closed before 0072 are reopened. 0072 makes them
--     'new' (no status_before_close to restore), the queue lists them as late,
--     and they count as not answered → false (3 of 6)
select pg_temp.q('c9', timestamptz '2026-11-05 15:00+00', 'closed');
select pg_temp.q('c9', timestamptz '2026-11-12 15:00+00', 'closed');
select pg_temp.q('c9', timestamptz '2026-11-19 15:00+00', 'closed');
select pg_temp.q('c9', now() - interval '2 days', 'replied', interval '1 hour');
select pg_temp.q('c9', now() - interval '3 days', 'replied', interval '1 hour');
select pg_temp.q('c9', now() - interval '4 days', 'replied', interval '1 hour');
select pg_temp.step('c9', 'reopen', timestamptz '2026-12-01 00:00+00');
-- ca: decided: c1, then the team presses "Clinic contacted" on the 3 untracked rows
--     today. They are tracked from now on, the queue lists them as late, and they
--     count as not answered → false (3 of 6)
select pg_temp.q('ca', timestamptz '2026-11-05 15:00+00', 'contacted');
select pg_temp.q('ca', timestamptz '2026-11-12 15:00+00', 'contacted');
select pg_temp.q('ca', timestamptz '2026-11-19 15:00+00', 'contacted');
select pg_temp.q('ca', now() - interval '2 days', 'replied', interval '1 hour');
select pg_temp.q('ca', now() - interval '3 days', 'replied', interval '1 hour');
select pg_temp.q('ca', now() - interval '4 days', 'replied', interval '1 hour');
select pg_temp.step('ca', 'contacted', timestamptz '2026-12-01 00:00+00');

select set_config('test.uid', '', false);
