/**
 * Checks for Admin → Directory, "What we know about each live clinic"
 * (src/components/admin/CompletenessCard.tsx, which DirectoryPanel in
 * SitePanel.tsx renders, and src/utils/adminCompleteness.ts). No network: the card is
 * rendered from made-up counts with react-dom/server. The SQL behind the
 * per-region rows (migration 0102) is checked by supabase/tests/admin-completeness/run.sh.
 *
 *   npx tsx scripts/admin-completeness-selftest.ts
 */
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CompletenessCard } from '../src/components/admin/CompletenessCard';
import { completenessView, isMissingFunction, type RegionCompleteness } from '../src/utils/adminCompleteness';

// Plain tsx compiles JSX the old way and needs `React` in scope (as in visit-feedback-admin-selftest.ts).
(globalThis as { React?: typeof React }).React = React;

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

// 0026's whole-directory figures: 100 live, 80 with a phone, 30 with services.
const OVERALL = { live: 100, phone: 80, services: 30, photo: 50 };
// 0102's rows: Tijuana 40 live, Juárez 60 live (sums match OVERALL).
const ROWS: RegionCompleteness[] = [
    { region: 'elpaso-juarez', live: 60, phone: 55, services: 25, photo: 20, prices: 9, licensed: 30 },
    { region: 'sandiego-tijuana', live: 40, phone: 25, services: 5, photo: 30, prices: 2, licensed: 11 },
];
const render = (region: string, rows: RegionCompleteness[] | null, gap?: 'loading' | 'missing' | 'failed') =>
    renderToStaticMarkup(createElement(CompletenessCard, { region, overall: OVERALL, rows, gap }));
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// ── The pure rules ──
const tj = completenessView('sandiego-tijuana', OVERALL, ROWS);
check('a chosen region counts only its own listings', tj.scope === 'region' && tj.live === 40 && tj.counts.phone === 25 && tj.counts.prices === 2, tj);
const all = completenessView('all', OVERALL, ROWS);
check('"all regions" sums the rows, and matches 0026', all.live === 100 && all.counts.phone === 80 && all.counts.services === 30 && all.counts.photo === 50, all);
check('`region` and `live` are not counted as fields', !('region' in all.counts) && !('live' in all.counts), all.counts);
const none = completenessView('sandiego-tijuana', OVERALL, null);
check('without 0102 the figures are 0026\'s, marked all-region', none.scope === 'all' && none.live === 100 && none.counts.phone === 80 && !('live' in none.counts), none);
const empty = completenessView('(none)', OVERALL, ROWS);
check('a region with no live listing counts nothing (not the whole directory)', empty.scope === 'region' && empty.live === 0 && Object.keys(empty.counts).length === 0, empty);

check('PostgREST\'s "function not found" is read as missing', isMissingFunction('Could not find the function public.admin_completeness_by_region without parameters in the schema cache'));
check('Postgres\'s own "does not exist" is read as missing', isMissingFunction('function public.admin_completeness_by_region() does not exist'));
check('"not authorized" and network errors are not "missing"', !isMissingFunction('not authorized') && !isMissingFunction('Failed to fetch'));

// ── The card, as DirectoryPanel renders it ──
const tjHtml = text(render('sandiego-tijuana', ROWS));
check('Tijuana: the bars are out of Tijuana\'s 40 live listings', tjHtml.includes('of 40') && !tjHtml.includes('of 100'), tjHtml);
check('Tijuana: the hint names the region', tjHtml.includes('San Diego') || tjHtml.includes('Tijuana'), tjHtml);
check('per-region rows add prices and licence', tjHtml.includes('Services with a price') && tjHtml.includes('Licence published or checked'), tjHtml);
check('"Services listed" no longer promises prices', tjHtml.includes('Services listed') && !tjHtml.includes('Services / prices'), tjHtml);

const missing = text(render('sandiego-tijuana', null, 'missing'));
check('0102 not applied: the hint says the figures are for all regions, and why', missing.includes('all regions') && missing.includes('migration 0102') && missing.includes('does not apply'), missing);
check('0102 not applied: the bars are out of the whole directory', missing.includes('of 100'), missing);
check('0102 not applied: no prices or licence bar (0026 has none)', !missing.includes('Services with a price') && !missing.includes('Licence published or checked'), missing);

const failed = text(render('sandiego-tijuana', null, 'failed'));
check('a failed call says it did not load, not that a migration is missing', failed.includes('did not load') && !failed.includes('migration 0102'), failed);
const loading = text(render('sandiego-tijuana', null, 'loading'));
check('while loading, the hint says the region figures are coming', loading.includes('loading') && loading.includes('all regions'), loading);
const allMissing = text(render('all', null, 'missing'));
check('"all regions" without 0102 shows 0026 with the plain hint', allMissing.includes('share of live listings with the field filled in') && !allMissing.includes('does not apply') && allMissing.includes('of 100'), allMissing);

if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nall admin-completeness checks passed');
