-- Clinic links: only a doctor's owner says yes, and "let the clinic edit" is only for a
-- doctor's own listing. Builds on 0020b_clinic_teams and 0049_clinic_listings.
--
-- WHY
--
--   0049's header says a clinic edits a doctor's listing only when it created it, or when
--   "the doctor's own owner ticks 'let the clinic edit my profile'". But
--   practitioner_update_link checked owns_provider(), which ignores role, so front-desk staff
--   on a listing could accept a clinic and tick that box. A managed link also makes the
--   clinic's team the listing's team in patient messaging (messaging/api/src/context.ts), so
--   a security review (Dec 15) found:
--     - a clinic's front desk could link a listing they made themselves to their clinic,
--       accept it from the clinic's side, tick "let it edit", and read every patient
--       conversation at the clinic, still after being removed from its team;
--     - a doctor's front desk could hand the doctor's listing to an outside clinic;
--     - a stranger's self-listing (pending, not reviewed) could ask, and one click by the
--       clinic's staff did the rest.
--   The messaging API now ignores managed links that are not a live clinic managing one
--   doctor's own listing, whatever Supabase allows. This closes the same doors here.
--   A second review (same day) found the plain doctor link does the same: since ADR 0022
--   every doctor at a clinic reads every patient there, and front desk could add a listing
--   of their own as a doctor and accept it as that listing's owner, then keep it after being
--   removed. And staff could set a clinic's kind back to "one doctor".
--
-- WHAT CHANGES
--
--   1. practitioner_update_link: accepting a clinic (p_accept true) and ticking "let it
--      edit" (p_managed true) take an owner of the doctor's listing, not staff. Declining,
--      and unticking, stay open to anyone on either team. "Let it edit" is refused unless the
--      listing being edited is one doctor's own (kind not set, no doctors of its own), and
--      when the clinic asking is not live. The same rule the messaging API applies.
--   2. practitioner_link: the clinic must be live (practitioner_create already asks this), so
--      a self-listing still waiting for review can't ask anyone for a link. Adding a listing
--      you run yourself as one of the clinic's doctors takes an owner of the clinic: you
--      can't make yourself a doctor there (and so a reader of every patient) on your own.
--      Who else may add doctors is still open (docs/open-questions.md, M27).
--   3. team_remove_member: the team invites the removed person sent, not yet used, are
--      revoked, so they can't come back through a second e-mail address; doctor-claim
--      invites they sent stay, they belong to the doctor. A listing they own stops being one
--      of the clinic's doctors, so they don't stay on as a doctor either, even when they share
--      that listing with a co-owner (a second account of theirs could otherwise keep it); an
--      owner of the clinic adds it again if it should stay.
--   4. set_listing_kind takes an owner: staff could set a clinic back to "one doctor".
--   5. Existing links that the new rules would refuse lose "let it edit" (managed = false):
--      on a listing that is not one doctor's own, or from a clinic that is not live. They
--      stay linked. Links that staff ticked, or that someone made to a listing of their own,
--      can't all be told apart; the queries at the end list them for a person to check.
--
-- Re-runnable. Apply after 0049 (and 0077). Not applied to production by this change.

/* ─── 1. practitioner_update_link ──────────────────────────────────────── */

create or replace function public.practitioner_update_link(
    p_clinic       uuid,
    p_practitioner uuid,
    p_accept       boolean default null,
    p_managed      boolean default null
)
returns void language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
    v_on_doctor    boolean := public.owns_provider(p_practitioner);
    v_doctor_owner boolean := exists (select 1 from public.provider_owners
                                       where provider_id = p_practitioner and user_id = auth.uid() and role = 'owner');
    v_is_clinic    boolean := public.owns_provider(p_clinic);
