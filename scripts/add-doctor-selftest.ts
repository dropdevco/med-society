/**
 * Checks for /add-doctor (src/lib/addDoctorRules.ts): what counts as missing,
 * the payload sent to admin_doctor_submit, the message an admin sends by hand,
 * and that the page's lists match the database's (migration 0068). No network.
 *
 * The database side was dry-run on production in a rolled-back transaction
 * (see docs/add-doctor.md); the automatic e-mail is in
 * scripts/claim-notify-selftest.ts.
 *
 *   npx tsx scripts/add-doctor-selftest.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { SpecialtyLabels } from '../src/types/provider';
import {
    CITIES, SPECIALTIES, emptyDraft, errorText, isDoctoraliaUrl, isShortDoctoraliaUrl, mailErrorText, mailtoLink, missingFor, profileMessage,
    submitPayload, whatsappShare, type DoctorDraft,
} from '../src/lib/addDoctorRules';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const full: DoctorDraft = {
    ...emptyDraft('sandiego-tijuana'),
    name: 'Dr. César Prueba', specialty: ['plastic_surgery'], address: 'Zona Río 123', phone: '+52 664 123 4567',
    email: 'Doc@Clinic.com', website: 'clinic.com', doctoraliaUrl: 'https://www.doctoralia.com.mx/cesar-prueba/cirujano-plastico/tijuana',
    languages: ['es', 'en'], notes: 'Prefers WhatsApp',
};

console.log('missing');
check('a complete draft has nothing missing', JSON.stringify(missingFor(full)) === '{"blocking":[],"ask":[]}', missingFor(full));
const empty = missingFor(emptyDraft());
check('an empty draft blocks on name, specialty and e-mail', ['full name', 'specialty', 'e-mail'].every((w) => empty.blocking.some((b) => b.includes(w))), empty.blocking);
check('name, specialty, e-mail and Doctoralia link are enough', missingFor({ ...full, phone: '', address: '', website: '' }).blocking.length === 0);
check('a phone does not replace the e-mail', missingFor({ ...full, email: '' }).blocking.some((b) => b.includes('e-mail')));
check('mistyped e-mail blocks', missingFor({ ...full, email: 'doc@clinic' }).blocking.some((b) => b.includes('mistyped')));
check('too-short phone blocks', missingFor({ ...full, phone: '123' }).blocking.some((b) => b.includes('phone')));
check('no Doctoralia link: allowed, but worth finding', (() => { const m = missingFor({ ...full, doctoraliaUrl: '' }); return m.blocking.length === 0 && m.ask.some((a) => a.includes('Doctoralia')); })());
check('blank city blocks', missingFor({ ...full, city: '  ' }).blocking.some((b) => b.includes('city')));

console.log('doctoralia links');
check('doctoralia.com.mx accepted', isDoctoraliaUrl('https://www.doctoralia.com.mx/perfil/x'));
check('doctoralia.com accepted', isDoctoraliaUrl('http://doctoralia.com/x'));
check('a link that only mentions doctoralia is refused', !isDoctoraliaUrl('https://evil.example.com/doctoralia.com'));
check('doctoralia-evil.com is refused', !isDoctoraliaUrl('https://doctoralia-evil.com/x'));
check('a bad Doctoralia link blocks', missingFor({ ...full, doctoraliaUrl: 'www.google.com' }).blocking.some((b) => b.includes('Doctoralia')));
check('a share link is accepted and recognised as short', isDoctoraliaUrl('https://www.doctoralia.com.mx/z/AbCdEf') && isShortDoctoraliaUrl('https://www.doctoralia.com.mx/z/AbCdEf'));
check('a profile link is not short', !isShortDoctoraliaUrl(full.doctoraliaUrl) && !isShortDoctoraliaUrl('https://www.doctoralia.com.mx/zoe-prueba/dentista/tijuana'));
check('the database keys a short link by its code, not "z"', readFileSync(new URL('../supabase/migrations/0069_doctor_lookup_speed.sql', import.meta.url), 'utf8').includes("then 'z/' || nullif(s[2], '')"));

console.log('payload');
const p = submitPayload(full, { lat: 32.52, lng: -117.03 });
check('kind new, name, lower-cased e-mail', p.kind === 'new' && p.name === 'Dr. César Prueba' && p.email === 'doc@clinic.com');
check('region and country from the draft', p.region === 'sandiego-tijuana' && p.country === 'MX' && p.city === 'Tijuana');
check('point passed through', p.lat === 32.52 && p.lng === -117.03);
const pe = submitPayload({ ...full, address: ' ', website: '' }, null, true);
check('blank fields become null', pe.address === null && pe.website === null && pe.lat === null);
check('allow_duplicate passes through', pe.allow_duplicate === true && p.allow_duplicate === false);
check('at most 5 specialties sent', (submitPayload({ ...full, specialty: SPECIALTIES.slice(0, 8) }, null).specialty as string[]).length === 5);

console.log('message sent by hand');
const mx = profileMessage('Dr. César', 'https://medsociety.one/providers/p-1', 'https://medsociety.one/claim/p-1', 'MX');
check('MX: Spanish first, profile and claim links', mx.subject === 'Su perfil en MedSociety' && mx.body.startsWith('Hola Dr. César') && mx.body.includes('/providers/p-1') && mx.body.includes('/claim/p-1'));
check('says how to correct or remove it', mx.body.includes('no desea aparecer') && mx.body.includes('rather not be listed'));
check('US: English first', profileMessage('Dr. Ann', 'u', null, 'US').body.startsWith('Hi Dr. Ann'));
check('claimed listing: no claim sentence', !profileMessage('Dr. Ann', 'u', null, 'US').body.includes('verify your identity'));
const link = mailtoLink('doc@clinic.com', mx);
check('mailto keeps the @ and encodes the rest', link.startsWith('mailto:doc@clinic.com?subject=Su%20perfil') && !link.includes(' '));
check('mailto cannot be given extra headers', !mailtoLink('a@b.com?bcc=x@y.com', mx).includes('?bcc='));
check('WhatsApp link encodes the text', whatsappShare('a b&c') === 'https://wa.me/?text=a%20b%26c');

console.log('errors');
check('database codes become plain words', errorText('not_admin').includes('admins') && errorText('ERROR: need_email').includes('e-mail'));
check('a database timeout says to try again', errorText('canceling statement due to statement timeout').includes('Try again'));
check('a code inside another word is not matched', !errorText('unclaimed thing').includes('owner'));
check('a rejected GHL token says what to do', mailErrorText('GHL contact upsert 401: {"message":"Invalid Private Integration token"}').includes('GHL_PIT_MEDSOCIETY'));

console.log('lists match the database');
const sql = readFileSync(new URL('../supabase/migrations/0068_admin_add_doctor.sql', import.meta.url), 'utf8');
const lists = [...sql.matchAll(/where k in \(([^)]*)\)/g)].map((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]));
const specLists = lists.filter((l) => l.length > 5);
check('the migration has the specialty whitelists (submit, update)', specLists.length === 2, specLists.length);
/**
 * Keys later migrations append to the whitelists 0068 wrote, in the order they are applied.
 * Each one patches the live function (`execute replace(def, '<last key>)', '<last key>, <new keys>)')`),
 * so the newest definition is 0068's list plus every key added after it.
 */
