/**
 * The profile's contact card (src/components/provider/ContactCard.tsx runs
 * contactLocation and websiteHref): no map pin and no "directions" to a
 * city-centre fallback point, and "Visit website" always leaves our site.
 *   npx tsx scripts/contact-card-selftest.ts
 */
import { readFileSync } from 'node:fs';
import { CITY_CENTRE_FALLBACKS, contactLocation, isCityCentreFallback, websiteHref } from '../src/utils/contactLocation';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};

// The fallback table must list every point the SQL writes. Read the
// migrations themselves so a new city added there fails here until added.
const sqlPoints = new Set<string>();
for (const file of [
    'supabase/migrations/0005_borderhealth_onboarding.sql',
    'supabase/migrations/0025_self_listing_both_regions.sql',
    'supabase/migrations/0068_admin_add_doctor.sql',
]) {
    const sql = readFileSync(file, 'utf8');
    for (const m of sql.matchAll(/\('\w+',\s*(-?\d+\.\d+),\s*(-?\d+\.\d+)\)/g)) sqlPoints.add(`${Number(m[1])},${Number(m[2])}`);
}
const tsPoints = new Set(CITY_CENTRE_FALLBACKS.map(([a, b]) => `${a},${b}`));
const missing = [...sqlPoints].filter((p) => !tsPoints.has(p));
check(`every city-centre point in migrations 0005/0025/0068 is known (${sqlPoints.size} found)`, sqlPoints.size >= 9 && missing.length === 0, missing);

const base = { name: 'Dr. Ana Pérez', address: 'Blvd. Agua Caliente 4558, Aviación', city: 'Tijuana', lat: 32.5094, lng: -117.0081 };

let r = contactLocation(base);
check('geocoded point: pin shown', r.pin?.lat === base.lat && r.pin?.lng === base.lng);
check('geocoded point: directions to the point', r.directionsUrl.startsWith('https://www.google.com/maps/dir/?api=1&destination=32.5094,-117.0081'), r.directionsUrl);
r = contactLocation({ ...base, googlePlaceId: 'ChIJabc' });
check('geocoded point + place id: place id passed', r.directionsUrl.endsWith('&destination_place_id=ChIJabc'), r.directionsUrl);

r = contactLocation({ ...base, lat: 32.5149, lng: -117.0382 });
check('Tijuana centre fallback: no pin', r.pin === null);
check('Tijuana centre fallback, street address known: directions search the address', r.directionsUrl === `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(base.address)}`, r.directionsUrl);

r = contactLocation({ ...base, address: 'Tijuana', lat: 32.5149, lng: -117.0382 });
check('city-only address: flagged', r.addressIsCityOnly);
check('city-only address on the centre point: no pin', r.pin === null);
check('city-only address: directions search the name in the city, not downtown', r.directionsUrl === `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('Dr. Ana Pérez, Tijuana')}`, r.directionsUrl);

r = contactLocation({ ...base, address: ' tijuana ', lat: 31.6904, lng: -106.4245 });
check('Juárez fallback (region default) with city-only address: no pin', r.pin === null && r.addressIsCityOnly);

r = contactLocation({ ...base, lat: Number.NaN, lng: Number.NaN });
check('no coordinates: no pin, search by address', r.pin === null && r.directionsUrl.includes('/maps/search/'));

r = contactLocation({ ...base, lat: 32.51491, lng: -117.0382 });
check('a real point 1 m from the centre is still a pin', r.pin !== null);
check('isCityCentreFallback: every listed point', CITY_CENTRE_FALLBACKS.every(([a, b]) => isCityCentreFallback(a, b)));

check('website: bare domain gets https', websiteHref('clinic.com') === 'https://clinic.com');
check('website: full URL kept', websiteHref('https://clinic.mx/es') === 'https://clinic.mx/es');
check('website: http kept', websiteHref('http://clinic.mx') === 'http://clinic.mx');
check('website: javascript: refused', websiteHref('javascript:alert(1)') === null);
check('website: not a domain refused', websiteHref('n/a') === null);
check('website: empty / missing', websiteHref('') === null && websiteHref(undefined) === null && websiteHref(null) === null);

// The component must use these, not its own copy of the old rules.
const card = readFileSync('src/components/provider/ContactCard.tsx', 'utf8');
check('ContactCard uses contactLocation', /contactLocation\(provider\)/.test(card));
check('ContactCard links the normalised website, not the raw field', /websiteHref\(provider\.website\)/.test(card) && !/href=\{provider\.website\}/.test(card));

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
