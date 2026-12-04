-- Admins add a doctor who has no listing yet (or find the one they have), check
-- that the information is right, and send the doctor the link to their profile.
-- medsociety.one/add-doctor and /admin → Added doctors. See docs/add-doctor.md.
--
-- The flow:
--   1. Look the doctor up: by Doctoralia link (against our own import records,
--      nothing is fetched from Doctoralia, ADR 0002), name, phone, e-mail.
--   2. Not listed: create the listing. It is live at once (the doctor needs a
--      page to open). Listed: open a request for the existing listing.
--   3. An admin checks the information, fixes it, and presses send. Only then
--      is the e-mail with the profile link queued for the doctor.
-- Nobody becomes the owner of a listing here; the doctor claims it through
-- /claim/:id with the usual human-reviewed verification (0047).
--
-- Everything is admin only (public.app_admins).
--
-- What this adds:
--   doctor_requests         one row per doctor being worked on
--   doctor_request_emails   outbox, sent through GHL by api/claim-notify.ts
--   admin_doctor_*()        RPCs for the two admin screens
--
-- Rollback:
--   drop function public.admin_doctor_lookup(text, text, text, text), public.admin_doctor_submit(jsonb),
--     public.admin_doctor_requests(uuid), public.admin_doctor_request_update(uuid, jsonb),
--     public.admin_doctor_request_send(uuid, text, boolean), public.admin_doctor_request_decide(uuid, text, text),
--     public.doctor_request_emails_take(int), public.doctor_request_emails_done(uuid, boolean, text, text),
--     public.doctor_url_slug(text), public.doctor_point(text, text, text, double precision, double precision);
--   drop table public.doctor_request_emails, public.doctor_requests;
--   (listings already created stay; they have source = 'outreach'.)

-- ── Tables ──────────────────────────────────────────────────────────────────
create table public.doctor_requests (
    id              uuid primary key default gen_random_uuid(),
    created_at      timestamptz not null default now(),
    requested_by    uuid references auth.users(id) on delete set null,
    requester_email text,
    kind            text not null check (kind in ('new', 'existing')),
    -- to_check → queued (send pressed) → sent.  hidden: a new listing taken down.
    status          text not null default 'to_check' check (status in ('to_check', 'queued', 'sent', 'hidden')),
    provider_id     uuid references public.providers(id) on delete set null,
    doctor_name     text not null,
    specialty       text[] not null default '{}',
    country         text check (country in ('MX', 'US')),
    city            text,
    address         text,
    phone           text,
    email           text,          -- where the doctor's link goes
    website         text,
    doctoralia_url  text,
    languages       text[] not null default '{}',
    notes           text,
    checked_at      timestamptz,
    checked_by      uuid,
    sent_at         timestamptz,
    sent_to         text,
    sent_via        text check (sent_via in ('email', 'manual')),
    review_note     text
);
comment on table public.doctor_requests is
    'Doctors an admin is adding or pointing to their profile (/add-doctor). Private: read only through admin_doctor_requests. Migration 0068.';
create index doctor_requests_created on public.doctor_requests (created_at desc);
create index doctor_requests_provider on public.doctor_requests (provider_id);
alter table public.doctor_requests enable row level security;
revoke all on public.doctor_requests from anon, authenticated;

create table public.doctor_request_emails (
    id              uuid primary key default gen_random_uuid(),
    request_id      uuid not null references public.doctor_requests(id) on delete cascade,
    to_email        text not null,
    created_at      timestamptz not null default now(),
    sent_at         timestamptz,
    attempts        int not null default 0,
    leased_until    timestamptz,
    last_error      text,
    ghl_message_id  text
);
comment on table public.doctor_request_emails is
    'Profile-link e-mails to doctors, queued only when an admin presses send. Sent through GHL by api/claim-notify.ts (same drain and cron as claim_emails). Migration 0068.';