const dir = new URL('../supabase/migrations/', import.meta.url);
const patches = readdirSync(dir).filter((f) => /^00(69|[7-9]\d)_.*\.sql$/.test(f)).sort()
    .map((f) => readFileSync(new URL(f, dir), 'utf8').match(/execute replace\(def, '''(\w+)''\)', '''\w+'', ((?:''\w+''(?:, )?)+)\)'\)/))
    .filter((m): m is RegExpMatchArray => m !== null);
const added: string[] = [];
let chained = true;
for (const m of patches) {
    const last = added.length ? added[added.length - 1] : specLists[0][specLists[0].length - 1];
    if (m[1] !== last) chained = false;
    added.push(...[...m[2].matchAll(/''(\w+)''/g)].map((x) => x[1]));
}
check('the later migrations were found', patches.length >= 2, patches.length);
check('each later migration appends to the end of the list the one before it left', chained, patches.map((m) => m[1]));
check('every whitelist equals the page’s list', specLists.every((l) => [...l, ...added].join(',') === SPECIALTIES.join(',')), specLists.map((l) => l.length));
check('every specialty the site knows can be picked', Object.keys(SpecialtyLabels).every((s) => (SPECIALTIES as string[]).includes(s)));
check('languages whitelist is es, en', lists.some((l) => l.join(',') === 'es,en'));
const known = Object.values(CITIES).flat().map((c) => c.city.toLowerCase());
const pointKeys = [...sql.matchAll(/\('([a-z]+)',\s+[\d.]+,\s+-[\d.]+\)/g)].map((m) => m[1]);
check('every offered city has a map centre in doctor_point', known.every((c) => pointKeys.some((k) => c.normalize('NFD').replace(/\p{M}/gu, '').includes(k))), { known, pointKeys });
const functions = [...sql.matchAll(/create (?:or replace )?function public\.(admin_[a-z_]+)\(/g)].map((m) => m[1]);
check('every admin function checks is_app_admin', functions.length === 6 && functions.every((f) => {
    // from the definition itself, not the rollback note in the header
    const body = sql.slice(sql.indexOf(`create function public.${f}(`));
    return body.slice(0, body.indexOf('$$;')).includes('is_app_admin()');
}), functions);

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
