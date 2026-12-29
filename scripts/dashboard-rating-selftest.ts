/**
 * A clinic's dashboard never presents the copy of Google's rating stored on a
 * Google-only listing (`source = 'google'`, issue #79) as the clinic's rating:
 * not on the Overview's Rating tile (StatsSummary), and not in the doctor
 * site's "what we already know" list (SiteKnown), which drops the row instead
 * of offering a "+ Add" for a rating nobody can add. Other listings keep their
 * own figure, and a listing with a count but no rating no longer shows "0.0".
 *
 * Renders the real StatsSummary and SiteKnown that DashboardPage and
 * ClinicSitePanel draw, in English and Spanish, and checks the text a person
 * reads. No network.
 *   npx tsx scripts/dashboard-rating-selftest.ts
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
import type { ProviderStats } from '../src/hooks/useProviderStats';
import { ownRating } from '../src/utils/ownRating';

// The icons pull in image files, which Vite handles and Node does not.
register('data:text/javascript,' + encodeURIComponent(
    'export async function load(url, ctx, next) {'
    + ' if (/\\.(webp|png|jpe?g|svg|gif|css)$/.test(url)) return { format: "module", source: "export default \\"\\"", shortCircuit: true };'
    + ' return next(url, ctx); }',
));
(globalThis as { React?: typeof React }).React = React;
const { StatsSummary } = await import('../src/components/account/StatsPanel');
const { SiteKnown } = await import('../src/components/account/SiteKnown');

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

// Synthetic listings; the figures are easy to spot in the text.
const base = {
    id: '00000000-0000-4000-8000-000000000002',
    name: 'Clínica Ejemplo',
    specialty: ['dentistry'],
    country: 'MX',
    city: 'Tijuana',
    region: 'sandiego-tijuana',
    languages: [],
    services: [],
    insurances: [],
} as unknown as Provider;
const listing = (over: Record<string, unknown>): Provider => ({ ...base, ...over } as Provider);
const google = listing({ source: 'google', rating: 4.6, reviewCount: 212 });
const doctoralia = listing({ source: 'doctoralia', rating: 4.9, reviewCount: 38 });
const countNoRating = listing({ source: 'doctoralia', rating: 0, reviewCount: 3 });

// The rule.
check('ownRating: Google-only listing has none', ownRating(google) === null);
check('ownRating: Doctoralia keeps its figure', JSON.stringify(ownRating(doctoralia)) === JSON.stringify({ rating: 4.9, count: 38 }));
check('ownRating: a count with no rating is none, not 0.0', ownRating(countNoRating) === null);

/** What a person reads: the markup's text, without tags (icon paths are full of digits). */
const textOf = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const noop = () => {};
// The two states StatsSummary draws: too little traffic yet, and enough.
const collecting = { ready: false } as unknown as ProviderStats;
const ready = { ready: true, totals: { views: 1234, contacts: 7 } } as unknown as ProviderStats;
const summary = (p: Provider, stats: ProviderStats) => textOf(createElement(StatsSummary, { clinic: p, stats, loading: false, onSeeInsights: noop }));
const known = (p: Provider) => textOf(createElement(SiteKnown, { clinic: p, onEdit: noop, suggesting: false, found: false }));

for (const lang of ['en', 'es'] as const) {
    await i18n.changeLanguage(lang);
    const ratingLabel = i18n.t('account.statRating');
    const knownLabel = i18n.t('account.site.known.rating');

    // Overview tiles.
    const gCollecting = summary(google, collecting);
    check(`overview (${lang}), collecting: a Google-only listing shows no rating tile`, !gCollecting.includes('4.6') && !gCollecting.includes(ratingLabel), gCollecting);
    const gReady = summary(google, ready);
    check(`overview (${lang}), ready: a Google-only listing's Rating tile shows "—", not Google's copy`, !gReady.includes('4.6') && gReady.includes(`— ${ratingLabel}`), gReady);
    check(`overview (${lang}), ready: views and contacts still show`, gReady.includes((1234).toLocaleString(lang)) && gReady.includes(' 7 '), gReady);
    check(`overview (${lang}), collecting: a Doctoralia listing keeps its rating tile`, summary(doctoralia, collecting).includes(`4.9 ${ratingLabel}`));
    check(`overview (${lang}), ready: a Doctoralia listing keeps its rating`, summary(doctoralia, ready).includes(`4.9 ${ratingLabel}`));
    check(`overview (${lang}): a count with no rating is not "0.0"`, !summary(countNoRating, ready).includes('0.0') && summary(countNoRating, collecting).trim() === '');

    // The doctor site's "what we already know" list.
    const gKnown = known(google);
    check(`site checklist (${lang}): a Google-only listing has no rating row`, !gKnown.includes(knownLabel) && !gKnown.includes('4.6') && !gKnown.includes('212'), gKnown);
    // phone, whatsapp, services, languages, insurance, licence, website: 7 rows, none set.
    check(`site checklist (${lang}): the count leaves the rating row out`, gKnown.includes(i18n.t('account.site.known.count', { have: 0, total: 7 })), gKnown);
    const dKnown = known(doctoralia);
    check(`site checklist (${lang}): a Doctoralia listing keeps its rating row`, dKnown.includes(i18n.t('account.site.known.ratingValue', { rating: '4.9', count: 38 })), dKnown);
    check(`site checklist (${lang}): a Doctoralia listing counts 8 rows`, dKnown.includes(i18n.t('account.site.known.count', { have: 1, total: 8 })), dKnown);
}

if (failures) { console.log(`\n${failures} check(s) FAILED`); process.exit(1); }
console.log('\nall passed');
