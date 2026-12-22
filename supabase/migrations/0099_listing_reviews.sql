-- Our team publishes or declines a new listing from /admin → New listings, and the person
-- who sent it is told. See docs/new-listings.md.
--
-- WHY
--   A new listing (bh_submit_listing) waits hidden. Publishing it took a hand-typed database
--   command, so requests sat where nobody looked, and nobody told the sender anything.
--
-- THE RULES
--   - Admins only (public.app_admins).
--   - Only a listing that is pending, or one already decided here (to change a mistake).
--     A listing taken down some other way is not brought back by this.
--   - The admin says which status they saw; if it changed meanwhile, nothing is written.
--   - Declining needs a reason: it is sent to the person.
--   - One e-mail per decision, to the owner's confirmed sign-in address, queued in the same
--     transaction. A decision replaced before it was sent is never sent.
--   - Publishing does not mark anything Verified: that stays with licence checks.
--
-- Changes no listing on its own.
-- ORDER: after 0097. Run in: Supabase dashboard -> SQL editor (or apply_migration).
-- Check production's schema_migrations for the number first. Re-runnable.
-- Tested by: bash supabase/tests/listing-reviews/run.sh
-- Rollback (decided listings keep their status):
--   drop function public.admin_listing_queue(), public.admin_listing_decide(uuid, text, text, text),
--     public.listing_review_mine(uuid), public.listing_review_emails_take(integer),
--     public.listing_review_emails_done(uuid, boolean, text, text), public.listing_review_emails_release(uuid);
--   drop table public.listing_reviews;

begin;

create table if not exists public.listing_reviews (
    id               uuid primary key default gen_random_uuid(),
    provider_id      uuid not null references public.providers (id) on delete cascade,
    decision         text not null check (decision in ('published', 'declined')),
    reason           text check (length(reason) <= 500),
    decided_by       uuid references auth.users (id) on delete set null,
    decided_by_email text not null,
    decided_at       timestamptz not null default clock_timestamp(),
    email_to         text,            -- null: nobody to tell
    email_attempts   integer not null default 0,
    email_leased     timestamptz,
    email_sent_at    timestamptz,
    email_message_id text,
    email_error      text
);
comment on table public.listing_reviews is
    'One row per decision on a new listing (/admin, New listings), and the e-mail it queued. Private. Migration 0099.';
create index if not exists listing_reviews_provider on public.listing_reviews (provider_id, decided_at desc);
create index if not exists listing_reviews_recent on public.listing_reviews (decided_at desc);
create index if not exists listing_reviews_to_send on public.listing_reviews (decided_at) where email_sent_at is null and email_to is not null;
alter table public.listing_reviews enable row level security;
revoke all on public.listing_reviews from public, anon, authenticated;

/* ─── What waits, and what was decided ─────────────────────────────────── */

create or replace function public.admin_listing_queue()
returns jsonb language plpgsql stable security definer set search_path = public, extensions, pg_temp
as $$
begin
    perform public._admin_guard();
    return jsonb_build_object(
        'waiting', (select count(*) from public.providers where status = 'pending'),
        'pending', coalesce((
            select jsonb_agg(to_jsonb(t) order by t.sent_at nulls last, t.name)
              from (
                select p.id, p.name, p.kind, p.specialty, p.country, p.city, p.address, p.lat, p.lng, p.phone, p.email, p.website,
                       p.description, p.source, s.sender, s.confirmed, coalesce(s.since, p.updated_at) as sent_at,
                       coalesce((
                           select jsonb_agg(to_jsonb(l))
                             from (select r.id, r.name, r.city, r.status,
                                          coalesce(r.phone_norm = p.phone_norm and p.phone_norm <> '', false) as same_phone,
                                          exists (select 1 from public.provider_owners o where o.provider_id = r.id) as claimed
                                     from public.providers r
                                    where r.id <> p.id
                                      and ((p.phone_norm <> '' and r.phone_norm = p.phone_norm)
                                        or (length(p.name_norm) >= 3 and r.region = p.region and r.name_norm operator(extensions.%) p.name_norm
                                            and extensions.similarity(r.name_norm, p.name_norm) >= 0.55))
                                    order by 5 desc, extensions.similarity(r.name_norm, p.name_norm) desc, r.name
                                    limit 5) l), '[]') as lookalikes
                  from public.providers p
                  left join lateral (
                      select u.email as sender, u.email_confirmed_at is not null as confirmed, o.created_at as since
                        from public.provider_owners o join auth.users u on u.id = o.user_id
                       where o.provider_id = p.id and o.role = 'owner'
                       order by o.created_at, o.user_id limit 1) s on true
                 where p.status = 'pending'
                 order by coalesce(s.since, p.updated_at) nulls last, p.name
                 limit 50) t), '[]'),
        'decided', coalesce((
            select jsonb_agg(to_jsonb(t) order by t.decided_at desc)
              from (
                select v.id, v.provider_id, p.name, p.city, p.status, v.decision, v.reason, v.decided_by_email as by, v.decided_at,
                       v.email_to, v.email_sent_at, v.email_attempts,
                       not exists (select 1 from public.listing_reviews n where n.provider_id = v.provider_id and n.decided_at > v.decided_at) as latest
                  from public.listing_reviews v join public.providers p on p.id = v.provider_id
                 order by v.decided_at desc limit 20) t), '[]'));
end $$;

/* ─── Decide ───────────────────────────────────────────────────────────── */

