-- Re-tag live listings that are lung or GI specialists but are filed as primary care.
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
--   2. Google listings, by name (the stems googleSpecialty.ts uses): add the
--      key. Drop 'general' only when it was the row's one specialty.
--   3. Google listings in San Diego still exactly ['general'] that rule 2 did
--      not touch and that a GI or lung search found: that key, GI first (the
--      order the sweep runs them in).
-- Self-listed and admin-added listings (source not 'google', no Doctoralia
-- link) are never touched: their owners chose their specialties.
--
-- Every change is logged in specialty_retag_0074 (old and new values), so it
-- can be undone exactly; see the rollback at the end. Safe to run twice: the
-- second run finds nothing to change.

create table if not exists public.specialty_retag_0074 (
    provider_id         uuid primary key,
    old_specialty       text[] not null,
    new_specialty       text[] not null,
    old_mapped          text[],
    rule                text not null,
    retagged_at         timestamptz not null default now()
);
alter table public.specialty_retag_0074 enable row level security;  -- no policies: server only
revoke all on public.specialty_retag_0074 from anon, authenticated;

drop table if exists pg_temp.retag_0074;
create temporary table retag_0074 (
    provider_id  uuid not null,
    key          text not null,
    drop_general boolean not null,
    rule         text not null
);

-- 1. Doctoralia.
insert into retag_0074
select d.provider_id, 'thoracic_pulmonology',
       d.entity_type = 'doctor'
         and cardinality(d.specializations) > 0
         and not exists (select 1 from unnest(d.specializations) s where s !~* '(neum[oó]log|t[oó]rax|tor[aá]cic)'),
       'doctoralia'
from public.doctoralia_doctors d
where d.provider_id is not null
  and (d.found_under_slugs && array['neumologo', 'neumologo-pediatra', 'cirujano-toracico', 'clinicas/neumologia']
       or exists (select 1 from unnest(d.specializations) s where s ~* '(neum[oó]log|t[oó]rax|tor[aá]cic)'));

-- 2. Google listings by name. "gastro" only as a whole word ("Gastronomía" is a restaurant).
insert into retag_0074
select p.id, r.key, p.specialty = array['general']::text[], 'name'
from public.providers p
cross join (values
    ('thoracic_pulmonology', '(neum[oó]log|pulm[oó]n|\mlungs?\M|\mt[oó]rax\M|tor[aá]cic|thoracic surg)'),
    ('gastroenterology',     '(gastroenterol|\mgastro\M|digestiv|endosc[oó]p|colonosc[oó]p)')
) as r(key, pattern)
where p.source = 'google'
  and p."doctoraliaId" is null
  and p.name ~* r.pattern;

-- 3. San Diego searches (the staging table only exists where the sweep ran).
do $$
begin
    if to_regclass('public.google_places_san_diego') is null then return; end if;
    insert into retag_0074
    select p.id,
           case when exists (select 1 from unnest(g.found_via) q where q ~* '^(gastroenterologist|endoscopy center) in ')
                then 'gastroenterology' else 'thoracic_pulmonology' end,
           true, 'search'
    from public.providers p
    join public.google_places_san_diego g on g.place_id = p."googlePlaceId"
    where p.source = 'google'
      and p.specialty = array['general']::text[]
      and not exists (select 1 from retag_0074 t where t.provider_id = p.id)
      and exists (select 1 from unnest(g.found_via) q where q ~* '^(gastroenterologist|endoscopy center|pulmonologist) in ');
end $$;

-- New value per listing; rows that would not change are left out.
drop table if exists pg_temp.retag_new_0074;
create temporary table retag_new_0074 as
select p.id as provider_id,
       p.specialty as old_specialty,
       array(select distinct k from unnest(
                 case when t.drop_general then array_remove(p.specialty, 'general') else p.specialty end
                 || t.keys) k order by k) as new_specialty,
       t.rules,
       t.keys,
       t.drop_general
from public.providers p
join (select provider_id, array_agg(distinct key) as keys, bool_or(drop_general) as drop_general,
             string_agg(distinct rule, ',') as rules
      from retag_0074 group by provider_id) t on t.provider_id = p.id;
delete from retag_new_0074 where old_specialty @> new_specialty and new_specialty @> old_specialty;

insert into public.specialty_retag_0074 (provider_id, old_specialty, new_specialty, old_mapped, rule)
select n.provider_id, n.old_specialty, n.new_specialty,
       (select d.mapped_specialties from public.doctoralia_doctors d where d.provider_id = n.provider_id limit 1),
       n.rules
from retag_new_0074 n
on conflict (provider_id) do nothing;

update public.providers p
set specialty = n.new_specialty
from retag_new_0074 n
where n.provider_id = p.id;

-- Keep Doctoralia's projection in step, so a re-sync does not undo rule 1.
update public.doctoralia_doctors d
set mapped_specialties = array(select distinct k from unnest(
        case when n.drop_general then array_remove(d.mapped_specialties, 'general') else d.mapped_specialties end
        || n.keys) k order by k),
    updated_at = now()
from retag_new_0074 n
where n.provider_id = d.provider_id
  and n.rules like '%doctoralia%';

drop table retag_new_0074;
drop table retag_0074;

-- Preview without changing anything (run before applying; read-only):
--   select p.id, p.name, p.source, p.specialty from public.providers p
--   where p.specialty = array['general']::text[]
--     and (p.name ~* '(neum[oó]log|pulm[oó]n|\mlungs?\M|\mt[oó]rax\M|tor[aá]cic|thoracic surg|gastroenterol|\mgastro\M|digestiv|endosc[oó]p|colonosc[oó]p)'
--          or p.id in (select provider_id from public.doctoralia_doctors
--                      where found_under_slugs && array['neumologo', 'neumologo-pediatra', 'cirujano-toracico', 'clinicas/neumologia']))
--   order by p.name;
--
-- Rollback (exact, from the log):
--   update public.providers p set specialty = l.old_specialty
--   from public.specialty_retag_0074 l where l.provider_id = p.id;
--   update public.doctoralia_doctors d set mapped_specialties = l.old_mapped
--   from public.specialty_retag_0074 l where l.provider_id = d.provider_id and l.old_mapped is not null;
--   drop table public.specialty_retag_0074;
