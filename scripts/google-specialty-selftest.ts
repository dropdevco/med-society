/**
 * Specialty rules for Google-only businesses (scripts/doctoralia/googleSpecialty.ts).
 * A specialist must not be filed as 'general', which patients see as primary
 * care. Synthetic names only; no env, no network.
 *   npx tsx scripts/google-specialty-selftest.ts
 */
import { classifySpanish, refineGeneral, specialistsIn } from './doctoralia/googleSpecialty';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};
const same = (a: readonly string[], b: readonly string[]) => [...a].sort().join() === [...b].sort().join();

// Mexican side: name → specialty.
const spanish: [string, string[], string[]][] = [
    ['Gastroenterología Integral', ['doctor'], ['gastroenterology']],
    ['Dr. Pérez Gastroenterólogo', ['doctor'], ['gastroenterology']],
    ['Centro de Enfermedades Digestivas', ['doctor'], ['gastroenterology']],
    ['Neumología y Cirugía de Tórax', ['doctor'], ['thoracic_pulmonology']],
    ['Clínica del Pulmón', ['doctor'], ['thoracic_pulmonology']],
    ['Consultorio de Neurología', ['doctor'], ['neurology']],
    ['Otorrinolaringólogo Dra. Ruiz', ['doctor'], ['otolaryngology']],
    // Unchanged behaviour.
    ['Consultorio Médico Familiar', ['doctor'], ['general']],
    ['Laboratorio Clínico Central', ['health'], ['general']],
    ['Clínica Dental Sonrisa', ['dentist'], ['dentist']],
    ['Psicóloga Ana López', ['doctor'], ['mental_health']],
    ['Hospital General', ['hospital'], ['urgent_care']],
    ['Cardiología Pediátrica', ['doctor'], ['cardiology', 'pediatrics']],
    ['Gastroenterología Pediátrica', ['doctor'], ['gastroenterology', 'pediatrics']],
];
for (const [name, types, want] of spanish) {
    const got = classifySpanish(types, name);
    check(`classifySpanish: ${name} → ${want.join(', ')}`, same(got, want), got);
}

// US side: a static query that carries 'general' but names a specialist.
check('refineGeneral: gastroenterologist query', same(refineGeneral(['general'], 'gastroenterologist'), ['gastroenterology']));
check('refineGeneral: pulmonologist query', same(refineGeneral(['general'], 'pulmonologist'), ['thoracic_pulmonology']));
check('refineGeneral: primary care query stays general', same(refineGeneral(['general'], 'primary care physician'), ['general']));
check('refineGeneral: internal medicine stays general', same(refineGeneral(['general'], 'internal medicine doctor'), ['general']));
check('refineGeneral: a specific key is never replaced',
    same(refineGeneral(['cardiology'], 'cardiothoracic surgeon'), ['cardiology']));
check('refineGeneral: first text that names a specialist wins',
    same(refineGeneral(['general'], 'medical clinic', 'Digestive Health Center'), ['gastroenterology']));

// English names classifyEnglish misses.
check('specialistsIn: San Diego Digestive Health', same(specialistsIn('San Diego Digestive Health'), ['gastroenterology']));
check('specialistsIn: Pulmonary Associates', same(specialistsIn('Pulmonary Associates'), ['thoracic_pulmonology']));
// No false hits on ordinary names.
for (const name of ['Family Medicine Clinic', 'Gastronomía Tijuana Café', 'Sharp Rees-Stealy', 'Clínica San José']) {
    check(`specialistsIn: nothing in "${name}"`, specialistsIn(name).length === 0, specialistsIn(name));
}

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
