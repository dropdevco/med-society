/**
 * Writes every e-mail to a folder as .html so they can be opened and judged by eye.
 * Sends nothing. Run: npx tsx scripts/email-preview.ts [folder]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderEmail, type QueuedEmail } from '../api/claim-notify.js';
import { renderWelcome, renderPlanEmail, renderNewQuestion, renderClaimsWaiting, renderListingRequestReceived, renderEmailHealth } from '../api/_lifecycle.js';
import { renderReset } from '../api/password-reset.js';
import { renderAnswer } from '../api/inquiry-answer.js';

const out = process.argv[2] ?? 'email-preview';
mkdirSync(out, { recursive: true });
const site = 'https://medsociety.one';
const base = { id: 1, provider_id: 'p-1', provider_name: 'Clínica Semana', provider_city: 'Tijuana', provider_country: 'MX', legal_name: 'Ana López', claimant_email: 'ana@example.com', claimant_role: 'owner', review_note: 'Necesitamos una foto más clara de tu INE.' } as unknown as QueuedEmail;
const mails: Record<string, { subject: string; html: string }> = {};
for (const k of ['claimant_received', 'claimant_needs_info', 'claimant_approved', 'claimant_rejected', 'team_new_claim'] as const) mails[`claim-${k}`] = renderEmail({ ...base, kind: k } as QueuedEmail, site);
mails.welcome = renderWelcome({ name: 'Dra. Ana López', listing: 'Clínica Semana', providerId: 'p-1' });
for (const w of ['activated', 'cancelled', 'refunded', 'lapsed'] as const) mails[`plan-${w}`] = renderPlanEmail({ what: w, plan: 'Promoted', listing: 'Clínica Semana', providerId: 'p-1', paidThrough: '2027-01-18' });
mails['new-question'] = renderNewQuestion({ name: 'Dra. Ana López', listing: 'Clínica Semana' });
mails['claims-waiting'] = renderClaimsWaiting({ waiting: [{ listing: 'Clínica Semana', days: 9, claimant: 'Ana López' }, { listing: 'Dental Norte', days: 3, claimant: 'Luis Ortiz' }] });
mails['listing-request'] = renderListingRequestReceived({ name: 'Ana', listing: 'Clínica Semana', lang: 'es' });
mails['email-health'] = renderEmailHealth({ problem: 'The GoHighLevel token was rejected', detail: 'HTTP 401' });
mails['password-reset-es'] = renderReset({ link: 'https://example.com/x', name: 'Ana López', lang: 'es' });
mails['password-reset-en'] = renderReset({ link: 'https://example.com/x', name: 'Ana López', lang: 'en' });
mails['clinic-answer'] = renderAnswer({ patientName: 'Mark Reyes', clinic: 'Clínica Semana', providerId: 'p-1', reply: 'Tenemos lugar el jueves 7 a las 10:00. Pueden llegar 15 minutos antes.', language: 'es' });
for (const [name, m] of Object.entries(mails)) writeFileSync(join(out, `${name}.html`), m.html);
writeFileSync(join(out, 'index.html'), `<meta charset="utf-8"><body style="font:15px system-ui;margin:2rem"><h1>E-mail preview</h1><ul>${Object.entries(mails).map(([n, m]) => `<li><a href="${n}.html">${n}</a> — ${m.subject.replace(/</g, '&lt;')}</li>`).join('')}</ul>`);
console.log(`${Object.keys(mails).length} e-mails written to ${out}`);
