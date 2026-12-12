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
-- the date as the reply, timed by appointment_set_at. 0065 is left unchanged.
--
-- Re-runnable. Nothing is backfilled: rows marked 'contacted' before this have
-- no contacted_at. When they also have no appointment date, the queue lists them
-- apart ("older, no time recorded") and leaves them out of the waiting and
-- late counts, so they do not flood Needs attention.

alter table public.patient_inquiries add column if not exists contacted_at timestamptz;
alter table public.patient_inquiries add column if not exists replied_at   timestamptz;
alter table public.patient_inquiries add column if not exists clinic_reply text;
alter table public.patient_inquiries add column if not exists closed_at    timestamptz;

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

-- p_step: 'contacted' | 'replied' | 'closed' | 'reopen'.
-- p_at: when it happened (default now). Not in the future, not before the question.
-- p_reply: what the clinic said; required for 'replied'.
-- Recording a step again overwrites its time (and answer), which is how a
-- mistake is corrected.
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
           set replied_at = v_at,
               clinic_reply = v_reply,
               status = case when status = 'closed' then 'closed' else 'replied' end
         where id = p_id;
    elsif p_step = 'closed' then
        update public.patient_inquiries
           set closed_at = v_at, status = 'closed'
         where id = p_id;
    elsif p_step = 'reopen' then
        -- Back to the furthest stage that has a record behind it.
        update public.patient_inquiries
           set closed_at = null,
               status = case when replied_at is not null then 'replied'
                             when contacted_at is not null or appointment_on is not null then 'contacted'
                             else 'new' end
         where id = p_id;
    else
        raise exception 'unknown step %', p_step using errcode = 'invalid_parameter_value';
    end if;
end
$$;
revoke all on function public.admin_inquiry_mark(uuid, text, timestamptz, text) from public, anon;
grant execute on function public.admin_inquiry_mark(uuid, text, timestamptz, text) to authenticated;

-- Rollback (by hand, if ever needed):
--   drop function if exists public.admin_inquiry_mark(uuid, text, timestamptz, text);
--   drop function if exists public.admin_inquiry_queue(integer);
--   update public.patient_inquiries set status = 'contacted' where status = 'replied';
--   alter table public.patient_inquiries drop constraint if exists patient_inquiries_status_check;
--   alter table public.patient_inquiries add constraint patient_inquiries_status_check check (status in ('new', 'contacted', 'closed'));
--   drop index if exists public.patient_inquiries_open_idx;
--   alter table public.patient_inquiries drop constraint if exists patient_inquiries_clinic_reply_len;
--   alter table public.patient_inquiries drop column if exists closed_at, drop column if exists clinic_reply,
--       drop column if exists replied_at, drop column if exists contacted_at;
