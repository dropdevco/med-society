/**
 * Specialty rules for Google-only businesses (scripts/doctoralia/googleSpecialty.ts).
 * A specialist must not be filed as 'general', which patients see as primary
 * care. Synthetic names only; no env, no network.
 *   npx tsx scripts/google-specialty-selftest.ts
 */
import { classifySpanish, classifyUs, queryInfoMap, refineGeneral, specialistsIn } from './doctoralia/googleSpecialty';
import { buildStaticQueries, classifyEnglish, resolveTarget } from './doctoralia/sweep-targets';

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
    // Same stem list as classifyEnglish and the 0076 migration.
    ['Colonoscopía Juárez', ['doctor'], ['gastroenterology']],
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
// way promote-google.ts builds the map (queryInfoMap) and sweep.ts appends to found_via.
const sdQueries = buildStaticQueries(resolveTarget(['--target=san-diego']));
const sdMap = queryInfoMap(sdQueries);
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
    // 'general surgeon' is a specialty of its own now, so as the first specific search it wins (it used to be primary care, which a pulmonologist search beat).
    ['John Smith, MD', foundVia(PULM, GS), ['general_surgery']],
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
    // The searches that run in every town (pediatrician, OB-GYN, psychologist,
    // urgent care) are ones a family practice often turns up in. They must not
    // move a primary-care hit out of primary care; only specialist searches can.
    ['Maria Lopez, MD', foundVia('family medicine doctor in Chula Vista, CA', 'pediatrician in Chula Vista, CA'), ['general']],
    ['Maria Lopez, MD', foundVia(PCP, 'urgent care in San Diego, CA'), ['general']],
    ['Maria Lopez, MD', foundVia('family medicine doctor in National City, CA', 'gynecologist OB-GYN in National City, CA'), ['general']],
    ['Maria Lopez, MD', foundVia(FM, 'psychologist in San Diego, CA'), ['general']],
    ['Maria Lopez, MD', foundVia(FM, 'pediatrician in San Diego, CA', 'urgent care in San Diego, CA'), ['general']],
    // A town-wide search in between does not stop a later specialist search from winning.
    ['John Smith, MD', foundVia(FM, 'pediatrician in San Diego, CA', CARD), ['cardiology']],
    ['John Smith, MD', foundVia(FM, 'urgent care in San Diego, CA', GI), ['gastroenterology']],
    // On their own, or first, the town-wide searches still give their key, as on main.
    ['Maria Lopez, MD', foundVia('pediatrician in San Diego, CA'), ['pediatrics']],
    ['Maria Lopez, MD', foundVia('urgent care in San Diego, CA'), ['urgent_care']],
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

// The query table itself carries the specialist key (it used to say 'general'
// and relied on refineGeneral to fix it up).
for (const [text, want] of [[GI, 'gastroenterology'], [ENDO, 'gastroenterology'], [PULM, 'thoracic_pulmonology']] as const) {
    const got = sdMap.get(text)?.specialty ?? [];
    check(`query table: ${text.split(' in ')[0]} → ${want}`, same(got, [want]), got);
}
// No query that names a GI or lung specialist is filed as primary care.
for (const q of sdQueries) {
    if (!/gastro|endoscop|pulmon/.test(q.text)) continue;
    check(`query table: "${q.text}" is not primary care`, !(q.specialty ?? []).includes('general'), q.specialty);
}

// classifyEnglish (US names) now knows gastroenterology on its own.
const english: [string, string[], string[]][] = [
    ['Gastro Health', ['doctor'], ['gastroenterology']],
    ['San Diego Digestive Health', ['doctor'], ['gastroenterology']],
    ['Coastal Endoscopy Center', ['doctor'], ['gastroenterology']],
    ['South Bay Colonoscopy', ['doctor'], ['gastroenterology']],
    ['Digestive Health & Urgent Care', ['doctor'], ['gastroenterology', 'urgent_care']],
    ['Pulmonary Associates', ['doctor'], ['thoracic_pulmonology']],
    // No false hits.
    ['Gastronomy Kitchen Clinic', ['doctor'], []],
    ['Family Medicine Clinic', ['doctor'], []],
];
for (const [name, types, want] of english) {
    const got = classifyEnglish(types, name);
    check(`classifyEnglish: ${name} → ${want.join(', ') || '(nothing)'}`, same(got, want), got);
}
// Through the importer's US entry point, a GI name beats a primary-care search.
check('classifyUs: Coastal Endoscopy Center via [family medicine doctor] → gastroenterology',
    same(classifyUs(['doctor'], 'Coastal Endoscopy Center', foundVia(FM), sdMap), ['gastroenterology']));

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
