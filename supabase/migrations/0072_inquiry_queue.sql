-- Inquiry queue: the team records what happened to each patient question.
--
-- Doctors never see patient questions (patient_inquiries has RLS on and no
-- policies, 0009). Our team contacts the clinic outside the site, and until now
-- nothing recorded when that happened, what the clinic said, or when. Without a
-- reply time on record, "doctors reply within 24 hours" cannot be measured.
--
-- This adds four facts to each inquiry and two admin-only functions:
--   contacted_at  when the team reached the clinic
--   clinic_reply  what the clinic answered (up to 2,000 characters)
--   replied_at    when the clinic answered (the team may back-date it)
--   closed_at     when the team closed the question
--
-- `status` keeps its three values (new, contacted, closed), so My trips
-- (0063/0065) and the admin overview (0026) read it as before. "Replied" is
-- derived from replied_at, not a new status.
--
-- Nothing here is readable by patients, clinics or the anon key: the table's
-- grants are unchanged and both functions raise for non-admins.
-- Safe to run twice.

alter table public.patient_inquiries add column if not exists contacted_at timestamptz;
alter table public.patient_inquiries add column if not exists clinic_reply text;
alter table public.patient_inquiries add column if not exists replied_at timestamptz;
alter table public.patient_inquiries add column if not exists closed_at timestamptz;

alter table public.patient_inquiries drop constraint if exists patient_inquiries_clinic_reply_len;
alter table public.patient_inquiries add constraint patient_inquiries_clinic_reply_len
    check (clinic_reply is null or char_length(clinic_reply) between 1 and 2000);
-- A reply has both its text and its time, or neither.
alter table public.patient_inquiries drop constraint if exists patient_inquiries_reply_pair;
alter table public.patient_inquiries add constraint patient_inquiries_reply_pair
    check ((clinic_reply is null) = (replied_at is null));

-- The queue: every question, newest first, with the message so the team can
-- pass it on. Never the patient's contact details: the team alert e-mail and
-- the patient's account carry those.
create or replace function public.admin_inquiry_queue(p_limit integer default 200)
returns table (id uuid, created_at timestamptz, provider_id uuid, provider_name text, patient_name text,
               message text, preferred_time text, language text, status text, notes text,
               contacted_at timestamptz, clinic_reply text, replied_at timestamptz, closed_at timestamptz)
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
           i.message, i.preferred_time, i.language, i.status, i.notes,
           i.contacted_at, i.clinic_reply, i.replied_at, i.closed_at
      from public.patient_inquiries i
     order by i.created_at desc
     limit least(greatest(coalesce(p_limit, 200), 1), 500);
end
$$;
revoke all on function public.admin_inquiry_queue(integer) from public, anon;
grant execute on function public.admin_inquiry_queue(integer) to authenticated;

-- Records one step. p_step is 'contacted', 'replied', 'closed' or 'reopened'.
-- p_at is when it happened (defaults to now); it may not be in the future or
-- before the question was sent. p_notes, when not null, replaces the team note.
create or replace function public.admin_inquiry_record(p_id uuid, p_step text, p_reply text default null,
                                                       p_at timestamptz default null, p_notes text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_sent timestamptz;
    v_at   timestamptz := coalesce(p_at, now());
    v_text text := nullif(btrim(coalesce(p_reply, '')), '');
begin
    if not public.is_app_admin() then
        raise exception 'admins only' using errcode = 'insufficient_privilege';
    end if;
    select i.created_at into v_sent from public.patient_inquiries i where i.id = p_id;
    if not found then
        raise exception 'no such question' using errcode = 'no_data_found';
    end if;
    if v_at > now() + interval '5 minutes' then
        raise exception 'that time is in the future' using errcode = 'check_violation';
    end if;
    if v_at < v_sent then
        raise exception 'that time is before the patient sent the question' using errcode = 'check_violation';
    end if;

    if p_step = 'contacted' then
        update public.patient_inquiries
           set contacted_at = case when replied_at is null then v_at else least(v_at, replied_at) end,
               status = case when status = 'new' then 'contacted' else status end
         where id = p_id;
    elsif p_step = 'replied' then
        if v_text is null then
            raise exception 'write what the clinic answered' using errcode = 'check_violation';
        end if;
        update public.patient_inquiries
           set clinic_reply = left(v_text, 2000),
               replied_at = v_at,
               contacted_at = least(coalesce(contacted_at, v_at), v_at),
               status = case when status = 'new' then 'contacted' else status end
         where id = p_id;
    elsif p_step = 'closed' then
        update public.patient_inquiries set closed_at = v_at, status = 'closed' where id = p_id;
    elsif p_step = 'reopened' then
        update public.patient_inquiries
           set closed_at = null,
               status = case when contacted_at is not null or replied_at is not null then 'contacted' else 'new' end
         where id = p_id;
    elsif p_step is distinct from 'note' then
        raise exception 'unknown step %', p_step using errcode = 'invalid_parameter_value';
    end if;

    if p_notes is not null then
        update public.patient_inquiries set notes = nullif(btrim(left(p_notes, 2000)), '') where id = p_id;
    end if;
end
$$;
revoke all on function public.admin_inquiry_record(uuid, text, text, timestamptz, text) from public, anon;
grant execute on function public.admin_inquiry_record(uuid, text, text, timestamptz, text) to authenticated;
