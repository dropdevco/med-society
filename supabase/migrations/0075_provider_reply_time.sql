-- "Usually replies within a day" on a profile, only when our own records say so.
--
-- 0072 records when a clinic answered a patient's question (replied_at). This
-- turns those records into one yes/no per listing that the public profile can
-- ask for. patient_inquiries stays closed to anon and authenticated (0009): the
-- function returns a single boolean and nothing else, no counts, no times, no
-- message, so nothing about any patient or question leaves the table.
--
-- The rule ("usually" = at least two in three, judged on at least three):
--   * questions sent to this listing in the last 180 days, and at least 24 hours
--     ago (younger ones cannot have missed the day yet);
--   * there are at least 3 of them;
--   * at least two thirds were answered within 24 hours of being sent.
-- Anything else, including no questions at all, returns false and the profile
-- shows nothing. A question closed without an answer counts as not answered.
--
-- Safe to run twice.

create index if not exists patient_inquiries_provider_idx
    on public.patient_inquiries (provider_id, created_at desc);

create or replace function public.provider_replies_within_day(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select count(*) >= 3
       and 3 * count(*) filter (where i.replied_at is not null
                                  and i.replied_at >= i.created_at
                                  and i.replied_at - i.created_at <= interval '24 hours')
           >= 2 * count(*)
    from public.patient_inquiries i
    where i.provider_id = p_id
      and i.created_at > now() - interval '180 days'
      and i.created_at <= now() - interval '24 hours';
$$;

revoke all on function public.provider_replies_within_day(uuid) from public;
grant execute on function public.provider_replies_within_day(uuid) to anon, authenticated;

-- Rollback:
--   drop function if exists public.provider_replies_within_day(uuid);
--   drop index if exists public.patient_inquiries_provider_idx;
