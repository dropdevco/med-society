/**
 * Checks for src/utils/inquiryStatus.ts and its wiring: the note above a
 * profile's message box that tells a signed-in patient where their last question
 * to this listing stands (messaging off). No network.
 *
 *   npx tsx scripts/inquiry-status-selftest.ts
 */
// "Sent on" is shown in the browser's own time zone; pin one so the dates below hold anywhere.
process.env.TZ = 'UTC';
import { readFileSync } from 'node:fs';
import { inquiryNote as note, langOf, latestFor, stageOf, LATE_MS, RECENT_MS, type InquiryRow, type Lang, type Say } from '../src/utils/inquiryStatus';

// The words come from the site's own locale files, read the way i18next fills {{name}}.
type Tree = { [k: string]: string | Tree };
const locale = (lang: Lang) => JSON.parse(readFileSync(new URL(`../src/i18n/locales/${lang}.json`, import.meta.url), 'utf8')) as Tree;
const STATUS = { en: (locale('en').inquiry as Tree).status as Tree, es: (locale('es').inquiry as Tree).status as Tree };
const sayIn = (lang: Lang): Say => (key, vars = {}) => {
    const raw = STATUS[lang][key];
    if (typeof raw !== 'string') throw new Error(`missing inquiry.status.${key} (${lang})`);
    return raw.replace(/\{\{(\w+)\}\}/g, (_, v: string) => vars[v] ?? `{{${v}}}`);
};
const inquiryNote = (rows: readonly InquiryRow[], providerId: string, now: number, lang: Lang) => note(rows, providerId, now, lang, sayIn(lang));

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
    if (ok) passed++;
    else {
        failed++;
        console.error(`FAIL ${name}`, detail ?? '');
    }
}

const NOW = Date.parse('2026-12-20T18:00:00Z');
const H = 60 * 60 * 1000;
const P = 'prov-1';
const at = (ms: number) => new Date(ms).toISOString();
const row = (o: Partial<InquiryRow>): InquiryRow => ({ id: 'q1', provider_id: P, status: 'new', created_at: at(NOW - 2 * H), ...o });

// Which question
check('no rows → no note', inquiryNote([], P, NOW, 'en') === null);
check('another listing only → no note', inquiryNote([row({ provider_id: 'other' })], P, NOW, 'en') === null);
check('null provider → no note', inquiryNote([row({ provider_id: null })], P, NOW, 'en') === null);
check('older than 60 days → no note', inquiryNote([row({ created_at: at(NOW - RECENT_MS - H) })], P, NOW, 'en') === null);
check('unreadable date → no note', inquiryNote([row({ created_at: 'nope' })], P, NOW, 'en') === null);
check('the newest of several wins, whatever the order',
    latestFor([row({ id: 'old', created_at: at(NOW - 50 * H) }), row({ id: 'new', created_at: at(NOW - H) }), row({ id: 'mid', created_at: at(NOW - 10 * H) })], P, NOW)?.id === 'new');
check('a newer question to another listing does not hide this one',
    latestFor([row({ id: 'mine' }), row({ id: 'theirs', provider_id: 'other', created_at: at(NOW - 60_000) })], P, NOW)?.id === 'mine');

// Stages, following Admin → Inquiries (0072) and Trip requests (0065)
check('new → waiting', stageOf(row({})) === 'waiting');
check('contacted → contacted', stageOf(row({ status: 'contacted' })) === 'contacted');
check('replied → answered', stageOf(row({ status: 'replied' })) === 'answered');
check('closed → closed, even with a date', stageOf(row({ status: 'closed', appointment_on: '2027-01-05' })) === 'closed');
check('a date wins over contacted', stageOf(row({ status: 'contacted', appointment_on: '2027-01-05' })) === 'appointment');
check('a date wins over replied', stageOf(row({ status: 'replied', appointment_on: '2027-01-05' })) === 'appointment');
check('an unknown status reads as waiting', stageOf(row({ status: 'something' })) === 'waiting');
// Undo in Admin puts the status back; the note follows what is stored now.
check('reply undone → back to contacted', stageOf(row({ status: 'contacted' })) === 'contacted');

// Late: only while nothing came back, and only after a day
const late = (o: Partial<InquiryRow>) => inquiryNote([row(o)], P, NOW, 'en')!;
check('waiting 23 h → not late', late({ created_at: at(NOW - 23 * H) }).late === false);
check('waiting 25 h → late, with Contact', late({ created_at: at(NOW - 25 * H) }).late && late({ created_at: at(NOW - 25 * H) }).contact);
check('exactly a day → not late yet', late({ created_at: at(NOW - LATE_MS) }).late === false);
check('contacted 30 h → late', late({ status: 'contacted', created_at: at(NOW - 30 * H) }).late);
check('answered 30 h → not late', late({ status: 'replied', created_at: at(NOW - 30 * H) }).late === false);
check('appointment 30 h → not late', late({ appointment_on: '2027-01-05', created_at: at(NOW - 30 * H) }).late === false);
check('closed 30 h → not late, no Contact', late({ status: 'closed', created_at: at(NOW - 30 * H) }).contact === false);

