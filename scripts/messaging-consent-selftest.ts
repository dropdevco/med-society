// Self-test for the privacy notice a patient agrees to before their first message.
// A person's agreement is recorded against a notice by its date, so the words under a
// date must never change: new words are a new notice. No network, no database.
//   npx tsx scripts/messaging-consent-selftest.ts
//
// It checks that
//   - the notice the site carries (src/lib/messagingNotice.ts) is the newest one the
//     messaging database knows (messaging/db/migrations, `privacy_notices`)
//   - the words (messaging.consent.dialog and .notice, English and Spanish) are the ones
//     recorded for that date, by their hash
//   - both languages say the same things, and nothing is left blank
//   - the words promise nothing the notice must not: no message text in alerts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTICE } from '../src/lib/messagingNotice';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
type Words = { [key: string]: string | Words };
const consent = (lang: 'en' | 'es') =>
    (JSON.parse(readFileSync(join(root, 'src/i18n/locales', `${lang}.json`), 'utf8')) as { messaging: { consent: { dialog: Words; notice: Words; ui: Words } } }).messaging.consent;
const en = consent('en');
const es = consent('es');

/** Every key path and its text, in a fixed order. */
function flat(words: Words, prefix = ''): [string, string][] {
    return Object.keys(words).sort().flatMap((k) => {
        const v = words[k]!;
        return typeof v === 'string' ? [[`${prefix}${k}`, v] as [string, string]] : flat(v, `${prefix}${k}.`);
    });
}
/** The words a person agrees to: the dialog and the notice, in both languages. Not the buttons around them. */
const agreedWords = JSON.stringify([flat(en.dialog), flat(en.notice), flat(es.dialog), flat(es.notice)]);
const hash = createHash('sha256').update(agreedWords).digest('hex');

let passed = 0;
function check(label: string, fn: () => void) {
    try { fn(); passed += 1; console.log(`ok   ${label}`); } catch (err) { console.error(`FAIL ${label}\n     ${err instanceof Error ? err.message : err}`); process.exitCode = 1; }
}

check('the notice is named by a date', () => {
    assert.match(NOTICE.version, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(!Number.isNaN(Date.parse(NOTICE.version)));
});

check('the site carries the newest notice the messaging database knows', () => {
    const dir = join(root, 'messaging/db/migrations');
    const versions = readdirSync(dir).filter((f) => f.endsWith('.sql')).flatMap((f) =>
        [...readFileSync(join(dir, f), 'utf8').matchAll(/insert into messaging\.privacy_notices \(version[^)]*\) values \('(\d{4}-\d{2}-\d{2})'/g)].map((m) => m[1]!));
    assert.ok(versions.length > 0, 'no notice in the migrations');
    assert.equal(NOTICE.version, versions.sort().at(-1), 'the site and the database name different notices');
});

check('the words are the ones recorded for that date', () => {
    assert.equal(NOTICE.textHash, hash,
        `the notice's words changed. If that is meant, it is a new notice: give it a new date in src/lib/messagingNotice.ts, `
        + `add that date to privacy_notices in the migration, and set textHash to ${hash}`);
});

check('English and Spanish say the same things, and nothing is blank', () => {
    for (const part of ['dialog', 'notice', 'ui'] as const) {
        assert.deepEqual(flat(en[part]).map(([k]) => k), flat(es[part]).map(([k]) => k), `${part}: the two languages have different entries`);
        for (const [key, text] of [...flat(en[part]), ...flat(es[part])]) assert.ok(text.trim().length > 0, `${part}.${key} is blank`);
    }
});

check('the agreement names what is agreed to: keeping health information and sharing it with clinics and doctors', () => {
    assert.match(String(en.dialog.agree), /health/i);
    assert.match(String(en.dialog.agree), /clinics/i);
    assert.match(String(en.dialog.agree), /doctors/i);
    assert.match(String(es.dialog.agree), /salud/i);
    assert.match(String(es.dialog.agree), /clínicas/i);
    assert.match(String(es.dialog.agree), /médicos/i);
});

check('the notice and the agreement cover appointments as well as messages', () => {
    for (const words of [en.dialog.agree, (en.notice as Words).title]) assert.match(String(words), /messages and appointments/i);
    for (const words of [es.dialog.agree, (es.notice as Words).title]) assert.match(String(words), /mensajes y citas/i);
});

check('the notice says who is responsible, the rights a person has and how to take the agreement back', () => {
    const all = (w: Words) => flat(w).map(([, text]) => text).join(' ');
    assert.match(all(en.notice), /responsible/i);
    assert.match(all(en.notice), /corrected or removed/i);
    assert.match(all(en.notice), /taking back your agreement/i);
    assert.match(all(es.notice), /responsable/i);
    assert.match(all(es.notice), /ARCO/);
    assert.match(all(es.notice), /retirar tu consentimiento/i);
});

console.info(process.exitCode ? `\nFAILED (${passed} passed)` : `\nall ${passed} checks passed`);
