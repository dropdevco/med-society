/**
 * Checks for the sign-in dead ends: sorting Supabase's errors, spotting a dead
 * e-mail link, and words for every case in both languages. No network.
 *
 *   npx tsx scripts/signin-selftest.ts
 */
import { readFileSync } from 'node:fs';
import { authProblem, expiredLinkLanding, isExpiredLink, withoutLinkError } from '../src/lib/authRules';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

for (const [message, want] of [
    ['Invalid login credentials', 'invalid_credentials'],
    ['Email not confirmed', 'email_not_confirmed'],
    ['email rate limit exceeded', 'rate_limited'],
    ['For security purposes, you can only request this after 42 seconds.', 'rate_limited'],
    ['User already registered', 'user_exists'],
    ['Password should be at least 8 characters.', 'weak_password'],
    ['Unable to validate email address: invalid format', 'bad_email'],
    ['Failed to fetch', 'network'],
    ['Signups not allowed for this instance', 'unknown'],
] as const) check(`"${message}" is ${want}`, authProblem(message) === want, authProblem(message));

const dead = '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';
check('a dead e-mail link is spotted, in the hash or the query', isExpiredLink(dead, '') && isExpiredLink('', '?resume=1&error_code=otp_expired'));
check('a cancelled Google sign-in is not one', !isExpiredLink('#error=access_denied&error_description=The+user+denied', '?next=%2Fdashboard'));
check('a working link is not one', !isExpiredLink('#access_token=x&type=signup', '') && !isExpiredLink('', ''));
check('the rest of the address is kept', withoutLinkError('?resume=1&error=access_denied&error_code=otp_expired') === '?resume=1' && withoutLinkError('?error_code=otp_expired') === '');

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const login = read('src/pages/LoginPage.tsx');
const keys = [...login.matchAll(/'(account\.[A-Za-z]+)'/g)].map((m) => m[1].split('.')[1]);
for (const lang of ['en', 'es']) {
    const account = JSON.parse(read(`src/i18n/locales/${lang}.json`)).account;
    const missing = [...new Set(keys)].filter((k) => !account[k]);
    check(`${lang}: the sign-in page has words for everything it says`, keys.length > 20 && missing.length === 0, missing);
}
check('the sign-in page never shows Supabase’s own message', !/setError\(result\.error\)/.test(login) && !/onError=\{setError\}/.test(login));
check('a dead link goes to sign-in, remembering where it was headed',
    expiredLinkLanding('/dashboard', '', dead) === '/login?link=expired&next=%2Fdashboard' && expiredLinkLanding('/', '', dead) === '/login?link=expired'
    && expiredLinkLanding('/borderhealth', '?resume=1', dead) === '/login?link=expired&next=%2Fborderhealth%3Fresume%3D1'
    && expiredLinkLanding('/login', '?next=%2Fproviders%2Fabc', dead) === '/login?link=expired&next=%2Fproviders%2Fabc'
    && expiredLinkLanding('/reset-password', '', dead) === '/reset-password' && expiredLinkLanding('/dashboard', '', '') === null);
check('the app moves them before it starts', /^import '\.\/lib\/authLanding'/m.test(read('src/main.tsx')));
check('the study’s confirm screen can send the link again', /function ConfirmEmail[\s\S]{0,900}<ResendLink/.test(read('src/components/borderhealth/onboarding/BorderhealthOnboarding.tsx')));

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
