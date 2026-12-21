-- 0094: a source that lists one doctor (or place) on two pages no longer stops the weekly run.
--
-- On 21 Dec 2026 the first scheduled run with its keys stopped after Hospital Angeles with
-- "ON CONFLICT DO UPDATE command cannot affect row a second time". Hospital Angeles has two
-- pages for one doctor, and both were confirmed to the same doctor on 17 Nov. Both records carry
-- the label "Hospital Angeles Tijuana", so the insert in sync_source_badges wrote one badge twice in a
-- single statement, which Postgres refuses. sync_facility_badges has the same shape.
--
-- Both now keep one record per badge (doctor or listing, and label): the one that ends latest,
-- then the one with the latest start, then the lowest id so the choice is the same every run. The badge's evidence
-- points at that record. If it later disappears and the other stays, the next run picks the other
-- and the badge is renewed, so it does not lapse.
-- Nothing else changes: same signatures, security definer, search_path and grants.
-- Run in: Supabase dashboard -> SQL editor (or apply_migration). Safe to run twice.

create or replace function public.sync_source_badges(p_source text, p_run uuid, p_lapse boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
    v_org uuid;
    v_when timestamptz;
    v_touched uuid[];
    v_lapsed integer := 0;
    v_renewed integer := 0;
begin
    select organization_id into v_org from public.data_sources where slug = p_source;
    select started_at into v_when from public.source_runs where id = p_run;
    if v_org is null or v_when is null then
        raise exception 'unknown source or run: %, %', p_source, p_run;
    end if;

    with up as (
        insert into public.doctor_affiliations as a
            (doctor_id, organization_id, label, status, source_slug, evidence_entry_id,
             created_run_id, last_confirmed_run_id, last_confirmed_at, valid_from, valid_to, facts, url)
        select distinct on (m.doctor_id, e.label)
               m.doctor_id, v_org, e.label, 'confirmed', p_source, e.id, p_run, p_run, v_when,
               e.valid_from, e.valid_to, e.facts, e.url
        from public.doctor_source_ids m
        join public.source_entries e on e.source_slug = m.source_slug and e.external_id = m.external_id
        where m.source_slug = p_source and m.status = 'confirmed' and e.last_seen_run_id = p_run
        order by m.doctor_id, e.label, e.valid_to desc nulls first, e.valid_from desc nulls last, e.id
        on conflict (doctor_id, organization_id, label) do update
            set status = 'confirmed', evidence_entry_id = excluded.evidence_entry_id,
                last_confirmed_run_id = excluded.last_confirmed_run_id, last_confirmed_at = excluded.last_confirmed_at,
                valid_from = excluded.valid_from, valid_to = excluded.valid_to, facts = excluded.facts, url = excluded.url
            where a.status <> 'hidden' and a.source_slug <> 'manual'
        returning a.doctor_id
    )
    select array_agg(distinct doctor_id), count(*) into v_touched, v_renewed from up;

    if p_lapse then
        with gone as (
            update public.doctor_affiliations a set status = 'lapsed'
            from public.source_entries e
            where a.evidence_entry_id = e.id and a.source_slug = p_source
              and a.status = 'confirmed' and e.missed_runs >= 2
            returning a.doctor_id
        )
        select coalesce(v_touched, '{}') || coalesce(array_agg(distinct doctor_id), '{}'), count(*)
        into v_touched, v_lapsed from gone;
    end if;

    perform public.refresh_provider_badges(coalesce(v_touched, '{}'));
    return jsonb_build_object('renewed', v_renewed, 'lapsed', v_lapsed);
end $$;

create or replace function public.sync_facility_badges(p_source text, p_run uuid, p_lapse boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
    v_org uuid;
    v_when timestamptz;
    v_touched uuid[];
    v_lapsed integer := 0;
    v_renewed integer := 0;
begin
    select organization_id into v_org from public.data_sources where slug = p_source;
    select started_at into v_when from public.source_runs where id = p_run;
    if v_org is null or v_when is null then
        raise exception 'unknown source or run: %, %', p_source, p_run;
    end if;

    with up as (
        insert into public.listing_affiliations as a
            (provider_id, organization_id, label, status, source_slug, evidence_entry_id,
             created_run_id, last_confirmed_run_id, last_confirmed_at, valid_from, valid_to, facts, url)
        select distinct on (m.provider_id, e.label)
               m.provider_id, v_org, e.label, 'confirmed', p_source, e.id, p_run, p_run, v_when,
               e.valid_from, e.valid_to, e.facts, e.url
        from public.facility_source_ids m
        join public.source_entries e on e.source_slug = m.source_slug and e.external_id = m.external_id
        where m.source_slug = p_source and m.status = 'confirmed' and m.provider_id is not null and e.last_seen_run_id = p_run
        order by m.provider_id, e.label, e.valid_to desc nulls first, e.valid_from desc nulls last, e.id
        on conflict (provider_id, organization_id, label) do update
            set status = 'confirmed', evidence_entry_id = excluded.evidence_entry_id,
                last_confirmed_run_id = excluded.last_confirmed_run_id, last_confirmed_at = excluded.last_confirmed_at,
                valid_from = excluded.valid_from, valid_to = excluded.valid_to, facts = excluded.facts, url = excluded.url
            where a.status <> 'hidden' and a.source_slug <> 'manual'
        returning a.provider_id
    )
    select array_agg(distinct provider_id), count(*) into v_touched, v_renewed from up;

    if p_lapse then
        with gone as (
            update public.listing_affiliations a set status = 'lapsed'
            from public.source_entries e
            where a.evidence_entry_id = e.id and a.source_slug = p_source
              and a.status = 'confirmed' and e.missed_runs >= 2
            returning a.provider_id
        )
        select coalesce(v_touched, '{}') || coalesce(array_agg(distinct provider_id), '{}'), count(*)
        into v_touched, v_lapsed from gone;
    end if;

    perform public.refresh_listing_badges(coalesce(v_touched, '{}'));
    return jsonb_build_object('renewed', v_renewed, 'lapsed', v_lapsed);
end $$;

-- Rollback: rerun the two functions as 0043 (sync_source_badges) and 0044 (sync_facility_badges)
-- define them, without `distinct on` and its `order by`. No data changes to undo.
