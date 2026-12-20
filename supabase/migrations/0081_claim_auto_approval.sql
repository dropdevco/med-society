-- Claim auto-approval: approve the strongest claims without a person, keep a
-- record of why, and let an admin audit or undo each one. ADR 0024.
--
-- WHY. Every claim waits for a person (0047): ID, cédula at SEP, and a call to
-- the listing's phone. With ~12,000 doctors to invite, that queue becomes the
-- bottleneck. Most of the strongest claims show the same thing a call would:
-- the claimant controls a channel already on the listing.
--
-- HOW. The rules are not here. They live in shared/claimRules.ts, a pure
-- function over "facts" keyed on the sign-in e-mail, the cédula and the
-- listing id, so they carry over when sign-in moves off Supabase Auth.
-- This file only:
--   1. reads the facts for one claim           claim_auto_facts      (service role)
--   2. lists pending claims not yet judged      claim_auto_candidates (service role)
--   3. records a verdict and, in "on" mode,
--      grants ownership                         claim_auto_record     (service role)
--   4. lists claims still waiting, for a daily team e-mail claim_pending_digest (service role)
--   5. lets an admin see, audit and undo it     admin_claim_auto, admin_claim_auto_summary,
--                                               admin_claim_audit_auto, admin_claim_undo_auto
--   6. deletes claim documents 90 days after
--      they stop being needed                   claim_documents_expired, claim_documents_forget
--                                               (service role), admin_claim_keep_documents
-- api/claim-notify.ts runs the rules when CLAIM_AUTO_APPROVE is "shadow" or
-- "on". Unset (the default), nothing here is ever called and nothing changes.
--
-- The 0048 outbox gains one kind, team_auto_approved, and an undo (approved →
-- pending) tells the team, not the claimant.
--
-- Run in: Supabase dashboard -> SQL editor (or apply_migration). Check
-- production's schema_migrations and open PRs for the number first.

begin;

-- ── The audit record ────────────────────────────────────────────────────────
create table if not exists public.claim_auto_decisions (
    id                 uuid primary key default gen_random_uuid(),
    claim_id           uuid not null references public.provider_claims (id) on delete cascade,
    provider_id        uuid not null,
    -- Which submission was judged. A resubmission is judged again.
    submitted_at       timestamptz,
    mode               text not null check (mode in ('shadow', 'on')),
    rule_version       text not null check (char_length(rule_version) <= 40),
    decision           text not null check (decision in ('approve', 'hold')),
    -- True only when this row granted ownership.
    applied            boolean not null default false,
    -- Why an "approve" in "on" mode was not applied (daily cap, claim changed).
    not_applied_reason text check (char_length(not_applied_reason) <= 200),
    passed             jsonb not null default '[]',
    reasons            jsonb not null default '[]',
    -- Booleans and public facts only. Never an ID number or a document.
    evidence           jsonb not null default '{}',
    decided_at         timestamptz not null default now(),
    audited_at         timestamptz,
    audited_by         uuid references auth.users (id),
    undone_at          timestamptz,
    undone_by          uuid references auth.users (id),
    undo_reason        text check (char_length(undo_reason) <= 1000),
    unique (claim_id, submitted_at, mode)
);
create index if not exists claim_auto_decisions_claim_idx on public.claim_auto_decisions (claim_id);
create index if not exists claim_auto_decisions_applied_idx on public.claim_auto_decisions (decided_at) where applied;

alter table public.claim_auto_decisions enable row level security;
revoke all on public.claim_auto_decisions from anon, authenticated;
grant all on public.claim_auto_decisions to service_role;

-- ── Outbox: two more kinds ──────────────────────────────────────────────────
alter table public.claim_emails drop constraint if exists claim_emails_kind_check;
alter table public.claim_emails add constraint claim_emails_kind_check
    check (kind in ('claimant_received', 'team_new_claim', 'claimant_needs_info',
                    'claimant_approved', 'claimant_rejected', 'team_auto_approved', 'team_needs_person'));

