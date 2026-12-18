-- Visit outcome: did the patient go to the appointment the clinic gave?
--
-- Lane 1's "Visit the doctor" step had nothing to record whether the patient
-- went. The team saves the clinic's date in Admin → Trip requests
-- (admin_request_confirm, 0065/0072) and now marks, on the same question in
-- Admin → Inquiries, what happened: attended, no-show or rescheduled. That is
-- the "visits" number lane 1 counts, and the moment to ask for feedback.
--
-- One mark per question, for one appointment date. visit_outcome_on keeps the
-- date the mark was made for: when Trip requests moves the appointment to a new
-- date, the old mark stays (the app shows it as being about the earlier date)
-- and the new date has no outcome until the team marks it. No trigger is needed.
--
-- When the new date is marked later, the earlier 'rescheduled' mark would be
-- overwritten, so admin_visit_mark first copies its date to
-- visit_rescheduled_from. The question then still shows that the visit was
-- moved. The limit: only the most recent earlier date is kept, so a visit moved
-- twice shows one move, not two.
--
-- Undo: admin_visit_mark(id, 'clear') removes the current mark, its time and
-- its date, so a wrong press (wrong question, too early) leaves the row as it
-- was. It keeps visit_rescheduled_from: that move really happened, because the
-- date was saved again in Trip requests. For the same reason, clearing a
-- 'rescheduled' mark about an earlier date (a new date was saved since) first
-- copies that date to visit_rescheduled_from, as marking does. The app does not
-- offer Clear in that case; this keeps the move even if it is called anyway.
-- 'attended' and 'no_show' are refused before the appointment day. "Today" is
-- the date in Mountain time (Ciudad Juárez/El Paso), which is an hour ahead of
-- Pacific (Tijuana/San Diego). So in Tijuana the day starts at 11 pm Pacific
-- the night before: the team can mark from then, never a full day early.
-- 'rescheduled' is allowed any time: a clinic can move a visit before it
-- happens.
--
-- Rows changed when applied: none. The four new columns are added as null and no
-- update runs; only admin_visit_mark writes them.
--
-- RLS on patient_inquiries is unchanged (enabled, no policies). Only admins,
-- through these security-definer functions, read or write the mark. Nothing is
-- sent to the patient or the clinic.
--
-- Re-runnable. Needs 0009, 0026, 0065 (appointment columns) and 0072.

alter table public.patient_inquiries add column if not exists visit_outcome    text;
alter table public.patient_inquiries add column if not exists visit_outcome_at timestamptz;
alter table public.patient_inquiries add column if not exists visit_outcome_on date;
-- The most recent earlier appointment date that was marked 'rescheduled' and then replaced by a new date.
alter table public.patient_inquiries add column if not exists visit_rescheduled_from date;

alter table public.patient_inquiries drop constraint if exists patient_inquiries_visit_outcome_check;
alter table public.patient_inquiries add constraint patient_inquiries_visit_outcome_check
    check (visit_outcome is null or visit_outcome in ('attended', 'no_show', 'rescheduled'));
-- A mark always says when and for which date; a cleared mark clears all three.
alter table public.patient_inquiries drop constraint if exists patient_inquiries_visit_outcome_whole;
alter table public.patient_inquiries add constraint patient_inquiries_visit_outcome_whole
    check ((visit_outcome is null) = (visit_outcome_at is null) and (visit_outcome is null) = (visit_outcome_on is null));

/* ─── Write: mark or clear ────────────────────────────────────────────── */

