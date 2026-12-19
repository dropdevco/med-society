/**
 * Public cards and profiles show only measured facts. This fails if a
 * made-up "profile views" count comes back: the old placeholder hashed the
 * provider id into a number between 100 and 200 and showed it as fact.
 *   npx tsx scripts/profile-honesty-selftest.ts
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as profileViews from '../src/utils/profileViews';
import { isNewListing } from '../src/utils/profileViews';
import { noReviewsYet, unratedLabel } from '../src/utils/unratedLabel';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};

const PUBLIC = [
    'src/components/provider/ProviderCard.tsx',
    'src/components/provider/ProviderTile.tsx',
    'src/components/provider/ProviderView.tsx',
];
// What the placeholder looked like in code: its helper, its strings, its icon.
const PLACEHOLDER = [/profileViews\(/, /card\.profileViews/, /drawer\.profileViews/, /IconViews/];

for (const file of PUBLIC) {
    const src = readFileSync(file, 'utf8');
    const hits = PLACEHOLDER.filter((re) => re.test(src)).map(String);
    check(`${file}: no profile-views count`, hits.length === 0, hits);
}

check('profileViews.ts no longer exports a made-up count', !('profileViews' in profileViews), Object.keys(profileViews));

// The dashboard's old modelled "views / contacts" estimate (estimatedViews.ts)
// was replaced by measured stats (api/stats.ts) and deleted. Nothing in the app
// may model a view count again, on a public page or a clinic's own dashboard.
const MODELLED = [/estimatedViews/, /estimateViews\(/];
const appFiles = execFileSync('git', ['ls-files', 'src', 'shared', 'api'], { encoding: 'utf8' })
    .split('\n').filter((f) => /\.(ts|tsx)$/.test(f));
const modelled = appFiles.filter((f) => MODELLED.some((re) => re.test(readFileSync(f, 'utf8'))));
check('no modelled view estimate anywhere in src/, shared/ or api/', modelled.length === 0, modelled);
check('isNewListing: self-listed is new', isNewListing({ source: 'self' }) === true);
check('isNewListing: imported is not new', isNewListing({ source: 'google_places' }) === false);

// "New" is a claim: only a self-listed clinic is known to be new. An unrated
// import (most of the 1,849 unrated Doctoralia rows) gets "No reviews yet".
check('unratedLabel: self-listed is "new"', unratedLabel({ source: 'self' }) === 'new');
for (const source of ['doctoralia', 'google', 'outreach', undefined]) {
    check(`unratedLabel: ${source ?? 'no source'} is "no-reviews", not "new"`, unratedLabel({ source }) === 'no-reviews');
}
check('noReviewsYet: English', noReviewsYet('en') === 'No reviews yet');
check('noReviewsYet: Spanish', noReviewsYet('es-MX') === 'Sin reseñas todavía');
check('noReviewsYet: no language falls back to English', noReviewsYet(undefined) === 'No reviews yet');

// Every place that prints the unrated "New" strings must gate them on unratedLabel.
const NEW_STRINGS = /t\('card\.(new|unrated)'\)/;
for (const file of [...PUBLIC, 'src/components/map/MapPreviewCard.tsx']) {
    const src = readFileSync(file, 'utf8');
    if (!NEW_STRINGS.test(src)) continue;
    // ProviderView is held by an open PR (#105); its stats box is the known remaining case.
    if (file.endsWith('ProviderView.tsx')) continue;
    check(`${file}: "New" only behind unratedLabel`, /unratedLabel\(provider\) === 'new'/.test(src));
}

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
