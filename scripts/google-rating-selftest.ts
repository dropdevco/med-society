/**
 * A Google-only listing's profile shows Google's live rating, not the copy
 * stored at import, and credits it to Google Maps with the line that Google
 * does not verify reviews (issue #79, step 2). No network: the Place Details
 * answer is stubbed, and the real ProfileStats box that ProviderView renders
 * is rendered with it, in English and Spanish.
 *   npx tsx scripts/google-rating-selftest.ts
 * Plain tsx compiles JSX the old way (it needs `React` in scope), unlike Vite, so
 * React is put in global scope below before the component is loaded.
 */
import { register } from 'node:module';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';
import { GOOGLE_ATTRIBUTION_TEXT, GOOGLE_MAPS_MARK } from '../src/utils/googleAttribution';
import { PLACE_DETAILS_FIELDS, liveGoogleRating, type LiveGoogleRating } from '../src/utils/profileRating';

// The icons pull in image files, which Vite handles and Node does not.
register('data:text/javascript,' + encodeURIComponent(
    'export async function load(url, ctx, next) {'
    + ' if (/\\.(webp|png|jpe?g|svg|gif|css)$/.test(url)) return { format: "module", source: "export default \\"\\"", shortCircuit: true };'
    + ' return next(url, ctx); }',
));
(globalThis as { React?: typeof React }).React = React;
const { ProfileStats } = await import('../src/components/provider/ProfileStats');

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

await i18n.use(initReactI18next).init({
    resources: { en: { translation: en }, es: { translation: es } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

// What Place Details hands back.
check('live: rating and count read', same(liveGoogleRating({ rating: 4.6, user_ratings_total: 312 }), { rating: 4.6, count: 312 }));
check('live: no rating is null', liveGoogleRating({ user_ratings_total: 3 }) === null);
check('live: zero reviews is null', liveGoogleRating({ rating: 5, user_ratings_total: 0 }) === null);
check('live: no count is null', liveGoogleRating({ rating: 4.2 }) === null);
check('live: out of range is null', liveGoogleRating({ rating: 0, user_ratings_total: 9 }) === null
    && liveGoogleRating({ rating: 7, user_ratings_total: 9 }) === null);
check('live: nothing at all is null', liveGoogleRating(null) === null && liveGoogleRating(undefined) === null);
check('the hook asks Place Details for reviews, rating and user_ratings_total',
    ['reviews', 'rating', 'user_ratings_total'].every((f) => PLACE_DETAILS_FIELDS.includes(f)), PLACE_DETAILS_FIELDS);

// The stats box, rendered.
type P = { source: 'google' | 'doctoralia'; rating: number; reviewCount: number };
const googleListing: P = { source: 'google', rating: 4.1, reviewCount: 40 };
const doctoralia: P = { source: 'doctoralia', rating: 5, reviewCount: 1200 };
const live = { rating: 4.6, count: 1312 };

const render = (provider: P, liveRating: LiveGoogleRating | null | undefined) =>
    renderToStaticMarkup(createElement(ProfileStats, { provider, liveRating }));
const stat = (html: string, which: 'rating' | 'count') =>
    html.match(new RegExp(`data-stat="${which}"[^>]*>.*?<span data-stat-value[^>]*>([^<]*)</span>\\s*<span[^>]*>([^<]*)</span>`))?.slice(1, 3);
const attributed = (html: string, lng: 'en' | 'es') =>
    html.includes('data-google-rating-note')
    && html.includes(`>${GOOGLE_MAPS_MARK}</span>`)
    && html.includes(GOOGLE_ATTRIBUTION_TEXT[lng].ratingNote);

for (const lng of ['en', 'es'] as const) {
    await i18n.changeLanguage(lng);
    const tr = i18n.getFixedT(lng);

    // Google answered with a rating: the live number, credited to Google Maps.
    let html = render(googleListing, live);
    check(`${lng} google + live: rating is Google's live one`, stat(html, 'rating')?.[0] === '4.6', stat(html, 'rating'));
    check(`${lng} google + live: count is Google's live one`, stat(html, 'count')?.[0] === (1312).toLocaleString(), stat(html, 'count'));
    check(`${lng} google + live: stored copy not shown`, !html.includes('>4.1<') && !html.includes('>40<'));
    check(`${lng} google + live: labelled as Google reviews`, stat(html, 'count')?.[1] === tr('drawer.reviewsOn.google'));
    check(`${lng} google + live: Google Maps mark and "does not verify" line`, attributed(html, lng), html);

    // Google answered with no rating: "—" and the unrated label, still credited.
    html = render(googleListing, null);
    check(`${lng} google + no rating: "—"`, stat(html, 'rating')?.[0] === '—', stat(html, 'rating'));
    check(`${lng} google + no rating: unrated label`, stat(html, 'rating')?.[1] === tr('card.unrated'));
    check(`${lng} google + no rating: count 0, not the copy`, stat(html, 'count')?.[0] === '0', stat(html, 'count'));
    check(`${lng} google + no rating: attributed`, attributed(html, lng));

    // Google did not answer (loading, quota, error): stored figure, no Google credit.
    html = render(googleListing, undefined);
    check(`${lng} google + no answer: stored rating`, stat(html, 'rating')?.[0] === '4.1', stat(html, 'rating'));
    check(`${lng} google + no answer: stored count`, stat(html, 'count')?.[0] === '40', stat(html, 'count'));
    check(`${lng} google + no answer: no live-rating note`, !html.includes('data-google-rating-note'));

    // Doctoralia with a Google answer: keeps its own figure and label, no Google credit.
    html = render(doctoralia, live);
    check(`${lng} doctoralia + Google answer: own rating`, stat(html, 'rating')?.[0] === '5.0', stat(html, 'rating'));
    check(`${lng} doctoralia + Google answer: own count`, stat(html, 'count')?.[0] === (1200).toLocaleString(), stat(html, 'count'));
    check(`${lng} doctoralia + Google answer: own label`, stat(html, 'count')?.[1] === tr('drawer.reviewsOn.doctoralia'));
    check(`${lng} doctoralia + Google answer: no Google credit`, !html.includes('data-google-rating-note') && !html.includes(GOOGLE_MAPS_MARK));
}

// Text parity for the new line.
check('en: rating note says Google does not verify', /Google does not verify reviews/.test(GOOGLE_ATTRIBUTION_TEXT.en.ratingNote));
check('es: rating note says Google does not verify', /Google no verifica las reseñas/.test(GOOGLE_ATTRIBUTION_TEXT.es.ratingNote));

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
