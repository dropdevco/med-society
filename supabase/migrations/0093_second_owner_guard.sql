-- A claim never adds someone to a listing's team without someone already on it agreeing.
--
-- WHY
--   Approving a claim on a listing that already has an owner (or staff) added the
--   claimant beside them, without asking: 0047's insert ... on conflict do nothing.
--   On 16 Dec Isaac held the whole of 0085 (which fixes this among other things) and
--   left later claims to a reviewer rule. On 21 Dec Carlos decided to enforce this one
--   part in the database on its own (docs/open-questions.md).
--
-- WHAT CHANGES
--   admin_claim_decide, as live (0047), plus two things taken from 0085 section 4:
--   - approving a claim on a listing whose team already has someone else on it needs
--     the reviewer to attest that an owner on it agreed (existing_owner_consent) and
--     to say who and how in the internal note (20+ characters); else owner_consent_required;
--   - the listing is locked while deciding, so two approvals at the same moment can't
--     both find its team empty.
--   Nothing else in the decision changes. The auto-approval rules (0081) already approve
--   only a listing with nobody on it. Joining by the admin's invite is unchanged.
--
-- ORDER: 0085 (held) redefines admin_claim_decide with this same guard plus its contact
-- checks. If 0085 is ever applied, apply it after this one, never before.
--
-- Run in: Supabase dashboard -> SQL editor (or apply_migration). Check production's
-- schema_migrations for the number first. Re-runnable.
-- Tested by: bash supabase/tests/claim-flow/run.sh

begin;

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
    c       public.provider_claims%rowtype;
    v_admin uuid := auth.uid();
    v_msg   text := nullif(btrim(left(coalesce(p_message, ''), 1000)), '');
    v_note  text := nullif(btrim(left(coalesce(p_note, ''), 2000)), '');
    v_role  text;
    v_new   text;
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
        if not coalesce((p_checks ->> 'contact_confirmed')::boolean, false) and coalesce(char_length(v_note), 0) < 20 then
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
        reviewer_checks = coalesce(p_checks, '{}') || jsonb_build_object('decided_at', now()),
        reviewed_by     = v_admin,
        reviewed_at     = now(),
        history         = public._claim_history(history, 'reviewer', p_decision, v_new, v_msg)
    where id = p_claim;

    return jsonb_build_object('status', v_new, 'claim_id', p_claim);
end $$;

revoke all on function public.admin_claim_decide(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.admin_claim_decide(uuid, text, text, text, jsonb) to authenticated;

commit;
