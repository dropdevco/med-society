/**
 * The profile's contact card (src/components/provider/ContactCard.tsx runs
 * contactLocation and websiteHref): no map pin and no "directions" to a
 * city-centre fallback point, and "Visit website" always leaves our site.
 *   npx tsx scripts/contact-card-selftest.ts
 */
import { register } from 'node:module';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';
import { CITY_CENTRE_FALLBACKS, addressLines, contactLocation, isCityCentreFallback, websiteHref } from '../src/utils/contactLocation';
import type { Provider } from '../src/types/provider';

// The card's icons pull in image files, which Vite handles and Node does not.
// Stand them in with an empty URL, then load the component. Plain tsx
// compiles JSX the old way and needs `React` in scope.
register('data:text/javascript,' + encodeURIComponent(
    'export async function load(url, ctx, next) {'
    + ' if (/\\.(webp|png|jpe?g|svg|gif|css)$/.test(url)) return { format: "module", source: "export default \\"\\"", shortCircuit: true };'
    + ' return next(url, ctx); }',
));
(globalThis as { React?: typeof React }).React = React;
const { ContactCard } = await import('../src/components/provider/ContactCard');
await i18n.use(initReactI18next).init({
    resources: { en: { translation: en }, es: { translation: es } },
    lng: 'en', fallbackLng: 'en', interpolation: { escapeValue: false },
});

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

// Address rows: only what we hold, once each (addressLines).
const street = 'Blvd. Agua Caliente 4558, Aviación';
let a = addressLines({ address: street, city: 'Tijuana', country: 'MX', postalCode: '22014' });
check('street + postal: street, then "city, country · postal"', a.street === street && a.place === 'Tijuana, MX · 22014', a);
a = addressLines({ address: street, city: 'Tijuana', country: 'MX' });
check('street, no postal: street only', a.street === street && a.place === null, a);
a = addressLines({ address: '', city: 'Tijuana', country: 'MX' });
check('no address: the city, not an empty row', a.street === null && a.place === 'Tijuana', a);
a = addressLines({ address: '  ', city: 'Tijuana', country: 'MX' });
check('blank address: the city', a.street === null && a.place === 'Tijuana', a);
a = addressLines({ address: 'tijuana', city: 'Tijuana', country: 'MX', postalCode: '22000' });
check('city-only address + postal: one line, city not repeated', a.street === null && a.place === 'Tijuana, MX · 22000', a);
a = addressLines({ address: '', city: '', country: 'MX' });
check('nothing held: no line at all', a.street === null && a.place === null, a);

// The card itself, rendered the way the profile renders it (ProviderView → ContactCard).
const provider = (over: Partial<Provider>): Provider => ({
    id: 'p1', name: 'Dr. Ana Pérez', specialty: ['dentist'], country: 'MX', city: 'Tijuana',
    address: street, lat: 32.5149, lng: -117.0382, rating: 0, reviewCount: 0,
    languages: [], insurances: [], services: [], socials: {}, ...over,
} as unknown as Provider);
const render = (p: Provider) => renderToStaticMarkup(createElement(ContactCard, { provider: p }));
const rows = (html: string) => [...html.matchAll(/<span style="word-break:break-word">([^<]*)<\/span>/g)].map((m) => m[1]);
const ENVELOPE = 'M3.8 7l8.2 6 8.2-6';
const GLOBE = 'M3.2 12h17.6';

for (const lang of ['en', 'es']) {
    await i18n.changeLanguage(lang);
    let html = render(provider({ address: '', postalCode: undefined }));
    check(`${lang} card, no address: pin row says the city`, rows(html)[0] === 'Tijuana', rows(html));
    check(`${lang} card, no address: no empty row`, !rows(html).includes(''), rows(html));
    html = render(provider({ address: 'Tijuana', postalCode: '22000' }));
    check(`${lang} card, city-only address + postal: city said once`, rows(html)[0] === 'Tijuana, MX · 22000' && rows(html).filter((r) => r.includes('Tijuana')).length === 1 && !html.includes('>Tijuana</span>'), rows(html));
    html = render(provider({ postalCode: '22014' }));
    check(`${lang} card, street + postal: both lines`, rows(html)[0] === street && html.includes('Tijuana, MX · 22014'), rows(html));
    html = render(provider({ email: 'citas@clinica.mx' }));
    const mailLink = html.slice(html.indexOf('href="mailto:citas@clinica.mx"'));
    const mailRow = mailLink.slice(0, mailLink.indexOf('</a>'));
    check(`${lang} card: e-mail row has the envelope, not the website globe`, mailRow.includes(ENVELOPE) && !mailRow.includes(GLOBE), mailRow);

    // Prices: the note sits under every price shown, and an English reader is
    // told the dollar figures are our conversion of a peso price.
    const tr = i18n.getFixedT(lang);
    const note = (h: string) => h.match(/<p data-price-note="true"[^>]*>([^<]*)<\/p>/)?.[1] ?? null;
    const disclaimer = tr('drawer.serviceDisclaimer');
    const usdLine = tr('drawer.usdApprox', { rate: 17 });
    const priced = { name: 'Limpieza dental', priceText: 'Desde $1,000', priceMxn: 1000, isFrom: true };
    html = render(provider({ priceFromMxn: 850 }));
    check(`${lang} card, "Prices from" and no services: the note is shown`, note(html)?.startsWith(disclaimer) === true, note(html));
    check(`${lang} card, "Prices from": the dollar line ${lang === 'en' ? 'is' : 'is not'} there`, note(html)?.includes(usdLine) === (lang === 'en'), note(html));
    if (lang === 'en') check('en card: "Prices from" is the converted figure the note explains', html.includes('$50 USD'), html.slice(html.indexOf('data-price-from'), html.indexOf('data-price-from') + 80));
    html = render(provider({ services: [priced] }));
    check(`${lang} card, a priced service: one note, ${lang === 'en' ? 'with' : 'without'} the dollar line`, html.split('data-price-note').length === 2 && note(html)?.includes(usdLine) === (lang === 'en'), note(html));
    html = render(provider({ services: [{ name: 'Consulta', priceText: 'Gratis', priceMxn: 0 }] }));
    check(`${lang} card, only a free service: the note, but no dollar line`, note(html) === disclaimer, note(html));
    html = render(provider({ services: [{ name: 'Consulta', priceText: 'A consultar', priceMxn: null }] }));
    check(`${lang} card, only the provider's raw price text: the note, but no dollar line`, note(html) === disclaimer, note(html));
    html = render(provider({ services: [{ name: 'Consulta' }] }));
    check(`${lang} card, services without prices: no note`, !html.includes('data-price-note'), note(html));
    html = render(provider({}));
    check(`${lang} card, no prices at all: no note`, !html.includes('data-price-note'));
}
check('both languages have the dollar line, with the rate', /\{\{rate\}\}/.test(en.drawer.usdApprox) && /\{\{rate\}\}/.test(es.drawer.usdApprox));

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
