/**
 * English and Spanish say the same thing, everywhere on the site.
 *
 * scripts/profile-strings-selftest.ts already checks the doctor's profile. This
 * checks the whole app against src/i18n/locales/en.json and es.json:
 *   1. every text in one file has a text under the same key in the other;
 *   2. neither side is empty where the other has words;
 *   3. both sides fill in the same {{placeholders}}, so a Spanish line never
 *      drops the clinic's name, the date or a count the English one shows;
 *   4. every literal key a file in src/ asks for (`t('a.b')`, `i18n.t('a.b')`)
 *      exists in both files. A missing key prints the raw key, or the English
 *      `defaultValue`, on the Spanish site with no warning.
 * Part 0 runs the same checks on a small invented pair of files with one fault
 * of each kind, so a check that stops catching anything fails here first.
 *   npx tsx scripts/i18n-parity-selftest.ts
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};

type Tree = { [k: string]: unknown };

/** Every text in a locale tree, by its dotted key. */
export function leaves(tree: Tree, prefix = '', out: Record<string, string> = {}): Record<string, string> {
    for (const [k, v] of Object.entries(tree)) {
        const key = prefix ? `${prefix}.${k}` : k;
        if (v && typeof v === 'object' && !Array.isArray(v)) leaves(v as Tree, key, out);
        else out[key] = String(v);
    }
    return out;
}

/** The placeholder names a text fills in, once each: `{{n, number}}` counts as `n`. */
export function placeholders(text: string): string[] {
    return [...new Set([...text.matchAll(/\{\{\s*([\w.]+)[^}]*\}\}/g)].map((m) => m[1]))].sort();
}

export interface Problems { onlyEn: string[]; onlyEs: string[]; empty: string[]; placeholders: string[] }

/** What differs between the two files, key by key. */
export function compare(en: Record<string, string>, es: Record<string, string>): Problems {
    const p: Problems = { onlyEn: [], onlyEs: [], empty: [], placeholders: [] };
    for (const k of Object.keys(en)) {
        if (!(k in es)) { p.onlyEn.push(k); continue; }
        if ((en[k].trim() === '') !== (es[k].trim() === '')) p.empty.push(k);
        if (placeholders(en[k]).join(',') !== placeholders(es[k]).join(',')) p.placeholders.push(`${k}: en {${placeholders(en[k])}} es {${placeholders(es[k])}}`);
    }
    for (const k of Object.keys(es)) if (!(k in en)) p.onlyEs.push(k);
    return p;
}

// i18next plural and context forms stand in for the bare key.
const SUFFIXES = ['', '_zero', '_one', '_two', '_few', '_many', '_other'];
const has = (flat: Record<string, string>, key: string) => SUFFIXES.some((s) => key + s in flat);

/**
 * The literal keys one source file asks for, with any prefix its own helper adds
 * (`const t = (k) => i18n.t(\`messaging.consent.${k}\`)` in messages/consent.ts).
 */
export function keysIn(src: string): { key: string; prefixes: string[] }[] {
    const prefixes = [...src.matchAll(/i18n\.t\(`([\w.]+)\.\$\{/g)].map((m) => m[1]);
    return [...src.matchAll(/\bt\(\s*'([A-Za-z][\w-]*(?:\.[\w-]+)+)'/g)].map((m) => ({ key: m[1], prefixes }));
}

/** The keys a file asks for that one of the locale files lacks, as `en:key` / `es:key`. */
export function missingKeys(src: string, en: Record<string, string>, es: Record<string, string>): string[] {
    const out: string[] = [];
    for (const { key, prefixes } of keysIn(src)) {
        const candidates = [key, ...prefixes.map((p) => `${p}.${key}`)];
        if (!candidates.some((c) => has(en, c))) out.push(`en:${key}`);
        if (!candidates.some((c) => has(es, c))) out.push(`es:${key}`);
    }
    return out;
}

function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = join(dir, e.name);
        if (e.isDirectory()) return sourceFiles(full);
        return /\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [full] : [];
    });
}

// ── 0. The checks catch each fault on invented files ─────────────────────────
console.log('the checks catch each kind of fault');
{
    const en = leaves({ a: { hi: 'Hello {{name}}', bye: 'Bye', count_one: '{{count}} doctor', count_other: '{{count}} doctors', note: 'Saved on {{day}} at {{time}}' }, onlyHere: 'x' });
    const es = leaves({ a: { hi: 'Hola', bye: ' ', count_one: '{{count}} médico', count_other: '{{count}} médicos', note: 'Guardado el {{day}}, {{time, short}}' }, soloAqui: 'y' });
    const p = compare(en, es);
    check('a key only in English is found', p.onlyEn.join() === 'onlyHere', p.onlyEn);
    check('a key only in Spanish is found', p.onlyEs.join() === 'soloAqui', p.onlyEs);
    check('an empty Spanish text is found', p.empty.join() === 'a.bye', p.empty);
    check('a dropped placeholder is found, a formatted one is not', p.placeholders.length === 1 && p.placeholders[0].startsWith('a.hi:'), p.placeholders);
    const src = "t('a.hi'); i18n.t('a.count', { count: 2 }); t('a.gone'); const t2 = (k) => i18n.t(`a.${k}`); t2; t('nested.key')";
    const miss = missingKeys(src.replace("t('nested.key')", ''), en, es);
    check('a key no file has is found in both, plural forms count', miss.join() === 'en:a.gone,es:a.gone', miss);
    const prefixed = missingKeys("const t = (k: string) => i18n.t(`a.${k}`); t('x.hi')", leaves({ a: { x: { hi: '1' } } }), leaves({ a: { x: { hi: '1' } } }));
    check("a key behind a file's own prefix is found under that prefix", prefixed.length === 0, prefixed);
    check('placeholders: repeated and formatted names count once', placeholders('{{a}} y {{a}}, {{b, number}}').join() === 'a,b');
}

// ── 1–3. The two locale files match ──────────────────────────────────────────
console.log('\nen.json and es.json match');
const en = leaves(JSON.parse(readFileSync('src/i18n/locales/en.json', 'utf8')) as Tree);
const es = leaves(JSON.parse(readFileSync('src/i18n/locales/es.json', 'utf8')) as Tree);
const p = compare(en, es);
check(`read the locale files (${Object.keys(en).length} English texts)`, Object.keys(en).length > 1000);
check('every English text has a Spanish one', p.onlyEn.length === 0, p.onlyEn.slice(0, 20));
check('every Spanish text has an English one', p.onlyEs.length === 0, p.onlyEs.slice(0, 20));
check('no side is empty where the other has words', p.empty.length === 0, p.empty.slice(0, 20));
check('both sides fill in the same placeholders', p.placeholders.length === 0, p.placeholders.slice(0, 20));

// ── 4. Every key the code asks for exists ────────────────────────────────────
console.log('\nevery key in src/ exists in both files');
let asked = 0;
const missing: string[] = [];
for (const file of sourceFiles('src')) {
    const src = readFileSync(file, 'utf8');
    asked += keysIn(src).length;
    for (const m of missingKeys(src, en, es)) missing.push(`${file.split('\\').join('/')} ${m}`);
}
check(`read the keys the code asks for (${asked})`, asked > 1000);
check('every one is in English and in Spanish', missing.length === 0, missing.slice(0, 20));

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passing');
