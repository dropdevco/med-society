-- Checks for 0074 after it has been applied (twice) to the rows in stubs.sql.
-- Every line prints "<label> | t"; run.sh fails on any "f" or empty value.
\pset format unaligned
\pset tuples_only on
\pset fieldsep ' | '
create function pg_temp.spec(p int) returns text[] language sql as $$
    select specialty from public.providers where id = ('00000000-0000-0000-0000-0000000000' || lpad(p::text, 2, '0'))::uuid $$;

select 'doctoralia: pure neumólogo loses general', pg_temp.spec(1) = '{thoracic_pulmonology}';
select 'doctoralia: neumólogo who is also médico general keeps it', pg_temp.spec(2) = '{general,thoracic_pulmonology}';
select 'doctoralia: a clinic keeps general', pg_temp.spec(3) = '{general,thoracic_pulmonology,urgent_care}';
select 'doctoralia: chest surgeon filed as cardiology gains the key', pg_temp.spec(4) = '{cardiology,thoracic_pulmonology}';
select 'doctoralia: an internist is untouched', pg_temp.spec(5) = '{general}';
select 'doctoralia: mapped_specialties follows',
    (select mapped_specialties from public.doctoralia_doctors where doctoralia_id = 'd1') = '{thoracic_pulmonology}';
select 'doctoralia: untouched mapped_specialties stay',
    (select mapped_specialties from public.doctoralia_doctors where doctoralia_id = 'd5') = '{general}';
select 'name: Clínica del Pulmón', pg_temp.spec(11) = '{thoracic_pulmonology}';
select 'name: Gastro Health', pg_temp.spec(12) = '{gastroenterology}';
select 'name: Gastronomía is not GI', pg_temp.spec(13) = '{general}';
select 'name: a hospital keeps urgent care and gains the key', pg_temp.spec(14) = '{thoracic_pulmonology,urgent_care}';
select 'name: Endoscopy Center', pg_temp.spec(15) = '{gastroenterology}';
select 'search: internal medicine + gastroenterologist', pg_temp.spec(21) = '{gastroenterology}';
select 'search: family medicine + pulmonologist', pg_temp.spec(22) = '{thoracic_pulmonology}';
select 'search: family medicine + pediatrician stays primary care', pg_temp.spec(23) = '{general}';
select 'search: a row that is not plain general is left alone', pg_temp.spec(24) = '{cardiology}';
select 'self-listed rows are never touched', pg_temp.spec(31) = '{general}';
select 'log: one row per changed listing', (select count(*) from public.specialty_retag_0074) = 10;
select 'log: holds the value before the first run',
    (select old_specialty from public.specialty_retag_0074 where provider_id = '00000000-0000-0000-0000-000000000001') = '{general}';
select 'log: anon cannot read it', not has_table_privilege('anon', 'public.specialty_retag_0074', 'select');

-- The rollback written at the end of 0074 restores every row exactly.
update public.providers p set specialty = l.old_specialty
from public.specialty_retag_0074 l where l.provider_id = p.id;
update public.doctoralia_doctors d set mapped_specialties = l.old_mapped
from public.specialty_retag_0074 l where l.provider_id = d.provider_id and l.old_mapped is not null;
select 'rollback: pure neumólogo is general again', pg_temp.spec(1) = '{general}';
select 'rollback: chest surgeon is cardiology again', pg_temp.spec(4) = '{cardiology}';
select 'rollback: Gastro Health is general again', pg_temp.spec(12) = '{general}';
select 'rollback: mapped_specialties restored',
    (select mapped_specialties from public.doctoralia_doctors where doctoralia_id = 'd4') = '{cardiology}';
