-- The alert list for MedSociety's admins (Admin > Message alerts): what was sent, to whom as a
-- kind (the patient, the team, the clinic), about which clinic, and what became of it.
--
-- The team can't read clinic conversations (ADR 0017), and this opens none: it returns no
-- conversation, patient, person or doctor id, and no phone number or e-mail address. The row's own
-- id is only for asking for the next page.
--
-- app.admin is set by the API, in the one transaction that reads this list, after Supabase said
-- the signed-in person is an admin (is_app_admin()). It opens this function and nothing else: no
-- row-level rule looks at it.
--
-- 0002 and 0003 belong to appointments; this file needs neither. Safe to run again.

create or replace function messaging.app_admin()
returns boolean language sql stable
as $$ select messaging.app_user() is not null and coalesce(current_setting('app.admin', true), '') = 'on' $$;

-- What became of an alert, in one word. 'none': no result was recorded (it is being sent right
-- now, sending was off, or the API stopped before it could say).
create or replace function messaging.alert_result(p_sent_at timestamptz, p_test boolean, p_error text)
returns text language sql immutable
as $$
    select case when p_sent_at is not null and p_test then 'test'
                when p_sent_at is not null then 'sent'
                when p_error like 'no\_%' then 'skipped'
                when p_error is not null then 'failed'
                else 'none' end;
$$;

create index if not exists alerts_created_idx on messaging.alerts (created_at desc, id desc);

-- p_show: all | problems (failed, or no result after 5 minutes) | unopened (nobody has opened the
-- conversation since). p_before: the last row of the page before. Newest first, at most 200.
create or replace function messaging.team_alerts(p_show text default 'all', p_before uuid default null, p_limit integer default 100)
returns table (id uuid, at timestamptz, clinic_id uuid, sent_to text, reason text, channel text, result text, error text, opened_at timestamptz)
language plpgsql stable security definer set search_path = messaging, pg_temp
as $$
begin
    if not messaging.app_admin() then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    return query
        select a.id, a.created_at, a.provider_id,
               case when a.recipient_kind = 'patient' then 'patient' when a.source = 'team' then 'team' else 'clinic' end,
               a.reason, a.channel, messaging.alert_result(a.sent_at, a.sent_test, a.send_error), a.send_error, a.cleared_at
          from messaging.alerts a
         where (p_before is null or (a.created_at, a.id) < (select b.created_at, b.id from messaging.alerts b where b.id = p_before))
           and case p_show
                   when 'problems' then messaging.alert_result(a.sent_at, a.sent_test, a.send_error) = 'failed'
                       or (messaging.alert_result(a.sent_at, a.sent_test, a.send_error) = 'none' and a.created_at < now() - interval '5 minutes')
                   when 'unopened' then a.cleared_at is null
                   else true end
         order by a.created_at desc, a.id desc
         limit least(greatest(coalesce(p_limit, 100), 1), 200);
end $$;

-- Totals: the last 7 days by result, and how many still wait to be opened (alerts are kept 30 days).
create or replace function messaging.team_alert_counts()
returns table (sent bigint, test bigint, skipped bigint, failed bigint, unrecorded bigint, unopened bigint)
language plpgsql stable security definer set search_path = messaging, pg_temp
as $$
begin
    if not messaging.app_admin() then
        raise exception 'not allowed' using errcode = '42501';
    end if;
    return query
        with a as (select messaging.alert_result(x.sent_at, x.sent_test, x.send_error) as r, x.created_at > now() - interval '7 days' as recent,
                          x.created_at < now() - interval '5 minutes' as settled, x.cleared_at from messaging.alerts x)
        select count(*) filter (where recent and r = 'sent'), count(*) filter (where recent and r = 'test'),
               count(*) filter (where recent and r = 'skipped'), count(*) filter (where recent and r = 'failed'),
               count(*) filter (where recent and r = 'none' and settled), count(*) filter (where a.cleared_at is null)
          from a;
end $$;

revoke all on function messaging.app_admin(), messaging.alert_result(timestamptz, boolean, text),
    messaging.team_alerts(text, uuid, integer), messaging.team_alert_counts() from public;
grant execute on function messaging.app_admin(), messaging.alert_result(timestamptz, boolean, text),
    messaging.team_alerts(text, uuid, integer), messaging.team_alert_counts() to messaging_app;
