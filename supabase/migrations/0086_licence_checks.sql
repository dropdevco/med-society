-- 0086: store each licence check, and let only a stored check set Verified.
--
-- Verified means a named person checked this doctor's licence at the official
-- registry (SEP), on a recorded date (docs/adr/0005-meaning-of-verified.md).
-- Until now `verified` was a plain flag that a paid plan switched on (0029).
--
-- After this file:
--   - licence_checks holds every check: who, when, which registry, the number,
--     the result. Nothing is deleted: a check is withdrawn, with a reason;
--   - providers.verified and providers.licence_checked_on are worked out from it
--     by a trigger. Whatever else writes them (a script, billing) is overruled;
--   - a check counts for the doctor's name it was made for. Owners can rename
--     their listing, so a different name switches the badge off until re-checked;
--   - approving a doctor's claim saves the check the reviewer ticked;
--   - a plan sets tier and placement only.
--
-- It changes no badge by itself. A listing that shows one through a plan keeps it
-- until its name, kind or badge is next written (saving the clinic profile form
-- writes the name), or until 0087 runs. Record those checks first, then run 0087.
--
-- Does not depend on 0085 (held): the claim part is a trigger, so it works with
-- the claim review as it is in production and as 0085 would leave it.
-- Safe to run twice.

-- ── The checks ───────────────────────────────────────────────────────────────
create table if not exists public.licence_checks (
    id               uuid primary key default gen_random_uuid(),
    provider_id      uuid not null references public.providers (id) on delete cascade,
    -- SEP only: ADR 0005 names no other registry. A US one needs a new decision.
    registry         text not null default 'sep' check (registry in ('sep')),
    licence_number   text not null check (licence_number ~ '^[0-9]{6,9}$'),
    registry_name    text not null check (char_length(btrim(registry_name)) between 3 and 160),
    result           text not null check (result in ('match', 'mismatch', 'not_found')),
    checked_on       date not null,
    checked_by       uuid references auth.users (id) on delete set null,
    checked_by_email text not null,
    -- The listing's name as it was checked (bh_norm: no accents, titles or case).
    listing_name     text not null,
    claim_id         uuid unique references public.provider_claims (id) on delete set null,
    note             text check (char_length(note) <= 1000),
    created_at       timestamptz not null default clock_timestamp(),
    withdrawn_at     timestamptz,
    withdrawn_by     uuid references auth.users (id) on delete set null,
    withdrawn_reason text check (char_length(withdrawn_reason) <= 1000)
);
create index if not exists licence_checks_provider_idx on public.licence_checks (provider_id, checked_on desc, created_at desc);
alter table public.licence_checks enable row level security;
-- No policies and no grants: people reach it through the admin functions below.
revoke all on public.licence_checks from public, anon, authenticated, service_role;
grant select on public.licence_checks to service_role;

alter table public.providers add column if not exists licence_checked_on date;
grant select (licence_checked_on) on public.providers to anon, authenticated;
comment on column public.providers.verified is
    'A named person checked this doctor''s licence at SEP (ADR 0005). Set by a trigger from licence_checks (0086); other writes are overruled.';
comment on column public.providers.licence_checked_on is
    'The date of the check behind `verified`. Set by the same trigger.';
comment on column public.providers.verified_base is
    'Unused since 0086. Held the badge from before a paid plan (0029).';

-- ── verified follows the checks ──────────────────────────────────────────────
-- The latest check that was not withdrawn decides. It must have matched, and the
-- listing must still carry the name that was checked. Clinics have no cédula.
create or replace function public.licence_checked_date(p_provider uuid, p_name text, p_kind text)
returns date
language sql stable security definer
set search_path = public, pg_temp
as $$
    select case when c.result = 'match' and p_kind is null and c.listing_name = public.bh_norm(p_name) then c.checked_on end
      from public.licence_checks c
     where c.provider_id = p_provider and c.withdrawn_at is null
     order by c.checked_on desc, c.created_at desc
     limit 1;
$$;
revoke all on function public.licence_checked_date(uuid, text, text) from public, anon, authenticated;

create or replace function public.providers_verified_trg()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
    new.licence_checked_on := public.licence_checked_date(new.id, new.name, new.kind);
    new.verified := new.licence_checked_on is not null;
    return new;
end;
$$;
revoke all on function public.providers_verified_trg() from public, anon, authenticated;

drop trigger if exists providers_verified_from_checks on public.providers;
create trigger providers_verified_from_checks
    before insert or update of name, kind, verified, licence_checked_on on public.providers
    for each row execute function public.providers_verified_trg();

create or replace function public.licence_checks_apply_trg()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
    -- Naming the column is what fires the trigger above, which sets the value.
    update public.providers set verified = verified where id = new.provider_id;
    return null;
end;
$$;
revoke all on function public.licence_checks_apply_trg() from public, anon, authenticated;

