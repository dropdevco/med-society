-- Visit feedback: "How did your visit go?", one answer per patient question.
--
-- Lane 1's last step ("Tell us how it went") had nowhere to keep an answer.
-- The site's Feedback button (api/feedback.ts) is about the website, and the
-- reviews on profiles are imported. This is the table and the functions only;
-- the form, the link to it and the Admin list come in later PRs
-- (plan: dropdevco/med-society issue #90).
--
-- One row per question (patient_inquiries.id). Sending again overwrites the
-- answer (that is how a patient corrects it) and delete_my_visit_feedback()
-- withdraws it. Answers are for the MedSociety team; nothing here publishes
-- them on a profile.
--
-- Access: RLS on, no policies, no grants on the table. A patient reads and
-- writes only through the security-definer functions below, and only for a
-- question their own account sent (patient_inquiries.user_id = auth.uid()).
-- Admins read through admin_visit_feedback(), gated by is_app_admin().
--
-- Re-runnable.

create table if not exists public.visit_feedback (
    inquiry_id      uuid primary key references public.patient_inquiries (id) on delete cascade,
    user_id         uuid references auth.users (id) on delete set null,
    went            text not null check (went in ('yes', 'no', 'rescheduled')),
    -- How the visit was, 1 to 5. Only for a visit that happened.
    rating          smallint check (rating between 1 and 5),
    would_recommend boolean,
    comment         text check (comment is null or char_length(comment) between 1 and 1000),
    language        text check (language in ('en', 'es')),
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now(),
    constraint visit_feedback_rating_only_if_went check (rating is null or went = 'yes')
);

create index if not exists visit_feedback_updated_idx on public.visit_feedback (updated_at desc);

alter table public.visit_feedback enable row level security;
-- Intentionally no policies: only the functions below and the service role.
revoke all on public.visit_feedback from public, anon, authenticated;

/* ─── Patient: save, read back, withdraw ─────────────────────────────── */

-- Saves (or overwrites) the signed-in patient's answer for one of their own
-- questions. A question that is not theirs, or does not exist, gets the same
-- error, so the call cannot be used to find out which questions exist.
-- "Yes, I went" is refused while the appointment the team recorded is still
-- in the future (UTC date, so a same-day answer in Tijuana is never refused).
drop function if exists public.submit_visit_feedback(uuid, text, integer, boolean, text, text);
create function public.submit_visit_feedback(p_inquiry uuid, p_went text, p_rating integer default null,
                                             p_recommend boolean default null, p_comment text default null,
                                             p_language text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
    v_lang text;
    v_appt date;
    -- Trim every kind of whitespace (an empty textarea can send line breaks),
    -- not only spaces as btrim() does; a blank comment is stored as null.
    v_comment text := nullif(regexp_replace(coalesce(p_comment, ''), '^\s+|\s+$', '', 'g'), '');
begin
    if v_uid is null then
        raise exception 'sign in first' using errcode = 'insufficient_privilege';
    end if;
    select i.language, i.appointment_on into v_lang, v_appt
      from public.patient_inquiries i
     where i.id = p_inquiry and i.user_id = v_uid;
    if not found then
        raise exception 'no such question on this account' using errcode = 'no_data_found';
    end if;
    if p_went is null or p_went not in ('yes', 'no', 'rescheduled') then
        raise exception 'say whether you went' using errcode = 'invalid_parameter_value';
    end if;
    if p_rating is not null and (p_rating < 1 or p_rating > 5) then
        raise exception 'the rating is 1 to 5' using errcode = 'invalid_parameter_value';
    end if;
    if p_rating is not null and p_went <> 'yes' then
        raise exception 'a rating is only for a visit that happened' using errcode = 'invalid_parameter_value';
    end if;
    if p_went = 'yes' and v_appt is not null and v_appt > (now() at time zone 'utc')::date then
        raise exception 'the appointment is on %; tell us after it', v_appt using errcode = 'invalid_parameter_value';
    end if;
    if char_length(v_comment) > 1000 then
        raise exception 'the comment is over 1000 characters' using errcode = 'invalid_parameter_value';
    end if;
    if p_language is not null and p_language not in ('en', 'es') then
        raise exception 'unknown language' using errcode = 'invalid_parameter_value';
    end if;

    insert into public.visit_feedback as f (inquiry_id, user_id, went, rating, would_recommend, comment, language)
    values (p_inquiry, v_uid, p_went, p_rating, p_recommend, v_comment, coalesce(p_language, v_lang))
    on conflict (inquiry_id) do update
       set user_id = excluded.user_id,
           went = excluded.went,
           rating = excluded.rating,
           would_recommend = excluded.would_recommend,
           comment = excluded.comment,
           language = excluded.language,
           updated_at = now();
end
$$;
revoke all on function public.submit_visit_feedback(uuid, text, integer, boolean, text, text) from public, anon;
grant execute on function public.submit_visit_feedback(uuid, text, integer, boolean, text, text) to authenticated;

-- The saved answer, so the form can show it again on a later visit. Empty for
-- a question that is not the caller's.
drop function if exists public.my_visit_feedback(uuid);
create function public.my_visit_feedback(p_inquiry uuid)
returns table (inquiry_id uuid, went text, rating smallint, would_recommend boolean, comment text,
               language text, created_at timestamptz, updated_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
    select f.inquiry_id, f.went, f.rating, f.would_recommend, f.comment, f.language, f.created_at, f.updated_at
      from public.visit_feedback f
      join public.patient_inquiries i on i.id = f.inquiry_id
     where (select auth.uid()) is not null
       and i.user_id = (select auth.uid())
       and f.inquiry_id = p_inquiry
$$;
revoke all on function public.my_visit_feedback(uuid) from public, anon;
grant execute on function public.my_visit_feedback(uuid) to authenticated;

-- Withdraws the caller's answer. True when one was deleted.
drop function if exists public.delete_my_visit_feedback(uuid);
create function public.delete_my_visit_feedback(p_inquiry uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := (select auth.uid());
begin
    if v_uid is null then
        raise exception 'sign in first' using errcode = 'insufficient_privilege';
    end if;
    delete from public.visit_feedback f
     using public.patient_inquiries i
     where f.inquiry_id = p_inquiry and i.id = f.inquiry_id and i.user_id = v_uid;
    return found;
end
$$;
revoke all on function public.delete_my_visit_feedback(uuid) from public, anon;
grant execute on function public.delete_my_visit_feedback(uuid) to authenticated;

/* ─── Admin: every answer, newest first ──────────────────────────────── */

-- Carries the clinic and the patient's name as they typed it on the question
-- (patient_inquiries.patient_name, often the full name), as the inquiry queue
-- does; never their phone or e-mail.
drop function if exists public.admin_visit_feedback(integer);
create function public.admin_visit_feedback(p_limit integer default 200)
returns table (inquiry_id uuid, provider_id uuid, provider_name text, patient_name text, appointment_on date,
               went text, rating smallint, would_recommend boolean, comment text, language text,
               created_at timestamptz, updated_at timestamptz)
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
    select f.inquiry_id, i.provider_id, i.provider_name, i.patient_name, i.appointment_on,
           f.went, f.rating, f.would_recommend, f.comment, f.language, f.created_at, f.updated_at
      from public.visit_feedback f
      join public.patient_inquiries i on i.id = f.inquiry_id
     order by f.updated_at desc
     limit least(greatest(coalesce(p_limit, 200), 1), 500);
end
$$;
revoke all on function public.admin_visit_feedback(integer) from public, anon;
grant execute on function public.admin_visit_feedback(integer) to authenticated;

-- Rollback (by hand, if ever needed; deletes every answer):
--   drop function if exists public.admin_visit_feedback(integer);
--   drop function if exists public.delete_my_visit_feedback(uuid);
--   drop function if exists public.my_visit_feedback(uuid);
--   drop function if exists public.submit_visit_feedback(uuid, text, integer, boolean, text, text);
--   drop table if exists public.visit_feedback;
