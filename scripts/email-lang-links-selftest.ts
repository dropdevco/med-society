/**
 * Every link to our site in a patient or doctor e-mail opens the site in the
 * language of the part of the e-mail it sits in (`?lng=`, read first by
 * src/i18n/index.ts). Without it, a Spanish e-mail opened on a phone set to
 * English lands on an English page.
 *
 * Renders each e-mail through the same function the sender calls, then reads
 * every href. A bilingual e-mail is cut at its divider, and each part is held
 * to the `lang` it declares. Team alerts and Admin links are not held to this:
 * Admin is English only. No network.
 *
 *   npx tsx scripts/email-lang-links-selftest.ts
 */
import { inLang } from '../api/_mail.js';
import { renderReceipt, type InquiryRow } from '../api/inquiry.js';
import { renderAnswer } from '../api/inquiry-answer.js';
import { renderAppointmentEmail } from '../api/appointment-notify.js';
import { renderEmail as renderClaimEmail, renderDoctorEmail, renderListingReview, type QueuedEmail } from '../api/claim-notify.js';
import { renderEmail as renderReviewEmail, type QueuedReviewEmail } from '../api/review-notify.js';
import { renderInvite, renderLinkNotice, type InviteRow } from '../api/team-invite.js';
import { renderListingRequestReceived, renderNewQuestion, renderPlanEmail, renderWelcome } from '../api/_lifecycle.js';

const SITE = 'https://medsociety.one';
let failed = 0, checked = 0;
const ok = (cond: boolean, what: string) => {
    if (cond) console.log(`  ok   ${what}`);
    else { failed++; console.log(`  FAIL ${what}`); }
};

const unescape = (s: string) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Site links in one piece of HTML, minus Admin and the API (unsubscribe), which have no language. */
function siteLinks(html: string): URL[] {
    return [...html.matchAll(/href="([^"]+)"/g)]
        .map((m) => unescape(m[1]))
        .filter((h) => h.startsWith(SITE))
        .map((h) => new URL(h))
        .filter((u) => !u.pathname.startsWith('/admin') && !u.pathname.startsWith('/api/'));
}

/**
 * Each part of the e-mail (cut at `<hr`) must link in its own language: the
 * `lang="…"` it declares, else `fallback`. `expect` lists the languages the parts
 * should be in, in order, so a test cannot pass by finding no parts.
 */
function check(name: string, html: string, expect: ('es' | 'en')[]) {
    // The shared footer (api/_mail.ts) follows the e-mail's first language; checked apart from the parts.
    const footer = /<a href="([^"]+)" style="color:#5c6068">medsociety\.one<\/a>/.exec(html);
    if (footer) {
        checked++;
        ok(new URL(unescape(footer[1])).searchParams.get('lng') === expect[0], `${name}: footer opens in ${expect[0]}`);
        html = html.replace(footer[0], '');
    }
    const parts = html.split('<hr');
    ok(parts.length === expect.length, `${name}: ${expect.length} part(s)`);
    parts.forEach((part, i) => {
        const declared = /<div[^>]* lang="(es|en)"/.exec(part)?.[1] ?? expect[i];
        ok(declared === expect[i], `${name}: part ${i + 1} is ${expect[i]}`);
        const links = siteLinks(part);
        ok(links.length > 0, `${name}: part ${i + 1} has a link to the site`);
        for (const u of links) {
            checked++;
            ok(u.searchParams.get('lng') === expect[i], `${name}: ${u.pathname}${u.search} opens in ${expect[i]}`);
        }
    });
}

console.log('inLang');
ok(inLang(`${SITE}/providers/p-1`, 'es') === `${SITE}/providers/p-1?lng=es`, 'adds lng');
ok(inLang(`${SITE}/dashboard?tab=reviews`, 'en') === `${SITE}/dashboard?tab=reviews&lng=en`, 'keeps other parameters');
ok(inLang(`${SITE}/getting-here?region=sandiego-tijuana&lng=es`, 'en').endsWith('lng=es'), 'leaves an existing lng alone');
ok(inLang(`${SITE}/claim/p-1#docs`, 'es') === `${SITE}/claim/p-1?lng=es#docs`, 'keeps the hash');
ok(inLang('mailto:hello@medsociety.one', 'es') === 'mailto:hello@medsociety.one', 'leaves mailto alone');
ok(inLang('not a url', 'es') === 'not a url', 'leaves a non-URL alone');

console.log('patient e-mails');
const inquiry: InquiryRow = { provider_id: 'p-1', provider_name: 'Clínica Semana', patient_name: 'Ana', contact: 'ana@example.com', contact_kind: 'email', message: 'x', language: 'es', source_url: null };
for (const language of ['es', 'en'] as const) {
    check(`receipt (${language})`, renderReceipt({ ...inquiry, language }).html, [language]);
    check(`clinic answer (${language})`, renderAnswer({ patientName: 'Ana', clinic: 'Clínica Semana', providerId: 'p-1', reply: 'Sí', language }, SITE).html, [language]);
    check(`clinic answer, no listing (${language})`, renderAnswer({ patientName: 'Ana', clinic: 'MedSociety', providerId: null, reply: 'Sí', language }, SITE).html, [language]);
    for (const kind of ['confirm', 'reminder'] as const) {
        const a = renderAppointmentEmail({ patientName: 'Ana', clinic: 'Clínica Semana', providerId: 'p-1', address: 'Av. Revolución 1', day: '2026-12-28', time: '18:30', note: null, language, region: 'sandiego-tijuana', phone: '+52 664 000 0000' }, SITE, kind);
        check(`appointment ${kind} (${language})`, a.html, [language]);
        ok(a.text.includes(`${SITE}/providers/p-1?lng=${language}`), `appointment ${kind} (${language}): the plain-text copy links in ${language} too`);
    }
}
const review: QueuedReviewEmail = { id: 'r', kind: 'writer_published', attempts: 0, recipients: ['a@example.com'], language: 'es', provider_name: 'Clínica Semana', provider_country: 'MX', provider_id: 'p-1', rating: 5, reason: null };
for (const language of ['es', 'en'] as const) {
    for (const kind of ['writer_published', 'writer_rejected', 'writer_reply', 'review_request'] as const) {
        check(`review ${kind} (${language})`, renderReviewEmail({ ...review, kind, language, reason: kind === 'writer_rejected' ? 'advert' : null }, SITE).html, [language]);
    }
}

