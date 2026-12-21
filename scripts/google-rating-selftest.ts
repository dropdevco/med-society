/**
 * A Google-only listing's profile shows Google's live rating, not the copy
 * stored at import, and credits it to Google Maps with the line that Google
 * does not verify reviews (issue #79, step 2). When Google gives no answer, or
 * has not answered yet, it shows no rating at all: never the stored copy
 * (decision council, 20 Dec 2026). Other listings keep their own stored
 * figure, labelled with their source. No network: the Place Details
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
import { PLACE_DETAILS_FIELDS, liveGoogleRating, profileRating, type LiveGoogleRating } from '../src/utils/profileRating';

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
type P = { source: 'google' | 'doctoralia' | 'manual'; rating: number; reviewCount: number };
const googleListing: P = { source: 'google', rating: 4.1, reviewCount: 40 };
const doctoralia: P = { source: 'doctoralia', rating: 5, reviewCount: 1200 };
const manual: P = { source: 'manual', rating: 4.8, reviewCount: 7 };
const live = { rating: 4.6, count: 1312 };

const render = (provider: P, liveRating: LiveGoogleRating | null | undefined, pending = false) =>
    renderToStaticMarkup(createElement(ProfileStats, { provider, liveRating, pending }));
const storedShown = (html: string) => html.includes('>4.1<') || html.includes('>40<');

// One source's figure, never a mix: the rule itself, before any rendering.
check('rule: google + answer is Google\'s figure only', same(profileRating(googleListing, live), { rating: 4.6, count: 1312, state: 'live' }));
check('rule: google + no answer is no rating, not the copy', same(profileRating(googleListing, undefined), { rating: null, count: null, state: 'unavailable' }));
check('rule: google + loading is no rating, not the copy', same(profileRating(googleListing, undefined, true), { rating: null, count: null, state: 'pending' }));
check('rule: a late answer wins over pending', profileRating(googleListing, live, true).state === 'live');
check('rule: doctoralia keeps its own figure, whatever Google says',
    [live, null, undefined].every((l) => same(profileRating(doctoralia, l), { rating: 5, count: 1200, state: 'stored' })));
check('rule: doctoralia is never pending on Google', profileRating(doctoralia, undefined, true).state === 'stored');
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
    check(`${lng} google + live: stored copy not shown`, !storedShown(html));
    check(`${lng} google + live: labelled as Google reviews`, stat(html, 'count')?.[1] === tr('drawer.reviewsOn.google'));
    check(`${lng} google + live: Google Maps mark and "does not verify" line`, attributed(html, lng), html);

    // Google answered with no rating: "—" and the unrated label, still credited.
    html = render(googleListing, null);
    check(`${lng} google + no rating: "—"`, stat(html, 'rating')?.[0] === '—', stat(html, 'rating'));
    check(`${lng} google + no rating: unrated label`, stat(html, 'rating')?.[1] === tr('card.unrated'));
    check(`${lng} google + no rating: count 0, not the copy`, stat(html, 'count')?.[0] === '0', stat(html, 'count'));
    check(`${lng} google + no rating: attributed`, attributed(html, lng));

    // Google gave no answer (no place id, quota, error): no rating, never the copy.
    html = render(googleListing, undefined);
    check(`${lng} google + no answer: rating "—"`, stat(html, 'rating')?.[0] === '—', stat(html, 'rating'));
    check(`${lng} google + no answer: says Google's rating is not available`,
        stat(html, 'rating')?.[1] === GOOGLE_ATTRIBUTION_TEXT[lng].ratingUnavailable, stat(html, 'rating'));
    check(`${lng} google + no answer: count "—"`, stat(html, 'count')?.[0] === '—', stat(html, 'count'));
    check(`${lng} google + no answer: stored copy not shown`, !storedShown(html), html);
    check(`${lng} google + no answer: no live-rating note`, !html.includes('data-google-rating-note'));

    // Google still loading: nothing yet, not even a flash of the copy.
    html = render(googleListing, undefined, true);
    check(`${lng} google + loading: rating "—"`, stat(html, 'rating')?.[0] === '—', stat(html, 'rating'));
    check(`${lng} google + loading: says it is checking Google`,
        stat(html, 'rating')?.[1] === GOOGLE_ATTRIBUTION_TEXT[lng].ratingPending, stat(html, 'rating'));
    check(`${lng} google + loading: count "—"`, stat(html, 'count')?.[0] === '—', stat(html, 'count'));
    check(`${lng} google + loading: stored copy not shown`, !storedShown(html), html);
    check(`${lng} google + loading: marked busy`, html.includes('aria-busy="true"'));

    // Doctoralia with a Google answer: keeps its own figure and label, no Google credit.
    html = render(doctoralia, live);
    check(`${lng} doctoralia + Google answer: own rating`, stat(html, 'rating')?.[0] === '5.0', stat(html, 'rating'));
    check(`${lng} doctoralia + Google answer: own count`, stat(html, 'count')?.[0] === (1200).toLocaleString(), stat(html, 'count'));
    check(`${lng} doctoralia + Google answer: own label`, stat(html, 'count')?.[1] === tr('drawer.reviewsOn.doctoralia'));
    check(`${lng} doctoralia + Google answer: no Google credit`, !html.includes('data-google-rating-note') && !html.includes(GOOGLE_MAPS_MARK));

    // Doctoralia with Google failing or loading: still its own figure, never waiting on Google.
    for (const [what, l, pend] of [['no answer', undefined, false], ['loading', undefined, true]] as const) {
        html = render(doctoralia, l, pend);
        check(`${lng} doctoralia + Google ${what}: own rating and count`,
            stat(html, 'rating')?.[0] === '5.0' && stat(html, 'count')?.[0] === (1200).toLocaleString(), [stat(html, 'rating'), stat(html, 'count')]);
        check(`${lng} doctoralia + Google ${what}: rated label`, stat(html, 'rating')?.[1] === tr('drawer.rating'));
    }

    // Another non-Google listing: its stored figure under the plain label, as main shows it.
    html = render(manual, live);
    check(`${lng} other source: own rating`, stat(html, 'rating')?.[0] === '4.8', stat(html, 'rating'));
    check(`${lng} other source: own count and label`,
        stat(html, 'count')?.[0] === '7' && stat(html, 'count')?.[1] === tr('drawer.reviewsOn.other'), stat(html, 'count'));
    check(`${lng} other source: no Google credit`, !html.includes(GOOGLE_MAPS_MARK));
}

// The mark follows Google's text rules: untranslated, one line, Roboto 400, 12px.
{
    const html = render(googleListing, live);
    const mark = html.match(/<span data-google-mark[^>]*>[^<]*<\/span>/)?.[0] ?? '';
    check('mark: says "Google Maps"', mark.endsWith(`>${GOOGLE_MAPS_MARK}</span>`), mark);
    check('mark: not translated, one line', mark.includes('translate="no"') && mark.includes('white-space:nowrap'), mark);
    check('mark: Roboto 400, 12px, Google\'s colour', /font-family:Roboto/.test(mark) && mark.includes('font-weight:400')
        && mark.includes('font-size:12px') && mark.includes('var(--gmaps-mark)'), mark);
}

// Text parity for the new line.
check('en: rating note says Google does not verify', /Google does not verify reviews/.test(GOOGLE_ATTRIBUTION_TEXT.en.ratingNote));
check('es: rating note says Google does not verify', /Google no verifica las reseñas/.test(GOOGLE_ATTRIBUTION_TEXT.es.ratingNote));
check('both languages say when Google\'s rating is not available',
    GOOGLE_ATTRIBUTION_TEXT.en.ratingUnavailable === 'Rating from Google not available'
    && GOOGLE_ATTRIBUTION_TEXT.es.ratingUnavailable === 'Calificación de Google no disponible');

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
