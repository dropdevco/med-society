-- Undo a claim approval made by a person, as 0081 already undoes one made by the rules.
--
-- WHY
--   Admin > Claims could undo an auto-approval (0081 admin_claim_undo_auto) but not
--   an approval a reviewer made by hand. A reviewer who approved the wrong person
--   (a wrong ID, a phone call that reached the claimant instead of the clinic) had
--   no way back except editing tables by hand.
--
-- WHAT CHANGES
--   admin_claim_undo(claim, reason), admins only, reason of 10+ characters:
--   - only for an approved claim a person decided (reviewed_by set, not auto);
--     an auto-approval keeps using admin_claim_undo_auto, which also marks its
--     decision undone;
--   - removes the claimant from the listing's team, and everyone added to the team
--     since the approval unless a person approved a claim of theirs; revokes the
--     open invitations they could have sent since; removes clinic links made since,
--     and stops an older link from letting the clinic edit (same as 0081);
--   - puts the claim back in To review with the reason in the internal note and the
--     history, and keeps its documents a year as evidence. The claim_emails trigger
--     (0081) tells the team only; the claimant is not re-sent "we received it".
--   Edits the claimant already made to the listing stay, as with 0081's undo.
--
-- Builds on 0047 (admin_claim_decide) and 0081 (documents_keep_until, the e-mail
-- trigger). Run in: Supabase dashboard -> SQL editor (or apply_migration). Check
-- production's schema_migrations for the number first. Re-runnable.
-- Tested by: bash supabase/tests/claim-auto/run.sh

begin;

create or replace function public.admin_claim_undo(p_claim uuid, p_reason text)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
    c      public.provider_claims%rowtype;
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
    if c.status <> 'approved' or c.reviewed_by is null
       or coalesce((c.reviewer_checks ->> 'auto')::boolean, false) then
        raise exception 'not_person_approved' using errcode = '55000';
    end if;
    -- Lock the listing's team while changing it, as 0085 does when deciding.
    perform 1 from public.providers where id = c.provider_id for update;
    v_at := coalesce(c.reviewed_at, (c.reviewer_checks ->> 'decided_at')::timestamptz, now());

    delete from public.provider_owners where provider_id = c.provider_id and user_id = c.user_id;
    -- Anyone added since came through this claimant, unless a person approved a
    -- claim of their own on this listing.
    delete from public.provider_owners o
     where o.provider_id = c.provider_id and o.created_at >= v_at
       and not exists (select 1 from public.provider_claims k
                        where k.provider_id = o.provider_id and k.user_id = o.user_id
                          and k.id <> c.id and k.status = 'approved' and k.reviewed_by is not null);
    get diagnostics v_team = row_count;
    update public.provider_invites set revoked_at = now()
     where (clinic_id = c.provider_id or (provider_id = c.provider_id and invited_by = c.user_id))
       and created_at >= v_at and accepted_at is null and revoked_at is null;
    get diagnostics v_inv = row_count;
    delete from public.clinic_practitioners
     where (clinic_id = c.provider_id or practitioner_id = c.provider_id) and created_at >= v_at;
    get diagnostics v_link = row_count;
    update public.clinic_practitioners set managed = false where practitioner_id = c.provider_id and managed;
    get diagnostics v_edit = row_count;

    update public.provider_claims set
        status          = 'pending',
        reviewed_at     = null,
        reviewed_by     = null,
        reviewer_checks = null,
        reviewer_note   = left(concat_ws(E'\n', reviewer_note, 'Approval undone: ' || v_why), 2000),
        documents_keep_until = greatest(coalesce(documents_keep_until, now()), now() + interval '365 days'),
        history         = public._claim_history(history, 'reviewer', 'approval_undone', 'pending', v_why)
    where id = p_claim;
    return jsonb_build_object('status', 'pending', 'claim_id', p_claim,
                              'team_removed', v_team, 'invites_revoked', v_inv, 'links_removed', v_link, 'clinic_edit_removed', v_edit);
end $$;

revoke all on function public.admin_claim_undo(uuid, text) from public, anon;
grant execute on function public.admin_claim_undo(uuid, text) to authenticated;

commit;
