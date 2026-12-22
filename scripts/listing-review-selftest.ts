/**
 * Checks for /admin → New listings (migration 0099): warnings, wording and the
 * wiring. No network. The database rules are in supabase/tests/listing-reviews,
 * the e-mails in scripts/claim-notify-selftest.ts.
 *
 *   npx tsx scripts/listing-review-selftest.ts
 */
import { readFileSync } from 'node:fs';
import { confirmText, mailLine, reviewError, sentBy, warnings, type Decided, type Waiting } from '../src/lib/listingReviewRules';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const w: Waiting = {
    id: 'p-1', name: 'Clínica Nueva', kind: null, specialty: ['dentist'], country: 'MX', city: 'Tijuana', address: 'Calle 1', lat: 32.5, lng: -117,
    phone: '664 111 2222', email: null, website: null, description: null, source: 'self', sender: 'a@b.test', confirmed: true,
    sent_at: '2026-12-21T10:00:00Z', lookalikes: [],
};
const like = { id: 'p-2', name: 'Clínica Nueba', city: 'Tijuana', status: 'live', same_phone: false, claimed: false };

check('nothing to warn about', warnings(w).length === 0, warnings(w));
check('a city-centre pin is pointed out', warnings({ ...w, lat: 32.5149, lng: -117.0382 })[0].includes('middle of the city'));
check('same phone outranks a similar name', warnings({ ...w, lookalikes: [{ ...like, same_phone: true }] })[0].includes('same phone') && warnings({ ...w, lookalikes: [like] })[0].includes('similar name'));
check('no phone, and an unconfirmed sender', warnings({ ...w, phone: ' ', confirmed: false }).length === 2);
check('who sent it', sentBy(w) === 'Sent by a@b.test on 2026-12-21.', sentBy(w));
check('one we added ourselves', sentBy({ ...w, sender: null, source: 'google' }) === 'Added by us from Google on 2026-12-21. Nobody to tell.');
check('the question says who is e-mailed', confirmText('X', 'published', 'a@b.test').endsWith('We will e-mail a@b.test.') && confirmText('X', 'declined', null).endsWith('Nobody is e-mailed.'));

const d: Decided = { id: 'r', provider_id: 'p-1', name: 'X', city: null, status: 'live', decision: 'published', reason: null, by: 'ana@team.test', decided_at: '2026-12-21T10:00:00Z', email_to: 'a@b.test', email_sent_at: null, email_attempts: 0, latest: true };
check('e-mail: waiting, sent, given up, replaced, nobody',
    mailLine(d).includes('waiting') && mailLine({ ...d, email_sent_at: d.decided_at }).startsWith('E-mailed') && mailLine({ ...d, email_attempts: 5 }).includes('failed 5')
    && mailLine({ ...d, latest: false }).startsWith('Not e-mailed') && mailLine({ ...d, email_to: null }) === 'Nobody to tell');
check('database errors read as sentences', reviewError('changed_meanwhile').startsWith('Someone changed') && reviewError('not_in_queue').startsWith('Someone changed') && reviewError('need_reason').startsWith('Say why'));

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = read('supabase/migrations/0099_listing_reviews.sql');
check('the Admin page has the tab', read('src/pages/AdminPage.tsx').includes("['listings', 'New listings']"));
check('the team alert points at it', sql.includes('/admin?tab=listings'));
for (const lang of ['en', 'es']) {
    const account = JSON.parse(read(`src/i18n/locales/${lang}.json`)).account;
    check(`${lang}: the declined notice is translated`, !!account.declinedTitle && !!account.declinedBody);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