create or replace function public.admin_listing_decide(p_provider uuid, p_decision text, p_saw text, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
    v_row    public.providers;
    v_reason text := nullif(btrim(p_reason), '');
    v_status text;
    v_to     text;
begin
    perform public._admin_guard();
    if p_decision is distinct from 'published' and p_decision is distinct from 'declined' then
        raise exception 'bad_decision' using errcode = '22023';
    end if;
    if p_decision = 'declined' and coalesce(length(v_reason), 0) < 5 then raise exception 'need_reason' using errcode = '22023'; end if;
    if length(v_reason) > 500 then raise exception 'long_reason' using errcode = '22023'; end if;
    v_status := case p_decision when 'published' then 'live' else 'hidden' end;

    select * into v_row from public.providers where id = p_provider for update;
    if v_row.id is null then raise exception 'bad_provider' using errcode = '22023'; end if;
    if v_row.status is distinct from p_saw or v_row.status = v_status then
        raise exception 'changed_meanwhile' using errcode = '55000';
    end if;
    if v_row.status <> 'pending' and not exists (select 1 from public.listing_reviews where provider_id = p_provider) then
        raise exception 'not_in_queue' using errcode = '55000';
    end if;

    select lower(u.email) into v_to
      from public.provider_owners o join auth.users u on u.id = o.user_id
     where o.provider_id = p_provider and o.role = 'owner' and u.email_confirmed_at is not null
     order by o.created_at, o.user_id limit 1;

    update public.providers set status = v_status, updated_at = now(), updated_by = auth.uid() where id = p_provider;
    insert into public.listing_reviews (provider_id, decision, reason, decided_by, decided_by_email, email_to)
    values (p_provider, p_decision, case when p_decision = 'declined' then v_reason end, auth.uid(),
            (select lower(email) from auth.users where id = auth.uid()), v_to);
    return jsonb_build_object('status', v_status, 'tells', v_to);
end $$;

/* ─── What the owner is shown ──────────────────────────────────────────── */

create or replace function public.listing_review_mine(p_provider uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp
as $$
    select jsonb_build_object('decision', v.decision, 'reason', v.reason, 'decided_at', v.decided_at)
      from public.listing_reviews v
     where v.provider_id = p_provider and public.manages_provider(p_provider)
     order by v.decided_at desc limit 1;
$$;

/* ─── The e-mail queue (api/claim-notify.ts, service role only) ────────── */

create or replace function public.listing_review_emails_take(p_limit integer default 20)
returns table (id uuid, attempts integer, to_email text, decision text, reason text, provider_id uuid, provider_name text, country text)
language sql volatile security definer set search_path = public, pg_temp
as $$
    with taken as (
        update public.listing_reviews e
           set email_leased = now() + interval '2 minutes', email_attempts = e.email_attempts + 1
         where e.id in (
             select x.id
               from public.listing_reviews x
               join public.providers p on p.id = x.provider_id
                -- still true: the listing is as that decision left it, and nothing newer was decided
                and p.status = case x.decision when 'published' then 'live' else 'hidden' end
              where x.email_to is not null and x.email_sent_at is null and x.email_attempts < 5
                and (x.email_leased is null or x.email_leased < now())
                and not exists (select 1 from public.listing_reviews n where n.provider_id = x.provider_id and n.decided_at > x.decided_at)
              order by x.decided_at
              limit greatest(1, least(coalesce(p_limit, 20), 50))
              for update of x skip locked)
        returning e.*
    )
    select t.id, t.email_attempts, t.email_to, t.decision, t.reason, p.id, p.name, p.country
      from taken t join public.providers p on p.id = t.provider_id
     order by t.decided_at;
$$;

create or replace function public.listing_review_emails_done(p_id uuid, p_ok boolean, p_message_id text default null, p_error text default null)
returns void language sql volatile security definer set search_path = public, pg_temp
as $$
    update public.listing_reviews
       set email_sent_at = case when p_ok then now() end, email_message_id = p_message_id,
           email_error = left(p_error, 300), email_leased = null
     where id = p_id;
$$;

-- Not the e-mail's fault (too many at once): gives back the try.
create or replace function public.listing_review_emails_release(p_id uuid)
returns void language sql volatile security definer set search_path = public, pg_temp
as $$
    update public.listing_reviews set email_attempts = greatest(email_attempts - 1, 0), email_leased = null where id = p_id and email_sent_at is null;
$$;

/* ─── The team's alert says where to decide ────────────────────────────── */

-- Edited in place, so whatever else production's copy holds stays.
do $$
declare
    v_def text := pg_get_functiondef('public.bh_notify_new_listing()'::regprocedure);
    v_old constant text := 'Approve: update providers set status = ''''live'''' where id = ''''%s'''';';
    v_new constant text := 'Publish or decline it: https://medsociety.one/admin?tab=listings (%s)';
begin
    if position(v_new in v_def) > 0 then return; end if;
    if position(v_old in v_def) = 0 then raise exception '0099: bh_notify_new_listing no longer holds the line this edits'; end if;
    execute replace(v_def, v_old, v_new);
end $$;

revoke all on function public.admin_listing_queue(), public.admin_listing_decide(uuid, text, text, text), public.listing_review_mine(uuid) from public, anon;
grant execute on function public.admin_listing_queue(), public.admin_listing_decide(uuid, text, text, text), public.listing_review_mine(uuid) to authenticated;
revoke all on function public.listing_review_emails_take(integer), public.listing_review_emails_done(uuid, boolean, text, text),
    public.listing_review_emails_release(uuid) from public, anon, authenticated;
grant execute on function public.listing_review_emails_take(integer), public.listing_review_emails_done(uuid, boolean, text, text),
    public.listing_review_emails_release(uuid) to service_role;

commit;