// Text
const en = inquiryNote([row({ status: 'contacted' })], P, NOW, 'en')!;
const es = inquiryNote([row({ status: 'contacted' })], P, NOW, 'es')!;
check('EN says when it was sent', /^You sent this listing a question on Dec 20\.$/.test(en.lines[0]!), en.lines[0]);
check('ES says when it was sent', /^Enviaste una pregunta a este perfil el 20 dic\.?\.$/.test(es.lines[0]!), es.lines[0]);
check('waiting and contacted say not to send it again',
    /No need to send it again/.test(en.lines[1]!) && /No hace falta enviarla de nuevo/.test(es.lines[1]!));
const appt = inquiryNote([row({ appointment_on: '2027-01-05', appointment_time: '09:30:00' })], P, NOW, 'en')!;
check('appointment: date as a calendar date and time without seconds', appt.lines[1] === 'You have an appointment on Jan 5 at 09:30.', appt.lines[1]);
const apptEs = inquiryNote([row({ appointment_on: '2027-01-05', appointment_time: null })], P, NOW, 'es')!;
check('appointment with no time leaves the time out (ES)', apptEs.lines[1] === 'Tienes una cita el 5 ene.', apptEs.lines[1]);
const answered = inquiryNote([row({ status: 'replied' })], P, NOW, 'en')!;
check('answered promises only what the form promised (we get back to you)', /get back to you/.test(answered.lines[1]!));
const lateEn = late({ created_at: at(NOW - 25 * H) });
check('late adds a third line', lateEn.lines.length === 3 && /more than a day/.test(lateEn.lines[2]!));

// EN and ES have the same lines for every stage
for (const o of [{}, { status: 'contacted' }, { status: 'replied' }, { status: 'closed' }, { appointment_on: '2027-01-05' }, { created_at: at(NOW - 26 * H) }]) {
    const a = inquiryNote([row(o)], P, NOW, 'en')!;
    const b = inquiryNote([row(o)], P, NOW, 'es')!;
    check(`EN/ES same shape ${JSON.stringify(o)}`, a.lines.length === b.lines.length && a.stage === b.stage && a.contact === b.contact && a.lines.every((l, i) => l !== b.lines[i]));
}
check('title and link in both languages', STATUS.en.title !== STATUS.es.title && STATUS.es.contactLink === 'Contáctanos');
check('EN and ES have the same keys', JSON.stringify(Object.keys(STATUS.en).sort()) === JSON.stringify(Object.keys(STATUS.es).sort()), [Object.keys(STATUS.en), Object.keys(STATUS.es)]);
// The listing may be a single doctor: the note never says "clinic".
for (const lang of ['en', 'es'] as const) {
    for (const [k, v] of Object.entries(STATUS[lang])) check(`${lang} ${k} does not say "clinic"`, typeof v === 'string' && !/cl[ií]nica?\b/i.test(v), v);
}
check('no {{…}} left unfilled', [{}, { status: 'replied' }, { appointment_on: '2027-01-05', appointment_time: '10:00' }, { created_at: at(NOW - 26 * H) }]
    .every((o) => (['en', 'es'] as const).every((l) => inquiryNote([row(o)], P, NOW, l)!.lines.every((x) => !x.includes('{{')))));
check('language: es-MX → es, en-US → en, missing → en', langOf('es-MX') === 'es' && langOf('en-US') === 'en' && langOf(undefined) === 'en');

// Never the message, the contact or the answer: the note only knows these fields.
const util = readFileSync(new URL('../src/utils/inquiryStatus.ts', import.meta.url), 'utf8');
check('the note reads no message, contact or clinic reply', !/\b(message|clinic_reply|contact_value|patient_contact)\b\s*[?:]/.test(util));

// Wiring: the form shows it with messaging off and a signed-in account; the reader uses the own-rows RPC.
const form = readFileSync(new URL('../src/components/provider/InquiryForm.tsx', import.meta.url), 'utf8');
const comp = readFileSync(new URL('../src/components/provider/InquiryStatusNote.tsx', import.meta.url), 'utf8');
check('InquiryForm renders the note only with the flag on, messaging off and a session',
    /\{INQUIRY_STATUS_ON && !messaging && sessionUser && <InquiryStatusNote providerId=\{provider\.id\} userId=\{sessionUser\.id\} \/>\}/.test(form));
check('the flag is on only when VITE_INQUIRY_STATUS is exactly "on"', /export const INQUIRY_STATUS_ON = import\.meta\.env\.VITE_INQUIRY_STATUS === 'on';/.test(comp));
check('the flag is the only way in: InquiryStatusNote is rendered nowhere else',
    (form.match(/<InquiryStatusNote\b/g) ?? []).length === 1);
check('the note takes its words from inquiry.status', /t\(`inquiry\.status\.\$\{k\}`, v\)/.test(comp) && !/\b(sent|waiting):\s*['"(]/.test(util));
check('the note reads my_patient_inquiries()', /rpc\('my_patient_inquiries'\)/.test(comp));
check('rows read for another account are not shown', /rows\.key !== key/.test(comp));
check('a failed read shows nothing (both paths)', /r\.error \? \[\]/.test(comp) && /\(\) => \{ if \(live\) setRows\(\{ key, rows: \[\], at: 0 \}\); \}/.test(comp));

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
console.log('inquiry-status self-test: all passing');
