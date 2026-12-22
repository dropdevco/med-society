-- When a doctor becomes the owner of their listing, the clinics that edited it stop.
--
-- WHY
--   A clinic edits a doctor's listing it created (clinic_practitioners.managed, 0049).
--   When the doctor then claims that listing and is approved, the link stayed managed:
--   the clinic's whole team, front desk included, went on editing the doctor's name,
--   phone, prices and photos, and answering its patient messages, and nobody had asked
--   the doctor. ADR 0013 says a clinic edits a listing someone owns only when that
--   owner opts in.
--
-- WHAT CHANGES
--   A trigger on provider_owners: when a listing gets its first owner, every clinic
--   link on it loses "let it edit" (managed = false).
--   - The link itself stays: the doctor is still shown on the clinic's page.
--   - The doctor can let a clinic edit again (practitioner_update_link; an owner's
--     decision since 0078). A second owner joining later doesn't undo that choice.
--   - A claim approved for a manager adds staff, not an owner: the clinic goes on
--     editing until the doctor (an owner) is there.
--   It is a trigger, not a line in the approval functions, so it holds for every way an
--   owner is added: a person's approval (0093), the rules (0081), an owner's invite, or
--   by hand.
--
-- Existing rows: none to change. On 22 Dec 2026 production had 85 clinic links and no
-- managed one. Any that appear on an owned listing before this is applied are listed by
-- the first query at the end of 0078, for a person to check with the doctor.
--
-- Applied to production 21 Dec 2026.
-- ORDER: after 0078. Either order works, but only 0078 stops the doctor's front desk
-- from ticking "let it edit" again.
-- Run in: Supabase dashboard -> SQL editor (or apply_migration). Check production's
-- schema_migrations for the number first. Re-runnable.
-- Tested by: bash supabase/tests/clinic-teams/run.sh and bash supabase/tests/claim-flow/run.sh
-- Rollback: drop trigger provider_owners_first_owner on public.provider_owners;
--           drop function public.provider_owners_first_owner();

begin;

create or replace function public.provider_owners_first_owner()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
    if not exists (select 1 from public.provider_owners o
                    where o.provider_id = new.provider_id and o.role = 'owner' and o.user_id <> new.user_id) then
        update public.clinic_practitioners set managed = false
         where practitioner_id = new.provider_id and managed;
    end if;
    return null;
end $$;

revoke all on function public.provider_owners_first_owner() from public, anon, authenticated;

drop trigger if exists provider_owners_first_owner on public.provider_owners;
create trigger provider_owners_first_owner
    after insert or update of role on public.provider_owners
    for each row when (new.role = 'owner')
    execute function public.provider_owners_first_owner();

commit;
