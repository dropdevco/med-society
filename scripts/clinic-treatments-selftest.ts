/**
 * A clinic's "What its doctors offer" names each service once, in the
 * visitor's language. It used to be built from `serviceNames` (Spanish and
 * English names together), so both sites showed every service twice.
 *   npx tsx scripts/clinic-treatments-selftest.ts
 */
import { readFileSync } from 'node:fs';
import { clinicTreatments, serviceLabel } from '../src/utils/clinicTreatments';
import type { ProviderService } from '../src/types/provider';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const cleaning: ProviderService = { name: 'Limpieza dental', nameEn: 'Dental cleaning' };
const implant: ProviderService = { name: 'Implante dental', nameEn: 'Dental implant' };
const crown: ProviderService = { name: 'Corona' }; // not translated yet
const doctors = [
    { services: [cleaning, implant] },
    { services: [cleaning, crown] },
    { services: [cleaning] },
];

// Synthetic roster, the shape provider_team gave: what the old code listed.
const oldList = [...new Set(doctors.flatMap((d) => d.services.flatMap((s) => [s.name, s.nameEn].filter(Boolean))))];
check('the old serviceNames list mixed both languages (the bug)', oldList.includes('Limpieza dental') && oldList.includes('Dental cleaning'), oldList);

const en = clinicTreatments(doctors, 'en');
const es = clinicTreatments(doctors, 'es');
check('English site: English names, most common first, untranslated kept as published',
    same(en, ['Dental cleaning', 'Corona', 'Dental implant']), en);
check('Spanish site: Spanish names only', same(es, ['Limpieza dental', 'Corona', 'Implante dental']), es);
check('no Spanish name on the English site when a translation exists', !en.includes('Limpieza dental') && !en.includes('Implante dental'), en);
check('no English name on the Spanish site', !es.some((s) => s.startsWith('Dental ')), es);
check('each service once per language', en.length === 3 && es.length === 3, { en, es });
check('regional English (en-US) counts as English', same(clinicTreatments(doctors, 'en-US'), en));

// A doctor listing one service twice, spelled alike, counts once.
const twice = clinicTreatments([
    { services: [{ name: 'Corona' }, { name: ' corona ' }] },
    { services: [{ name: 'Resina' }] },
    { services: [{ name: 'Resina' }] },
], 'es');
check('same service twice on one doctor counts once', same(twice, ['Resina', 'Corona']), twice);

// Nothing to show: no services, null, broken rows.
check('no doctors: empty', clinicTreatments([], 'en').length === 0);
check('null / missing / broken services are skipped', same(clinicTreatments([
    { services: null }, { services: undefined },
    { services: [{ name: '' }, { name: '   ', nameEn: '  ' }, null as unknown as ProviderService] },
], 'en'), []));
check('blank English translation falls back to the published name', serviceLabel({ name: 'Corona', nameEn: ' ' }, 'en') === 'Corona');

// The page uses this helper, not the mixed serviceNames list.
const view = readFileSync('src/components/provider/ClinicView.tsx', 'utf8');
check('ClinicView builds the list with clinicTreatments', /clinicTreatments\(/.test(view));
check('ClinicView no longer reads serviceNames', !/\.serviceNames\b/.test(view));
check('ClinicView passes the site language', /clinicTreatments\([^;]*\blang\b/.test(view));

if (failures) { console.log(`\n${failures} failing`); process.exit(1); }
console.log('\nclinic treatments: all passing');