create index doctor_request_emails_queue on public.doctor_request_emails (created_at) where sent_at is null;
create index doctor_request_emails_request on public.doctor_request_emails (request_id);
alter table public.doctor_request_emails enable row level security;
revoke all on public.doctor_request_emails from anon, authenticated;
grant all on public.doctor_request_emails to service_role;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The profile slug in a Doctoralia link, to match it against our own import
-- records (doctoralia_doctors.slug). Handles /perfil/<slug>, /clinicas/<slug>
-- and /<slug>/<specialty>/<city>. Null for anything else.
create function public.doctor_url_slug(p_url text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
    select nullif(case when s[1] in ('perfil', 'clinicas') then s[2] else s[1] end, '')
      from (select string_to_array(
                regexp_replace(
                    regexp_replace(lower(btrim(coalesce(p_url, ''))), '[?#].*$', ''),
                    '^(https?://)?([a-z0-9-]+\.)*doctoralia\.[a-z.]+/', ''),
                '/') as s) x
     where lower(btrim(coalesce(p_url, ''))) ~ '^(https?://)?([a-z0-9-]+\.)*doctoralia\.[a-z.]+/';
$$;
revoke all on function public.doctor_url_slug(text) from public, anon, authenticated;

-- Coordinates for a new listing: the geocoded point when it is on one of the
-- two crossings, else the centre of a known city, else the region's main city
-- on the right side of the border. providers.region is derived from lng.
create function public.doctor_point(p_region text, p_country text, p_city text, p_lat double precision, p_lng double precision)
returns table (lat double precision, lng double precision)
language plpgsql
immutable
set search_path = public, extensions, pg_temp
as $$
declare
    v_lat double precision;
    v_lng double precision;
begin
    if p_lat is not null and p_lng is not null and p_lat between 25 and 35 and p_lng between -118 and -100 then
        return query select p_lat, p_lng;
        return;
    end if;
    select c.lat, c.lng into v_lat, v_lng from (values
        ('juarez',    31.6904, -106.4245),
        ('paso',      31.7619, -106.4850),
        ('chihuahua', 28.6320, -106.0691),
        ('tijuana',   32.5149, -117.0382),
        ('diego',     32.7157, -117.1611),
        ('chula',     32.6401, -117.0842),
        ('rosarito',  32.3661, -117.0618),
        ('ensenada',  31.8667, -116.5964),
        ('tecate',    32.5762, -116.6265)
    ) as c(k, lat, lng)
    where public.bh_norm(coalesce(p_city, '')) like '%' || c.k || '%'
    limit 1;
    if v_lat is null then
        if p_region = 'sandiego-tijuana' then
            v_lat := case when p_country = 'US' then 32.7157 else 32.5149 end;
            v_lng := case when p_country = 'US' then -117.1611 else -117.0382 end;
        else
            v_lat := case when p_country = 'US' then 31.7619 else 31.6904 end;
            v_lng := case when p_country = 'US' then -106.4850 else -106.4245 end;
        end if;
    end if;
    return query select v_lat, v_lng;
end;
$$;
revoke all on function public.doctor_point(text, text, text, double precision, double precision) from public, anon, authenticated;

-- ── 1. Is the doctor already listed? ────────────────────────────────────────
-- A Doctoralia link match comes first and includes hidden listings (so nobody
-- re-creates one that was taken down). Name/phone/e-mail matches leave hidden out.
create function public.admin_doctor_lookup(p_name text default null, p_phone text default null,
                                           p_email text default null, p_doctoralia text default null)
returns table (id uuid, name text, city text, country text, region text, specialty text[], status text,
               claimed boolean, by_link boolean, score real)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
#variable_conflict use_column
declare
    v_slug  text := public.doctor_url_slug(p_doctoralia);
    v_name  text := nullif(btrim(p_name), '');
    v_phone text := nullif(btrim(p_phone), '');
    v_email text := nullif(lower(btrim(p_email)), '');
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    return query
    with hits as (
        select dd.provider_id as pid, true as link, 1::real as sc
          from public.doctoralia_doctors dd
         where v_slug is not null and dd.slug = v_slug and dd.provider_id is not null
        union all
        select r.provider_id, true, 1::real
          from public.doctor_requests r
         where v_slug is not null and r.provider_id is not null and public.doctor_url_slug(r.doctoralia_url) = v_slug
        union all
        select m.id, false, m.score::real
          from public.bh_match_providers(v_name, null, v_phone, v_email, null) m
         where coalesce(length(v_name), 0) >= 3 or v_phone is not null or v_email is not null
    ), best as (
        select h.pid, bool_or(h.link) as link, max(h.sc) as sc from hits h group by h.pid
    )
    select p.id, p.name, p.city, p.country, p.region, p.specialty, p.status,
           exists (select 1 from public.provider_owners o where o.provider_id = p.id),
           b.link, b.sc
      from best b
      join public.providers p on p.id = b.pid
     where b.link or p.status <> 'hidden'
     order by b.link desc, b.sc desc
     limit 8;
end;
$$;
revoke all on function public.admin_doctor_lookup(text, text, text, text) from public, anon;
grant execute on function public.admin_doctor_lookup(text, text, text, text) to authenticated;

-- ── 2. Create the listing, or open a request for the one that exists ────────
-- p:  { kind: 'existing', provider_id, email?, doctoralia_url?, notes? }
--     { kind: 'new', name, specialty[], region, country, city, email, address?,
--       phone?, website?, doctoralia_url?, languages[]?, notes?, lat?, lng?,
--       allow_duplicate? }
-- Returns { status: 'ok', request_id, provider_id, repeat? }
--      or { status: 'duplicate', provider_id, name }.
create function public.admin_doctor_submit(p jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
    v_uid     uuid := auth.uid();
    v_me      text;
    v_kind    text := p->>'kind';
    v_name    text := btrim(coalesce(p->>'name', ''));
    v_country text := upper(coalesce(nullif(p->>'country', ''), 'MX'));
    v_region  text := coalesce(nullif(p->>'region', ''), 'elpaso-juarez');
    v_city    text := nullif(btrim(left(p->>'city', 80)), '');
    v_address text := nullif(btrim(left(p->>'address', 300)), '');
    v_phone   text := nullif(btrim(left(p->>'phone', 40)), '');
    v_email   text := nullif(lower(btrim(left(p->>'email', 160))), '');
    v_site    text := nullif(btrim(left(p->>'website', 300)), '');
    v_dr      text := nullif(btrim(left(p->>'doctoralia_url', 400)), '');
    v_notes   text := nullif(btrim(left(p->>'notes', 2000)), '');
    v_slug    text;
    v_spec    text[];
    v_langs   text[];
    v_lat     double precision;
    v_lng     double precision;
    v_pid     uuid;
    v_rid     uuid;
    v_pr      public.providers%rowtype;
    v_hit     record;
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    if v_kind is null or v_kind not in ('new', 'existing') then
        raise exception 'bad_kind' using errcode = '22023';
    end if;
    select lower(email) into v_me from auth.users where id = v_uid;
    if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
        raise exception 'bad_email' using errcode = '22023';
    end if;
    if v_dr is not null and v_dr !~* '^https?://([a-z0-9-]+\.)*doctoralia\.[a-z.]+(/|$)' then
        raise exception 'bad_doctoralia' using errcode = '22023';
    end if;
    v_slug := public.doctor_url_slug(v_dr);

    -- One submission at a time, so a double-click cannot make two listings.
    perform pg_advisory_xact_lock(hashtext('admin_doctor_submit'));

    if v_kind = 'existing' then
        begin
            v_pid := (p->>'provider_id')::uuid;
        exception when others then
            raise exception 'bad_provider' using errcode = '22023';
        end;
        select * into v_pr from public.providers where id = v_pid and status <> 'hidden';
        if v_pr.id is null then
            raise exception 'bad_provider' using errcode = '22023';
        end if;
        select r.id into v_rid from public.doctor_requests r
         where r.provider_id = v_pid and r.status <> 'hidden'
         order by r.created_at desc limit 1;
        if v_rid is not null then
            update public.doctor_requests
               set email = coalesce(v_email, email), doctoralia_url = coalesce(v_dr, doctoralia_url)
             where id = v_rid;
            return jsonb_build_object('status', 'ok', 'request_id', v_rid, 'provider_id', v_pid, 'repeat', true);
        end if;
        insert into public.doctor_requests (requested_by, requester_email, kind, provider_id, doctor_name, specialty,
                                            country, city, address, phone, email, website, doctoralia_url, notes)
        values (v_uid, v_me, 'existing', v_pid, v_pr.name, v_pr.specialty, v_pr.country, v_pr.city, v_pr.address,
                v_pr.phone, coalesce(v_email, lower(v_pr.email)), v_pr.website, v_dr, v_notes)
        returning id into v_rid;
        return jsonb_build_object('status', 'ok', 'request_id', v_rid, 'provider_id', v_pid);
    end if;

    if length(v_name) < 3 or length(v_name) > 160 then
        raise exception 'bad_name' using errcode = '22023';
    end if;
    if v_country not in ('MX', 'US') then
        raise exception 'bad_country' using errcode = '22023';
    end if;
    if v_region not in ('elpaso-juarez', 'sandiego-tijuana') then
        raise exception 'bad_region' using errcode = '22023';
    end if;
    if v_city is null then
        raise exception 'bad_city' using errcode = '22023';
    end if;
    if v_email is null then
        raise exception 'need_email' using errcode = '22023';
    end if;

    select coalesce(array_agg(distinct k), '{}') into v_spec
      from jsonb_array_elements_text(coalesce(p->'specialty', '[]'::jsonb)) k
     where k in ('dentist', 'orthodontist', 'plastic_surgery', 'aesthetician', 'obgyn',
                 'physical_therapy', 'massage', 'optometry', 'general', 'pediatrics',
                 'cardiology', 'urgent_care', 'mental_health', 'pharmacy', 'telehealth',
                 'neurology', 'otolaryngology', 'orthopedics', 'gastroenterology');
    if coalesce(array_length(v_spec, 1), 0) = 0 then
        raise exception 'bad_specialty' using errcode = '22023';
    end if;
    v_spec := v_spec[1:5];

    select coalesce(array_agg(distinct k), '{}') into v_langs
      from jsonb_array_elements_text(coalesce(p->'languages', '[]'::jsonb)) k
     where k in ('es', 'en');

    if v_site is not null and v_site !~* '^https?://' then
        v_site := case when v_site ~* '^[a-z0-9.-]+\.[a-z]{2,}(/.*)?$' then 'https://' || v_site end;
    end if;

    -- The same doctor submitted again the same day is the same request.
    select r.id, r.provider_id into v_hit from public.doctor_requests r
     where r.kind = 'new' and r.status <> 'hidden'
       and public.bh_norm(r.doctor_name) = public.bh_norm(v_name)
       and public.bh_norm(r.city) = public.bh_norm(v_city)
       and r.email = v_email
       and r.created_at > now() - interval '1 day'
     limit 1;
    if found then
        return jsonb_build_object('status', 'ok', 'request_id', v_hit.id, 'provider_id', v_hit.provider_id, 'repeat', true);
    end if;

    -- Already listed under this Doctoralia link, or this exact name in this city.
    if not coalesce((p->>'allow_duplicate')::boolean, false) then
        select pr.id, pr.name into v_hit
          from public.providers pr
         where (v_slug is not null and pr.id in (
                    select dd.provider_id from public.doctoralia_doctors dd
                     where dd.slug = v_slug and dd.provider_id is not null
                    union
                    select r.provider_id from public.doctor_requests r
                     where public.doctor_url_slug(r.doctoralia_url) = v_slug and r.provider_id is not null))
            or (pr.status in ('live', 'pending')
                and pr.name_norm = public.bh_norm(v_name) and pr.city_norm = public.bh_norm(v_city))
         limit 1;
        if found then
            return jsonb_build_object('status', 'duplicate', 'provider_id', v_hit.id, 'name', v_hit.name);
        end if;
    end if;

    select pt.lat, pt.lng into v_lat, v_lng
      from public.doctor_point(v_region, v_country, v_city,
                               nullif(p->>'lat', '')::double precision, nullif(p->>'lng', '')::double precision) pt;

    insert into public.providers (
        name, specialty, country, city, address, lat, lng, phone, email, website, languages,
        source, status, updated_at, updated_by
    ) values (
        v_name, v_spec, v_country, v_city, coalesce(v_address, v_city), v_lat, v_lng,
        v_phone, v_email, v_site, case when cardinality(v_langs) > 0 then v_langs end,
        'outreach', 'live', now(), v_uid
    ) returning id into v_pid;

    insert into public.doctor_requests (requested_by, requester_email, kind, provider_id, doctor_name, specialty,
                                        country, city, address, phone, email, website, doctoralia_url, languages, notes)
    values (v_uid, v_me, 'new', v_pid, v_name, v_spec, v_country, v_city, v_address, v_phone, v_email,
            v_site, v_dr, v_langs, v_notes)
    returning id into v_rid;

    return jsonb_build_object('status', 'ok', 'request_id', v_rid, 'provider_id', v_pid);
end;
$$;
revoke all on function public.admin_doctor_submit(jsonb) from public, anon;
grant execute on function public.admin_doctor_submit(jsonb) to authenticated;

-- ── 3. Check ────────────────────────────────────────────────────────────────
-- Every request (or one), with what the listing shows now and what our own
-- Doctoralia import holds for the pasted link, to compare.
create function public.admin_doctor_requests(p_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    return jsonb_build_object(
        'counts', (select jsonb_build_object(
            'to_check', count(*) filter (where status = 'to_check'),
            'queued',   count(*) filter (where status = 'queued'),
            'sent',     count(*) filter (where status = 'sent'),
            'hidden',   count(*) filter (where status = 'hidden'))
          from public.doctor_requests),
        'items', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
            select r.id, r.created_at, r.kind, r.status, r.requester_email, r.provider_id, r.doctor_name,
                   r.email as send_to, r.doctoralia_url, r.notes, r.sent_at, r.sent_to, r.sent_via, r.review_note,
                   case when pr.id is not null then jsonb_build_object(
                       'name', pr.name, 'specialty', pr.specialty, 'city', pr.city, 'country', pr.country,
                       'region', pr.region, 'address', pr.address, 'phone', pr.phone, 'email', pr.email,
                       'website', pr.website, 'languages', pr.languages, 'status', pr.status) end as listing,
                   exists (select 1 from public.provider_owners o where o.provider_id = r.provider_id) as claimed,
                   (select jsonb_build_object('name', dd.name, 'specializations', dd.specializations,
                                              'languages', dd.languages, 'same_listing', dd.provider_id is not distinct from r.provider_id)
                      from public.doctoralia_doctors dd
                     where dd.slug = public.doctor_url_slug(r.doctoralia_url)
                     order by (dd.provider_id is not distinct from r.provider_id) desc
                     limit 1) as record,
                   (select jsonb_build_object('to', e.to_email, 'created_at', e.created_at, 'sent_at', e.sent_at,
                                              'attempts', e.attempts, 'last_error', e.last_error)
                      from public.doctor_request_emails e where e.request_id = r.id
                     order by e.created_at desc limit 1) as mail
              from public.doctor_requests r
              left join public.providers pr on pr.id = r.provider_id
             where p_id is null or r.id = p_id
             order by r.created_at desc
             limit 300) x), '[]'::jsonb)
    );
