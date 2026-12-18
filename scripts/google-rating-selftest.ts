/**
 * A Google-only listing's profile shows Google's live rating, not the copy
 * stored at import (issue #79, step 2). No network: the Place Details answer
 * is stubbed, and the wiring is checked in the source.
 *   npx tsx scripts/google-rating-selftest.ts
 */
import { readFileSync } from 'node:fs';
import { liveGoogleRating, profileRating } from '../src/utils/profileRating';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (ok) console.log(`  ok    ${label}`);
    else { failures++; console.log(` FAIL  ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// What Place Details hands back.
check('live: rating and count read', same(liveGoogleRating({ rating: 4.6, user_ratings_total: 312 }), { rating: 4.6, count: 312 }));
check('live: no rating is null', liveGoogleRating({ user_ratings_total: 3 }) === null);
check('live: zero reviews is null', liveGoogleRating({ rating: 5, user_ratings_total: 0 }) === null);
check('live: no count is null', liveGoogleRating({ rating: 4.2 }) === null);
check('live: out of range is null', liveGoogleRating({ rating: 0, user_ratings_total: 9 }) === null
    && liveGoogleRating({ rating: 7, user_ratings_total: 9 }) === null);
check('live: nothing at all is null', liveGoogleRating(null) === null && liveGoogleRating(undefined) === null);

const googleListing = { source: 'google' as const, rating: 4.1, reviewCount: 40 };
const doctoralia = { source: 'doctoralia' as const, rating: 5, reviewCount: 12 };
const live = { rating: 4.6, count: 312 };

// What the stats box shows.
check('google + live answer: live figure', same(profileRating(googleListing, live), { rating: 4.6, count: 312, live: true }));
check('google + Google has no rating: "—", not the old copy',
    same(profileRating(googleListing, null), { rating: null, count: 0, live: true }));
check('google + no answer yet / error: stored figure, as before',
    same(profileRating(googleListing, undefined), { rating: 4.1, count: 40, live: false }));
check('doctoralia + a Google answer: keeps its own figure',
    same(profileRating(doctoralia, live), { rating: 5, count: 12, live: false }));
check('unrated doctoralia: null rating', profileRating({ ...doctoralia, rating: 0, reviewCount: 0 }, undefined).rating === null);

// Wiring: the hook asks for the fields in its one call, and the profile uses them.
const hook = readFileSync('src/hooks/useGoogleReviews.ts', 'utf8');
check('hook asks Place Details for rating and user_ratings_total',
    /fields:\s*\[[^\]]*'rating'[^\]]*'user_ratings_total'/.test(hook));
check('hook makes one getDetails call', hook.split('getDetails(').length - 1 === 1);
check('hook returns the rating', /return \{[^}]*\brating\b[^}]*\}/.test(hook));
const view = readFileSync('src/components/provider/ProviderView.tsx', 'utf8');
check('ProviderView stats use profileRating', /profileRating\(provider, liveRating\)/.test(view));
check('ProviderView stats no longer print the stored count', !/provider\.reviewCount/.test(view));

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