-- p_outcome: 'attended' | 'no_show' | 'rescheduled' | 'clear'.
create or replace function public.admin_visit_mark(p_id uuid, p_outcome text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_day date;
    v_today date := (now() at time zone 'America/Denver')::date;
begin
    if not public.is_app_admin() then
        raise exception 'admins only' using errcode = 'insufficient_privilege';
    end if;
    select i.appointment_on into v_day from public.patient_inquiries i where i.id = p_id;
    if not found then
        raise exception 'no such inquiry' using errcode = 'no_data_found';
    end if;
    if p_outcome = 'clear' then
        -- A 'rescheduled' mark about an earlier date, with a new date saved since: that move
        -- happened, so its date is kept before the mark goes (else clearing would erase it).
        update public.patient_inquiries
           set visit_rescheduled_from = case
                   when visit_outcome = 'rescheduled' and v_day is not null and visit_outcome_on <> v_day then visit_outcome_on
                   else visit_rescheduled_from end,
               visit_outcome = null, visit_outcome_at = null, visit_outcome_on = null
         where id = p_id;
        return;
    end if;
    if p_outcome is null or p_outcome not in ('attended', 'no_show', 'rescheduled') then
        raise exception 'unknown outcome %', p_outcome using errcode = 'invalid_parameter_value';
    end if;
    if v_day is null then
        raise exception 'save the appointment date in Trip requests first' using errcode = 'invalid_parameter_value';
    end if;
    if p_outcome in ('attended', 'no_show') and v_day > v_today then
        raise exception 'the appointment is not until %', v_day using errcode = 'invalid_parameter_value';
    end if;
    -- A 'rescheduled' mark about an earlier date is about to be overwritten: keep that date.
    update public.patient_inquiries
       set visit_rescheduled_from = case
               when visit_outcome = 'rescheduled' and visit_outcome_on is distinct from v_day then visit_outcome_on
               else visit_rescheduled_from end,
           visit_outcome = p_outcome, visit_outcome_at = now(), visit_outcome_on = v_day
     where id = p_id;
end
$$;
revoke all on function public.admin_visit_mark(uuid, text) from public, anon;
grant execute on function public.admin_visit_mark(uuid, text) to authenticated;

/* ─── Read: the queue, now with the appointment time and the outcome ──── */

-- 0072's admin_inquiry_queue plus five columns at the end. The return type
-- changes, so it is dropped and created again; callers that read by column
-- name (src/lib/inquiryQueue.ts) are unaffected.
drop function if exists public.admin_inquiry_queue(integer);
create function public.admin_inquiry_queue(p_limit integer default 200)
returns table (id uuid, created_at timestamptz, provider_id uuid, provider_name text, patient_name text,
               language text, preferred_time text, message text, status text,
               contacted_at timestamptz, replied_at timestamptz, clinic_reply text, closed_at timestamptz,
               appointment_on date, appointment_set_at timestamptz,
               appointment_time time, visit_outcome text, visit_outcome_at timestamptz, visit_outcome_on date,
               visit_rescheduled_from date)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    if not public.is_app_admin() then
        raise exception 'admins only' using errcode = 'insufficient_privilege';
    end if;
    return query
    select i.id, i.created_at, i.provider_id, i.provider_name, i.patient_name,
           i.language, i.preferred_time, i.message, i.status,
           i.contacted_at, i.replied_at, i.clinic_reply, i.closed_at,
           i.appointment_on, i.appointment_set_at,
           i.appointment_time, i.visit_outcome, i.visit_outcome_at, i.visit_outcome_on,
           i.visit_rescheduled_from
      from public.patient_inquiries i
     order by i.created_at desc
     limit least(greatest(coalesce(p_limit, 200), 1), 500);
end
$$;
revoke all on function public.admin_inquiry_queue(integer) from public, anon;
grant execute on function public.admin_inquiry_queue(integer) to authenticated;

-- Rollback (by hand, if ever needed):
--   re-run the admin_inquiry_queue block of 0072_inquiry_queue.sql (drop function first);
--   drop function if exists public.admin_visit_mark(uuid, text);
--   alter table public.patient_inquiries drop constraint if exists patient_inquiries_visit_outcome_whole,
--       drop constraint if exists patient_inquiries_visit_outcome_check;
--   alter table public.patient_inquiries drop column if exists visit_rescheduled_from, drop column if exists visit_outcome_on,
--       drop column if exists visit_outcome_at, drop column if exists visit_outcome;
