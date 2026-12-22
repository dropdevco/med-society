/**
 * Checks for the dashboard's claims list (src/lib/claimsList.ts): someone who
 * already runs one listing still sees every other claim they made, with the
 * latest claim per listing, newest first. Made-up rows, no network.
 *
 *   npx tsx scripts/my-claims-selftest.ts
 */
import { claimsToList } from '../src/lib/claimsList';
import type { ClaimRow } from '../src/hooks/useMyClinic';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const row = (id: string, provider: string, status: ClaimRow['status'], day: number): ClaimRow => ({
    id, provider_id: provider, status, created_at: `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`, review_note: null,
});

// One approved listing (A) and a second claim (B) still in review: the case that was hidden.
const runsOne = [row('c1', 'A', 'approved', 1), row('c2', 'B', 'pending', 5)];
const shown = claimsToList(runsOne, ['A']);
check('a second claim shows while the first listing is managed', shown.length === 1 && shown[0].provider_id === 'B', shown);
check('the managed listing is not listed again', !shown.some((c) => c.provider_id === 'A'));

// Three claims, none approved yet: all of them, newest first.
const three = claimsToList([row('c1', 'A', 'pending', 1), row('c2', 'B', 'needs_info', 3), row('c3', 'C', 'rejected', 2)], []);
check('every claim is listed', three.length === 3, three.map((c) => c.id));
check('newest first', three.map((c) => c.id).join() === 'c2,c3,c1', three.map((c) => c.id));

// A rejected claim, then a new one on the same listing: only the new one.
const again = claimsToList([row('old', 'A', 'rejected', 1), row('new', 'A', 'pending', 20)], []);
check('one entry per listing, the latest', again.length === 1 && again[0].id === 'new', again);

// An approved claim on a listing the user no longer manages (removed from the team) is not "in review".
check('an approved claim is never shown as waiting', claimsToList([row('c1', 'A', 'approved', 1)], []).length === 0);

// Statuses a claim can have are all kept.
const all = claimsToList((['incomplete', 'pending', 'needs_info', 'rejected'] as const).map((s, i) => row(`s${i}`, `P${i}`, s, i + 1)), ['X']);
check('incomplete, pending, needs_info and rejected are all listed', all.length === 4, all.map((c) => c.status));

if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nmy-claims: all passing');