drop trigger if exists licence_checks_apply on public.licence_checks;
create trigger licence_checks_apply
    after insert or update on public.licence_checks
    for each row execute function public.licence_checks_apply_trg();

-- ── Approving a doctor's claim saves the check ───────────────────────────────
-- The reviewer ticks "Cédula checked at SEP: same name, a medical degree, matches
-- the document". Only then, only for a person's decision, and only for one
-- doctor's own Mexican listing. US claims are checked elsewhere, so they save none.
create or replace function public.claim_licence_check_trg()
returns trigger
language plpgsql security definer
set search_path = public, auth, pg_temp
as $$
declare
    p       public.providers%rowtype;
    v_email text;
begin
    if new.claimant_role is distinct from 'doctor' or new.reviewed_by is null or new.cedula is null
       or char_length(btrim(coalesce(new.legal_name, ''))) < 3
       or not coalesce((new.reviewer_checks ->> 'credential_verified')::boolean, false) then
        return null;
    end if;
    select * into p from public.providers where id = new.provider_id;
    select u.email into v_email from auth.users u where u.id = new.reviewed_by;
    if p.id is null or p.kind is not null or p.country is distinct from 'MX' or v_email is null
       or exists (select 1 from public.clinic_practitioners l where l.clinic_id = p.id and l.status = 'active') then
        return null;
    end if;
    insert into public.licence_checks (provider_id, licence_number, registry_name, result, checked_on, checked_by, checked_by_email, listing_name, claim_id, note)
    values (p.id, new.cedula, btrim(new.legal_name), 'match', (now() at time zone 'America/Tijuana')::date,
            new.reviewed_by, v_email, public.bh_norm(p.name), new.id, 'Saved when the claim was approved')
    on conflict (claim_id) do nothing;
    return null;
end;
$$;
revoke all on function public.claim_licence_check_trg() from public, anon, authenticated;

drop trigger if exists provider_claims_licence_check on public.provider_claims;
create trigger provider_claims_licence_check
    after update of status on public.provider_claims
    for each row when (new.status = 'approved' and old.status is distinct from 'approved')
    execute function public.claim_licence_check_trg();

