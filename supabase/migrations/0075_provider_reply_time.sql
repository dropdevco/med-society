-- "Usually replies within a day" on a profile, only when our own records say so.
--
-- 0072 records when a clinic answered a patient's question. This turns those
-- records into one yes/no per listing that the public profile can ask for.
-- patient_inquiries stays closed to anon and authenticated (0009): the function
-- returns a single boolean and nothing else, no counts, no times, no message,
-- so nothing about any patient or question leaves the table.
--
-- What counts as the clinic's answer is the admin inquiry queue's 24-hour
-- measure (src/utils/inquiryQueue.ts: clinicAnswered, firstAnswer, replyHours,
-- untracked), so the profile and Admin → Inquiries never disagree:
--   * the answer is the earlier of the written reply (replied_at) and the
--     appointment date recorded in Trip requests (appointment_on, timed by
--     appointment_set_at; admin_request_confirm never sets replied_at);
--   * hours = answer − question; an answer stamped up to a minute before the
--     question (admin_inquiry_mark allows that) is 0 h, as replyHours clamps it.
-- Left out, because nothing on record says when or whether the clinic answered:
--   * rows the queue calls untracked: marked 'contacted' before 0072, with no
--     contact time and no answer;
--   * rows closed before 0072: 'closed' with no closed_at and no answer
--     (0072's close step always stamps closed_at);
--   * answers with no recorded time (an appointment date with no
--     appointment_set_at), which replyHours also leaves out.
--
-- The rule ("usually" = at least two in three, judged on at least three):
--   * questions sent to this listing in the last 180 days, and at least 24 hours
--     ago (younger ones cannot have missed the day yet), minus the rows above;
--   * there are at least 3 of them;
--   * at least two thirds were answered within 24 hours of being sent.
-- Anything else, including no questions at all, returns false and the profile
-- shows nothing. A question still waiting, or closed through the queue without
-- an answer, counts as not answered within a day.
--
-- Safe to run twice.

create index if not exists patient_inquiries_provider_idx
    on public.patient_inquiries (provider_id, created_at desc);

create or replace function public.provider_replies_within_day(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    with q as (
        select i.created_at,
               i.status,
               i.contacted_at,
               i.closed_at,
               (i.replied_at is not null or i.appointment_on is not null) as answered,
               -- least() skips nulls: the earlier of the two, or whichever exists.
               least(i.replied_at,
                     case when i.appointment_on is not null then i.appointment_set_at end) as answer_at
          from public.patient_inquiries i
         where i.provider_id = p_id
           and i.created_at > now() - interval '180 days'
           and i.created_at <= now() - interval '24 hours'
    ), judged as (
        select * from q
         where not (status = 'contacted' and contacted_at is null and not answered)
           and not (status = 'closed' and closed_at is null and not answered)
           and not (answered and answer_at is null)
    )
    select count(*) >= 3
       and 3 * count(*) filter (where answer_at - created_at <= interval '24 hours')
           >= 2 * count(*)
      from judged;
$$;

revoke all on function public.provider_replies_within_day(uuid) from public;
grant execute on function public.provider_replies_within_day(uuid) to anon, authenticated;

-- Rollback:
--   drop function if exists public.provider_replies_within_day(uuid);
--   drop index if exists public.patient_inquiries_provider_idx;