-- Same as 0048, except a claim put back in the queue by an undo (approved →
-- pending) tells the team only: "we received your claim" would confuse the
-- claimant, who was told it was approved.
create or replace function public.claim_emails_enqueue()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_old text := case when tg_op = 'UPDATE' then old.status end;
begin
    if new.status is not distinct from v_old then return new; end if;
    if new.status = 'pending' and v_old = 'approved' then
        insert into public.claim_emails (claim_id, kind) values (new.id, 'team_new_claim');
    elsif new.status = 'pending' then
        insert into public.claim_emails (claim_id, kind) values (new.id, 'claimant_received'), (new.id, 'team_new_claim');
    elsif new.status in ('needs_info', 'approved', 'rejected') then
        insert into public.claim_emails (claim_id, kind) values (new.id, 'claimant_' || new.status);
    end if;
    return new;
end $$;
revoke execute on function public.claim_emails_enqueue() from public, anon, authenticated;

-- Same as 0048 plus auto_reasons: why the rules left this submission to a
-- person, for team_needs_person. Dropped first because the columns change; the
-- code before this migration ignores the extra one.
drop function if exists public.claim_emails_take(int);
create function public.claim_emails_take(p_limit int default 20)
returns table (
    id uuid, kind text, claim_id uuid, attempts int,
    claimant_email text, legal_name text, claimant_role text, review_note text,
    provider_id uuid, provider_name text, provider_city text, provider_country text,
    auto_reasons jsonb
)
language sql volatile security definer
set search_path = public, auth, pg_temp
as $$
    with taken as (
        update public.claim_emails e
           set leased_until = now() + interval '2 minutes', attempts = e.attempts + 1
         where e.id in (
             select x.id from public.claim_emails x
              where x.sent_at is null and x.attempts < 5
                and (x.leased_until is null or x.leased_until < now())
              order by x.created_at
              limit greatest(1, least(coalesce(p_limit, 20), 50))
              for update skip locked)
        returning e.*
    )
    select t.id, t.kind, t.claim_id, t.attempts,
           u.email, c.legal_name, c.claimant_role, c.review_note,
           p.id, p.name, p.city, p.country,
           (select case when a.not_applied_reason is not null then jsonb_build_array(a.not_applied_reason) else a.reasons end
              from public.claim_auto_decisions a
             where a.claim_id = c.id and a.mode = 'on' and a.submitted_at is not distinct from c.submitted_at
             limit 1)
      from taken t
      join public.provider_claims c on c.id = t.claim_id
      join public.providers p on p.id = c.provider_id
      left join auth.users u on u.id = c.user_id
     order by t.created_at;
$$;
revoke all on function public.claim_emails_take(int) from public, anon, authenticated;
grant execute on function public.claim_emails_take(int) to service_role;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- "https://www.Clinica.mx/x" → "clinica.mx". Same as websiteHost() in shared/claimRules.ts.
create or replace function public._site_host(t text)
returns text
language sql immutable
set search_path = pg_temp
as $$
    select nullif(regexp_replace(
        regexp_replace(regexp_replace(lower(btrim(coalesce(t, ''))), '^[a-z][a-z0-9+.-]*://', ''), '^[^@/?#]*@', ''),
        '^(www\.)?([^/:?#[:space:]]*).*$', '\2'), '');
$$;
revoke all on function public._site_host(text) from public, anon, authenticated;