console.log('doctor e-mails');
for (const kind of ['owner_new_review', 'owner_reply_rejected'] as const) {
    check(`review ${kind} (MX)`, renderReviewEmail({ ...review, kind, reason: 'insult' }, SITE).html, ['es', 'en']);
    check(`review ${kind} (US)`, renderReviewEmail({ ...review, kind, reason: 'insult', provider_country: 'US' }, SITE).html, ['en', 'es']);
}
const claim: QueuedEmail = { id: 'e', kind: 'claimant_received', claim_id: 'c', attempts: 0, claimant_email: 'd@example.com', legal_name: 'Dra. Ana López', claimant_role: 'doctor', review_note: 'Sube tu cédula', provider_id: 'p-1', provider_name: 'Dra. Ana López', provider_city: 'Tijuana', provider_country: 'MX' };
for (const kind of ['claimant_received', 'claimant_needs_info'] as const) {
    check(`claim ${kind} (MX)`, renderClaimEmail({ ...claim, kind }, SITE).html, ['es', 'en']);
    check(`claim ${kind} (US)`, renderClaimEmail({ ...claim, kind, provider_country: 'US' }, SITE).html, ['en', 'es']);
}
const welcomeFlag = process.env.WELCOME_EMAIL;
delete process.env.WELCOME_EMAIL;
check('claim approved (MX)', renderClaimEmail({ ...claim, kind: 'claimant_approved' }, SITE).html, ['es']);
check('claim approved (US)', renderClaimEmail({ ...claim, kind: 'claimant_approved', provider_country: 'US' }, SITE).html, ['en', 'es']);
process.env.WELCOME_EMAIL = 'on';
check('claim approved, welcome (MX)', renderClaimEmail({ ...claim, kind: 'claimant_approved' }, SITE).html, ['es', 'en']);
if (welcomeFlag === undefined) delete process.env.WELCOME_EMAIL; else process.env.WELCOME_EMAIL = welcomeFlag;
check('welcome (US)', renderWelcome({ listing: 'X', providerId: 'p-1', site: SITE, spanishFirst: false }).html, ['en', 'es']);
const doctor = { id: 'd', attempts: 0, to_email: 'd@example.com', doctor_name: 'Dra. Ana López', provider_id: 'p-1', country: 'MX', claimed: false };
check('doctor profile link (MX)', renderDoctorEmail(doctor, SITE).html, ['es', 'en']);
check('doctor profile link (US)', renderDoctorEmail({ ...doctor, country: 'US' }, SITE).html, ['en', 'es']);
const listing = { id: 'l', attempts: 0, to_email: 'd@example.com', decision: 'published' as const, reason: null, provider_id: 'p-1', provider_name: 'Clínica Semana', country: 'MX' };
check('listing published (MX)', renderListingReview(listing, SITE).html, ['es']);
check('listing published (US)', renderListingReview({ ...listing, country: 'US' }, SITE).html, ['en', 'es']);
for (const what of ['activated', 'cancelled', 'refunded', 'lapsed'] as const) {
    check(`plan ${what}`, renderPlanEmail({ what, plan: 'Promoted', listing: 'Clínica Semana', providerId: 'p-1', paidThrough: '2027-01-31', site: SITE }).html, ['es', 'en']);
}
check('a patient wrote to you', renderNewQuestion({ name: 'Ana', listing: 'Clínica Semana', site: SITE }).html, ['es', 'en']);
for (const lang of ['es', 'en'] as const) {
    check(`listing request received (${lang})`, renderListingRequestReceived({ listing: 'Clínica Semana', lang, site: SITE }).html, [lang]);
    check(`clinic wants to list you (${lang})`, renderLinkNotice({ name: 'Clínica Semana', city: 'Tijuana' }, 'Dra. Ana López', SITE, lang).html, [lang]);
}
const invite: InviteRow = { invite_id: 'i', token: 'tok', email: 'd@example.com', role: 'staff', kind: 'team', provider_id: 'p-1', provider_name: 'Clínica Semana', clinic_name: 'Clínica Semana', country: 'MX', inviter_email: null };
check('team invite (MX)', renderInvite(invite, `${SITE}/invite/tok`).html, ['es', 'en']);
check('team invite (US)', renderInvite({ ...invite, country: 'US' }, `${SITE}/invite/tok`).html, ['en', 'es']);

console.log('team alerts keep plain Admin links');
const team = renderClaimEmail({ ...claim, kind: 'team_new_claim' }, SITE).html;
ok(/href="https:\/\/medsociety\.one\/admin\?tab=claims"/.test(team), 'new-claim alert links to Admin without lng');

ok(checked >= 60, `checked ${checked} links`);
if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passing');
