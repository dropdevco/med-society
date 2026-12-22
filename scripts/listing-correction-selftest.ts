/**
 * Correcting a listing (/admin → Clinic lookup, migration 0098): reading a pasted pin, what is
 * sent, and what is said. Made-up listings, no network.
 *
 *   npx tsx scripts/listing-correction-selftest.ts
 *
 * Who may correct, the history and the undo are checked in a throwaway Postgres
 * by `bash supabase/tests/listing-corrections/run.sh`.
 */
import { readFileSync } from 'node:fs';
import { distanceKm } from '../shared/geo';
import { REGIONS } from '../shared/region';
import { SPECIALTIES } from '../src/lib/addDoctorRules';
import { PIN_MARGIN, changeLines, changesOf, correctionError, fieldsOf, inArea, parsePin, problemOf, roundPin } from '../src/lib/listingCorrectionRules';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : `\n      ${JSON.stringify(detail)}`}`);
    if (!ok) failures++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const at = (t: string) => { const r = parsePin(t); return 'pin' in r ? `${r.pin.lat} ${r.pin.lng}` : r.error; };

/* ── Reading a pin ── */
for (const [what, text, want] of [
    ['two numbers', '32.5290, -117.0190', '32.529 -117.019'], ['copied with brackets', '(32.529, -117.019)', '32.529 -117.019'], ['with degree signs', '32.529° -117.019°', '32.529 -117.019'],
    ['the wrong way round', '-117.019, 32.529', '32.529 -117.019'], ['Juárez', '31.70,-106.42', '31.7 -106.42'],
    ['a place link takes the place, not the middle of the screen', 'https://www.google.com/maps/place/X/@32.5000,-117.1000,17z/data=!3m1!4b1!4m6!3d32.5290!4d-117.0190', '32.529 -117.019'],
    ['a search link', 'https://www.google.com/maps?q=32.529,-117.019', '32.529 -117.019'], ['a directions link', 'https://www.google.com/maps/dir/?api=1&destination=32.529%2C-117.019', '32.529 -117.019'],
    ['a link with only the screen', 'https://www.google.com.mx/maps/@32.529,-117.019,17z', '32.529 -117.019'],
]) check(`pin: ${what}`, at(text) === want, at(text));
check('a short link is explained, not guessed', /short link/.test(at('https://maps.app.goo.gl/abc')) && /short link/.test(at('goo.gl/maps/x')));
check('a link with no place says what to do', /right-click/.test(at('https://www.google.com/maps/place/Hospital')), at('https://www.google.com/maps/place/Hospital'));
check('words, one number and nothing are refused', ['Zona Río', '32.5', '22010', ''].every((t) => /two numbers/.test(at(t))));
check('Mexico City and 0,0 are outside', ['19.43, -99.13', '0, 0'].every((t) => /outside/.test(at(t))));
check('a dragged pin keeps six decimals', same(roundPin({ lat: 32.529012345678, lng: -117.019098765432 }), { lat: 32.529012, lng: -117.019099 }));

/* ── What is sent ── */
const was = fieldsOf({ specialty: ['general', 'massage'], address: 'Calle 1', postalCode: null, lat: 32.5, lng: -117, phone: '+52' });
check('only the correctable fields are read', same(Object.keys(was), ['specialty', 'address', 'postalCode', 'lat', 'lng']));
check('opening and closing the form sends nothing', same(changesOf(was, { ...was }), {}));
check('spaces and an empty postal code are not a change', same(changesOf(was, { ...was, address: ' Calle  1 ', postalCode: ' ' }), {}));
check('a pin sends both numbers', same(changesOf(was, { ...was, lat: 32.51 }), { lat: 32.51, lng: -117 }));
check('a new main specialty is a change', same(changesOf(was, { ...was, specialty: ['massage', 'general'] }), { specialty: ['massage', 'general'] }));
check('what stops a save', [{ specialty: [] }, { specialty: ['Cardiology'] }, { address: 'X' }, { postalCode: '221' }, { lat: 19, lng: -99 }].every((s) => problemOf(s) !== null)
    && [{}, { specialty: ['general'] }, { address: 'Calle 1' }, { postalCode: null }, { postalCode: '22010' }, { lat: 32.5, lng: -117 }].every((s) => problemOf(s) === null));

/* ── What is said ── */
const lines = changeLines(was, { specialty: ['cardiology'], postalCode: null, lat: 32.51, lng: -117 }, distanceKm);
check('the history reads as words, with how far the pin moved', same(lines.map((l) => l.label), ['Specialties', 'Postal code', 'Map pin, moved 1.1 km'])
    && lines[0].from === 'Primary & Family Care, Massage Therapy' && lines[0].to === 'Cardiology' && lines[1].to === 'none', lines);
check('metres for a short move', changeLines({ lat: 32.5, lng: -117 }, { lat: 32.5005, lng: -117 }, distanceKm)[0].label === 'Map pin, moved 56 m', changeLines({ lat: 32.5, lng: -117 }, { lat: 32.5005, lng: -117 }, distanceKm));

/* ── The page and the database agree ── */
const sql = readFileSync('supabase/migrations/0098_listing_corrections.sql', 'utf8');
const list = /s #>> '\{\}' not in \(([\s\S]*?)\)\)/.exec(sql)?.[1].match(/[a-z_]+/g) ?? [];
check('0098 knows exactly our specialties', same([...list].sort(), [...SPECIALTIES].sort()), list);
const n = (x: number) => Number(x.toFixed(2));
check('0098 holds the same areas as shared/region.ts', Object.values(REGIONS).every(({ bounds: b }) => {
    const m = [...sql.matchAll(/v_lat between ([\d.-]+) and ([\d.-]+) and v_lng between ([\d.-]+) and ([\d.-]+)/g)].map((x) => x.slice(1, 5).map(Number));
    return m.some((x) => same(x, [n(b.south - PIN_MARGIN), n(b.north + PIN_MARGIN), n(b.west - PIN_MARGIN), n(b.east + PIN_MARGIN)]));
}) && inArea({ lat: 32.3256493, lng: -117.0 }));
const codes = [...new Set([...sql.matchAll(/raise exception '(\w+)'/g)].map((m) => m[1]))].filter((c) => c !== 'bad_field' && c !== 'not_found');
check('every refusal has its own sentence', codes.length >= 8 && codes.every((c) => !/went wrong/.test(correctionError(c))), codes.filter((c) => /went wrong/.test(correctionError(c))));

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
