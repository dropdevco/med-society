-- Patient reviews: a signed-in patient reviews a doctor or clinic, the team checks it,
-- it shows on the profile, and the doctor is told and can reply. docs/patient-reviews.md.
--
-- Everything is closed to the browser: RLS is on with no policies and every grant is
-- revoked. The page reaches the data only through the security definer functions below,
-- each of which checks who is calling. Re-runnable.
--
-- What is not in the table list of the doc, and why:
--   patient_review_submissions  one row per NEW review, kept when the review is deleted, so
--                               deleting and posting again does not reset the 5 per 24 hours.
--   review_emails.user_id       one outbox row per owner, so a retry never mails an owner twice.
--   review_emails.skipped_at    set when a row went stale before it was sent (the review was
--                               edited, taken down, deleted...). It is not mailed and not retried.
--
-- Needs 0049 (practitioner_id), 0065 (appointment_on) and 0080 (visit_outcome) applied first.
-- Numbered 0085 until 20 Dec 2026; renamed because main's 0085 is claims_and_contacts.
-- Not applied anywhere. Apply only with the switch-on checklist in docs/patient-reviews.md.
--
-- Timestamps: updated_at (writer's last edit) and reply_at (last change to the reply) are
-- kept to the millisecond so they survive a trip through JSON and JavaScript Date unchanged.
-- Admin decisions do not touch them. The admin screens send them back as p_seen.

begin;

/* ─── Tables ───────────────────────────────────────────────────────────── */

create table if not exists public.patient_reviews (
    id                  uuid primary key default gen_random_uuid(),
    provider_id         uuid not null references public.providers (id) on delete cascade,
    user_id             uuid not null references auth.users (id) on delete cascade,
    rating              int  not null check (rating between 1 and 5),
    body                text not null check (char_length(body) between 20 and 2000),
    author_name         text not null check (char_length(author_name) between 1 and 80),
    show_name           boolean not null default true,
    visit_month         date check (visit_month is null or visit_month = date_trunc('month', visit_month::timestamp)::date),
    language            text not null check (language in ('en', 'es')),
    status              text not null default 'pending' check (status in ('pending', 'published', 'rejected')),
    reject_reason       text check (reject_reason in ('private_info', 'insult', 'not_a_visit', 'advert', 'unreadable', 'other_person')),
    decided_by          uuid references auth.users (id) on delete set null,
    decided_at          timestamptz,
    published_at        timestamptz,
    first_published_at  timestamptz,
    reply_body          text check (char_length(reply_body) between 2 and 1500),
    reply_by            uuid references auth.users (id) on delete set null,
    reply_status        text check (reply_status in ('pending', 'published', 'rejected')),
    reply_reject_reason text check (reply_reject_reason in ('private_info', 'insult', 'not_a_visit', 'advert', 'unreadable', 'other_person')),
    reply_at            timestamptz,
    reply_decided_by    uuid references auth.users (id) on delete set null,
    reply_decided_at    timestamptz,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default date_trunc('milliseconds', clock_timestamp()),
    constraint patient_reviews_one_per_listing unique (provider_id, user_id),
    constraint patient_reviews_reason_matches check ((status = 'rejected') = (reject_reason is not null)),
    constraint patient_reviews_published_matches check ((status = 'published') = (published_at is not null)),
    constraint patient_reviews_reply_matches check ((reply_body is null) = (reply_status is null) and (reply_body is null) = (reply_at is null)),
    constraint patient_reviews_reply_reason_matches check ((coalesce(reply_status, '') = 'rejected') = (reply_reject_reason is not null))
);
create index if not exists patient_reviews_public_idx  on public.patient_reviews (provider_id, published_at desc) where status = 'published';
create index if not exists patient_reviews_waiting_idx on public.patient_reviews (updated_at) where status = 'pending';
create index if not exists patient_reviews_reply_idx   on public.patient_reviews (reply_at) where reply_status = 'pending';
create index if not exists patient_reviews_user_idx    on public.patient_reviews (user_id);

create table if not exists public.patient_review_reports (
    id          uuid primary key default gen_random_uuid(),
    review_id   uuid not null references public.patient_reviews (id) on delete cascade,
    user_id     uuid not null references auth.users (id) on delete cascade,
    reason      text not null check (reason in ('private_info', 'insult', 'not_a_patient', 'advert', 'other')),
    note        text check (char_length(note) <= 500),
    created_at  timestamptz not null default now(),
    resolved_at timestamptz,
    resolved_by uuid references auth.users (id) on delete set null,
    unique (review_id, user_id)
);
create index if not exists patient_review_reports_open_idx on public.patient_review_reports (review_id) where resolved_at is null;

create table if not exists public.patient_review_submissions (
    id         uuid primary key default gen_random_uuid(),
    user_id    uuid not null references auth.users (id) on delete cascade,
    created_at timestamptz not null default now()
);
create index if not exists patient_review_submissions_user_idx on public.patient_review_submissions (user_id, created_at desc);

-- The outbox, as claim_emails (0048): written in the transaction of the change, sent by api/review-notify.ts.
create table if not exists public.review_emails (
    id             uuid primary key default gen_random_uuid(),
    kind           text not null check (kind in ('team_waiting', 'writer_published', 'writer_rejected', 'writer_reply',
                                                 'owner_new_review', 'owner_reply_rejected', 'review_request')),
    review_id      uuid references public.patient_reviews (id) on delete cascade,
    inquiry_id     uuid references public.patient_inquiries (id) on delete cascade,
    -- The owner an owner e-mail is for: one row per owner.
    user_id        uuid references auth.users (id) on delete cascade,
    created_at     timestamptz not null default now(),
    leased_until   timestamptz,
    attempts       int not null default 0,
    sent_at        timestamptz,
    skipped_at     timestamptz,
    last_error     text check (char_length(last_error) <= 500),
    ghl_message_id text,
    constraint review_emails_one_subject check ((review_id is null) <> (inquiry_id is null)),
    constraint review_emails_request_is_inquiry check ((kind = 'review_request') = (inquiry_id is not null)),
    constraint review_emails_owner_has_user check ((kind in ('owner_new_review', 'owner_reply_rejected')) = (user_id is not null))
);
create index if not exists review_emails_unsent_idx on public.review_emails (created_at) where sent_at is null and skipped_at is null;
create unique index if not exists review_emails_owner_new_uniq on public.review_emails (review_id, user_id) where kind = 'owner_new_review';
create unique index if not exists review_emails_request_uniq on public.review_emails (inquiry_id) where kind = 'review_request';
-- At most one team e-mail waiting to go. A row parked after 5 failures does not block the next one.
create unique index if not exists review_emails_one_team_waiting on public.review_emails ((true))
    where kind = 'team_waiting' and sent_at is null and skipped_at is null and attempts < 5;

alter table public.patient_reviews            enable row level security;
alter table public.patient_review_reports     enable row level security;
alter table public.patient_review_submissions enable row level security;
alter table public.review_emails              enable row level security;
revoke all on public.patient_reviews, public.patient_review_reports, public.patient_review_submissions, public.review_emails
    from public, anon, authenticated;
grant all on public.patient_reviews, public.patient_review_reports, public.patient_review_submissions, public.review_emails
    to service_role;

/* ─── Internal helpers (nobody can call them) ─────────────────────────── */

-- Trims every kind of whitespace at both ends, including non-breaking and zero-width spaces.
create or replace function public._review_trim(p text)
returns text
language sql immutable security definer
set search_path = ''
as $$
    select regexp_replace(coalesce(p, ''),
        '^[\s   -​    　﻿]+|[\s   -​    　﻿]+$',
        '', 'g');
$$;

-- "Leticia Alvarran Mendoza" -> "Leticia M.", initials stay initials; null when the writer chose to hide the name
-- (the page then says "Patient"). The reduction of 0027, applied here, never in the browser.
create or replace function public._review_author_label(p_name text, p_show boolean)
returns text
language sql immutable security definer
set search_path = ''
as $$
    select case
        when not coalesce(p_show, false) then null
        when btrim(coalesce(p_name, '')) = '' then null
        when btrim(p_name) ~ '^([[:alpha:]]\.\s*)+[[:alpha:]]?\.?$' then upper(btrim(p_name))
        when array_length(tk.t, 1) = 1 then initcap(lower(left(tk.t[1], 30)))
        else initcap(lower(left(tk.t[1], 30))) || ' ' || upper(left(tk.t[array_length(tk.t, 1)], 1)) || '.'
    end
    from (select regexp_split_to_array(btrim(coalesce(p_name, '')), '\s+') as t) tk;
$$;

-- Signed in with a real account that has a confirmed e-mail. Returns the account id.
create or replace function public._review_writer()
returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
    v_confirmed timestamptz;
    v_anon boolean;
    v_email text;
begin
    if v_uid is null then raise exception 'sign_in'; end if;
    select u.email_confirmed_at, coalesce(u.is_anonymous, false), u.email
      into v_confirmed, v_anon, v_email
      from auth.users u where u.id = v_uid;
    if not found or v_anon then raise exception 'sign_in'; end if;
    if v_confirmed is null or coalesce(v_email, '') = '' then raise exception 'confirm_email'; end if;
    return v_uid;
end $$;

create or replace function public._review_admin()
returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
    if auth.uid() is null or not public.is_app_admin() then raise exception 'admins_only'; end if;
end $$;

-- The team marked this appointment date as a no-show or moved (0080). A mark about an earlier date does not count.
create or replace function public._review_visit_missed(p_outcome text, p_outcome_on date, p_appointment date)
returns boolean
language sql immutable security definer
set search_path = ''
as $$
    select coalesce(p_outcome in ('no_show', 'rescheduled') and p_outcome_on = p_appointment, false);
$$;

-- "Visit confirmed": the same account asked this listing a question whose appointment date is today or earlier (UTC),
-- and the team has not marked it as a no-show or moved.
create or replace function public._review_visit_confirmed(p_user uuid, p_listing uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
    select exists (
        select 1 from public.patient_inquiries i
         where i.user_id = p_user
           and (i.provider_id = p_listing or i.practitioner_id = p_listing)
           and i.appointment_on is not null
           and i.appointment_on <= (now() at time zone 'utc')::date
           and not public._review_visit_missed(i.visit_outcome, i.visit_outcome_on, i.appointment_on));
$$;

-- The confirmed e-mail of an account, as a list of at most one.
create or replace function public._review_mailbox(p_user uuid)
returns text[]
language sql stable security definer
set search_path = ''
as $$
    select coalesce(array_agg(lower(u.email)), '{}')
      from auth.users u
     where u.id = p_user and u.email_confirmed_at is not null
       and coalesce(u.is_anonymous, false) = false and coalesce(u.email, '') <> '';
$$;

create or replace function public._review_enqueue_team(p_review uuid)
returns void
language sql volatile security definer
set search_path = ''
as $$
    insert into public.review_emails (kind, review_id) values ('team_waiting', p_review) on conflict do nothing;
$$;

-- One row per owner of the listing (role 'owner'); an unclaimed listing gets none.
create or replace function public._review_enqueue_owners(p_review uuid, p_kind text)
returns void
language sql volatile security definer
set search_path = ''
as $$
    insert into public.review_emails (kind, review_id, user_id)
    select p_kind, r.id, o.user_id
      from public.patient_reviews r
      join public.provider_owners o on o.provider_id = r.provider_id and o.role = 'owner'
     where r.id = p_review
    on conflict do nothing;
$$;

revoke all on function public._review_trim(text), public._review_author_label(text, boolean), public._review_writer(),
    public._review_admin(), public._review_visit_confirmed(uuid, uuid), public._review_mailbox(uuid),
    public._review_enqueue_team(uuid), public._review_enqueue_owners(uuid, text), public._review_visit_missed(text, date, date)
    from public, anon, authenticated;

/* ─── Public reading ──────────────────────────────────────────────────── */

drop function if exists public.patient_reviews_public(uuid, int);
create function public.patient_reviews_public(p_provider uuid, p_limit int default 20)
returns table (id uuid, author_label text, rating int, body text, language text, published_at timestamptz,
               visit_month date, visit_confirmed boolean, reply_body text, reply_at timestamptz, reply_outdated boolean)
language sql stable security definer
set search_path = ''
as $$
    select r.id, public._review_author_label(r.author_name, r.show_name), r.rating, r.body, r.language, r.published_at,
           r.visit_month, public._review_visit_confirmed(r.user_id, r.provider_id),
           case when r.reply_status = 'published' then r.reply_body end,
           case when r.reply_status = 'published' then r.reply_at end,
           -- The writer edited after the reply: the page says the reply is to an earlier version.
           coalesce(r.reply_status = 'published' and r.reply_at < r.updated_at, false)
      from public.patient_reviews r
      join public.providers p on p.id = r.provider_id and p.status = 'live'
     where r.provider_id = p_provider and r.status = 'published'
     order by r.published_at desc, r.id
     limit greatest(1, least(coalesce(p_limit, 20), 50));
$$;

drop function if exists public.patient_reviews_summary(uuid);
create function public.patient_reviews_summary(p_provider uuid)
returns table (average numeric(2,1), review_count int)
language sql stable security definer
set search_path = ''
as $$
    select round(avg(r.rating), 1)::numeric(2,1), count(*)::int
      from public.patient_reviews r
      join public.providers p on p.id = r.provider_id and p.status = 'live'
     where r.provider_id = p_provider and r.status = 'published';
$$;

/* ─── The writer ──────────────────────────────────────────────────────── */

drop function if exists public.my_review(uuid);
create function public.my_review(p_provider uuid)
returns table (id uuid, rating int, body text, author_name text, show_name boolean, visit_month date,
               language text, status text, reject_reason text, updated_at timestamptz)
language plpgsql stable security definer
set search_path = ''
as $$
declare v_uid uuid := auth.uid();
begin
    if v_uid is null then raise exception 'sign_in'; end if;
    return query
    select r.id, r.rating, r.body, r.author_name, r.show_name, r.visit_month, r.language, r.status, r.reject_reason, r.updated_at
      from public.patient_reviews r
     where r.provider_id = p_provider and r.user_id = v_uid;
end $$;

-- Writes a new review or edits the caller's own. Either way it waits for the team (an edit hides it
-- again, and keeps the doctor's reply, hidden with it). Only new reviews count towards 5 per 24 hours.
create or replace function public.submit_patient_review(
    p_provider uuid, p_rating int, p_body text, p_author_name text, p_show_name boolean, p_visit_month date, p_language text)
returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
    v_uid   uuid := public._review_writer();
    v_body  text := public._review_trim(p_body);
    v_name  text := public._review_trim(p_author_name);
    v_show  boolean := coalesce(p_show_name, false);
    v_today date := (now() at time zone 'utc')::date;
    v_month date;
    v_old   uuid;
    v_id    uuid;
begin
    if p_rating is null or p_rating not between 1 and 5 then raise exception 'bad_rating'; end if;
    if char_length(v_body) not between 20 and 2000 then raise exception 'bad_body'; end if;
    -- A writer who hides the name does not have to type one.
    if v_name = '' and not v_show then v_name := 'Patient'; end if;
    if char_length(v_name) not between 1 and 80 then raise exception 'bad_name'; end if;
    if p_language is null or p_language not in ('en', 'es') then raise exception 'bad_language'; end if;
    if p_visit_month is not null then
        v_month := date_trunc('month', p_visit_month::timestamp)::date;
        if v_month > date_trunc('month', v_today::timestamp)::date
           or v_month < date_trunc('month', v_today::timestamp - interval '5 years')::date then
            raise exception 'bad_month';
        end if;
    end if;

    if not exists (select 1 from public.providers p where p.id = p_provider and p.status = 'live') then
        raise exception 'not_found';
    end if;
    if public.owns_provider(p_provider) then raise exception 'own_listing'; end if;

    -- One submit at a time per account: the limit and the unique row cannot be raced.
    perform pg_advisory_xact_lock(hashtextextended('patient_review:' || v_uid::text, 0));

    select r.id into v_old from public.patient_reviews r where r.provider_id = p_provider and r.user_id = v_uid for update;
    if found then
        update public.patient_reviews
           set rating = p_rating, body = v_body, author_name = v_name, show_name = v_show, visit_month = v_month,
               language = p_language, status = 'pending', reject_reason = null,
               decided_by = null, decided_at = null, published_at = null,
               updated_at = date_trunc('milliseconds', clock_timestamp())
         where id = v_old;
        v_id := v_old;
    else
        if (select count(*) from public.patient_review_submissions s
             where s.user_id = v_uid and s.created_at > now() - interval '24 hours') >= 5 then
            raise exception 'too_many';
        end if;
        insert into public.patient_reviews (provider_id, user_id, rating, body, author_name, show_name, visit_month, language)
        values (p_provider, v_uid, p_rating, v_body, v_name, v_show, v_month, p_language)
        returning id into v_id;
        insert into public.patient_review_submissions (user_id) values (v_uid);
    end if;
    perform public._review_enqueue_team(v_id);
    return v_id;
end $$;

-- True when it deleted something, false when there was nothing of the caller's with that id.
create or replace function public.delete_my_review(p_id uuid)
returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare v_uid uuid := auth.uid(); v_n int;
begin
    if v_uid is null then raise exception 'sign_in'; end if;
    delete from public.patient_reviews where id = p_id and user_id = v_uid;
    get diagnostics v_n = row_count;
    return v_n > 0;
end $$;

drop function if exists public.my_reviews();
create function public.my_reviews()
returns table (id uuid, provider_id uuid, provider_name text, rating int, body text, visit_month date, status text,
               reject_reason text, published_at timestamptz, updated_at timestamptz, reply_body text, reply_at timestamptz)
language plpgsql stable security definer
set search_path = ''
as $$
declare v_uid uuid := auth.uid();
begin
    if v_uid is null then raise exception 'sign_in'; end if;
    return query
    select r.id, r.provider_id, p.name, r.rating, r.body, r.visit_month, r.status, r.reject_reason, r.published_at, r.updated_at,
           case when r.reply_status = 'published' and r.status = 'published' then r.reply_body end,
           case when r.reply_status = 'published' and r.status = 'published' then r.reply_at end
      from public.patient_reviews r
      join public.providers p on p.id = r.provider_id
     where r.user_id = v_uid
     order by r.updated_at desc, r.id;
end $$;

/* ─── The doctor ──────────────────────────────────────────────────────── */

drop function if exists public.owner_reviews(uuid);
create function public.owner_reviews(p_provider uuid)
returns table (id uuid, author_label text, rating int, body text, language text, visit_month date, visit_confirmed boolean,
               published_at timestamptz, reply_body text, reply_status text, reply_reject_reason text, reply_at timestamptz,
               reported boolean, reply_outdated boolean)
language plpgsql stable security definer
set search_path = ''
as $$
begin
    if auth.uid() is null then raise exception 'sign_in'; end if;
    if not public.owns_provider(p_provider) then raise exception 'not_owner'; end if;
    return query
    select r.id, public._review_author_label(r.author_name, r.show_name), r.rating, r.body, r.language, r.visit_month,
           public._review_visit_confirmed(r.user_id, r.provider_id), r.published_at,
           r.reply_body, r.reply_status, r.reply_reject_reason, r.reply_at,
           exists (select 1 from public.patient_review_reports x where x.review_id = r.id and x.resolved_at is null),
           coalesce(r.reply_at < r.updated_at, false)
      from public.patient_reviews r
     where r.provider_id = p_provider and r.status = 'published'
     order by r.published_at desc, r.id;
end $$;

-- One reply per review, by an owner (role 'owner'; staff get not_owner). A new or changed reply waits for the team; a blank one removes it.
create or replace function public.owner_review_reply(p_id uuid, p_body text)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
    v_body text := public._review_trim(p_body);
    v_r record;
begin
    if v_uid is null then raise exception 'sign_in'; end if;
    select r.provider_id, r.reply_body into v_r
      from public.patient_reviews r where r.id = p_id and r.status = 'published' for update;
    if not found then raise exception 'not_found'; end if;
    -- Staff may read and report, but only an owner speaks as the listing.
    if not exists (select 1 from public.provider_owners o
                    where o.provider_id = v_r.provider_id and o.user_id = v_uid and o.role = 'owner') then
        raise exception 'not_owner';
    end if;

    if v_body = '' then
        update public.patient_reviews
           set reply_body = null, reply_by = null, reply_status = null, reply_reject_reason = null, reply_at = null,
               reply_decided_by = null, reply_decided_at = null
         where id = p_id;
        return;
    end if;
    if char_length(v_body) not between 2 and 1500 then raise exception 'bad_body'; end if;
    if v_r.reply_body is not distinct from v_body then return; end if;   -- the same words again: nothing to check twice
    update public.patient_reviews
       set reply_body = v_body, reply_by = v_uid, reply_status = 'pending', reply_reject_reason = null,
           reply_decided_by = null, reply_decided_at = null, reply_at = date_trunc('milliseconds', clock_timestamp())
     where id = p_id;
    perform public._review_enqueue_team(p_id);
end $$;

-- A published review only; reporting it again by the same account overwrites the earlier report.
create or replace function public.report_review(p_id uuid, p_reason text, p_note text)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
    v_uid uuid := public._review_writer();
    v_note text := nullif(public._review_trim(p_note), '');
begin
    if p_reason is null or p_reason not in ('private_info', 'insult', 'not_a_patient', 'advert', 'other') then
        raise exception 'bad_reason';
    end if;
    if char_length(v_note) > 500 then raise exception 'bad_body'; end if;
    if not exists (select 1 from public.patient_reviews r where r.id = p_id and r.status = 'published') then
        raise exception 'not_found';
    end if;
    insert into public.patient_review_reports (review_id, user_id, reason, note)
    values (p_id, v_uid, p_reason, v_note)
    on conflict (review_id, user_id) do update
        set reason = excluded.reason, note = excluded.note,
            resolved_at = case when patient_review_reports.reason is distinct from excluded.reason
                                 or patient_review_reports.note is distinct from excluded.note
                               then null else patient_review_reports.resolved_at end,
            resolved_by = case when patient_review_reports.reason is distinct from excluded.reason
                                 or patient_review_reports.note is distinct from excluded.note
                               then null else patient_review_reports.resolved_by end;
end $$;

/* ─── The team ────────────────────────────────────────────────────────── */

-- views: waiting (reviews to decide, oldest first), replies (replies to decide on published reviews),
-- reported (an open report, newest first), all (everything, latest decision first).
-- Never the writer's e-mail.
create or replace function public.admin_reviews(p_view text default 'waiting', p_limit int default 200)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
    v_limit int := least(greatest(coalesce(p_limit, 200), 1), 500);
    v_rows jsonb;
    v_counts jsonb;
begin
    perform public._review_admin();
    if p_view is null or p_view not in ('waiting', 'replies', 'reported', 'all') then raise exception 'bad_view'; end if;

    select jsonb_build_object(
        'waiting', (select count(*) from public.patient_reviews where status = 'pending'),
        'replies', (select count(*) from public.patient_reviews where reply_status = 'pending' and status = 'published'),
        'reported', (select count(distinct review_id) from public.patient_review_reports where resolved_at is null),
        'failed_emails', (select count(*) from public.review_emails where sent_at is null and skipped_at is null and attempts >= 5))
      into v_counts;

    select coalesce(jsonb_agg(s.j order by s.rn), '[]'::jsonb) into v_rows
      from (
        select row_number() over (order by
                   case p_view
                       when 'waiting' then extract(epoch from r.updated_at)
                       when 'replies' then extract(epoch from r.reply_at)
                       when 'reported' then -extract(epoch from (select max(x.created_at) from public.patient_review_reports x
                                                                 where x.review_id = r.id and x.resolved_at is null))
                       else -extract(epoch from coalesce(r.decided_at, r.updated_at))
                   end, r.id) as rn,
               jsonb_build_object(
                   'id', r.id, 'provider_id', r.provider_id, 'provider_name', p.name, 'provider_city', p.city,
                   'author_name', r.author_name, 'show_name', r.show_name, 'rating', r.rating, 'body', r.body,
                   'language', r.language, 'visit_month', r.visit_month,
                   'visit_confirmed', public._review_visit_confirmed(r.user_id, r.provider_id),
                   'status', r.status, 'reject_reason', r.reject_reason, 'created_at', r.created_at, 'updated_at', r.updated_at,
                   'published_at', r.published_at, 'reply_body', r.reply_body, 'reply_status', r.reply_status,
                   'reply_reject_reason', r.reply_reject_reason, 'reply_at', r.reply_at,
                   'writer_account_created_at', u.created_at,
                   'writer_reviews', (select count(*) from public.patient_reviews w where w.user_id = r.user_id),
                   'reports', coalesce((select jsonb_agg(jsonb_build_object('reason', x.reason, 'note', x.note, 'created_at', x.created_at)
                                                         order by x.created_at)
                                          from public.patient_review_reports x
                                         where x.review_id = r.id and x.resolved_at is null), '[]'::jsonb)) as j
          from public.patient_reviews r
          join public.providers p on p.id = r.provider_id
          left join auth.users u on u.id = r.user_id
         where case p_view
                   when 'waiting' then r.status = 'pending'
                   when 'replies' then r.reply_status = 'pending' and r.status = 'published'
                   when 'reported' then exists (select 1 from public.patient_review_reports x where x.review_id = r.id and x.resolved_at is null)
                   else true
               end
         order by rn
         limit v_limit
      ) s;

    return jsonb_build_object('counts', v_counts, 'rows', v_rows);
end $$;

-- Decide on a review: 'publish' or 'reject' (with one fixed reason). Allowed on any state, so a rejected review can be
-- published and a published one taken down. Deciding what is already decided changes nothing and mails nothing.
-- p_seen is the updated_at the admin loaded: if the writer edited since, nothing is decided ('changed').
create or replace function public.admin_review_decide(p_id uuid, p_decision text, p_reason text, p_seen timestamptz default null)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
    v_r record;
begin
    perform public._review_admin();
    if p_decision is null or p_decision not in ('publish', 'reject') then raise exception 'bad_decision'; end if;
    if p_decision = 'reject' and (p_reason is null or p_reason not in ('private_info', 'insult', 'not_a_visit', 'advert', 'unreadable', 'other_person')) then
        raise exception 'bad_reason';
    end if;
    select r.status, r.reject_reason, r.first_published_at, r.updated_at into v_r
      from public.patient_reviews r where r.id = p_id for update;
    if not found then raise exception 'not_found'; end if;
    if p_seen is not null and p_seen is distinct from v_r.updated_at then raise exception 'changed'; end if;

    if p_decision = 'publish' then
        if v_r.status = 'published' then return; end if;
        update public.patient_reviews
           set status = 'published', reject_reason = null, decided_by = v_uid, decided_at = now(),
               published_at = now(), first_published_at = coalesce(first_published_at, now())
         where id = p_id;
        insert into public.review_emails (kind, review_id) values ('writer_published', p_id);
        if v_r.first_published_at is null then perform public._review_enqueue_owners(p_id, 'owner_new_review'); end if;
    else
        if v_r.status = 'rejected' and v_r.reject_reason = p_reason then return; end if;
        update public.patient_reviews
           set status = 'rejected', reject_reason = p_reason, decided_by = v_uid, decided_at = now(), published_at = null
         where id = p_id;
        insert into public.review_emails (kind, review_id) values ('writer_rejected', p_id);
    end if;
end $$;

-- The same for the doctor's reply. p_seen is the reply_at the admin loaded.
create or replace function public.admin_review_reply_decide(p_id uuid, p_decision text, p_reason text, p_seen timestamptz default null)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
    v_r record;
begin
    perform public._review_admin();
    if p_decision is null or p_decision not in ('publish', 'reject') then raise exception 'bad_decision'; end if;
    if p_decision = 'reject' and (p_reason is null or p_reason not in ('private_info', 'insult', 'not_a_visit', 'advert', 'unreadable', 'other_person')) then
        raise exception 'bad_reason';
    end if;
    select r.reply_body, r.reply_status, r.reply_reject_reason, r.reply_at into v_r
      from public.patient_reviews r where r.id = p_id for update;
    if not found or v_r.reply_body is null then raise exception 'not_found'; end if;
    if p_seen is not null and p_seen is distinct from v_r.reply_at then raise exception 'changed'; end if;

    if p_decision = 'publish' then
        if v_r.reply_status = 'published' then return; end if;
        update public.patient_reviews
           set reply_status = 'published', reply_reject_reason = null, reply_decided_by = v_uid, reply_decided_at = now()
         where id = p_id;
        insert into public.review_emails (kind, review_id) values ('writer_reply', p_id);
    else
        if v_r.reply_status = 'rejected' and v_r.reply_reject_reason = p_reason then return; end if;
        update public.patient_reviews
           set reply_status = 'rejected', reply_reject_reason = p_reason, reply_decided_by = v_uid, reply_decided_at = now()
         where id = p_id;
        perform public._review_enqueue_owners(p_id, 'owner_reply_rejected');
    end if;
end $$;

create or replace function public.admin_review_reports_resolve(p_id uuid)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
    perform public._review_admin();
    update public.patient_review_reports set resolved_at = now(), resolved_by = auth.uid()
     where review_id = p_id and resolved_at is null;
end $$;

/* ─── The outbox (service role) ───────────────────────────────────────── */

-- Takes up to p_limit unsent rows for two minutes and says who to mail and about what: never the review or the reply text.
-- A row whose facts changed since it was queued is dropped (skipped_at), not mailed:
--   owner e-mails and writer_published only while the review is still published; writer_rejected only while it is still
--   rejected; writer_reply while reply and review are published; owner_reply_rejected while the reply is still rejected;
--   team_waiting only while something still waits; review_request until the patient has reviewed, or the listing is
--   gone or theirs. Nobody to send to (no confirmed e-mail) drops the row too, and so does a row that a later unsent row
--   of the same kind for the same review repeats. Five failed attempts park a row.
create or replace function public.review_emails_take(p_limit int default 20)
returns table (id uuid, kind text, attempts int, recipients text[], language text, provider_name text,
               provider_country text, provider_id uuid, rating int, reason text)
language plpgsql volatile security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
    r record;
    x record;
    v_stale boolean;
begin
    for r in
        update public.review_emails e
           set leased_until = now() + interval '2 minutes', attempts = e.attempts + 1
         where e.id in (
             select y.id from public.review_emails y
              where y.sent_at is null and y.skipped_at is null and y.attempts < 5
                and (y.leased_until is null or y.leased_until < now())
              order by y.created_at
              limit greatest(1, least(coalesce(p_limit, 20), 50))
              for update skip locked)
        returning e.id as eid, e.kind as ekind, e.review_id as erev, e.inquiry_id as einq, e.user_id as euser, e.attempts as eatt, e.created_at as ecr
    loop
        v_stale := false;
        id := r.eid; kind := r.ekind; attempts := r.eatt; recipients := '{}'; language := null; provider_name := null;
        provider_country := null; provider_id := null; rating := null; reason := null;

        if r.ekind = 'team_waiting' then
            v_stale := not (exists (select 1 from public.patient_reviews w where w.status = 'pending')
                         or exists (select 1 from public.patient_reviews w where w.reply_status = 'pending' and w.status = 'published'));
        elsif r.ekind = 'review_request' then
            select i.user_id as uid, i.provider_id as pid, i.practitioner_id as prid, coalesce(i.practitioner_id, i.provider_id) as target,
                   coalesce(i.language, 'en') as lang,
                   public._review_visit_missed(i.visit_outcome, i.visit_outcome_on, i.appointment_on) as missed
              into x from public.patient_inquiries i where i.id = r.einq;
            if not found or x.uid is null or x.target is null or x.missed then
                v_stale := true;
            else
                select p.name, p.country into provider_name, provider_country
                  from public.providers p where p.id = x.target and p.status = 'live';
                if not found
                   or exists (select 1 from public.patient_reviews w where w.user_id = x.uid and w.provider_id in (x.pid, x.prid))
                   or exists (select 1 from public.provider_owners o where o.user_id = x.uid and o.provider_id in (x.pid, x.prid)) then
                    v_stale := true;
                else
                    provider_id := x.target; language := x.lang; recipients := public._review_mailbox(x.uid);
                end if;
            end if;
        else
            select w.status as st, w.reply_status as rst, w.reject_reason as rr, w.reply_reject_reason as rrr, w.rating as rt,
                   w.language as lang, w.user_id as uid, w.provider_id as pid, p.name as pname, p.country as pcountry
              into x
              from public.patient_reviews w
              join public.providers p on p.id = w.provider_id and p.status = 'live'
             where w.id = r.erev;
            if not found then
                v_stale := true;
            else
                v_stale := case r.ekind
                    when 'writer_published'      then x.st <> 'published'
                    when 'writer_rejected'       then x.st <> 'rejected'
                    when 'writer_reply'          then coalesce(x.rst, '') <> 'published' or x.st <> 'published'
                    when 'owner_new_review'      then x.st <> 'published'
                    when 'owner_reply_rejected'  then coalesce(x.rst, '') <> 'rejected'
                    else true end;
                if not v_stale then
                    provider_name := x.pname; provider_country := x.pcountry; provider_id := x.pid; rating := x.rt;
                    if r.ekind like 'owner\_%' then
                        recipients := public._review_mailbox(r.euser);
                    else
                        recipients := public._review_mailbox(x.uid); language := x.lang;
                    end if;
                    reason := case r.ekind when 'writer_rejected' then x.rr when 'owner_reply_rejected' then x.rrr end;
                end if;
            end if;
        end if;

        -- A later row of the same kind for the same review (and owner) says the same thing again: only the last is mailed.
        if not v_stale and r.erev is not null and r.ekind <> 'team_waiting' and exists (
            select 1 from public.review_emails n
             where n.kind = r.ekind and n.review_id = r.erev and n.user_id is not distinct from r.euser
               and n.sent_at is null and n.skipped_at is null and (n.created_at, n.id) > (r.ecr, r.eid)) then
            v_stale := true;
        end if;
        if not v_stale and r.ekind <> 'team_waiting' and coalesce(array_length(recipients, 1), 0) = 0 then v_stale := true; end if;
        if v_stale then
            update public.review_emails set skipped_at = now(), leased_until = null where review_emails.id = r.eid;
        else
            return next;
        end if;
    end loop;
end $$;

create or replace function public.review_emails_done(p_id uuid, p_ok boolean, p_message_id text default null, p_error text default null)
returns void
language sql volatile security definer
set search_path = ''
as $$
    update public.review_emails
       set sent_at        = case when p_ok then now() end,
           ghl_message_id = case when p_ok then left(p_message_id, 120) end,
           last_error     = case when p_ok then null else left(p_error, 500) end,
           leased_until   = null
     where id = p_id;
$$;

-- The daily request: a patient whose appointment was 1 to 14 days ago, with a confirmed e-mail, who has not reviewed
-- the listing and does not own it. Once per question, and once per patient and listing. Returns how many it queued.
create or replace function public.review_requests_enqueue()
returns int
language plpgsql volatile security definer
set search_path = ''
as $$
declare
    v_today date := (now() at time zone 'utc')::date;
    v_n int;
begin
    with cand as (
        select distinct on (i.user_id, coalesce(i.practitioner_id, i.provider_id)) i.id
          from public.patient_inquiries i
          join auth.users u on u.id = i.user_id and u.email_confirmed_at is not null
                           and coalesce(u.is_anonymous, false) = false and coalesce(u.email, '') <> ''
          join public.providers p on p.id = coalesce(i.practitioner_id, i.provider_id) and p.status = 'live'
         where i.user_id is not null
           and i.appointment_on between v_today - 14 and v_today - 1
           and not public._review_visit_missed(i.visit_outcome, i.visit_outcome_on, i.appointment_on)
           and not exists (select 1 from public.patient_reviews r where r.user_id = i.user_id and r.provider_id in (i.provider_id, i.practitioner_id))
           and not exists (select 1 from public.provider_owners o where o.user_id = i.user_id and o.provider_id in (i.provider_id, i.practitioner_id))
           and not exists (select 1 from public.review_emails e
                             join public.patient_inquiries j on j.id = e.inquiry_id
                            where e.kind = 'review_request' and j.user_id = i.user_id
                              and coalesce(j.practitioner_id, j.provider_id) = coalesce(i.practitioner_id, i.provider_id))
         order by i.user_id, coalesce(i.practitioner_id, i.provider_id), i.appointment_on desc, i.id
    ), ins as (
        insert into public.review_emails (kind, inquiry_id)
        select 'review_request', cand.id from cand
        on conflict do nothing
        returning 1
    )
    select count(*)::int into v_n from ins;
    return v_n;
end $$;

/* ─── Who may call what ───────────────────────────────────────────────── */

revoke all on function
    public.patient_reviews_public(uuid, int), public.patient_reviews_summary(uuid),
    public.my_review(uuid),
    public.submit_patient_review(uuid, int, text, text, boolean, date, text),
    public.delete_my_review(uuid), public.my_reviews(), public.owner_reviews(uuid), public.owner_review_reply(uuid, text),
    public.report_review(uuid, text, text),
    public.admin_reviews(text, int), public.admin_review_decide(uuid, text, text, timestamptz),
    public.admin_review_reply_decide(uuid, text, text, timestamptz), public.admin_review_reports_resolve(uuid),
    public.review_emails_take(int), public.review_emails_done(uuid, boolean, text, text), public.review_requests_enqueue()
    from public, anon, authenticated;

grant execute on function public.patient_reviews_public(uuid, int), public.patient_reviews_summary(uuid) to anon, authenticated;
grant execute on function
    public.my_review(uuid),
    public.submit_patient_review(uuid, int, text, text, boolean, date, text),
    public.delete_my_review(uuid), public.my_reviews(), public.owner_reviews(uuid), public.owner_review_reply(uuid, text),
    public.report_review(uuid, text, text),
    public.admin_reviews(text, int), public.admin_review_decide(uuid, text, text, timestamptz),
    public.admin_review_reply_decide(uuid, text, text, timestamptz), public.admin_review_reports_resolve(uuid)
    to authenticated;
grant execute on function public.review_emails_take(int), public.review_emails_done(uuid, boolean, text, text),
    public.review_requests_enqueue() to service_role;

commit;

-- Rollback (by hand, if ever needed). It deletes every review and the outbox:
--   drop function if exists public.review_requests_enqueue(), public.review_emails_done(uuid, boolean, text, text),
--       public.review_emails_take(int), public.admin_review_reports_resolve(uuid),
--       public.admin_review_reply_decide(uuid, text, text, timestamptz), public.admin_review_decide(uuid, text, text, timestamptz),
--       public.admin_reviews(text, int), public.report_review(uuid, text, text), public.owner_review_reply(uuid, text),
--       public.owner_reviews(uuid), public.my_reviews(), public.delete_my_review(uuid),
--       public.submit_patient_review(uuid, int, text, text, boolean, date, text), public.my_review(uuid),
--       public.patient_reviews_summary(uuid), public.patient_reviews_public(uuid, int),
--       public._review_enqueue_owners(uuid, text), public._review_enqueue_team(uuid), public._review_mailbox(uuid),
--       public._review_visit_confirmed(uuid, uuid), public._review_visit_missed(text, date, date), public._review_admin(), public._review_writer(),
--       public._review_author_label(text, boolean), public._review_trim(text);
--   drop table if exists public.review_emails, public.patient_review_submissions, public.patient_review_reports, public.patient_reviews;
