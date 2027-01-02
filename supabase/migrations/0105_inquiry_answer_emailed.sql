-- 0105: remember when the patient was e-mailed the clinic's answer.
--
-- Admin → Inquiries can e-mail the patient the answer the team saved
-- (api/inquiry-answer.ts, "E-mail the patient the answer", or offered right after
-- "Clinic replied"). Nothing recorded it, so after a reload nobody could tell
-- whether the patient was told, and a second admin could send it again.
--
--   answer_emailed_at   when the last answer e-mail was accepted by GoHighLevel.
--   answer_emailed_md5  md5 of the clinic_reply text that e-mail carried, so the
--                       queue can say when the saved answer was changed after it.
--                       A hash, not a second copy of the answer.
--
-- Written only by api/inquiry-answer.ts with the service role, after a send.
-- Read through admin_inquiry_queue, which gains two columns at the end:
-- answer_emailed_at, and answer_emailed_current (true when the saved answer
-- is still the one that was e-mailed).
--
-- Needs 0009, 0072 and 0080 (this redefines 0080's admin_inquiry_queue, with
-- 0080's columns). Safe to run twice.

-- A plpgsql body is not checked against the table when it is created, so without
-- 0080 this would apply cleanly and then break Admin → Inquiries on the first read.
-- Stop here instead.
do $$
begin
    if not exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'patient_inquiries' and column_name = 'visit_rescheduled_from') then
        raise exception '0105 needs 0080_visit_outcome.sql applied first (patient_inquiries.visit_rescheduled_from is missing)';
    end if;
end
$$;

alter table public.patient_inquiries add column if not exists answer_emailed_at  timestamptz;
alter table public.patient_inquiries add column if not exists answer_emailed_md5 text;

comment on column public.patient_inquiries.answer_emailed_at is
    'When the clinic''s answer was last e-mailed to the patient (api/inquiry-answer.ts). Empty: never sent.';
comment on column public.patient_inquiries.answer_emailed_md5 is
    'md5 of the clinic_reply that e-mail carried, to tell when the saved answer changed after it was sent.';

-- 0080's admin_inquiry_queue plus two columns at the end. The return type
-- changes, so it is dropped and created again; callers that read by column
-- name (src/lib/inquiryQueue.ts) are unaffected.
drop function if exists public.admin_inquiry_queue(integer);
create function public.admin_inquiry_queue(p_limit integer default 200)
returns table (id uuid, created_at timestamptz, provider_id uuid, provider_name text, patient_name text,
               language text, preferred_time text, message text, status text,
               contacted_at timestamptz, replied_at timestamptz, clinic_reply text, closed_at timestamptz,
               appointment_on date, appointment_set_at timestamptz,
               appointment_time time, visit_outcome text, visit_outcome_at timestamptz, visit_outcome_on date,
               visit_rescheduled_from date,
               answer_emailed_at timestamptz, answer_emailed_current boolean)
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
           i.visit_rescheduled_from,
           i.answer_emailed_at,
           case when i.answer_emailed_at is null then null
                else i.answer_emailed_md5 is not distinct from md5(coalesce(i.clinic_reply, '')) end
      from public.patient_inquiries i
     order by i.created_at desc
     limit least(greatest(coalesce(p_limit, 200), 1), 500);
end
$$;
revoke all on function public.admin_inquiry_queue(integer) from public, anon;
grant execute on function public.admin_inquiry_queue(integer) to authenticated;

-- Rollback (by hand, if ever needed):
--   re-run the admin_inquiry_queue block of 0080_visit_outcome.sql (drop function first);
--   alter table public.patient_inquiries drop column if exists answer_emailed_md5, drop column if exists answer_emailed_at;
