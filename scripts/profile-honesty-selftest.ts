/**
 * Public cards and profiles show only measured facts. This fails if a
 * made-up "profile views" count comes back: the old placeholder hashed the
 * provider id into a number between 100 and 200 and showed it as fact.
 *   npx tsx scripts/profile-honesty-selftest.ts
 */
import { readFileSync } from 'node:fs';
import * as profileViews from '../src/utils/profileViews';
import { isNewListing } from '../src/utils/profileViews';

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
check('isNewListing: self-listed is new', isNewListing({ source: 'self' }) === true);
check('isNewListing: imported is not new', isNewListing({ source: 'google_places' }) === false);

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
