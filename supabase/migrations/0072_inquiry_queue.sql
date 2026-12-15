-- Admin inquiry queue: what happened after a patient sent a question.
--
-- Doctors never see patient questions; the team phones or messages the clinic
-- on the patient's behalf. Until now nothing recorded when that happened, what
-- the clinic said or when, so "doctors reply within 24 hours" could not be
-- measured. This adds the timestamps and the clinic's answer, and two admin-only
-- functions for the queue in Admin → Inquiries.
--
-- Stages: new → contacted (team reached the clinic) → replied (clinic answered)
-- → closed. Every stage keeps its own time; the team may give the real time
-- ("the clinic answered at 9:10") when recording it later.
--
-- RLS on patient_inquiries is unchanged (enabled, no policies): only the
-- service role and these security-definer functions, which check
-- is_app_admin(), can read or write it. The queue shows the patient's question
-- (the team has to pass it on) but never their phone or e-mail.
--
-- An appointment date recorded in Admin → Trip requests (admin_request_confirm,
-- 0065: appointment_on, appointment_set_at, status 'contacted') is the clinic's
-- answer. The queue returns both columns and src/utils/inquiryQueue.ts counts
-- the earlier of the written reply and the date (timed by appointment_set_at)
-- as the clinic's answer. 0072 redefines admin_request_confirm (at the end) to
-- also stamp contacted_at, so a question whose date is cleared again waits for
-- the clinic, and to keep appointment_set_at when the date is moved.
--
-- Re-runnable. Nothing is backfilled: rows marked 'contacted' before this have
-- no contacted_at. When they also have no appointment date, the queue lists them
-- apart ("older, no time recorded") and leaves them out of the waiting and
-- late counts, so they do not flood Needs attention.

alter table public.patient_inquiries add column if not exists contacted_at timestamptz;
alter table public.patient_inquiries add column if not exists replied_at   timestamptz;
alter table public.patient_inquiries add column if not exists clinic_reply text;
alter table public.patient_inquiries add column if not exists closed_at    timestamptz;
-- The status a question had when it was closed, so Reopen can put back a
-- 'contacted' that has no contacted_at (rows marked before this migration).
alter table public.patient_inquiries add column if not exists status_before_close text;

alter table public.patient_inquiries drop constraint if exists patient_inquiries_clinic_reply_len;
alter table public.patient_inquiries add constraint patient_inquiries_clinic_reply_len
    check (clinic_reply is null or char_length(clinic_reply) between 1 and 2000);

-- 0009 allowed new, contacted, closed. 'replied' sits between contacted and closed.
alter table public.patient_inquiries drop constraint if exists patient_inquiries_status_check;
alter table public.patient_inquiries add constraint patient_inquiries_status_check
    check (status in ('new', 'contacted', 'replied', 'closed'));

-- Index for the queue's "still waiting" view and the daily chase.
create index if not exists patient_inquiries_open_idx
    on public.patient_inquiries (created_at desc) where status <> 'closed';

/* ─── Read: the queue ─────────────────────────────────────────────────── */

drop function if exists public.admin_inquiry_queue(integer);
create function public.admin_inquiry_queue(p_limit integer default 200)
returns table (id uuid, created_at timestamptz, provider_id uuid, provider_name text, patient_name text,
               language text, preferred_time text, message text, status text,
               contacted_at timestamptz, replied_at timestamptz, clinic_reply text, closed_at timestamptz,
               appointment_on date, appointment_set_at timestamptz)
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
           i.appointment_on, i.appointment_set_at
      from public.patient_inquiries i
     order by i.created_at desc
     limit least(greatest(coalesce(p_limit, 200), 1), 500);
end
$$;
revoke all on function public.admin_inquiry_queue(integer) from public, anon;
grant execute on function public.admin_inquiry_queue(integer) to authenticated;

/* ─── Write: record a step ────────────────────────────────────────────── */

