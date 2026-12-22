-- A listing nobody on our team has published gives its owner no voice in public.
--
-- WHY
--   Whoever submits a new listing (bh_submit_listing) owns it at once, before anyone looks at it.
--   With a made-up name such as a known hospital's, that account could already:
--     - send invitations by e-mail in the listing's name (team_invite), 40 a day;
--     - read and write in the doctors' forum, and answer patients there as a doctor;
--     - get the forum's e-mails to doctors.
--   Adding doctors (practitioner_link, practitioner_create) already asks for a live clinic.
--
-- WHAT CHANGES
--   All of these now need a listing that is live. The same holds for one we hide later: its
--   open invitations stop working, and work again if it is published again.
--   What stays: the owner still sees, fills in and edits the listing, and its people keep their roles.
--
-- ORDER: after 0049. Run in: Supabase dashboard -> SQL editor (or apply_migration). Check
-- production's schema_migrations for the number first. Re-runnable.
-- Tested by: bash supabase/tests/clinic-teams/run.sh
-- Rollback: run is_clinician, speaks_as_provider and forum_clinician_recipients again from 0020b,
-- team_invite and invite_accept from 0049, and invite_preview from 0020b.

begin;

/* ─── The forum: who is a doctor there ─────────────────────────────────── */

create or replace function public.speaks_as_provider(target uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$
    select exists (
        select 1 from public.provider_owners o join public.providers p on p.id = o.provider_id
        where o.provider_id = target and o.user_id = auth.uid() and o.role = 'owner' and p.status = 'live'
    );
$$;

create or replace function public.is_clinician()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$
    select exists (
        select 1 from public.provider_owners o join public.providers p on p.id = o.provider_id
        where o.user_id = auth.uid() and o.role = 'owner' and p.status = 'live'
    );
$$;

/* ─── Edited in place, as 0096 did, so whatever else production's copies hold stays ── */

do $$
declare
    v_live constant text := 'exists (select 1 from public.providers where id = %s and status = ''live'')';
    r record;
    v_def text;
begin
    for r in select * from (values
        ('public.team_invite(uuid, text, text, uuid)'::regprocedure,
         'perform public.team_require(p_clinic);',
         E'perform public.team_require(p_clinic);\n'
         || E'    -- Nobody gets an e-mail in a clinic''s name before our team has published it (0097).\n'
         || '    if not ' || format(v_live, 'p_clinic') || E' then\n'
         || E'        raise exception ''clinic_not_live'' using errcode = ''42501'';\n'
         || '    end if;'),
        ('public.invite_accept(text)'::regprocedure,
         'if v.id is null or v.revoked_at is not null then',
         E'if v.id is null or v.revoked_at is not null\n'
         || '       or (v.accepted_at is null and not ' || format(v_live, 'v.clinic_id') || ') then'),
        ('public.invite_preview(text)'::regprocedure,
         'when v.revoked_at is not null then ''revoked''',
         'when v.revoked_at is not null or not ' || format(v_live, 'v.clinic_id') || ' then ''revoked'''),
        ('public.forum_clinician_recipients(text)'::regprocedure,
         'join public.providers p on p.id = o.provider_id',
         'join public.providers p on p.id = o.provider_id and p.status = ''live''')
    ) as e(fn, old, new) loop
        v_def := pg_get_functiondef(r.fn);
        if position(r.new in v_def) > 0 then continue; end if;
        if (length(v_def) - length(replace(v_def, r.old, ''))) <> length(r.old) then
            raise exception '0097: % no longer holds the one line this edits', r.fn;
        end if;
        execute replace(v_def, r.old, r.new);
    end loop;
end $$;

commit;
