-- 0076: re-tag live listings that are lung or GI specialists but are filed as primary care.
--
-- 0070 added 'thoracic_pulmonology' but re-tagged no rows ("re-tag listings
-- only after the app that knows the key is deployed"). It is deployed, so every
-- neumólogo and chest surgeon loaded before it is still 'general', which the
-- site shows as Primary & Family Care: a patient who filters for lung care
-- never sees them. Google listings imported after 0028 with a GI or lung name,
-- or found only by the San Diego 'gastroenterologist' / 'endoscopy center' /
-- 'pulmonologist' searches, ended in 'general' too (fixed for new imports in
-- scripts/doctoralia/googleSpecialty.ts and sweep-targets.ts).
--
-- Rules (same shape as 0019 and 0028):
--   1. Doctoralia: add 'thoracic_pulmonology' where Doctoralia lists the
--      entity under a lung or chest-surgery slug or label. Drop 'general' only
--      from individual doctors whose every specialization is one of those.
--      "Cirujano cardiovascular y torácico" is not one of them: the importer
--      files that slug as cardiology only (scripts/doctoralia/specialties.ts),
--      and the next load.ts run would undo the key.
--   2. Google listings, by name (the stems googleSpecialty.ts uses): add the
--      key. Drop 'general' only when it was the row's one specialty.
--   3. Google listings in San Diego still exactly ['general'] that rule 2 did
--      not touch and that a GI or lung search found: that key, GI first (the
--      order the sweep runs them in).
-- Rules 2 and 3 skip recovery houses (kind = 'stay'): a stay is not a doctor.
-- They do include clinics (kind = 'clinic'): 0049 marked most Google listings
-- as clinics, and a GI or lung clinic belongs under its specialty too.
-- Self-listed and admin-added listings (source not 'google', no Doctoralia
-- link) are never touched: their owners chose their specialties.
--
-- Order is kept. specialty[1] is the listing's main specialty (icon, map pin,
-- schema.org type, clinic grouping, "focused" ranking). When 'general' is kept,
-- the key goes at the end and the main specialty does not change. When
-- 'general' is dropped, the key takes its place, so the main specialty changes
-- wherever 'general' was first. That happens in two cases:
--   - a listing that was only primary care (rules 1, 2 and 3) now leads with
--     its specialty, as the importer files it;
--   - a rule-1 doctor whose every Doctoralia specialization is lung or chest
--     surgery, filed as primary care plus something else, also leads with the
--     lung key: {general,pediatrics} becomes {thoracic_pulmonology,pediatrics}.
--     Primary care was never true for them, so it does not stay first.
-- A listing with no specialty at all that gains a key also gets a main
-- specialty for the first time. The preview at the end lists all of these.
--
-- Every change is logged in specialty_retag_0076 (old and new values), so it
-- can be undone exactly; see the rollback at the end. Safe to run twice: the
-- second run finds nothing to change.

create table if not exists public.specialty_retag_0076 (
    provider_id         uuid primary key,
    old_specialty       text[] not null,
    new_specialty       text[] not null,
    old_mapped          text[],
    rule                text not null,
    retagged_at         timestamptz not null default now()
);
alter table public.specialty_retag_0076 enable row level security;  -- no policies: server only
revoke all on public.specialty_retag_0076 from anon, authenticated;

-- old with keys added, order kept (see the header). Session-local.
create or replace function pg_temp.retag_merge_0076(old text[], keys text[], drop_general boolean)
returns text[] language sql immutable as $$
    with a as (
        select coalesce(array_agg(k order by k), '{}'::text[]) as added
        from unnest(keys) k
        where not (k = any(coalesce(old, '{}'::text[])))
    ), p as (
        select case when drop_general then array_position(old, 'general') end as i
    )
    select case when p.i is null then coalesce(old, '{}'::text[]) || a.added
                else array_remove(old[1:p.i - 1], 'general') || a.added || array_remove(old[p.i + 1:], 'general')
           end
    from a, p
$$;

drop table if exists pg_temp.retag_0076;
create temporary table retag_0076 (
    provider_id  uuid not null,
    key          text not null,
    drop_general boolean not null,
    rule         text not null
);