-- p_step: 'contacted' | 'replied' | 'closed' | 'reopen' | 'undo-contacted' | 'undo-replied'.
-- p_at: when it happened (default now). Not in the future, not before the question.
-- p_reply: what the clinic said; required for 'replied'.
-- Recording a step again with a time overwrites that time: that corrects a
-- wrong time. Recording 'replied' again with no time corrects only the
-- wording and keeps the reply time already on record, so fixing a typo the
-- next day does not turn a 10 h reply into a 34 h one. A step recorded on the wrong question, or before it
-- happened, is withdrawn with 'undo-contacted' / 'undo-replied', which clear
-- its time (and the answer) and put the status back to the furthest stage
-- still on record. Withdraws are refused on closed rows (reopen first) and
-- for a contact that an appointment date records (clear it in Trip requests).
-- An older row marked contacted before 0072 whose reply is withdrawn goes back
-- to 'new' (nothing says it was contacted), so the daily chase lists it again.
drop function if exists public.admin_inquiry_mark(uuid, text, timestamptz, text);
create function public.admin_inquiry_mark(p_id uuid, p_step text, p_at timestamptz default null, p_reply text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_created timestamptz;
    v_at timestamptz := coalesce(p_at, now());
    v_reply text := nullif(btrim(coalesce(p_reply, '')), '');
    v_status text;
    v_contacted timestamptz;
    v_replied timestamptz;
    v_appt date;
begin
    if not public.is_app_admin() then
        raise exception 'admins only' using errcode = 'insufficient_privilege';
    end if;
    select i.created_at into v_created from public.patient_inquiries i where i.id = p_id;
    if not found then
        raise exception 'no such inquiry' using errcode = 'no_data_found';
    end if;
    if v_at > now() + interval '5 minutes' then
        raise exception 'that time is in the future' using errcode = 'invalid_parameter_value';
    end if;
    if v_at < v_created - interval '1 minute' then
        raise exception 'that time is before the patient sent the question' using errcode = 'invalid_parameter_value';
    end if;

    if p_step = 'contacted' then
        update public.patient_inquiries
           set contacted_at = v_at,
               status = case when status = 'new' then 'contacted' else status end
         where id = p_id;
    elsif p_step = 'replied' then
        if v_reply is null then
            raise exception 'write what the clinic said' using errcode = 'invalid_parameter_value';
        end if;
        if char_length(v_reply) > 2000 then
            raise exception 'the answer is over 2000 characters' using errcode = 'invalid_parameter_value';
        end if;
        update public.patient_inquiries
           set replied_at = case when p_at is null and replied_at is not null then replied_at else v_at end,
               clinic_reply = v_reply,
               status = case when status = 'closed' then 'closed' else 'replied' end
         where id = p_id;
    elsif p_step = 'closed' then
        update public.patient_inquiries
           set closed_at = v_at,
               status_before_close = case when status = 'closed' then status_before_close else status end,
               status = 'closed'
         where id = p_id;
    elsif p_step = 'reopen' then
        -- Back to the furthest stage that has a record behind it, or the
        -- 'contacted' it had before closing (older rows have no contacted_at).
        update public.patient_inquiries
           set closed_at = null,
               status_before_close = null,
               status = case when replied_at is not null then 'replied'
                             when contacted_at is not null or appointment_on is not null
                                  or status_before_close = 'contacted' then 'contacted'
                             else 'new' end
         where id = p_id;
    elsif p_step in ('undo-contacted', 'undo-replied') then
        select i.status, i.contacted_at, i.replied_at, i.appointment_on
          into v_status, v_contacted, v_replied, v_appt
          from public.patient_inquiries i where i.id = p_id;
        if v_status = 'closed' then
            raise exception 'reopen the question before withdrawing a step' using errcode = 'invalid_parameter_value';
        end if;
        if p_step = 'undo-contacted' then
            if v_contacted is null and v_status <> 'contacted' then
                raise exception 'no contact is recorded on this question' using errcode = 'invalid_parameter_value';
            end if;
            if v_appt is not null then
                raise exception 'an appointment date records this contact; clear the date in Trip requests' using errcode = 'invalid_parameter_value';
            end if;
            update public.patient_inquiries
               set contacted_at = null,
                   status = case when status = 'contacted' then 'new' else status end
             where id = p_id;
        else
            if v_replied is null then
                raise exception 'no reply is recorded on this question' using errcode = 'invalid_parameter_value';
            end if;
            update public.patient_inquiries
               set replied_at = null,
                   clinic_reply = null,
                   status = case when status <> 'replied' then status
                                 when contacted_at is not null or appointment_on is not null then 'contacted'
                                 else 'new' end
             where id = p_id;
        end if;
    else
        raise exception 'unknown step %', p_step using errcode = 'invalid_parameter_value';
    end if;
end
$$;
revoke all on function public.admin_inquiry_mark(uuid, text, timestamptz, text) from public, anon;
grant execute on function public.admin_inquiry_mark(uuid, text, timestamptz, text) to authenticated;

/* ─── Trip requests: an appointment date also records the contact ──────── */

-- 0065's admin_request_confirm, plus contacted_at, and appointment_set_at now
-- keeps the time the first date was recorded: moving the appointment to a new
-- date is not a new answer, so a reschedule never turns a 5 h answer into a
-- 53 h one. Only the queue reads appointment_set_at. Setting a date moves 'new' to
-- 'contacted', so it now also records when (unless a contact time is already
-- there). Clearing the date keeps the row 'contacted' as 0065 did; if it has no
-- contact time (date set before 0072) it takes the time the date was recorded.
-- Either way the question waits for the clinic again, instead of looking like
-- an older row marked contacted before this queue.
create or replace function public.admin_request_confirm(p_id uuid, p_day date, p_time time, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    if not public.is_app_admin() then
        raise exception 'admins only' using errcode = 'insufficient_privilege';
    end if;
    update public.patient_inquiries
       set appointment_on = p_day,
           appointment_time = case when p_day is null then null else p_time end,
           appointment_note = case when p_day is null then null else nullif(btrim(left(coalesce(p_note, ''), 300)), '') end,
           appointment_set_at = case when p_day is null then null else coalesce(appointment_set_at, now()) end,
           contacted_at = coalesce(contacted_at, case when p_day is null then appointment_set_at else now() end),
           status = case when p_day is not null and status = 'new' then 'contacted' else status end
     where id = p_id;
    if not found then
        raise exception 'no such request' using errcode = 'no_data_found';
    end if;
    -- Touch the linked items so the trigger copies (or drops) the date.
    update public.trip_items set updated_at = now() where inquiry_id = p_id;
end
$$;
revoke all on function public.admin_request_confirm(uuid, date, time, text) from public, anon;
grant execute on function public.admin_request_confirm(uuid, date, time, text) to authenticated;

-- Rollback (by hand, if ever needed):
--   re-run the admin_request_confirm block of 0065_trip_t4.sql (lines 106-132);
--   drop function if exists public.admin_inquiry_mark(uuid, text, timestamptz, text);
--   drop function if exists public.admin_inquiry_queue(integer);
--   update public.patient_inquiries set status = 'contacted' where status = 'replied';
--   alter table public.patient_inquiries drop constraint if exists patient_inquiries_status_check;
--   alter table public.patient_inquiries add constraint patient_inquiries_status_check check (status in ('new', 'contacted', 'closed'));
--   drop index if exists public.patient_inquiries_open_idx;
--   alter table public.patient_inquiries drop constraint if exists patient_inquiries_clinic_reply_len;
--   alter table public.patient_inquiries drop column if exists status_before_close, drop column if exists closed_at, drop column if exists clinic_reply,
--       drop column if exists replied_at, drop column if exists contacted_at;