begin
    if auth.uid() is null then
        raise exception 'not_signed_in' using errcode = '28000';
    end if;
    if not (v_on_doctor or v_is_clinic) then
        raise exception 'not_on_team' using errcode = '42501';
    end if;
    -- Declining is the doctor's team's to do; saying yes, and letting the clinic edit, the owner's.
    if p_accept is not null and not v_on_doctor then
        raise exception 'not_on_team' using errcode = '42501';
    end if;
    if (p_accept is true or p_managed is true) and not v_doctor_owner then
        raise exception 'owner_only' using errcode = '42501';
    end if;
    if p_managed is true then
        -- Only one doctor's own listing is edited by a clinic, and only by a live one.
        if exists (select 1 from public.providers where id = p_practitioner and kind is not null)
           or exists (select 1 from public.clinic_practitioners where clinic_id = p_practitioner and status = 'active') then
            raise exception 'not_doctor_listing' using errcode = '22023';
        end if;
        if not exists (select 1 from public.providers where id = p_clinic and status = 'live') then
            -- Not clinic_not_live: that one's words are for a clinic adding doctors, this is the doctor's side.
            raise exception 'clinic_not_published' using errcode = '42501';
        end if;
    end if;

    if p_accept is false then
        delete from public.clinic_practitioners
         where clinic_id = p_clinic and practitioner_id = p_practitioner and status = 'pending';
        return;
    end if;

    update public.clinic_practitioners
       set status  = case when p_accept then 'active' else status end,
           managed = coalesce(p_managed, managed)
     where clinic_id = p_clinic and practitioner_id = p_practitioner;
end;
$$;

/* ─── 2. practitioner_link ─────────────────────────────────────────────── */

create or replace function public.practitioner_link(p_clinic uuid, p_practitioner uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
    v_status text;
begin
    perform public.team_require(p_clinic);
    if p_clinic = p_practitioner then
        raise exception 'same_listing' using errcode = '22023';
    end if;
    -- A clinic asks for doctors once it is published, as practitioner_create does.
    if not exists (select 1 from public.providers where id = p_clinic and status = 'live') then
        raise exception 'clinic_not_live' using errcode = '42501';
    end if;
    if not exists (select 1 from public.providers where id = p_practitioner and status = 'live') then
        raise exception 'listing_not_found' using errcode = 'P0002';
    end if;
    -- A listing you run yourself becomes one of the clinic's doctors (who read every patient
    -- there, ADR 0022) only when an owner of the clinic adds it.
    if public.owns_provider(p_practitioner) then
        perform public.team_require_owner(p_clinic);
    end if;
    if (select count(*) from public.clinic_practitioners where clinic_id = p_clinic) >= 100 then
        raise exception 'too_many_practitioners' using errcode = '54000';
    end if;

    -- A doctor who runs their own listing says yes first.
    v_status := case when exists (select 1 from public.provider_owners
                                   where provider_id = p_practitioner and role = 'owner')
                     then 'pending' else 'active' end;

    -- Never managed: linking shows the doctor on the roster, nothing more.
    insert into public.clinic_practitioners (clinic_id, practitioner_id, status, managed, added_by)
    values (p_clinic, p_practitioner, v_status, false, auth.uid())
    on conflict (clinic_id, practitioner_id) do nothing;

    delete from public.clinic_practitioner_suggestions
     where clinic_id = p_clinic and practitioner_id = p_practitioner;
    update public.providers set kind = 'clinic' where id = p_clinic and kind is null;

    return (select jsonb_build_object('status', status, 'managed', managed)
              from public.clinic_practitioners
             where clinic_id = p_clinic and practitioner_id = p_practitioner);
end;
$$;

/* ─── 3. team_remove_member ────────────────────────────────────────────── */

create or replace function public.team_remove_member(p_clinic uuid, p_user uuid)
returns void language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
    v_target_owner boolean;
begin
    perform public.team_require(p_clinic);
    perform pg_advisory_xact_lock(hashtext('team:' || p_clinic::text));
    v_target_owner := exists (select 1 from public.provider_owners
                               where provider_id = p_clinic and user_id = p_user and role = 'owner');
    -- Staff may remove staff, or leave. Removing an owner takes an owner.
    if v_target_owner and p_user <> auth.uid() then
        perform public.team_require_owner(p_clinic);
    end if;
    if v_target_owner
       and (select count(*) from public.provider_owners
             where provider_id = p_clinic and role = 'owner' and user_id <> p_user) = 0 then
        raise exception 'last_owner' using errcode = '23514';
    end if;
    delete from public.provider_owners where provider_id = p_clinic and user_id = p_user;
    -- Someone who wasn't on the team: nothing to take away (and naming them must not unlink
    -- their listings here; unlinking a doctor is practitioner_unlink's job).
    if not found then
        return;
    end if;
    -- The team invitations they sent and nobody has used yet go with them: someone removed
    -- can't come back through one sent to a second address before leaving. (Invitations for a
    -- doctor to claim their listing are the doctor's, and stay.)
    update public.provider_invites
       set revoked_at = now()
     where provider_id = p_clinic and clinic_id = p_clinic and invited_by = p_user
       and accepted_at is null and revoked_at is null;
    -- Nor do they stay on as one of the clinic's doctors through a listing they own, alone or
    -- with a co-owner (who could be a second account of theirs). An owner of the clinic adds
    -- the listing again if it should stay.
    delete from public.clinic_practitioners l
     where l.clinic_id = p_clinic
       and exists (select 1 from public.provider_owners o
                    where o.provider_id = l.practitioner_id and o.user_id = p_user and o.role = 'owner');