-- 1. Doctoralia. A specialization counts when it names lung or chest surgery
--    and is not the cardiovascular-and-thoracic surgeon (filed as cardiology).
insert into retag_0076
select d.provider_id, 'thoracic_pulmonology',
       d.entity_type = 'doctor'
         and cardinality(d.specializations) > 0
         and not exists (select 1 from unnest(d.specializations) s
                         where not (s ~* '(neum[oó]log|t[oó]rax|tor[aá]cic)' and s !~* 'cardiovascular')),
       'doctoralia'
from public.doctoralia_doctors d
where d.provider_id is not null
  and (d.found_under_slugs && array['neumologo', 'neumologo-pediatra', 'cirujano-toracico', 'clinicas/neumologia']
       or exists (select 1 from unnest(d.specializations) s
                  where s ~* '(neum[oó]log|t[oó]rax|tor[aá]cic)' and s !~* 'cardiovascular'));

-- 2. Google listings by name. "gastro" only as a whole word ("Gastronomía" is a restaurant).
insert into retag_0076
select p.id, r.key, p.specialty = array['general']::text[], 'name'
from public.providers p
cross join (values
    ('thoracic_pulmonology', '(neum[oó]log|pulm[oó]n|\mlungs?\M|\mt[oó]rax\M|tor[aá]cic|thoracic surg)'),
    ('gastroenterology',     '(gastroenterol|\mgastro\M|digestiv|endosc[oó]p|colonosc[oó]p)')
) as r(key, pattern)
where p.source = 'google'
  and p."doctoraliaId" is null
  and p.kind is distinct from 'stay'
  and p.name ~* r.pattern;

-- 3. San Diego searches (the staging table only exists where the sweep ran).
do $$
begin
    if to_regclass('public.google_places_san_diego') is null then return; end if;
    insert into retag_0076
    select p.id,
           case when exists (select 1 from unnest(g.found_via) q where q ~* '^(gastroenterologist|endoscopy center) in ')
                then 'gastroenterology' else 'thoracic_pulmonology' end,
           true, 'search'
    from public.providers p
    join public.google_places_san_diego g on g.place_id = p."googlePlaceId"
    where p.source = 'google'
      and p."doctoraliaId" is null  -- as rule 2: a Doctoralia link means rule 1 governs
      and p.kind is distinct from 'stay'
      and p.specialty = array['general']::text[]
      and not exists (select 1 from retag_0076 t where t.provider_id = p.id)
      and exists (select 1 from unnest(g.found_via) q where q ~* '^(gastroenterologist|endoscopy center|pulmonologist) in ');
end $$;

-- New value per listing; rows that would not change are left out.
drop table if exists pg_temp.retag_new_0076;
create temporary table retag_new_0076 as
select p.id as provider_id,
       p.specialty as old_specialty,
       pg_temp.retag_merge_0076(p.specialty, t.keys, t.drop_general) as new_specialty,
       t.rules,
       t.keys,
       t.drop_general
from public.providers p
join (select provider_id, array_agg(distinct key) as keys, bool_or(drop_general) as drop_general,
             string_agg(distinct rule, ',') as rules
      from retag_0076 group by provider_id) t on t.provider_id = p.id;
delete from retag_new_0076 where old_specialty = new_specialty;

insert into public.specialty_retag_0076 (provider_id, old_specialty, new_specialty, old_mapped, rule)
select n.provider_id, n.old_specialty, n.new_specialty,
       (select d.mapped_specialties from public.doctoralia_doctors d where d.provider_id = n.provider_id limit 1),
       n.rules
from retag_new_0076 n
on conflict (provider_id) do nothing;

update public.providers p
set specialty = n.new_specialty
from retag_new_0076 n
where n.provider_id = p.id;

-- Keep Doctoralia's staged projection in step with the listing. This does not
-- last for doctors matched only by their specialization text: load.ts rewrites
-- mapped_specialties from mapSpecialties(found_under_slugs) on every stage run,
-- so their next re-sync drops the key there again. providers.specialty is set
-- on insert only, so the public listing keeps the key either way.
update public.doctoralia_doctors d
set mapped_specialties = pg_temp.retag_merge_0076(d.mapped_specialties, n.keys, n.drop_general),
    updated_at = now()
from retag_new_0076 n
where n.provider_id = d.provider_id
  and n.rules like '%doctoralia%';

drop table retag_new_0076;
drop table retag_0076;
drop function pg_temp.retag_merge_0076(text[], text[], boolean);

