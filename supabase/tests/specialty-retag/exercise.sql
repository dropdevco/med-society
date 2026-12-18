-- Checks for 0076 after it has been applied (twice) to the rows in stubs.sql.
-- Every line prints "<label> | t"; run.sh fails on any "f" or empty value.
-- Arrays are compared with "=", so order counts: specialty[1] is the main
-- specialty (icon, map pin, ranking). It changes only where 'general' was
-- first and is dropped, or where the row had no specialty; run.sh checks that
-- the preview lists exactly those rows.
\pset format unaligned
\pset tuples_only on
\pset fieldsep ' | '
create function pg_temp.spec(p int) returns text[] language sql as $$
    select specialty from public.providers where id = ('00000000-0000-0000-0000-0000000000' || lpad(p::text, 2, '0'))::uuid $$;

select 'doctoralia: pure neumólogo loses general', pg_temp.spec(1) = '{thoracic_pulmonology}';
select 'doctoralia: neumólogo who is also médico general keeps it, general first', pg_temp.spec(2) = '{general,thoracic_pulmonology}';
select 'doctoralia: a clinic keeps general and its order', pg_temp.spec(3) = '{general,urgent_care,thoracic_pulmonology}';
select 'doctoralia: chest surgeon filed as cardiology gains the key', pg_temp.spec(4) = '{cardiology,thoracic_pulmonology}';
select 'doctoralia: an internist is untouched', pg_temp.spec(5) = '{general}';
select 'doctoralia: a hospital stays urgent care first', pg_temp.spec(6) = '{urgent_care,general,thoracic_pulmonology}';
select 'doctoralia: cardiovascular y torácico surgeon stays cardiology (as load.ts maps it)', pg_temp.spec(7) = '{cardiology}';
select 'doctoralia: dropped general is replaced in place', pg_temp.spec(8) = '{thoracic_pulmonology,pediatrics}';
select 'doctoralia: matched by specialization text only, loses general', pg_temp.spec(9) = '{thoracic_pulmonology}';
select 'doctoralia: lung plus pediatrics keeps general first', pg_temp.spec(10) = '{general,pediatrics,thoracic_pulmonology}';
select 'doctoralia: mapped_specialties replaces general in place',
    (select mapped_specialties from public.doctoralia_doctors where doctoralia_id = 'd8') = '{thoracic_pulmonology,pediatrics}';
select 'doctoralia: mapped_specialties follows',
    (select mapped_specialties from public.doctoralia_doctors where doctoralia_id = 'd1') = '{thoracic_pulmonology}';
select 'doctoralia: mapped_specialties keeps its order',
    (select mapped_specialties from public.doctoralia_doctors where doctoralia_id = 'd6') = '{urgent_care,general,thoracic_pulmonology}';
select 'doctoralia: untouched mapped_specialties stay',
    (select mapped_specialties from public.doctoralia_doctors where doctoralia_id = 'd5') = '{general}';
select 'doctoralia: cardiovascular surgeon mapped_specialties stay',
    (select mapped_specialties from public.doctoralia_doctors where doctoralia_id = 'd7') = '{cardiology}';
select 'name: Clínica del Pulmón', pg_temp.spec(11) = '{thoracic_pulmonology}';
select 'name: Gastro Health (kind clinic)', pg_temp.spec(12) = '{gastroenterology}';
select 'name: Gastronomía (kind clinic) is not GI', pg_temp.spec(13) = '{general}';
select 'name: a hospital (kind clinic) stays urgent care first and gains the key', pg_temp.spec(14) = '{urgent_care,thoracic_pulmonology}';
select 'name: Endoscopy Center (kind clinic)', pg_temp.spec(15) = '{gastroenterology}';
select 'name: urgent care + general hospital (kind clinic) does not become primary care first', pg_temp.spec(16) = '{urgent_care,general,thoracic_pulmonology}';
select 'name: a recovery house (kind stay) is untouched', pg_temp.spec(17) = '{general}';
select 'name: a listing with no specialty gains the key', pg_temp.spec(18) = '{thoracic_pulmonology}';
select 'name: general plus pediatrics keeps general first', pg_temp.spec(19) = '{general,pediatrics,thoracic_pulmonology}';
select 'search: internal medicine + gastroenterologist (kind clinic)',pg_temp.spec(21) = '{gastroenterology}';
select 'search: family medicine + pulmonologist', pg_temp.spec(22) = '{thoracic_pulmonology}';
select 'search: family medicine + pediatrician stays primary care', pg_temp.spec(23) = '{general}';
select 'search: a row that is not plain general is left alone', pg_temp.spec(24) = '{cardiology}';
select 'search: a recovery house (kind stay) is untouched', pg_temp.spec(25) = '{general}';
select 'search: a Doctoralia-linked listing is left to rule 1', pg_temp.spec(26) = '{general}';
select 'self-listed rows are never touched', pg_temp.spec(31) = '{general}';
select 'log: one row per changed listing', (select count(*) from public.specialty_retag_0076) = 17;
select 'log: holds the value before the first run',
    (select old_specialty from public.specialty_retag_0076 where provider_id = '00000000-0000-0000-0000-000000000001') = '{general}';
select 'log: anon cannot read it', not has_table_privilege('anon', 'public.specialty_retag_0076', 'select');

-- The rollback written at the end of 0076 restores every row exactly.
update public.providers p set specialty = l.old_specialty
from public.specialty_retag_0076 l where l.provider_id = p.id;
update public.doctoralia_doctors d set mapped_specialties = l.old_mapped
from public.specialty_retag_0076 l where l.provider_id = d.provider_id and l.old_mapped is not null;
select 'rollback: pure neumólogo is general again', pg_temp.spec(1) = '{general}';
select 'rollback: chest surgeon is cardiology again', pg_temp.spec(4) = '{cardiology}';
select 'rollback: Gastro Health is general again', pg_temp.spec(12) = '{general}';
select 'rollback: hospital order restored', pg_temp.spec(16) = '{urgent_care,general}';
select 'rollback: mapped_specialties restored',
    (select mapped_specialties from public.doctoralia_doctors where doctoralia_id = 'd4') = '{cardiology}';
