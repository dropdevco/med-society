/**
 * Specialty rules for Google-only businesses (scripts/doctoralia/googleSpecialty.ts).
 * A specialist must not be filed as 'general', which patients see as primary
 * care. Synthetic names only; no env, no network.
 *   npx tsx scripts/google-specialty-selftest.ts
 */
import { classifySpanish, classifyUs, refineGeneral, specialistsIn, type QueryInfo } from './doctoralia/googleSpecialty';
import { buildStaticQueries, resolveTarget } from './doctoralia/sweep-targets';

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

// US side end to end: classifyUs is what promote-google.ts runs for --target=san-diego.
// The query map and the found_via order come from the real static query list, the
// way promote-google.ts builds the map and sweep.ts appends to found_via.
const sdQueries = buildStaticQueries(resolveTarget(['--target=san-diego']));
const sdMap = new Map<string, QueryInfo>(
    sdQueries.map((q) => [q.text, { specialty: q.specialty ?? [], generic: !!q.generic }]),
);
const sdOrder = sdQueries.map((q) => q.text);
const foundVia = (...texts: string[]) => {
    for (const t of texts) if (!sdMap.has(t)) throw new Error(`not a san-diego static query: ${t}`);
    return [...texts].sort((a, b) => sdOrder.indexOf(a) - sdOrder.indexOf(b));
};
const IM = 'internal medicine doctor in San Diego, CA';
const GS = 'general surgeon in San Diego, CA';
const FM = 'family medicine doctor in San Diego, CA';
const PCP = 'primary care physician in San Diego, CA';
const GI = 'gastroenterologist in San Diego, CA';
const ENDO = 'endoscopy center in San Diego, CA';
const PULM = 'pulmonologist in San Diego, CA';
const CARD = 'cardiologist in San Diego, CA';
const CTS = 'cardiothoracic surgeon in San Diego, CA';
const ORTHO = 'orthopedic surgeon in San Diego, CA';
const PSY = 'psychiatrist in San Diego, CA';
check('san-diego query order: primary-care searches run before the specialist ones',
    sdOrder.indexOf(IM) < sdOrder.indexOf(GI) && sdOrder.indexOf(GS) < sdOrder.indexOf(PULM), [IM, GI, GS, PULM].map((t) => sdOrder.indexOf(t)));
const us: [string, string[], string[]][] = [
    // The reviewer's case: plain name, an internal-medicine hit first.
    ['John Smith, MD', foundVia(GI, IM), ['gastroenterology']],
    ['John Smith, MD', foundVia(PULM, GS), ['thoracic_pulmonology']],
    ['John Smith, MD', foundVia(PULM, FM, PCP, IM), ['thoracic_pulmonology']],
    ['John Smith, MD', foundVia(GI), ['gastroenterology']],
    ['John Smith, MD', foundVia(ENDO), ['gastroenterology']],
    // A later search that carries its own specialty wins over an earlier
    // primary-care one, and gives the same answer as that search alone.
    ['John Smith, MD', foundVia(CARD), ['cardiology']],
    ['John Smith, MD', foundVia(CARD, FM), ['cardiology']],
    ['John Smith, MD', foundVia(CARD, IM), ['cardiology']],
    ['John Smith, MD', foundVia(ORTHO, FM), ['orthopedics']],
    ['John Smith, MD', foundVia(PSY, PCP), ['mental_health']],
    ['John Smith, MD', foundVia(CTS), ['cardiology']],
    ['John Smith, MD', foundVia(CTS, IM), ['cardiology']],
    // Primary care with no specialist search stays primary care.
    ['John Smith, MD', foundVia(IM, FM), ['general']],
    ['John Smith, MD', [], ['general']],
    // The name still wins over the searches.
    ['San Diego Digestive Health', foundVia(PULM, IM), ['gastroenterology']],
];
for (const [name, via, want] of us) {
    const got = classifyUs(['doctor'], name, via, sdMap);
    check(`classifyUs: ${name} via [${via.map((t) => t.split(' in ')[0]).join(' → ')}] → ${want.join(', ')}`, same(got, want), got);
}

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
