/**
 * A turned-down claim: the claim page says when a new one can be sent, in the
 * page's language, and its 30 days match the database's.
 *
 *   npx tsx scripts/claim-retry-selftest.ts
 *
 * `claimRetry` is what ClaimPage calls with the claim's reviewed_at and the
 * page's language; the last check makes sure the page still does. No network.
 */
import { readFileSync } from 'node:fs';
import { REJECT_COOLDOWN_DAYS, claimRetry } from '../src/utils/claimRetry';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
    if (!ok) failures++;
}

// Noon UTC, so the date is the same in every time zone from UTC-11 to UTC+11.
const reviewed = '2027-02-02T12:00:00Z';
const day = 86_400_000;
const opensAt = Date.parse(reviewed) + 30 * day;

{
    const es = claimRetry(reviewed, 'es', opensAt - day);
    check('Spanish page: the date is written in Spanish, day before month', es.date === '4 de marzo de 2027', es.date);
    const esMx = claimRetry(reviewed, 'es-MX', opensAt - day);
    check('a regional Spanish code (es-MX) is Spanish too', esMx.date === es.date, esMx.date);
    const en = claimRetry(reviewed, 'en', opensAt - day);
    check('English page: the month is named, never 3/4/2027', en.date === 'March 4, 2027', en.date);
    check('an unknown language falls back to English', claimRetry(reviewed, 'fr', opensAt).date === en.date);
    check('no date is written in digits only, in either language', ![es.date, en.date].some((d) => /^\d+\/\d+\/\d+$/.test(d)));
}

{
    check('29 days after the decision: not yet', claimRetry(reviewed, 'es', opensAt - day).canRetry === false);
    check('one minute before 30 days: not yet', claimRetry(reviewed, 'es', opensAt - 60_000).canRetry === false);
    check('at 30 days: a new claim can be sent', claimRetry(reviewed, 'es', opensAt).canRetry === true);
}

{
    const sql = readFileSync('supabase/migrations/0047_claim_verification.sql', 'utf8');
    const m = /status = 'rejected' and v_claim\.reviewed_at > now\(\) - interval '(\d+) days'/.exec(sql);
    check('the page waits as long as the database does (submit_claim, 0047)', !!m && Number(m[1]) === REJECT_COOLDOWN_DAYS, m ? m[1] : 'rule not found in 0047');
}

{
    // Wiring: the rejected screen must use claimRetry, not the device's date format.
    const page = readFileSync('src/pages/ClaimPage.tsx', 'utf8');
    check('ClaimPage uses claimRetry with the page language', /claimRetry\(claim\.reviewed_at, i18n\.language\)/.test(page) && !/toLocaleDateString\(\)/.test(page));
}

console.log(failures ? `\n${failures} failed` : '\nall passing');
process.exit(failures ? 1 : 0);
