/**
 * Reviews from Google are credited to Google on the profile, in both
 * languages, and our own reviews are not. Renders the real ReviewCarousel the
 * profile page uses (ProviderView passes it the merged list).
 *   npx tsx scripts/google-attribution-selftest.ts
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
import { GOOGLE_ATTRIBUTION_TEXT, GOOGLE_MAPS_MARK, googleAuthorUrl } from '../src/utils/googleAttribution';
import { mergeReviews } from '../src/utils/mergeReviews';
import type { ReviewItem } from '../src/types/review';

// The carousel's icons pull in image files, which Vite handles and Node does
// not. Stand them in with an empty URL, then load the component.
register('data:text/javascript,' + encodeURIComponent(
    'export async function load(url, ctx, next) {'
    + ' if (/\\.(webp|png|jpe?g|svg|gif|css)$/.test(url)) return { format: "module", source: "export default \\"\\"", shortCircuit: true };'
    + ' return next(url, ctx); }',
));
(globalThis as { React?: typeof React }).React = React;
const { ReviewCarousel } = await import('../src/components/provider/ReviewCarousel');

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};
const count = (html: string, needle: string) => html.split(needle).length - 1;

await i18n.use(initReactI18next).init({
    resources: { en: { translation: en }, es: { translation: es } },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
});

const stored: ReviewItem = {
    author_name: 'M. R.', rating: 5, text: 'Muy amable.', relative_time_description: '2 months ago', published_ms: 2_000,
};
const google: ReviewItem = {
    author_name: 'Ana López', rating: 4, text: 'Good visit.', relative_time_description: 'a month ago', published_ms: 3_000,
    source: 'google', author_url: 'https://www.google.com/maps/contrib/123/reviews',
};
const googleNoUrl: ReviewItem = { ...google, author_name: 'Luis', author_url: undefined, published_ms: 1_000 };

const render = (reviews: ReviewItem[]) =>
    renderToStaticMarkup(createElement(ReviewCarousel, { reviews, loading: false }));

// Text parity: both languages filled, the note says Google does not verify.
for (const [lang, text] of Object.entries(GOOGLE_ATTRIBUTION_TEXT)) {
    check(`${lang}: no empty string`, Object.values(text).every((s) => s.trim().length > 0));
    check(`${lang}: the note names Google Maps`, text.note.includes(GOOGLE_MAPS_MARK), text.note);
}
check('en: says Google does not verify', /does not verify/.test(GOOGLE_ATTRIBUTION_TEXT.en.note));
check('es: says Google does not verify', /no las verifica/.test(GOOGLE_ATTRIBUTION_TEXT.es.note));

// Only our own reviews: no Google mark, no note.
{
    const html = render([stored]);
    check('stored only: no Google Maps mark', !html.includes('data-google-mark'), html);
    check('stored only: no Google note', !html.includes('data-google-note'));
    check('stored only: author name not linked', !html.includes('<a '));
}

// Mixed list, as ProviderView builds it: one carousel, the mark only on Google's card.
for (const lng of ['en', 'es'] as const) {
    await i18n.changeLanguage(lng);
    const html = render(mergeReviews([stored], [google, googleNoUrl]));
    check(`${lng} mixed: one mark per Google review`, count(html, 'data-google-mark') === 2, count(html, 'data-google-mark'));
    check(`${lng} mixed: note shown once`, count(html, 'data-google-note') === 1);
    check(`${lng} mixed: note in ${lng}`, html.includes(GOOGLE_ATTRIBUTION_TEXT[lng].note));
    check(`${lng} mixed: author linked to Google profile`, html.includes('href="https://www.google.com/maps/contrib/123/reviews"'));
    check(`${lng} mixed: link opens safely`, html.includes('rel="noopener noreferrer"'));
    check(`${lng} mixed: one link only (no URL, no link)`, count(html, '<a ') === 1, count(html, '<a '));
    check(`${lng} mixed: every author still named`, ['M. R.', 'Ana López', 'Luis'].every((n) => html.includes(n)));
}
await i18n.changeLanguage('en');

// Loading and empty states are unchanged: no note before reviews arrive.
check('loading: no Google note', !renderToStaticMarkup(createElement(ReviewCarousel, { reviews: [google], loading: true })).includes('data-google-note'));
check('empty: renders nothing', render([]) === '');

// Author links: only https on a Google domain.
const url = (author_url?: string) => googleAuthorUrl({ ...google, author_url });
check('link: google.com https kept', url('https://www.google.com/maps/contrib/1') === 'https://www.google.com/maps/contrib/1');
check('link: http dropped', url('http://www.google.com/maps/contrib/1') === undefined);
check('link: other host dropped', url('https://evil.example/google.com') === undefined);
check('link: look-alike host dropped', url('https://google.com.evil.example/x') === undefined);
check('link: javascript: dropped', url('javascript:alert(1)') === undefined);
check('link: not a URL dropped', url('not a url') === undefined);
check('link: stored review never linked', googleAuthorUrl({ ...stored, author_url: 'https://www.google.com/x' }) === undefined);

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
