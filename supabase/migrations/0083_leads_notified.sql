-- E-mail for the "Get listed" / pricing form, and a way to give a queued e-mail back.
--
-- Until now nothing e-mailed the team when a row landed in public.leads: the
-- function api/lead-notify.ts waited for a Supabase Database Webhook that was
-- never created (the project has no webhook and no pg_net), so every lead sat
-- in the table unread. The function now drains the table itself, like
-- api/claim-notify.ts drains claim_emails: it takes unsent rows, e-mails the
-- team through GoHighLevel, and marks them sent. No webhook is needed.
--
-- Also: claim_emails_release and doctor_request_emails_release give back one
-- try of a queued e-mail that was taken but could not be sent for a reason that
-- is not the e-mail's fault (no team address set; GoHighLevel's limit of about
-- ten messages a minute to one contact), so such a row is not parked at five
-- tries for nothing.
--
-- Applied by hand to production. Safe to run twice.

begin;

alter table public.leads
    add column if not exists notified_at    timestamptz,
    add column if not exists notify_tries   int not null default 0,
    add column if not exists notify_lease   timestamptz,
    add column if not exists notify_error   text;

create index if not exists leads_unnotified_idx
    on public.leads (created_at) where notified_at is null;

-- Take up to p_limit leads that have not been e-mailed, for two minutes.
-- Only the last 14 days: older ones are not news. Five failed tries park a row.
create or replace function public.lead_notify_take(p_limit int default 20)
returns table (
    id uuid, created_at timestamptz, clinic text, contact text, email text, phone text,
    specialty text, city text, message text, locale text, plan text, tries int
)
language sql volatile security definer
set search_path = public, pg_temp
as $$
    with taken as (
        update public.leads l
           set notify_lease = now() + interval '2 minutes', notify_tries = l.notify_tries + 1
         where l.id in (
             select x.id from public.leads x
              where x.notified_at is null and x.notify_tries < 5
                and x.created_at > now() - interval '14 days'
                and (x.notify_lease is null or x.notify_lease < now())
              order by x.created_at
              limit greatest(1, least(coalesce(p_limit, 20), 50))
              for update skip locked)
        returning l.*
    )
    select t.id, t.created_at, t.clinic, t.contact, t.email, t.phone,
           t.specialty, t.city, t.message, t.locale, t.plan, t.notify_tries
      from taken t
     order by t.created_at;
$$;

create or replace function public.lead_notify_done(p_id uuid, p_ok boolean, p_error text default null)
returns void
language sql volatile security definer
set search_path = public, pg_temp
as $$
    update public.leads
       set notified_at  = case when p_ok then now() end,
           notify_error = case when p_ok then null else left(p_error, 500) end,
           notify_lease = null
     where id = p_id;
$$;

-- Gives back the try a take used, for a row that was not at fault.
create or replace function public.lead_notify_release(p_id uuid)
returns void
language sql volatile security definer
set search_path = public, pg_temp
as $$
    update public.leads
       set notify_tries = greatest(notify_tries - 1, 0), notify_lease = null
     where id = p_id and notified_at is null;
$$;

create or replace function public.claim_emails_release(p_id uuid)
returns void
language sql volatile security definer
set search_path = public, pg_temp
as $$
    update public.claim_emails
       set attempts = greatest(attempts - 1, 0), leased_until = null
     where id = p_id and sent_at is null;
$$;

create or replace function public.doctor_request_emails_release(p_id uuid)
returns void
language sql volatile security definer
set search_path = public, pg_temp
as $$
    update public.doctor_request_emails
       set attempts = greatest(attempts - 1, 0), leased_until = null
     where id = p_id and sent_at is null;
$$;

revoke all on function public.doctor_request_emails_release(uuid) from public, anon, authenticated;
grant execute on function public.doctor_request_emails_release(uuid) to service_role;

revoke all on function public.lead_notify_take(int) from public, anon, authenticated;
revoke all on function public.lead_notify_done(uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.lead_notify_release(uuid) from public, anon, authenticated;
revoke all on function public.claim_emails_release(uuid) from public, anon, authenticated;
grant execute on function public.lead_notify_take(int) to service_role;
grant execute on function public.lead_notify_done(uuid, boolean, text) to service_role;
grant execute on function public.lead_notify_release(uuid) to service_role;
grant execute on function public.claim_emails_release(uuid) to service_role;

commit;