end;
$$;

/* ─── 4. set_listing_kind ──────────────────────────────────────────────── */

create or replace function public.set_listing_kind(p_id uuid, p_kind text)
returns void language plpgsql volatile security definer set search_path = public, pg_temp
as $$
begin
    -- An owner's call: "one doctor" decides who counts as that listing's doctor.
    perform public.team_require_owner(p_id);
    if p_kind is not null and p_kind <> 'clinic' then
        raise exception 'bad_kind' using errcode = '22023';
    end if;
    if (select kind from public.providers where id = p_id) = 'stay' then
        raise exception 'kind_locked' using errcode = '42501';
    end if;
    update public.providers set kind = p_kind, updated_at = now(), updated_by = auth.uid() where id = p_id;
end;
$$;

-- Grants as 0020b and 0049 left them (create or replace keeps them; restated for a fresh database).
revoke all on function public.practitioner_update_link(uuid, uuid, boolean, boolean) from public, anon;
grant execute on function public.practitioner_update_link(uuid, uuid, boolean, boolean) to authenticated;
revoke all on function public.practitioner_link(uuid, uuid) from public, anon;
grant execute on function public.practitioner_link(uuid, uuid) to authenticated;
revoke all on function public.team_remove_member(uuid, uuid) from public, anon;
grant execute on function public.team_remove_member(uuid, uuid) to authenticated;
revoke all on function public.set_listing_kind(uuid, text) from public, anon;
grant execute on function public.set_listing_kind(uuid, text) to authenticated;

/* ─── 5. Existing links the new rules refuse ───────────────────────────── */

update public.clinic_practitioners l
   set managed = false
 where l.managed
   and (exists (select 1 from public.providers p where p.id = l.practitioner_id and p.kind is not null)
        or exists (select 1 from public.clinic_practitioners d where d.clinic_id = l.practitioner_id and d.status = 'active')
        or not exists (select 1 from public.providers c where c.id = l.clinic_id and c.status = 'live'));

-- For a person to check after applying (read only; not run by this migration): managed links
-- on listings that have an owner, which only that owner should have ticked. Staff may have
-- ticked some before this change; confirm each with the doctor, and untick any they didn't
-- mean (practitioner_update_link(clinic, doctor, null, false), or managed = false here).
--
--   select l.clinic_id, c.name as clinic, l.practitioner_id, d.name as doctor, l.status, l.created_at
--     from public.clinic_practitioners l
--     join public.providers c on c.id = l.clinic_id
--     join public.providers d on d.id = l.practitioner_id
--    where l.managed
--      and exists (select 1 from public.provider_owners o where o.provider_id = l.practitioner_id)
--    order by l.created_at desc;
--
-- And active doctor links that the person who made them could have made to themselves: the
-- listing linked is one they run. Some are a doctor who is also on the clinic's team, which
-- is fine; confirm the rest with the clinic's owner.
--
--   select l.clinic_id, c.name as clinic, l.practitioner_id, d.name as doctor, l.created_at
--     from public.clinic_practitioners l
--     join public.providers c on c.id = l.clinic_id
--     join public.providers d on d.id = l.practitioner_id
--    where l.status = 'active'
--      and exists (select 1 from public.provider_owners o where o.provider_id = l.practitioner_id and o.user_id = l.added_by)
--      and not exists (select 1 from public.provider_owners o where o.provider_id = l.clinic_id and o.user_id = l.added_by and o.role = 'owner')
--    order by l.created_at desc;