end;
$$;
revoke all on function public.admin_doctor_requests(uuid) from public, anon;
grant execute on function public.admin_doctor_requests(uuid) to authenticated;

-- Fix what an unclaimed listing shows. Only the keys present in p change. A
-- claimed listing belongs to its owner and is refused here.
create function public.admin_doctor_request_update(p_id uuid, p jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
    r public.doctor_requests%rowtype;
    v_spec  text[];
    v_langs text[];
    v_email text;
    v_site  text;
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    select * into r from public.doctor_requests where id = p_id for update;
    if r.id is null or r.provider_id is null then
        raise exception 'not_found' using errcode = 'P0002';
    end if;
    if exists (select 1 from public.provider_owners o where o.provider_id = r.provider_id) then
        raise exception 'claimed' using errcode = '42501';
    end if;
    if p ? 'name' and coalesce(length(btrim(p->>'name')), 0) not between 3 and 160 then
        raise exception 'bad_name' using errcode = '22023';
    end if;
    if p ? 'city' and coalesce(length(btrim(p->>'city')), 0) = 0 then
        raise exception 'bad_city' using errcode = '22023';
    end if;
    if p ? 'specialty' then
        select coalesce(array_agg(distinct k), '{}') into v_spec
          from jsonb_array_elements_text(coalesce(p->'specialty', '[]'::jsonb)) k
         where k in ('dentist', 'orthodontist', 'plastic_surgery', 'aesthetician', 'obgyn',
                     'physical_therapy', 'massage', 'optometry', 'general', 'pediatrics',
                     'cardiology', 'urgent_care', 'mental_health', 'pharmacy', 'telehealth',
                     'neurology', 'otolaryngology', 'orthopedics', 'gastroenterology');
        if coalesce(array_length(v_spec, 1), 0) = 0 then
            raise exception 'bad_specialty' using errcode = '22023';
        end if;
        v_spec := v_spec[1:5];
    end if;
    if p ? 'languages' then
        select coalesce(array_agg(distinct k), '{}') into v_langs
          from jsonb_array_elements_text(coalesce(p->'languages', '[]'::jsonb)) k
         where k in ('es', 'en');
    end if;
    if p ? 'email' then
        v_email := nullif(lower(btrim(left(p->>'email', 160))), '');
        if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
            raise exception 'bad_email' using errcode = '22023';
        end if;
    end if;
    if p ? 'website' then
        v_site := nullif(btrim(left(p->>'website', 300)), '');
        if v_site is not null and v_site !~* '^https?://' then
            v_site := case when v_site ~* '^[a-z0-9.-]+\.[a-z]{2,}(/.*)?$' then 'https://' || v_site end;
        end if;
    end if;

    update public.providers set
        name      = case when p ? 'name'      then btrim(p->>'name') else name end,
        specialty = case when p ? 'specialty' then v_spec else specialty end,
        city      = case when p ? 'city'      then btrim(left(p->>'city', 80)) else city end,
        address   = case when p ? 'address'   then coalesce(nullif(btrim(left(p->>'address', 300)), ''), city) else address end,
        phone     = case when p ? 'phone'     then nullif(btrim(left(p->>'phone', 40)), '') else phone end,
        email     = case when p ? 'email'     then v_email else email end,
        website   = case when p ? 'website'   then v_site else website end,
        languages = case when p ? 'languages' then v_langs else languages end,
        updated_at = now(), updated_by = auth.uid()
     where id = r.provider_id;

    update public.doctor_requests q set
        doctor_name = pr.name, specialty = pr.specialty, city = pr.city, address = pr.address,
        phone = pr.phone, website = pr.website,
        email = case when p ? 'email' then coalesce(v_email, q.email) else q.email end
      from public.providers pr
     where q.id = r.id and pr.id = q.provider_id;
end;
$$;
revoke all on function public.admin_doctor_request_update(uuid, jsonb) from public, anon;
grant execute on function public.admin_doctor_request_update(uuid, jsonb) to authenticated;

-- ── 4. Send the doctor their link ───────────────────────────────────────────
-- Pressing send is the admin saying the information is right. p_manual records
-- that the admin sent it themselves (their own mail, WhatsApp) instead.
create function public.admin_doctor_request_send(p_id uuid, p_to text default null, p_manual boolean default false)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
    r public.doctor_requests%rowtype;
    v_to text;
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    select * into r from public.doctor_requests where id = p_id for update;
    if r.id is null then
        raise exception 'not_found' using errcode = 'P0002';
    end if;
    if r.status = 'hidden' then
        raise exception 'is_hidden' using errcode = '22023';
    end if;
    if not exists (select 1 from public.providers p where p.id = r.provider_id and p.status = 'live') then
        raise exception 'not_live' using errcode = '22023';
    end if;
    v_to := nullif(lower(btrim(coalesce(p_to, r.email, ''))), '');

    if p_manual then
        delete from public.doctor_request_emails where request_id = r.id and sent_at is null;
        update public.doctor_requests
           set status = 'sent', sent_at = now(), sent_via = 'manual', sent_to = v_to,
               checked_at = now(), checked_by = auth.uid()
         where id = r.id;
        return 'sent';
    end if;

    if v_to is null or v_to !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
        raise exception 'bad_email' using errcode = '22023';
    end if;
    if exists (select 1 from public.doctor_request_emails e
                where e.request_id = r.id and e.sent_at is null and e.leased_until > now()) then
        raise exception 'sending' using errcode = '55000';
    end if;
    if exists (select 1 from public.doctor_request_emails e
                where e.request_id = r.id and e.to_email = v_to and e.sent_at > now() - interval '10 minutes') then
        raise exception 'just_sent' using errcode = '55000';
    end if;
    delete from public.doctor_request_emails where request_id = r.id and sent_at is null;
    insert into public.doctor_request_emails (request_id, to_email) values (r.id, v_to);
    update public.doctor_requests
       set status = 'queued', email = v_to, checked_at = now(), checked_by = auth.uid()
     where id = r.id;
    return 'queued';
end;
$$;
revoke all on function public.admin_doctor_request_send(uuid, text, boolean) from public, anon;
grant execute on function public.admin_doctor_request_send(uuid, text, boolean) to authenticated;

-- hide: take down a listing made here that is wrong (reason kept).
-- relive: put it back.
create function public.admin_doctor_request_decide(p_id uuid, p_action text, p_note text default null)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
    r public.doctor_requests%rowtype;
    v_note text := nullif(btrim(left(p_note, 1000)), '');
    v_status text;
begin
    if not public.is_app_admin() then
        raise exception 'not_admin' using errcode = '42501';
    end if;
    select * into r from public.doctor_requests where id = p_id for update;
    if r.id is null or r.kind <> 'new' then
        raise exception 'not_found' using errcode = 'P0002';
    end if;
    if exists (select 1 from public.provider_owners o where o.provider_id = r.provider_id) then
        raise exception 'claimed' using errcode = '42501';
    end if;
    if p_action = 'hide' then
        if coalesce(length(v_note), 0) < 5 then raise exception 'need_note' using errcode = '22023'; end if;
        v_status := 'hidden';
        update public.providers set status = 'hidden', updated_at = now(), updated_by = auth.uid()
         where id = r.provider_id;
        delete from public.doctor_request_emails where request_id = r.id and sent_at is null;
    elsif p_action = 'relive' then
        if r.status <> 'hidden' then raise exception 'not_hidden' using errcode = '22023'; end if;
        v_status := case when r.sent_at is null then 'to_check' else 'sent' end;
        update public.providers set status = 'live', updated_at = now(), updated_by = auth.uid()
         where id = r.provider_id;
    else
        raise exception 'bad_action' using errcode = '22023';
    end if;
    update public.doctor_requests set status = v_status, review_note = coalesce(v_note, review_note)
     where id = r.id;
    return v_status;
end;
$$;
revoke all on function public.admin_doctor_request_decide(uuid, text, text) from public, anon;
grant execute on function public.admin_doctor_request_decide(uuid, text, text) to authenticated;

-- ── Outbox RPCs (service role, api/claim-notify.ts) ─────────────────────────
-- Only live listings are ever taken: a link to a hidden page is never sent.
create function public.doctor_request_emails_take(p_limit int default 20)
returns table (id uuid, request_id uuid, attempts int, to_email text, doctor_name text, country text,
               provider_id uuid, claimed boolean)
language sql
volatile
security definer
set search_path = public, pg_temp
as $$
    with taken as (
        update public.doctor_request_emails e
           set leased_until = now() + interval '2 minutes', attempts = e.attempts + 1
         where e.id in (
             select x.id
               from public.doctor_request_emails x
               join public.doctor_requests q on q.id = x.request_id and q.status <> 'hidden'
               join public.providers v on v.id = q.provider_id and v.status = 'live'
              where x.sent_at is null and x.attempts < 5
                and (x.leased_until is null or x.leased_until < now())
              order by x.created_at
              limit greatest(1, least(coalesce(p_limit, 20), 50))
              for update of x skip locked)
        returning e.*
    )
    select t.id, t.request_id, t.attempts, t.to_email, pr.name, pr.country, pr.id,
           exists (select 1 from public.provider_owners o where o.provider_id = pr.id)
      from taken t
      join public.doctor_requests r on r.id = t.request_id
      join public.providers pr on pr.id = r.provider_id
     order by t.created_at;
$$;

create function public.doctor_request_emails_done(p_id uuid, p_ok boolean, p_message_id text default null, p_error text default null)
returns void
language sql
volatile
security definer
set search_path = public, pg_temp
as $$
    with done as (
        update public.doctor_request_emails
           set sent_at        = case when p_ok then now() end,
               ghl_message_id = case when p_ok then left(p_message_id, 120) end,
               last_error     = case when p_ok then null else left(p_error, 500) end,
               leased_until   = null
         where id = p_id
        returning request_id, to_email
    )
    update public.doctor_requests r
       set status = 'sent', sent_at = now(), sent_to = done.to_email, sent_via = 'email'
      from done
     where p_ok and r.id = done.request_id and r.status <> 'hidden';
$$;
revoke all on function public.doctor_request_emails_take(int) from public, anon, authenticated;
revoke all on function public.doctor_request_emails_done(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.doctor_request_emails_take(int) to service_role;
grant execute on function public.doctor_request_emails_done(uuid, boolean, text, text) to service_role;
