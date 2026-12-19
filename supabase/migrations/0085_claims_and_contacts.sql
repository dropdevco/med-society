-- Claims and listing contacts: a listing's phone and e-mail are its owner's to change,
-- a claim never adds anyone beside a listing's team without their say, the clinic can't
-- answer the check on a claim it could have set up, and "verified doctor" has one definition.
-- Builds on 0003, 0020b, 0026, 0032, 0047 and 0049; written after 0078.
--
-- WHY (clinic-roles council, 15 Dec 2026; see docs/claim-verification.md)
--
--   - Front desk could change the phone and e-mail on its clinic's listing and on every
--     doctor listing the clinic manages: 0003's column grant includes them, and 0020b's
--     update policy lets any team member (manages_provider) through. Those are the numbers
--     claim review rings to confirm a claimant (check 3) and where alerts go when a listing
--     keeps no alert contacts of its own.
--   - Approving a claim on a listing that already has an owner added the claimant beside
--     them, without asking (0047's insert ... on conflict do nothing).
--   - "Create profile" (0049 practitioner_create) copies the clinic's phone onto the new
--     doctor listing, so check 3 on that doctor's claim rings the clinic itself.
--   - Claims approved before 0047 were approved without review (0005's v_auto), and owner
--     or manager claims need no cédula: "approved claim" alone doesn't mean a verified doctor.
--
-- WHAT CHANGES
--
--   1. Only an owner of a listing (role 'owner') changes its phone or e-mail. A doctor listing
--      with no owner yet, which a clinic manages, may be changed by an owner of that clinic.
--      Staff can't, whatever else they may edit. MedSociety's admins and server jobs (no
--      signed-in person) are not limited.
--   2. provider_contact_doubts records, for good, why a listing's own phone and e-mail may
--      reach someone involved in a claim: a person set or changed them; the listing has been
--      a doctor at a clinic (an active link, even if later removed); it had been edited, or had a
--      team, when this migration ran (contact changes weren't recorded before).
--      It is a table of its own, so nothing that returns a listing's row (provider_public,
--      my_providers) shows who did it, and nobody can clear an entry from the browser.
--   3. admin_claim_decide: "contact confirmed" (check 3) is refused when there is such a doubt,
--      or the listing was self-listed. The reviewer then confirms on a video call with the
--      person holding their ID and cédula or licence (video_call_verified) and says so in the
--      note. admin_claim_contact_check(claim) tells the review screen why.
--   4. admin_claim_decide: approving a claim on a listing whose team already has someone else
--      on it needs the reviewer to attest that an owner on it agreed (existing_owner_consent)
--      and to say who and how in the note. The listing is locked while deciding, so two
--      approvals at the same moment can't both find it empty.
--   5. verified_doctor(listing, user) and my_verified_doctor_listings(): a doctor is verified on
--      a listing only by a claim approved after review as a doctor, with the credential checked,
--      while they are still its owner and it is one doctor's own listing. Not used for access
--      yet: who counts as a doctor in messaging is decision 2 and 3 in the clinic-roles
--      write-up, and owners of a listing can't yet ask to be verified as its doctor
--      (claim_submit answers "owner").
--
-- One transaction: it applies whole or not at all. Re-runnable: the record of earlier edits
-- (2) is taken once, the first time. Not applied to production by this change; Carlos and
-- Emilio review it first.

begin;

/* ─── 2. The record of doubts (first: the triggers below write to it) ───── */

-- An earlier draft kept these on providers, where provider_public() would have shown them.
alter table public.providers drop column if exists contact_changed_by;
alter table public.providers drop column if exists contact_changed_at;

do $$
begin
    if to_regclass('public.provider_contact_doubts') is null then
        create table public.provider_contact_doubts (
            provider_id            uuid primary key references public.providers (id) on delete cascade,
            -- The last person (not an admin, not a server job) who set the phone or e-mail.
            set_by                 uuid,
            set_at                 timestamptz,
            -- Has been an active doctor at a clinic, whose staff could answer its phone.
            linked_to_clinic       boolean not null default false,
            -- Edited, or had a team who could edit it, before contact changes were recorded.
            edited_before_tracking boolean not null default false
        );
        -- Taken once, the first time: later edits that don't touch the contact aren't doubts.
        insert into public.provider_contact_doubts (provider_id, edited_before_tracking)
        -- The dashboard form stamps updated_at but not updated_by, so who edited isn't known: any
        -- stamped listing counts (imports don't stamp it; an admin's edit counts too, which costs a
        -- video call). A team member could also write the phone straight through the API with no
        -- stamp, so every listing that has or had a team counts as well.
        select p.id, true from public.providers p
         where p.updated_at is not null
            or exists (select 1 from public.provider_owners o where o.provider_id = p.id)
            or exists (select 1 from public.provider_claims c where c.provider_id = p.id and c.status = 'approved')
            or exists (select 1 from public.provider_invites i where i.provider_id = p.id and i.accepted_at is not null);
    end if;
end $$;
alter table public.provider_contact_doubts enable row level security;
revoke all on public.provider_contact_doubts from public, anon, authenticated;

-- Every doctor listing actively linked to a clinic now (re-run safe: the mark only stays on).
insert into public.provider_contact_doubts (provider_id, linked_to_clinic)
select distinct l.practitioner_id, true from public.clinic_practitioners l where l.status = 'active'
on conflict (provider_id) do update set linked_to_clinic = true;

/* ─── 1. Who may change a listing's phone and e-mail ───────────────────── */

create or replace function public.providers_contact_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
    v_uid uuid := auth.uid();
begin
    -- Server jobs, imports and migrations (no signed-in person) and MedSociety's admins.
    if v_uid is null or public.is_app_admin() then
        return null;
    end if;
    if tg_op = 'INSERT' then
        if new.phone is null and new.email is null then
            return null;
        end if;
    else
        if new.phone is not distinct from old.phone and new.email is not distinct from old.email then
            return null;
        end if;
        if not (
            exists (select 1 from public.provider_owners o
                     where o.provider_id = new.id and o.user_id = v_uid and o.role = 'owner')
            or (not exists (select 1 from public.provider_owners o where o.provider_id = new.id and o.role = 'owner')
                and exists (select 1 from public.clinic_practitioners l
                              join public.provider_owners o on o.provider_id = l.clinic_id
                             where l.practitioner_id = new.id and l.status = 'active' and l.managed
                               and o.user_id = v_uid and o.role = 'owner'))
        ) then
            raise exception 'owner_only' using errcode = '42501';
        end if;
    end if;
    insert into public.provider_contact_doubts (provider_id, set_by, set_at)
    values (new.id, v_uid, now())
    on conflict (provider_id) do update set set_by = excluded.set_by, set_at = excluded.set_at;
    return null;
end $$;

drop trigger if exists providers_contact_guard on public.providers;
create trigger providers_contact_guard
    after insert or update of phone, email on public.providers
    for each row execute function public.providers_contact_guard();
revoke all on function public.providers_contact_guard() from public, anon, authenticated;

-- A listing that becomes a doctor at a clinic stays marked, even after it is unlinked.
create or replace function public.clinic_practitioners_mark_linked()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
    if new.status = 'active' then
        insert into public.provider_contact_doubts (provider_id, linked_to_clinic)
        values (new.practitioner_id, true)
        on conflict (provider_id) do update set linked_to_clinic = true;
    end if;
    return null;
end $$;

drop trigger if exists clinic_practitioners_mark_linked on public.clinic_practitioners;
create trigger clinic_practitioners_mark_linked
    after insert or update of status on public.clinic_practitioners
    for each row execute function public.clinic_practitioners_mark_linked();
revoke all on function public.clinic_practitioners_mark_linked() from public, anon, authenticated;

/* ─── 3. Whether a listing's contact can confirm a claim ───────────────── */

-- Why check 3 can't rely on the phone and e-mail on this listing; empty when it can.
create or replace function public.claim_contact_doubts(p_provider uuid)
returns text[] language sql stable security definer set search_path = public, pg_temp
as $$
    select coalesce(array_remove(array[
        case when d.set_by is not null then 'set_by_a_person' end,
        case when p.source = 'self' then 'self_listed' end,
        case when d.linked_to_clinic then 'linked_to_a_clinic' end,
        case when d.edited_before_tracking then 'edited_before_tracking' end
    ], null), '{}')
      from public.providers p
      left join public.provider_contact_doubts d on d.provider_id = p.id
     where p.id = p_provider;
$$;
revoke all on function public.claim_contact_doubts(uuid) from public, anon, authenticated;

-- For the review screen: can check 3 use the listing's own phone and e-mail, and does
-- approving add someone beside the listing's existing team.
drop function if exists public.admin_claim_contact_check(uuid);
create function public.admin_claim_contact_check(p_claim uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
    c public.provider_claims%rowtype;
    v_doubts text[];
begin
    perform public._admin_guard();
    select * into c from public.provider_claims where id = p_claim;
    if not found then raise exception 'claim_not_found' using errcode = 'P0002'; end if;
    v_doubts := coalesce(public.claim_contact_doubts(c.provider_id), '{}');
    return jsonb_build_object(
        'contact_trusted', cardinality(v_doubts) = 0,
        'doubts', to_jsonb(v_doubts),
        'has_team', exists (select 1 from public.provider_owners o
                             where o.provider_id = c.provider_id and o.user_id <> c.user_id));
end $$;
revoke all on function public.admin_claim_contact_check(uuid) from public, anon;
grant execute on function public.admin_claim_contact_check(uuid) to authenticated;

/* ─── 3 and 4. Deciding a claim ────────────────────────────────────────── */

-- As 0047, plus: joining a listing that already has a team needs an owner's agreement on
-- record, and check 3 through a contact that can't be trusted is replaced by a video call.
create or replace function public.admin_claim_decide(
    p_claim    uuid,
    p_decision text,
    p_message  text  default null,
    p_note     text  default null,
    p_checks   jsonb default '{}'
)
returns jsonb
language plpgsql volatile security definer
set search_path = public, auth, pg_temp
as $$
declare
    c        public.provider_claims%rowtype;
    v_admin  uuid := auth.uid();
    v_msg    text := nullif(btrim(left(coalesce(p_message, ''), 1000)), '');
    v_note   text := nullif(btrim(left(coalesce(p_note, ''), 2000)), '');
    v_role   text;
    v_new    text;
    v_doubts text[];
begin
    perform public._admin_guard();
    select * into c from public.provider_claims where id = p_claim for update;
    if not found then raise exception 'claim_not_found' using errcode = 'P0002'; end if;
    if c.status not in ('pending', 'needs_info') then
        raise exception 'claim_not_open: it is %', c.status using errcode = '55000';
    end if;

    if p_decision = 'approve' then
        if c.status <> 'pending' then raise exception 'approve_only_pending' using errcode = '55000'; end if;
        -- One decision on a listing at a time: two approvals at the same moment can't both
        -- find its team empty. (No key update: rows that only point at the listing needn't wait.)
        perform 1 from public.providers where id = c.provider_id for no key update;
        if not coalesce((p_checks ->> 'id_matches_name')::boolean, false) then
            raise exception 'check_id_required' using errcode = '22023';
        end if;
        if not coalesce((p_checks ->> 'credential_verified')::boolean, false) then
            raise exception 'check_credential_required' using errcode = '22023';
        end if;
        -- Check 3 through the listing's own phone or e-mail only when nobody involved could
        -- have set them; otherwise a video call with the person holding their documents.
        v_doubts := coalesce(public.claim_contact_doubts(c.provider_id), '{}');
        if cardinality(v_doubts) > 0 then
            if coalesce((p_checks ->> 'contact_confirmed')::boolean, false) then
                raise exception 'contact_untrusted: %', array_to_string(v_doubts, ', ') using errcode = '22023';
            end if;
            if not coalesce((p_checks ->> 'video_call_verified')::boolean, false) or coalesce(char_length(v_note), 0) < 20 then
                raise exception 'video_call_required' using errcode = '22023';
            end if;
        elsif not coalesce((p_checks ->> 'contact_confirmed')::boolean, false) and coalesce(char_length(v_note), 0) < 20 then
            raise exception 'contact_or_reason_required' using errcode = '22023';
        end if;
        -- Nobody joins a listing's team without someone already on it agreeing.
        if exists (select 1 from public.provider_owners o
                    where o.provider_id = c.provider_id and o.user_id <> c.user_id)
           and (not coalesce((p_checks ->> 'existing_owner_consent')::boolean, false) or coalesce(char_length(v_note), 0) < 20) then
            raise exception 'owner_consent_required' using errcode = '22023';
        end if;
        v_new  := 'approved';
        v_role := case when c.claimant_role = 'manager' then 'staff' else 'owner' end;
        insert into public.provider_owners (provider_id, user_id, role)
        values (c.provider_id, c.user_id, v_role)
        on conflict do nothing;
    elsif p_decision in ('reject', 'needs_info') then
        if coalesce(char_length(v_msg), 0) < 10 then raise exception 'message_required' using errcode = '22023'; end if;
        v_new := case when p_decision = 'reject' then 'rejected' else 'needs_info' end;
    else
        raise exception 'bad_decision' using errcode = '22023';
    end if;

    update public.provider_claims set
        status          = v_new,
        review_note     = v_msg,
        reviewer_note   = coalesce(v_note, reviewer_note),
        reviewer_checks = coalesce(p_checks, '{}') || jsonb_build_object('decided_at', now(), 'contact_doubts', to_jsonb(coalesce(v_doubts, '{}'))),
        reviewed_by     = v_admin,
        reviewed_at     = now(),
        history         = public._claim_history(history, 'reviewer', p_decision, v_new, v_msg)
    where id = p_claim;

    return jsonb_build_object('status', v_new, 'claim_id', p_claim);
end $$;

revoke all on function public.admin_claim_decide(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.admin_claim_decide(uuid, text, text, text, jsonb) to authenticated;

/* ─── 5. What "verified doctor" means ──────────────────────────────────── */

-- A doctor is verified on a listing by a claim reviewed after 0047 as a doctor, with the
-- credential (cédula, or US licence/NPI) checked by a reviewer, while they are still its
-- owner and it is one doctor's own listing (not a clinic, no doctors of its own; judged by
-- kind, so a clinic never marked as one and with no doctors linked still passes). Claims
-- approved before review existed have no claimant_role and no reviewer, and owner or manager
-- claims check a business document, so none of them count.
create or replace function public.verified_doctor(p_provider uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$
    select exists (select 1 from public.provider_claims c
                    where c.provider_id = p_provider and c.user_id = p_user
                      and c.status = 'approved' and c.claimant_role = 'doctor' and c.reviewed_by is not null
                      and coalesce((c.reviewer_checks ->> 'credential_verified')::boolean, false))
       and exists (select 1 from public.provider_owners o
                    where o.provider_id = p_provider and o.user_id = p_user and o.role = 'owner')
       and exists (select 1 from public.providers p where p.id = p_provider and p.kind is null)
       and not exists (select 1 from public.clinic_practitioners l where l.clinic_id = p_provider and l.status = 'active');
$$;
revoke all on function public.verified_doctor(uuid, uuid) from public, anon, authenticated;

-- The listings the signed-in person is a verified doctor on (for the messaging API, once
-- the team decides doctor access follows it).
create or replace function public.my_verified_doctor_listings()
returns setof uuid language sql stable security definer set search_path = public, pg_temp
as $$
    select distinct c.provider_id from public.provider_claims c
     where c.user_id = auth.uid() and public.verified_doctor(c.provider_id, c.user_id);
$$;
revoke all on function public.my_verified_doctor_listings() from public, anon;
grant execute on function public.my_verified_doctor_listings() to authenticated;

commit;
