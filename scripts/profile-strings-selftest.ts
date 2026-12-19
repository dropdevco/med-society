/**
 * Every string a doctor's profile prints exists in English and Spanish.
 *
 * A `t('some.key', { defaultValue: '…' })` whose key is in neither locale
 * file prints the English default on the Spanish site with no warning. That is
 * how the insurance section (heading, "+N more", the coverage note) stayed
 * English for Spanish readers. This reads every component in
 * src/components/provider and fails on any literal key missing from either
 * locale.
 *   npx tsx scripts/profile-strings-selftest.ts
 */
import { readFileSync, readdirSync } from 'node:fs';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};

type Tree = { [k: string]: string | Tree };
const en = JSON.parse(readFileSync('src/i18n/locales/en.json', 'utf8')) as Tree;
const es = JSON.parse(readFileSync('src/i18n/locales/es.json', 'utf8')) as Tree;

const get = (tree: Tree, key: string): unknown =>
    key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Tree)[part] : undefined), tree);
// i18next plural forms: `key_one` / `key_other` stand in for `key`.
const has = (tree: Tree, key: string) => ['', '_one', '_other'].some((suffix) => typeof get(tree, key + suffix) === 'string');

const DIR = 'src/components/provider';
let keys = 0;
for (const file of readdirSync(DIR).filter((f) => f.endsWith('.tsx'))) {
    const src = readFileSync(`${DIR}/${file}`, 'utf8');
    const missing: string[] = [];
    for (const m of src.matchAll(/\bt\('([A-Za-z0-9_.]+)'/g)) {
        keys++;
        const key = m[1];
        if (!has(en, key)) missing.push(`en:${key}`);
        if (!has(es, key)) missing.push(`es:${key}`);
    }
    check(`${file}: every key in both locales`, missing.length === 0, missing);
}
check(`read some keys at all (${keys})`, keys > 50);

const enNote = get(en, 'drawer.insuranceDisclaimer');
const esNote = get(es, 'drawer.insuranceDisclaimer');
check('insurance note: English filled', typeof enNote === 'string' && enNote.trim().length > 20);
check('insurance note: Spanish filled and not the English text',
    typeof esNote === 'string' && esNote.trim().length > 20 && esNote !== enNote);

const list = readFileSync(`${DIR}/InsuranceList.tsx`, 'utf8');
check('InsuranceList prints the note from the locale files', /\bt\('drawer\.insuranceDisclaimer'\)/.test(list));
check('InsuranceList has no English-only fallback text', !/defaultValue/.test(list));

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