-- Preview without changing anything (run before applying; read-only). It lists
-- every listing whose MAIN specialty (specialty[1]) the migration changes:
--   - Google listings (rules 2 and 3) that were only primary care, or had no
--     specialty and match by name;
--   - Doctoralia-matched listings (rule 1) with no specialty, or that lead
--     with 'general' and belong to a doctor whose every specialization is lung
--     or chest surgery. This includes doctors filed as primary care plus
--     another specialty: {general,pediatrics} -> {thoracic_pulmonology,pediatrics}.
-- Its row count equals the rows specialty_retag_0076 will log with
-- old_specialty[1] distinct from new_specialty[1]. Every other changed row
-- only gains the key at the end, behind the main specialty it already had.
-- Run preview A where public.google_places_san_diego exists, preview B where
-- it does not (B is A without rule 3). supabase/tests/specialty-retag/run.sh
-- runs both, exactly as written here, and compares them with the log.
-- preview A begin
--   select p.id, p.name, p.source, p.specialty from public.providers p
--   where (   (p.source = 'google' and p."doctoraliaId" is null and p.kind is distinct from 'stay'
--              and (   (coalesce(cardinality(p.specialty), 0) = 0 or p.specialty = array['general']::text[])
--                      and p.name ~* '(neum[oó]log|pulm[oó]n|\mlungs?\M|\mt[oó]rax\M|tor[aá]cic|thoracic surg|gastroenterol|\mgastro\M|digestiv|endosc[oó]p|colonosc[oó]p)'
--                   or p.specialty = array['general']::text[]
--                      and p."googlePlaceId" in (select g.place_id from public.google_places_san_diego g
--                                               where exists (select 1 from unnest(g.found_via) q
--                                                             where q ~* '^(gastroenterologist|endoscopy center|pulmonologist) in '))))
--          or p.id in (select d.provider_id from public.doctoralia_doctors d
--                      where (   d.found_under_slugs && array['neumologo', 'neumologo-pediatra', 'cirujano-toracico', 'clinicas/neumologia']
--                             or exists (select 1 from unnest(d.specializations) s
--                                        where s ~* '(neum[oó]log|t[oó]rax|tor[aá]cic)' and s !~* 'cardiovascular'))
--                        and (   coalesce(cardinality(p.specialty), 0) = 0
--                             or p.specialty[1] = 'general'
--                                and d.entity_type = 'doctor'
--                                and cardinality(d.specializations) > 0
--                                and not exists (select 1 from unnest(d.specializations) s
--                                                where not (s ~* '(neum[oó]log|t[oó]rax|tor[aá]cic)' and s !~* 'cardiovascular')))))
--   order by p.name;
-- preview A end
-- preview B begin
--   select p.id, p.name, p.source, p.specialty from public.providers p
--   where (   (p.source = 'google' and p."doctoraliaId" is null and p.kind is distinct from 'stay'
--              and (coalesce(cardinality(p.specialty), 0) = 0 or p.specialty = array['general']::text[])
--              and p.name ~* '(neum[oó]log|pulm[oó]n|\mlungs?\M|\mt[oó]rax\M|tor[aá]cic|thoracic surg|gastroenterol|\mgastro\M|digestiv|endosc[oó]p|colonosc[oó]p)')
--          or p.id in (select d.provider_id from public.doctoralia_doctors d
--                      where (   d.found_under_slugs && array['neumologo', 'neumologo-pediatra', 'cirujano-toracico', 'clinicas/neumologia']
--                             or exists (select 1 from unnest(d.specializations) s
--                                        where s ~* '(neum[oó]log|t[oó]rax|tor[aá]cic)' and s !~* 'cardiovascular'))
--                        and (   coalesce(cardinality(p.specialty), 0) = 0
--                             or p.specialty[1] = 'general'
--                                and d.entity_type = 'doctor'
--                                and cardinality(d.specializations) > 0
--                                and not exists (select 1 from unnest(d.specializations) s
--                                                where not (s ~* '(neum[oó]log|t[oó]rax|tor[aá]cic)' and s !~* 'cardiovascular')))))
--   order by p.name;
-- preview B end
--
-- Rollback (exact, from the log):
--   update public.providers p set specialty = l.old_specialty
--   from public.specialty_retag_0076 l where l.provider_id = p.id;
--   update public.doctoralia_doctors d set mapped_specialties = l.old_mapped
--   from public.specialty_retag_0076 l where l.provider_id = d.provider_id and l.old_mapped is not null;
--   drop table public.specialty_retag_0076;
