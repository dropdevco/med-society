/**
 * Search cards, browse tiles and map previews never show the copy of Google's
 * rating stored on a Google-only listing (`source = 'google'`, issue #79).
 * Google's terms let us keep the place ID, not the rating or review count, and
 * a card cannot ask Google live. So the rating slot stays empty for these
 * listings: no stars, no count, and no "No reviews yet", which Google may
 * contradict. Doctoralia, manual and self-listed listings are unchanged.
 *
 * Renders the real ProviderCard (through its RatingBadge), ProviderTile and
 * MapPreviewCard, the components the search page and the map draw, in English
 * and Spanish. No network: a provider with no photo and no place ID makes
 * usePortraitPhoto ask for nothing, and effects do not run in a static render.
 *   npx tsx scripts/card-rating-selftest.ts
 * Plain tsx compiles JSX the old way (it needs `React` in scope), unlike Vite,
 * so React is put in global scope before the components are loaded.
 */
import { register } from 'node:module';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';
import type { Provider } from '../src/types/provider';
import { cardRating } from '../src/utils/cardRating';

// The icons pull in image files, which Vite handles and Node does not. The
// Maps loader setup reads import.meta.env, which only Vite fills; with no key
// it configures nothing, so it is replaced by its no-key answer.
register('data:text/javascript,' + encodeURIComponent(
    'export async function load(url, ctx, next) {'
    + ' if (/\\.(webp|png|jpe?g|svg|gif|css)$/.test(url)) return { format: "module", source: "export default \\"\\"", shortCircuit: true };'
    + ' if (/\\/src\\/lib\\/googleMaps\\.ts$/.test(url)) return { format: "module", source: "export const MAPS_API_KEY = \\"\\";", shortCircuit: true };'
    // The photo hook's Google store has no server snapshot, so a static render
    // throws. These listings have no photo and no place ID, and for those the
    // real hook answers exactly this.
    + ' if (/\\/src\\/hooks\\/usePortraitPhoto\\.ts$/.test(url)) return { format: "module", source: "export function usePortraitPhoto() { return { url: undefined, loading: false }; }", shortCircuit: true };'
    // The heart button's saved-list store has the same problem. It draws no
    // rating, so it is left out of the render.
    + ' if (/\\/src\\/components\\/provider\\/SaveButton\\.tsx$/.test(url)) return { format: "module", source: "export function SaveButton() { return null; }", shortCircuit: true };'
    + ' return next(url, ctx); }',
));
(globalThis as { React?: typeof React }).React = React;
const { ProviderCard } = await import('../src/components/provider/ProviderCard');
const { ProviderTile } = await import('../src/components/provider/ProviderTile');
const { MapPreviewCard } = await import('../src/components/map/MapPreviewCard');

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};

await i18n.use(initReactI18next).init({
    resources: { en: { translation: en }, es: { translation: es } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

// Synthetic listings. The figures are chosen to be easy to spot in markup.
const base = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Clínica Ejemplo',
    specialty: ['dentistry'],
    country: 'MX',
    city: 'Tijuana',
    region: 'sandiego-tijuana',
    lat: 32.52,
    lng: -117.03,
    languages: ['es', 'en'],
    services: [],
    insurances: [],
    badges: [],
} as unknown as Provider;
const listing = (over: Partial<Provider>): Provider => ({ ...base, ...over } as Provider);

const google = listing({ source: 'google', rating: 4.6, reviewCount: 212 } as Partial<Provider>);
const googleZero = listing({ source: 'google', rating: 0, reviewCount: 0 } as Partial<Provider>);
const doctoralia = listing({ source: 'doctoralia', rating: 4.9, reviewCount: 38 } as Partial<Provider>);
const doctoraliaUnrated = listing({ source: 'doctoralia', rating: 0, reviewCount: 0 } as Partial<Provider>);

// The rule itself.
check('cardRating: Google-only listing is hidden', cardRating(google).kind === 'hidden');
check('cardRating: Google-only listing with no figure is hidden too', cardRating(googleZero).kind === 'hidden');
check('cardRating: Doctoralia keeps its stars', JSON.stringify(cardRating(doctoralia)) === JSON.stringify({ kind: 'stars', rating: 4.9, count: 38 }));
check('cardRating: unrated Doctoralia is "no reviews"', JSON.stringify(cardRating(doctoraliaUnrated)) === JSON.stringify({ kind: 'unrated', label: 'no-reviews' }));
check('cardRating: unrated self-listed is "new"', JSON.stringify(cardRating(listing({ source: 'self', rating: 0, reviewCount: 0 } as Partial<Provider>))) === JSON.stringify({ kind: 'unrated', label: 'new' }));

const noop = () => {};
const surfaces: [string, (p: Provider) => React.ReactElement][] = [
    ['search card', (p) => createElement(ProviderCard, { provider: p, selected: false, onClick: noop } as never)],
    ['browse tile', (p) => createElement(ProviderTile, { provider: p, onClick: noop })],
    ['map preview', (p) => createElement(MapPreviewCard, { provider: p, left: 0, top: 0 })],
];

const NO_REVIEWS = { en: 'No reviews yet', es: 'Sin reseñas todavía' } as const;

/** What a person reads: the markup's text, without tags (icon paths are full of digits). */
const textOf = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

for (const lang of ['en', 'es'] as const) {
    await i18n.changeLanguage(lang);
    for (const [name, draw] of surfaces) {
        const g = textOf(draw(google));
        const leaks = ['4.6', '212'].filter((s) => g.includes(s));
        check(`${name} (${lang}): a Google-only listing shows none of Google's stored rating or count`, leaks.length === 0, { leaks, text: g });
        check(`${name} (${lang}): a Google-only listing does not say "${NO_REVIEWS[lang]}"`, !textOf(draw(googleZero)).includes(NO_REVIEWS[lang]) && !g.includes(NO_REVIEWS[lang]));
        check(`${name} (${lang}): the name still shows`, g.includes('Clínica Ejemplo'));

        const d = textOf(draw(doctoralia));
        check(`${name} (${lang}): a Doctoralia listing still shows its rating`, d.includes('4.9'), d);
        // The tile has no room for a count; the card and the map preview print one.
        if (name !== 'browse tile') check(`${name} (${lang}): a Doctoralia listing still shows its count`, d.includes('(38)'), d);
        // The tile leaves the slot empty for an unrated import; the others say so.
        if (name !== 'browse tile') {
            check(`${name} (${lang}): an unrated Doctoralia listing still says "${NO_REVIEWS[lang]}"`, textOf(draw(doctoraliaUnrated)).includes(NO_REVIEWS[lang]));
        }
    }
}

if (failures) { console.log(`\n${failures} check(s) FAILED`); process.exit(1); }
console.log('\nall passed');