-- ── A plan no longer sets the badge (was 0029) ───────────────────────────────
create or replace function public.recompute_provider_plan(pid uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    want text;
begin
    select case max(case s.plan when 'featured' then 2 when 'promoted' then 1 else 0 end)
               when 2 then 'featured'
               when 1 then 'promoted'
               else 'basic'
           end
      into want
      from public.provider_subscriptions s
     where s.provider_id = pid and public.sub_grants_access(s);

    want := coalesce(want, 'basic');

    update public.providers p
       set tier = want,
           promoted = (want <> 'basic')
     where p.id = pid
       and (p.tier is distinct from want or p.promoted is distinct from (want <> 'basic'));

    return want;
end;
$$;
revoke all on function public.recompute_provider_plan(uuid) from public, anon, authenticated;
grant execute on function public.recompute_provider_plan(uuid) to service_role;

-- ── Admin: record, withdraw, and what is waiting ─────────────────────────────
create or replace function public.admin_licence_check_record(
    p_provider       uuid,
    p_licence_number text,
    p_registry_name  text,
    p_result         text,
    p_checked_on     date default null,
    p_note           text default null
)
returns jsonb
language plpgsql volatile security definer
set search_path = public, auth, pg_temp
as $$
declare
    p       public.providers%rowtype;
    v_today date := (now() at time zone 'America/Tijuana')::date;
    v_on    date := coalesce(p_checked_on, v_today);
    v_num   text := regexp_replace(coalesce(p_licence_number, ''), '\s', '', 'g');
    v_name  text := btrim(coalesce(p_registry_name, ''));
    v_email text;
begin
    perform public._admin_guard();
    select * into p from public.providers where id = p_provider for update;
    if not found then raise exception 'listing_not_found' using errcode = 'P0002'; end if;
    if p.kind is not null or exists (select 1 from public.clinic_practitioners l where l.clinic_id = p.id and l.status = 'active') then
        raise exception 'not_a_doctor' using errcode = '22023';
    end if;
    if p.country is distinct from 'MX' then raise exception 'not_a_sep_listing' using errcode = '22023'; end if;
    if v_num !~ '^[0-9]{6,9}$' then raise exception 'bad_licence_number' using errcode = '22023'; end if;
    if char_length(v_name) not between 3 and 160 then raise exception 'registry_name_required' using errcode = '22023'; end if;
    if p_result is null or p_result not in ('match', 'mismatch', 'not_found') then raise exception 'bad_result' using errcode = '22023'; end if;
    if v_on > v_today or v_on < v_today - 365 then raise exception 'bad_date' using errcode = '22023'; end if;
    select u.email into v_email from auth.users u where u.id = auth.uid();

    insert into public.licence_checks (provider_id, licence_number, registry_name, result, checked_on, checked_by, checked_by_email, listing_name, note)
    values (p.id, v_num, v_name, p_result, v_on, auth.uid(), v_email, public.bh_norm(p.name), nullif(btrim(left(coalesce(p_note, ''), 1000)), ''));

    return (select jsonb_build_object('verified', x.verified, 'checked_on', x.licence_checked_on) from public.providers x where x.id = p.id);
end;
$$;
revoke all on function public.admin_licence_check_record(uuid, text, text, text, date, text) from public, anon;
grant execute on function public.admin_licence_check_record(uuid, text, text, text, date, text) to authenticated;

create or replace function public.admin_licence_check_withdraw(p_check uuid, p_reason text)
returns jsonb
language plpgsql volatile security definer
set search_path = public, auth, pg_temp
as $$
declare
    v_reason text := btrim(left(coalesce(p_reason, ''), 1000));
    v_pid    uuid;
begin
    perform public._admin_guard();
    if char_length(v_reason) < 10 then raise exception 'reason_required' using errcode = '22023'; end if;
    update public.licence_checks
       set withdrawn_at = now(), withdrawn_by = auth.uid(), withdrawn_reason = v_reason
     where id = p_check and withdrawn_at is null
    returning provider_id into v_pid;
    if v_pid is null then raise exception 'check_not_found' using errcode = 'P0002'; end if;
    return (select jsonb_build_object('verified', x.verified, 'checked_on', x.licence_checked_on) from public.providers x where x.id = v_pid);
end;
$$;
revoke all on function public.admin_licence_check_withdraw(uuid, text) from public, anon;
grant execute on function public.admin_licence_check_withdraw(uuid, text) to authenticated;

-- to_check, one row per listing: 'plan' shows the badge without a stored check;
-- 'renamed' had a check that no longer counts; 'claim' is a doctor whose reviewer
-- ticked the cédula before checks were stored.
create or replace function public.admin_licence_overview()
returns jsonb
language plpgsql stable security definer
set search_path = public, auth, pg_temp
as $$
begin
    perform public._admin_guard();
    return jsonb_build_object(
        'verified', (select count(*) from public.providers where verified and status = 'live'),
        'to_check', coalesce((
            select jsonb_agg(to_jsonb(q) order by q.name) from (
                select p.id as provider_id, p.name, p.city, p.tier, p.verified, p.country, p.kind,
                       case when p.verified then 'plan' when last.id is not null then 'renamed' else 'claim' end as reason,
                       coalesce(last.licence_number, cl.cedula) as licence_number,
                       coalesce(last.registry_name, cl.legal_name) as legal_name,
                       cl.reviewed_at as claim_reviewed_at
                  from public.providers p
                  left join lateral (
                        select c.* from public.licence_checks c
                         where c.provider_id = p.id and c.withdrawn_at is null
                         order by c.checked_on desc, c.created_at desc limit 1) last on true
                  left join lateral (
                        select k.cedula, k.legal_name, k.reviewed_at from public.provider_claims k
                         where k.provider_id = p.id and k.status = 'approved' and k.claimant_role = 'doctor'
                           and k.reviewed_by is not null and k.cedula is not null
                           and coalesce((k.reviewer_checks ->> 'credential_verified')::boolean, false)
                         order by k.reviewed_at desc limit 1) cl on true
                 where p.licence_checked_on is null
                   and (p.verified
                        or (last.result = 'match' and p.kind is null)
                        or (cl.cedula is not null and p.kind is null and p.country = 'MX'
                            and not exists (select 1 from public.licence_checks c where c.provider_id = p.id)))
            ) q), '[]'),
        'recent', coalesce((
            select jsonb_agg(to_jsonb(r) order by r.created_at desc) from (
                select c.id, c.provider_id, p.name, c.licence_number, c.registry_name, c.result, c.checked_on, c.created_at,
                       c.checked_by_email, c.claim_id is not null as from_claim, c.note, c.withdrawn_at, c.withdrawn_reason, p.verified
                  from public.licence_checks c join public.providers p on p.id = c.provider_id
                 order by c.created_at desc limit 50) r), '[]')
    );
end;
$$;
revoke all on function public.admin_licence_overview() from public, anon;
grant execute on function public.admin_licence_overview() to authenticated;

notify pgrst, 'reload schema';

-- ── Undo ─────────────────────────────────────────────────────────────────────
-- Stops the checks deciding the badge; keeps the checks. Then, to give plans the
-- badge back, run recompute_provider_plan again from 0029_plan_billing.sql.
-- rollback begin
--   drop trigger if exists providers_verified_from_checks on public.providers;
--   drop trigger if exists licence_checks_apply on public.licence_checks;
--   drop trigger if exists provider_claims_licence_check on public.provider_claims;
-- rollback end