-- ── 1. Facts for one claim ──────────────────────────────────────────────────
-- The only Supabase-specific part: the sign-in e-mail comes from auth.users.
-- The shape matches ClaimFacts in shared/claimRules.ts.
create or replace function public.claim_auto_facts(p_claim uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, auth, pg_temp
as $$
declare
    c         public.provider_claims%rowtype;
    p         public.providers%rowtype;
    v_email   text;
    v_conf    boolean;
    v_created timestamptz;
    v_linked  int;
    v_doctor  uuid;
    v_dname   jsonb;
    v_onfile  text[] := '{}';
    v_other   boolean := false;
    v_host    text;
    v_eshared int := 0;
    v_hshared int := 0;
    v_domain  text;
    v_dshared int := 0;
    v_docs    text[];
    v_doubts  text[];
    v_more    text[];
begin
    select * into c from public.provider_claims where id = p_claim;
    if not found then return null; end if;
    select * into p from public.providers where id = c.provider_id;
    select lower(email), email_confirmed_at is not null, created_at into v_email, v_conf, v_created
      from auth.users where id = c.user_id;

    select count(*) into v_linked from public.doctor_listings where provider_id = c.provider_id;
    if v_linked = 1 then
        select d.id, jsonb_build_object('display', d.display_name, 'given', d.given_names,
                                        'surname1', d.surname1, 'surname2', d.surname2)
          into v_doctor, v_dname
          from public.doctor_listings dl join public.doctors d on d.id = dl.doctor_id
         where dl.provider_id = c.provider_id;
        select coalesce(array_agg(cedula order by cedula), '{}') into v_onfile
          from public.doctor_cedulas where doctor_id = v_doctor;
    end if;
    if c.cedula is not null then
        v_other := exists (select 1 from public.doctor_cedulas dc
                            where dc.cedula = c.cedula and dc.doctor_id is distinct from v_doctor);
    end if;

    -- How many live listings share this e-mail or website host. Counts only:
    -- no other listing's contact data leaves this function.
    if nullif(btrim(p.email), '') is not null then
        select count(*) into v_eshared from public.providers
         where status = 'live' and lower(btrim(email)) = lower(btrim(p.email));
    end if;
    v_host := public._site_host(p.website);
    if v_host is not null then
        select count(*) into v_hshared from public.providers
         where status = 'live' and website is not null and public._site_host(website) = v_host;
    end if;
    -- The sign-in e-mail's whole domain, when the website is on it: a hospital
    -- that gives each doctor drjuan.hospital.mx is one shared mailbox domain,
    -- though every host appears once.
    v_domain := nullif(split_part(coalesce(v_email, ''), '@', 2), '');
    if v_domain is not null and (v_host = v_domain or right(v_host, length(v_domain) + 1) = '.' || v_domain) then
        select count(*) into v_dshared
          from public.providers p2
          cross join lateral (select public._site_host(p2.website) as host) h
         where p2.status = 'live'
           and (h.host = v_domain or right(h.host, length(v_domain) + 1) = '.' || v_domain
                or lower(split_part(btrim(coalesce(p2.email, '')), '@', 2)) = v_domain);
    end if;

    select coalesce(array_agg(distinct kind), '{}') into v_docs from public.claim_documents where claim_id = c.id;

    -- Why this listing's own e-mail and website may have been put there by someone
    -- with a stake in the claim: a clinic that manages a listing can change both,
    -- then sign in with that address. The dashboard form stamps updated_at; imports
    -- do not. 0085 keeps a better record of it: once applied, its reasons count too.
    v_doubts := array_remove(array[
        case when p.source = 'self' then 'self_listed' end,
        case when exists (select 1 from public.clinic_practitioners l
                           where l.practitioner_id = p.id and l.status = 'active') then 'linked_to_a_clinic' end,
        case when p.updated_at is not null
               or exists (select 1 from public.provider_claims k where k.provider_id = p.id and k.id <> c.id and k.status = 'approved')
               or exists (select 1 from public.provider_invites i where i.provider_id = p.id and i.accepted_at is not null)
             then 'edited_by_a_person' end], null);
    if to_regprocedure('public.claim_contact_doubts(uuid)') is not null then
        execute 'select public.claim_contact_doubts($1)' into v_more using p.id;
        v_doubts := array(select distinct unnest(v_doubts || coalesce(v_more, '{}')) order by 1);
    end if;

    return jsonb_build_object(
        'claim', jsonb_build_object(
            'id', c.id, 'status', c.status, 'role', c.claimant_role, 'legalName', c.legal_name,
            'cedula', c.cedula, 'npi', c.npi, 'submittedAt', c.submitted_at, 'documents', to_jsonb(v_docs),
            'previouslyUndone', exists (select 1 from public.claim_auto_decisions a
                                         where a.claim_id = c.id and a.undone_at is not null),
            -- A person already rejected this claim or asked for more: it stays with people,
            -- also when the claimant answers or sends it again later.
            'personDecided', c.history @> '[{"by": "reviewer"}]'::jsonb),
        'account', jsonb_build_object('email', v_email, 'emailConfirmed', coalesce(v_conf, false), 'createdAt', v_created),
        'listing', jsonb_build_object(
            'id', p.id, 'status', p.status, 'country', p.country, 'email', p.email, 'website', p.website,
            'emailShared', v_eshared, 'websiteShared', v_hshared, 'domainShared', v_dshared,
            'contactDoubts', to_jsonb(v_doubts)),
        'registry', jsonb_build_object(
            'doctorsLinked', v_linked, 'doctorName', v_dname, 'cedulasOnFile', to_jsonb(v_onfile),
            'cedulaBelongsToOther', v_other),
        'context', jsonb_build_object(
            'listingOwners', (select count(*) from public.provider_owners where provider_id = c.provider_id),
            'rivalOpenClaims', (select count(*) from public.provider_claims
                                 where provider_id = c.provider_id and user_id <> c.user_id
                                   and status in ('incomplete', 'pending', 'needs_info')),
            'claimantOpenClaims', (select count(*) from public.provider_claims
                                    where user_id = c.user_id and id <> c.id and status in ('incomplete', 'pending', 'needs_info')),
            'claimantRejectedClaims', (select count(*) from public.provider_claims
                                        where user_id = c.user_id and id <> c.id and status = 'rejected'))
    );
end $$;
revoke all on function public.claim_auto_facts(uuid) from public, anon, authenticated;
grant execute on function public.claim_auto_facts(uuid) to service_role;

-- The photo ID and cédula files of one pending claim, newest first, for the
-- document check (CLAIM_DOC_READ, api/_claimDocs.ts). Paths only: the files
-- stay in the private bucket and are fetched with the service key.
create or replace function public.claim_auto_documents(p_claim uuid)
returns table (kind text, path text)
language sql stable security definer
set search_path = public, pg_temp
as $$
    select d.kind, d.storage_path
      from public.claim_documents d
      join public.provider_claims c on c.id = d.claim_id
     where d.claim_id = p_claim
       and c.status = 'pending'
       and d.kind in ('government_id', 'cedula')
     order by d.created_at desc
     limit 4;
$$;
revoke all on function public.claim_auto_documents(uuid) from public, anon, authenticated;
grant execute on function public.claim_auto_documents(uuid) to service_role;

-- Each submission's documents leave for the AI at most once per mode. Saved
-- before anything is sent, so neither a run that is stopped halfway nor two runs
-- at the same moment send the same ID twice. Answers:
--   go       this run reads them
--   busy     another run started in the last 5 minutes (a run lasts 60 s at most): leave it
--   stopped  a run started and never recorded a verdict: a person takes it
create table if not exists public.claim_auto_reads (
    claim_id     uuid not null references public.provider_claims (id) on delete cascade,
    submitted_at timestamptz not null,
    mode         text not null check (mode in ('shadow', 'on')),
    started_at   timestamptz not null default now(),
    primary key (claim_id, submitted_at, mode)
);
alter table public.claim_auto_reads enable row level security;
revoke all on public.claim_auto_reads from anon, authenticated;
grant all on public.claim_auto_reads to service_role;

create or replace function public.claim_auto_read_start(p_claim uuid, p_submitted_at timestamptz, p_mode text)
returns text
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
    v_key     timestamptz := coalesce(p_submitted_at, 'epoch');
    v_started timestamptz;
begin
    insert into public.claim_auto_reads (claim_id, submitted_at, mode) values (p_claim, v_key, p_mode)
    on conflict do nothing;
    if found then return 'go'; end if;
    select started_at into v_started from public.claim_auto_reads
     where claim_id = p_claim and submitted_at = v_key and mode = p_mode;
    return case when v_started > now() - interval '5 minutes' then 'busy' else 'stopped' end;
end $$;
revoke all on function public.claim_auto_read_start(uuid, timestamptz, text) from public, anon, authenticated;
grant execute on function public.claim_auto_read_start(uuid, timestamptz, text) to service_role;

-- ── 2. Pending claims not yet judged in this mode ───────────────────────────
create or replace function public.claim_auto_candidates(p_mode text, p_limit int default 20)
returns table (claim_id uuid, submitted_at timestamptz)
language sql stable security definer
set search_path = public, pg_temp
as $$
    select c.id, c.submitted_at
      from public.provider_claims c
     where c.status = 'pending'
       and not exists (select 1 from public.claim_auto_decisions a
                        where a.claim_id = c.id and a.mode = p_mode
                          and a.submitted_at is not distinct from c.submitted_at)
     order by c.submitted_at nulls last
     limit greatest(1, least(coalesce(p_limit, 20), 50));
$$;
revoke all on function public.claim_auto_candidates(text, int) from public, anon, authenticated;
grant execute on function public.claim_auto_candidates(text, int) to service_role;

-- ── 3. Record a verdict; in "on" mode, apply an approval ────────────────────
-- Re-checks what could have changed since the facts were read (status, a new
-- submission, a new owner) and the rolling 24-hour cap, in one transaction.
create or replace function public.claim_auto_record(
    p_claim        uuid,
    p_submitted_at timestamptz,
    p_mode         text,
    p_rule_version text,
    p_decision     text,
    p_passed       jsonb default '[]',
    p_reasons      jsonb default '[]',
    p_evidence     jsonb default '{}',
    p_cap          int   default 10
)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
    c       public.provider_claims%rowtype;
    v_id    uuid;
    v_apply boolean := false;
    v_why   text;
begin
    if p_mode not in ('shadow', 'on') then raise exception 'bad_mode' using errcode = '22023'; end if;
    if p_decision not in ('approve', 'hold') then raise exception 'bad_decision' using errcode = '22023'; end if;

    -- One auto-approval at a time, so the cap cannot be overrun by a race.
    perform pg_advisory_xact_lock(hashtext('claim_auto_record'));
    select * into c from public.provider_claims where id = p_claim for update;
    if not found then raise exception 'claim_not_found' using errcode = 'P0002'; end if;

    if p_mode = 'on' and p_decision = 'approve' then
        if c.status <> 'pending' or c.submitted_at is distinct from p_submitted_at then
            v_why := 'claim changed after it was evaluated';
        elsif exists (select 1 from public.provider_owners where provider_id = c.provider_id) then
            v_why := 'listing gained an owner after it was evaluated';
        elsif (select count(*) from public.claim_auto_decisions
                where applied and decided_at > now() - interval '24 hours') >= greatest(coalesce(p_cap, 0), 0) then
            v_why := 'daily auto-approval cap reached';
        else
            v_apply := true;
        end if;
    end if;

    insert into public.claim_auto_decisions
        (claim_id, provider_id, submitted_at, mode, rule_version, decision, applied, not_applied_reason, passed, reasons, evidence)
    values (p_claim, c.provider_id, p_submitted_at, p_mode, left(p_rule_version, 40), p_decision, v_apply, v_why,
            coalesce(p_passed, '[]'), coalesce(p_reasons, '[]'), coalesce(p_evidence, '{}'))
    on conflict (claim_id, submitted_at, mode) do nothing
    returning id into v_id;
    if v_id is null then
        return jsonb_build_object('status', 'already_recorded', 'claim_id', p_claim);
    end if;

    if v_apply then
        insert into public.provider_owners (provider_id, user_id, role)
        values (c.provider_id, c.user_id, 'owner')
        on conflict do nothing;
        -- The 0048 trigger queues claimant_approved.
        update public.provider_claims set
            status          = 'approved',
            review_note     = null,
            reviewer_checks = jsonb_build_object('auto', true, 'rule_version', p_rule_version,
                                                 'decision_id', v_id, 'decided_at', now()),
            reviewed_by     = null,
            reviewed_at     = now(),
            history         = public._claim_history(history, 'auto', 'auto_approved', 'approved', p_rule_version)
        where id = p_claim;
        -- "We received it, a person will call" is wrong now; the team gets the
        -- audit notice instead of "a claim is waiting".
        delete from public.claim_emails
         where claim_id = p_claim and sent_at is null and kind in ('claimant_received', 'team_new_claim');
        insert into public.claim_emails (claim_id, kind) values (p_claim, 'team_auto_approved');
    elsif p_mode = 'on' then
        -- The rules could not approve it: the team's "new claim" e-mail, if it has
        -- not gone yet, becomes "this one needs you" with the reasons (one e-mail, not
        -- two; attempts start again, as it may have run out of them). If it has gone,
        -- "needs you" follows it.
        delete from public.claim_emails
         where claim_id = p_claim and sent_at is null and kind in ('team_new_claim', 'team_needs_person')
           and (leased_until is null or leased_until < now());
        insert into public.claim_emails (claim_id, kind) values (p_claim, 'team_needs_person');
    end if;

    return jsonb_build_object('status', case when v_apply then 'approved' when v_why is not null then 'not_applied' else 'recorded' end,
                              'claim_id', p_claim, 'decision_id', v_id, 'reason', v_why);
end $$;
revoke all on function public.claim_auto_record(uuid, timestamptz, text, text, text, jsonb, jsonb, jsonb, int) from public, anon, authenticated;
grant execute on function public.claim_auto_record(uuid, timestamptz, text, text, text, jsonb, jsonb, jsonb, int) to service_role;

-- ── Daily reminder: claims still waiting for a person ──────────────────────
-- For api/claim-notify.ts ?job=pending (daily cron). Listing, name and how
-- long it has waited; never an e-mail address, ID number or document.
create or replace function public.claim_pending_digest()
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
    select jsonb_build_object(
        'needs_info', (select count(*) from public.provider_claims where status = 'needs_info'),
        'pending', coalesce((select jsonb_agg(jsonb_build_object(
                'claim_id', c.id, 'provider_name', p.name, 'city', p.city, 'country', p.country,
                'legal_name', c.legal_name, 'claimant_role', c.claimant_role, 'submitted_at', c.submitted_at,
                'waiting_days', floor(extract(epoch from now() - coalesce(c.submitted_at, c.created_at)) / 86400)::int,
                'rules', (select a.decision from public.claim_auto_decisions a
                           where a.claim_id = c.id and a.submitted_at is not distinct from c.submitted_at
                           order by a.decided_at desc limit 1),
                'rule_reasons', (select case when a.not_applied_reason is not null then jsonb_build_array(a.not_applied_reason) else a.reasons end
                                   from public.claim_auto_decisions a
                                  where a.claim_id = c.id and a.submitted_at is not distinct from c.submitted_at
                                  order by a.decided_at desc limit 1))
              order by c.submitted_at nulls last)
            from public.provider_claims c join public.providers p on p.id = c.provider_id
           where c.status = 'pending'), '[]'));
$$;
revoke all on function public.claim_pending_digest() from public, anon, authenticated;
grant execute on function public.claim_pending_digest() to service_role;

-- ── 4. Admin: see, audit, undo ──────────────────────────────────────────────
create or replace function public.admin_claim_auto(p_claim uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
    perform public._admin_guard();
    return coalesce((select jsonb_agg(jsonb_build_object(
                'id', id, 'mode', mode, 'rule_version', rule_version, 'decision', decision, 'applied', applied,
                'not_applied_reason', not_applied_reason, 'passed', passed, 'reasons', reasons, 'evidence', evidence,
                'submitted_at', submitted_at, 'decided_at', decided_at, 'audited_at', audited_at,
                'undone_at', undone_at, 'undo_reason', undo_reason) order by decided_at desc)
            from public.claim_auto_decisions where claim_id = p_claim), '[]');
end $$;

-- For the queue: which claims were approved automatically and not yet looked
-- at, and whether claim e-mails are failing (they failed silently before).
create or replace function public.admin_claim_auto_summary()
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
begin
    perform public._admin_guard();
    return jsonb_build_object(
        'auto_applied', coalesce((select jsonb_agg(jsonb_build_object('claim_id', claim_id, 'decided_at', decided_at,
                                                                       'audited', audited_at is not null, 'undone', undone_at is not null))
                                    from public.claim_auto_decisions where applied), '[]'),
        'shadow_would_approve', (select count(*) from public.claim_auto_decisions where mode = 'shadow' and decision = 'approve'),
        'shadow_held', (select count(*) from public.claim_auto_decisions where mode = 'shadow' and decision = 'hold'),
        'email_failures', (select count(*) from public.claim_emails where sent_at is null and last_error is not null),
        'email_parked', (select count(*) from public.claim_emails where sent_at is null and attempts >= 5),
        'email_last_error', (select left(last_error, 200) from public.claim_emails
                              where sent_at is null and last_error is not null order by created_at desc limit 1)
    );
end $$;

create or replace function public.admin_claim_audit_auto(p_claim uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
    perform public._admin_guard();
    update public.claim_auto_decisions set audited_at = now(), audited_by = auth.uid()
     where id = (select id from public.claim_auto_decisions
                  where claim_id = p_claim and applied and audited_at is null and undone_at is null
                  order by decided_at desc limit 1)
    returning id into v_id;
    if v_id is null then raise exception 'nothing_to_audit' using errcode = 'P0002'; end if;
    return jsonb_build_object('status', 'audited', 'decision_id', v_id);
end $$;

-- Undo: removes the ownership the rule granted, and everything the claimant could
-- have handed on while they held it (co-owners and staff, open invites, clinic
-- links and the right of a clinic to edit this listing), then puts the claim back in the
-- human queue as pending. The claimant is not e-mailed by the undo itself;
-- the reviewer's next decision (ask for more, reject) tells them.
create or replace function public.admin_claim_undo_auto(p_claim uuid, p_reason text)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
    c      public.provider_claims%rowtype;
    v_id   uuid;
    v_at   timestamptz;
    v_team int;
    v_inv  int;
    v_link int;
    v_edit int;
    v_why  text := nullif(btrim(left(coalesce(p_reason, ''), 1000)), '');
begin
    perform public._admin_guard();
    if coalesce(char_length(v_why), 0) < 10 then raise exception 'reason_required' using errcode = '22023'; end if;
    select * into c from public.provider_claims where id = p_claim for update;
    if not found then raise exception 'claim_not_found' using errcode = 'P0002'; end if;
    if c.status <> 'approved' or coalesce((c.reviewer_checks ->> 'auto')::boolean, false) is not true then
        raise exception 'not_auto_approved' using errcode = '55000';
    end if;
    select id, decided_at into v_id, v_at from public.claim_auto_decisions
     where claim_id = p_claim and applied and undone_at is null order by decided_at desc limit 1;
    if v_id is null then raise exception 'not_auto_approved' using errcode = '55000'; end if;

    delete from public.provider_owners where provider_id = c.provider_id and user_id = c.user_id;
    -- The rules only approve a listing with no owner and no staff, so anyone here
    -- since came through this claimant, unless a person approved a claim of theirs.
    delete from public.provider_owners o
     where o.provider_id = c.provider_id and o.created_at >= v_at
       and not exists (select 1 from public.provider_claims k
                        where k.provider_id = o.provider_id and k.user_id = o.user_id
                          and k.status = 'approved' and k.reviewed_by is not null);
    get diagnostics v_team = row_count;
    update public.provider_invites set revoked_at = now()
     where (clinic_id = c.provider_id or (provider_id = c.provider_id and invited_by = c.user_id))
       and created_at >= v_at and accepted_at is null and revoked_at is null;
    get diagnostics v_inv = row_count;
    delete from public.clinic_practitioners
     where (clinic_id = c.provider_id or practitioner_id = c.provider_id) and created_at >= v_at;
    get diagnostics v_link = row_count;
    -- An older link may have been switched to "this clinic may edit" meanwhile.
    update public.clinic_practitioners set managed = false where practitioner_id = c.provider_id and managed;
    get diagnostics v_edit = row_count;
    update public.claim_auto_decisions set undone_at = now(), undone_by = auth.uid(), undo_reason = v_why where id = v_id;
    update public.provider_claims set
        status          = 'pending',
        reviewed_at     = null,
        reviewed_by     = null,
        reviewer_checks = null,
        reviewer_note   = left(concat_ws(E'\n', reviewer_note, 'Auto-approval undone: ' || v_why), 2000),
        -- An undone approval may be fraud: its documents are evidence for a year.
        documents_keep_until = greatest(coalesce(documents_keep_until, now()), now() + interval '365 days'),
        history         = public._claim_history(history, 'reviewer', 'auto_approval_undone', 'pending', v_why)
    where id = p_claim;
    return jsonb_build_object('status', 'pending', 'claim_id', p_claim, 'decision_id', v_id,
                              'team_removed', v_team, 'invites_revoked', v_inv, 'links_removed', v_link, 'clinic_edit_removed', v_edit);
end $$;

revoke all on function public.admin_claim_auto(uuid) from public, anon;
revoke all on function public.admin_claim_auto_summary() from public, anon;
revoke all on function public.admin_claim_audit_auto(uuid) from public, anon;
revoke all on function public.admin_claim_undo_auto(uuid, text) from public, anon;
grant execute on function public.admin_claim_auto(uuid) to authenticated;
grant execute on function public.admin_claim_auto_summary() to authenticated;
grant execute on function public.admin_claim_audit_auto(uuid) to authenticated;
grant execute on function public.admin_claim_undo_auto(uuid, text) to authenticated;

-- ── 6. Document retention ───────────────────────────────────────────────────
-- Photo IDs and cédula documents are the most sensitive thing we hold, and
-- nothing deleted them. A document goes 90 days after the claim stops needing
-- it (LFPDPPP: keep personal data only as long as its purpose needs):
--   approved or rejected        90 days after the decision
--   needs_info or incomplete    90 days after the last activity (the claimant went quiet)
--   pending                     never: it is waiting for us, not the claimant
-- Two things keep documents longer:
--   - an auto-approval nobody has audited yet (the auditor needs the photo ID);
--   - documents_keep_until, set for a year when an admin marks the claim as
--     evidence (suspected fraud) and by every undo of an auto-approval.
-- The files are removed through the Storage API by api/claim-notify.ts
-- ?job=cleanup (CLAIM_DOC_CLEANUP=on; off by default), which then calls
-- claim_documents_forget to drop the rows. The claim, its decision and its
-- history stay; history records how many files went and when.
alter table public.provider_claims
    add column if not exists documents_keep_until timestamptz,
    add column if not exists documents_deleted_at timestamptz;

create or replace function public._claim_document_expired(p_doc uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
    select coalesce((
        select (c.documents_keep_until is null or c.documents_keep_until < now())
           and not exists (select 1 from public.claim_auto_decisions a
                            where a.claim_id = c.id and a.applied and a.audited_at is null and a.undone_at is null)
           and case
                 when c.status in ('approved', 'rejected') then c.reviewed_at < now() - interval '90 days'
                 when c.status in ('needs_info', 'incomplete') then
                      greatest(c.created_at, c.submitted_at, c.reviewed_at,
                               (select max(d2.created_at) from public.claim_documents d2 where d2.claim_id = c.id))
                      < now() - interval '90 days'
                 else false
               end
          from public.claim_documents d join public.provider_claims c on c.id = d.claim_id
         where d.id = p_doc), false);
$$;
revoke all on function public._claim_document_expired(uuid) from public, anon, authenticated;

-- What the cleanup job may delete now: document id and storage path, oldest first.
create or replace function public.claim_documents_expired(p_limit int default 200)
returns table (id uuid, claim_id uuid, path text)
language sql stable security definer
set search_path = public, pg_temp
as $$
    select d.id, d.claim_id, d.storage_path
      from public.claim_documents d
     where public._claim_document_expired(d.id)
     order by d.created_at
     limit least(greatest(coalesce(p_limit, 200), 1), 500);
$$;
revoke all on function public.claim_documents_expired(int) from public, anon, authenticated;
grant execute on function public.claim_documents_expired(int) to service_role;

-- After the files are gone: drop the rows (only those still expired) and note
-- it on each claim. Returns how many rows went.
create or replace function public.claim_documents_forget(p_ids uuid[])
returns int
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare v_n int;
begin
    with gone as (
        delete from public.claim_documents d
         where d.id = any(coalesce(p_ids, '{}')) and public._claim_document_expired(d.id)
        returning d.claim_id),
    per as (select g.claim_id, count(*) n from gone g group by g.claim_id),
    upd as (
        update public.provider_claims c set
            documents_deleted_at = now(),
            history = public._claim_history(c.history, 'system', 'documents_deleted', c.status,
                                            per.n || ' file(s), retention period ended')
          from per where c.id = per.claim_id
        returning 1)
    select coalesce(sum(per.n), 0)::int into v_n from per;
    return v_n;
end $$;
revoke all on function public.claim_documents_forget(uuid[]) from public, anon, authenticated;
grant execute on function public.claim_documents_forget(uuid[]) to service_role;

-- Admin: keep a claim's documents for a year as evidence, or stop keeping them.
create or replace function public.admin_claim_keep_documents(p_claim uuid, p_keep boolean, p_reason text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
    v_why   text := nullif(btrim(left(coalesce(p_reason, ''), 1000)), '');
    v_until timestamptz;
begin
    perform public._admin_guard();
    if p_keep and coalesce(char_length(v_why), 0) < 10 then raise exception 'reason_required' using errcode = '22023'; end if;
    update public.provider_claims set
        documents_keep_until = case when p_keep then now() + interval '365 days' else null end,
        history = public._claim_history(history, 'reviewer',
                                        case when p_keep then 'documents_kept' else 'documents_keep_ended' end, status, v_why)
     where id = p_claim
    returning documents_keep_until into v_until;
    if not found then raise exception 'claim_not_found' using errcode = 'P0002'; end if;
    return jsonb_build_object('claim_id', p_claim, 'documents_keep_until', v_until);
end $$;
revoke all on function public.admin_claim_keep_documents(uuid, boolean, text) from public, anon;
grant execute on function public.admin_claim_keep_documents(uuid, boolean, text) to authenticated;

commit;
