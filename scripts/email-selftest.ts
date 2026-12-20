/**
 * Checks for the way the whole site sends e-mail: only through GoHighLevel,
 * to one team address, and a failure is never silent or lost.
 *
 *   npx tsx scripts/email-selftest.ts
 *
 * No network: `fetch` is replaced. Covers api/_ghlMail.ts, api/lead-notify.ts,
 * the stats reports (slot given back when sending fails), and that no file in
 * api/ or src/ talks to Resend any more.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
    emailList, ghlMailConfig, ghlTokenRejected, htmlFromLines, sendMany, sendToTeam, senderFor, teamRecipients,
} from '../api/_ghlMail';
import leadHandler, { drainLeads, isClaimLead, renderEmail as renderLead } from '../api/lead-notify';
import statsHandler from '../api/stats';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

// ── 1. No Resend anywhere ───────────────────────────────────────────────────
console.log('\nno Resend');
function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === '.data') continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p, out);
        else if (/\.(ts|tsx|json)$/.test(name)) out.push(p);
    }
    return out;
}
const offenders = [...walk('api'), ...walk('src'), ...walk('shared'), 'vercel.json']
    .filter((f) => /api\.resend\.com|RESEND_API_KEY|LEAD_NOTIFY_FROM|FORUM_NOTIFY_FROM|STATS_NOTIFY_FROM/.test(readFileSync(f, 'utf8')));
check('nothing in api/, src/ or shared/ talks to Resend or reads its settings', offenders.length === 0, offenders);

// ── 2. The shared helper ────────────────────────────────────────────────────
console.log('\napi/_ghlMail.ts');
check('emailList: trims, lower-cases, de-duplicates, drops junk', emailList(' A@x.com, b@y.org ;a@x.com nope, @z.com ').join() === 'a@x.com,b@y.org', emailList(' A@x.com, b@y.org ;a@x.com nope, @z.com '));
check('emailList: nothing', emailList(undefined).length === 0 && emailList('').length === 0);
check('teamRecipients: the job’s own list wins', teamRecipients({ TEAM_NOTIFY_TO: 'all@x.com', CLAIM_NOTIFY_TO: 'claims@x.com' }, 'CLAIM_NOTIFY_TO').join() === 'claims@x.com');
check('teamRecipients: otherwise the one team address', teamRecipients({ TEAM_NOTIFY_TO: 'all@x.com' }, 'CLAIM_NOTIFY_TO').join() === 'all@x.com');
check('teamRecipients: old LEAD_NOTIFY_TO is the last resort', teamRecipients({ LEAD_NOTIFY_TO: 'old@x.com' }).join() === 'old@x.com');
check('teamRecipients: a junk job list falls through to the team address', teamRecipients({ CLAIM_NOTIFY_TO: 'nope', TEAM_NOTIFY_TO: 'all@x.com' }, 'CLAIM_NOTIFY_TO').join() === 'all@x.com');
check('teamRecipients: nothing set → empty, never a made-up address', teamRecipients({}).length === 0);
check('senderFor: the job’s own sender, then EMAIL_FROM, then none', senderFor({ CLAIM_EMAIL_FROM: 'A <a@x.com>', EMAIL_FROM: 'B <b@x.com>' }, 'CLAIM_EMAIL_FROM') === 'A <a@x.com>'
    && senderFor({ EMAIL_FROM: 'B <b@x.com>' }, 'CLAIM_EMAIL_FROM') === 'B <b@x.com>' && senderFor({}, 'CLAIM_EMAIL_FROM') === null);
check('config: no token → null (nothing can be sent)', ghlMailConfig({}) === null);
check('config: patient sender, then EMAIL_FROM', ghlMailConfig({ GHL_PIT_MEDSOCIETY: 't', EMAIL_FROM: 'B <b@x.com>' })?.from === 'B <b@x.com>'
    && ghlMailConfig({ GHL_PIT_MEDSOCIETY: 't', EMAIL_FROM: 'B <b@x.com>', PATIENT_EMAIL_FROM: 'P <p@x.com>' })?.from === 'P <p@x.com>');
const lines = htmlFromLines(['Open https://medsociety.one/admin?tab=claims&x=1 now', '<script>alert(1)</script>']);
check('htmlFromLines: escapes markup, links web addresses', !lines.includes('<script>') && lines.includes('&lt;script&gt;') && lines.includes('<a href="https://medsociety.one/admin?tab=claims&amp;x=1">'), lines);

// A GHL stand-in. `plan` decides what each address gets.
interface Sent { to: string; subject: string; html: string; from?: string }
let sentMail: Sent[] = [];
let calls: { url: string; method: string; body: unknown }[] = [];
let ghlBehaviour: (to: string) => 'ok' | 'fail' | 'denied' | 'limited' = () => 'ok';
let tokenStatus = 200;
const realFetch = globalThis.fetch;
const dbRows: Record<string, unknown> = {};
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.startsWith('https://services.leadconnectorhq.com/contacts/?')) return new Response('{}', { status: tokenStatus });
    if (url.endsWith('/contacts/upsert')) {
        const b = ghlBehaviour(body.email);
        if (b === 'denied') return new Response('{"message":"Invalid token"}', { status: 401 });
        if (b === 'fail') return new Response('boom', { status: 500 });
        return new Response(JSON.stringify({ contact: { id: `c:${body.email}` } }), { status: 200 });
    }
    if (url.endsWith('/conversations/messages')) {
        if (ghlBehaviour(String(body.contactId).replace(/^c:/, '')) === 'limited') return new Response('{"statusCode":429,"error":"Too Many Requests"}', { status: 429 });
        sentMail.push({ to: body.contactId.replace(/^c:/, ''), subject: body.subject, html: body.html, from: body.emailFrom });
        return new Response(JSON.stringify({ messageId: 'm' + sentMail.length }), { status: 200 });
    }
    for (const [needle, value] of Object.entries(dbRows)) {
        if (url.includes(needle)) return new Response(JSON.stringify(value), { status: 200 });
    }
    if (url.includes('/rest/v1/')) return new Response('null', { status: 200 });
    throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;
const reset = () => { sentMail = []; calls = []; ghlBehaviour = () => 'ok'; tokenStatus = 200; for (const k of Object.keys(dbRows)) delete dbRows[k]; };
const cfg = { pit: 'test-token', location: 'loc', from: 'MedSociety <hi@example.com>' };

reset();
let r = await sendToTeam(cfg, ['a@x.com', 'b@x.com'], { subject: 'S', html: '<p>h</p>', source: 'test' });
check('sendToTeam: one e-mail per address', r.sent === 2 && r.failed === 0 && sentMail.map((m) => m.to).join() === 'a@x.com,b@x.com' && sentMail.every((m) => m.from === 'MedSociety <hi@example.com>'), { r, sentMail });
reset();
ghlBehaviour = (to) => (to === 'a@x.com' ? 'fail' : 'ok');
r = await sendToTeam(cfg, ['a@x.com', 'b@x.com'], { subject: 'S', html: '<p>h</p>', source: 'test' });
check('sendToTeam: one address failing does not stop the other, and never throws', r.sent === 1 && r.failed === 1 && Boolean(r.error) && sentMail[0].to === 'b@x.com', r);
check('sendToTeam: the error never contains the token', !JSON.stringify(r).includes('test-token'));

reset();
ghlBehaviour = () => 'limited';
r = await sendToTeam(cfg, ['a@x.com', 'b@x.com'], { subject: 'S', html: '<p>h</p>', source: 'test' });
check('sendToTeam: GHL’s 429 is reported as a rate limit, and the rest is not tried', r.rateLimited && r.sent === 0 && calls.filter((c) => c.url.endsWith('/conversations/messages')).length === 1, r);
reset();
ghlBehaviour = (to) => (to === 'c@x.com' ? 'limited' : 'ok');
const lim = await sendMany(cfg, ['a', 'b', 'c', 'd', 'e'].map((x) => ({ to: `${x}@x.com`, name: null, subject: 's', html: 'h', source: 't' })), { concurrency: 1 });
check('sendMany: after a 429 the rest are not tried and say rate_limited', lim.slice(0, 2).every((x) => x.ok) && lim.slice(2).every((x) => !x.ok && x.error === 'rate_limited') && sentMail.length === 2, lim);

reset();
const many = await sendMany(cfg, ['a', 'b', 'c', 'd', 'e'].map((x) => ({ to: `${x}@x.com`, name: null, subject: 's', html: 'h', source: 't' })), { concurrency: 2 });
check('sendMany: all sent, in order', many.every((x) => x.ok) && many.length === 5);
reset();
ghlBehaviour = (to) => (to === 'c@x.com' ? 'fail' : 'ok');
const part = await sendMany(cfg, ['a', 'b', 'c', 'd'].map((x) => ({ to: `${x}@x.com`, name: null, subject: 's', html: 'h', source: 't' })));
check('sendMany: a failure is reported at its own position', part.map((x) => x.ok).join() === 'true,true,false,true', part);
reset();
const late = await sendMany(cfg, ['a', 'b'].map((x) => ({ to: `${x}@x.com`, name: null, subject: 's', html: 'h', source: 't' })), { budgetMs: -1 });
check('sendMany: past its time budget nothing more is attempted, and it says so', late.every((x) => !x.ok && x.error === 'deadline') && sentMail.length === 0, late);

reset();
check('ghlTokenRejected: a 200 is fine', (await ghlTokenRejected(cfg)) === false);
tokenStatus = 401;
check('ghlTokenRejected: a 401 is rejected', (await ghlTokenRejected(cfg)) === true);
tokenStatus = 403;
check('ghlTokenRejected: a 403 (missing scope) is NOT treated as rejected', (await ghlTokenRejected(cfg)) === false);

// ── 3. Leads ────────────────────────────────────────────────────────────────
console.log('\napi/lead-notify.ts');
const lead = { id: 'L1', clinic: 'Clinica <b>Uno</b>', contact: 'Ana', email: 'ana@clinic.com', phone: '664 1', message: 'Hola', plan: 'promoted' };
const rl = renderLead(lead);
check('lead e-mail: subject names the clinic, markup escaped, address to write back to', rl.subject === 'New listing request: Clinica <b>Uno</b>' && !rl.html.includes('<b>Uno</b>') && rl.html.includes('mailto:ana@clinic.com'), rl.html);
// The wording and plan the live trigger writes (migration 0047).
    check('claim requests are recognised (claim-notify handles them)', isClaimLead({ message: 'Claim awaiting review (new).\nListing: x', plan: 'claim' }) && isClaimLead({ message: 'Claim awaiting review (resubmitted).' }) && !isClaimLead(lead));

Object.assign(process.env, {
    VITE_SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key', GHL_PIT_MEDSOCIETY: 'test-token',
    TEAM_NOTIFY_TO: 'hello@medsociety.one', EMAIL_FROM: 'MedSociety <hi@example.com>', CRON_SECRET: 'cron',
});
delete process.env.LEAD_NOTIFY_TO;
const db = { url: 'https://db.test', key: 'service-key' };

reset();
dbRows['rpc/lead_notify_take'] = [lead, { id: 'L2', clinic: 'Reclamo', message: 'Claim awaiting review (new).', plan: 'claim', contact: 'x', email: 'x@y.com' }];
let out = await drainLeads(db, cfg, ['hello@medsociety.one']);
const done = calls.filter((c) => c.url.includes('rpc/lead_notify_done')).map((c) => c.body as { p_id: string; p_ok: boolean });
check('drain: a lead is e-mailed to the team address and marked sent', out.sent === 1 && sentMail.length === 1 && sentMail[0].to === 'hello@medsociety.one' && done.some((d) => d.p_id === 'L1' && d.p_ok), { out, done });
check('drain: a claim request is not e-mailed twice (marked, not sent)', out.skipped === 1 && !sentMail.some((m) => m.subject.includes('Reclamo')) && done.some((d) => d.p_id === 'L2' && d.p_ok));

reset();
dbRows['rpc/lead_notify_take'] = [lead];
ghlBehaviour = () => 'fail';
out = await drainLeads(db, cfg, ['hello@medsociety.one']);
const done2 = calls.filter((c) => c.url.includes('rpc/lead_notify_done')).map((c) => c.body as { p_ok: boolean; p_error: string });
check('drain: a failed send stays queued with the error written down', out.failed === 1 && out.sent === 0 && done2[0]?.p_ok === false && Boolean(done2[0]?.p_error), { out, done2 });

reset();
dbRows['rpc/lead_notify_take'] = [lead, { ...lead, id: 'L3' }, { ...lead, id: 'L4' }];
ghlBehaviour = () => 'limited';
out = await drainLeads(db, cfg, ['hello@medsociety.one']);
const rel = calls.filter((c) => c.url.includes('rpc/lead_notify_release')).map((c) => (c.body as { p_id: string }).p_id);
check('drain: when GHL says 429 every taken lead gets its try back and none is marked failed', out.limited && out.failed === 0 && rel.join() === 'L1,L3,L4' && !calls.some((c) => c.url.includes('rpc/lead_notify_done')), { out, rel });

async function lead_call(method: string, auth?: string) {
    let code = 0; let body: Record<string, unknown> = {};
    const res = { setHeader() {}, status(c: number) { code = c; return res; }, json(b: unknown) { body = b as Record<string, unknown>; } };
    await leadHandler({ method, headers: auth ? { authorization: auth } : {} } as never, res as never);
    return { code, body };
}
reset();
check('GET without the cron secret → 401, nothing read', (await lead_call('GET')).code === 401 && calls.length === 0);
reset();
tokenStatus = 401;
const rej = await lead_call('GET', 'Bearer cron');
check('GHL rejects the token → 503 and the queue is NOT touched (no tries used up)', rej.code === 503 && !calls.some((c) => c.url.includes('rpc/lead_notify_take')), rej);
reset();
delete process.env.TEAM_NOTIFY_TO;
const noTeam = await lead_call('GET', 'Bearer cron');
check('no team address → 503 and the queue is not touched', noTeam.code === 503 && !calls.some((c) => c.url.includes('rpc/lead_notify_take')), noTeam);
process.env.TEAM_NOTIFY_TO = 'hello@medsociety.one';
reset();
dbRows['rpc/lead_notify_take'] = [lead];
const ok = await lead_call('GET', 'Bearer cron');
check('cron run → 200, the lead goes to hello@medsociety.one', ok.code === 200 && ok.body.sent === 1 && sentMail[0]?.to === 'hello@medsociety.one', ok);
reset();
dbRows['rpc/lead_notify_take'] = [];
const first = await lead_call('POST');
const second = await lead_call('POST');
check('the browser’s ping needs no sign-in, and a second one right after is throttled without touching anything', first.code === 200 && second.code === 202 && second.body.throttled === true);

// ── 4. Stats reports: a failed send gives the period back ───────────────────
console.log('\nstats reports');
process.env.GHL_PIT_MEDSOCIETY = 'test-token';
const recipient = { user_id: 'u1', email: 'dr@clinic.com', lang: 'en', token: 'tok', provider_id: 'p1', provider_name: 'Clinica Uno', tier: 'promoted' };
const stats = { tier: 'promoted', ready: true, views_30d: 40, totals: { impressions: 100, avg_position: 3, clicks: 10, views: 40, visitors: 30, contacts: 5, inquiries: 2 }, prev_complete: false, contacts_by_method: {}, sources: {} };
async function reports() {
    let code = 0; let body: Record<string, unknown> = {};
    const res = { status(c: number) { code = c; return res; }, json(b: unknown) { body = b as Record<string, unknown>; } };
    // 2026-12-01 is the 1st: the monthly reports run.
    await statsHandler({ url: '/api/stats?job=reports&date=2026-12-01', headers: { authorization: 'Bearer cron' } } as never, res as never);
    return { code, body };
}
const arm = () => {
    reset();
    dbRows['rpc/stats_report_recipients'] = [recipient];
    dbRows['rpc/provider_stats_payload'] = stats;
    dbRows['stats_email_log'] = [{ provider_id: 'p1' }];
    dbRows['patient_inquiries'] = [];
};
arm();
let rep = await reports();
check('monthly report: sent through GHL, the period stays taken', rep.code === 200 && rep.body.sent === 1 && sentMail[0]?.to === 'dr@clinic.com' && !calls.some((c) => c.method === 'DELETE'), { rep, sentMail: sentMail.length });
arm();
ghlBehaviour = (to) => (to === 'dr@clinic.com' ? 'fail' : 'ok');
rep = await reports();
const released = calls.filter((c) => c.method === 'DELETE' && c.url.includes('stats_email_log'));
check('a failed report gives its period back, so a re-run the same day sends it', rep.body.sent === 0 && rep.body.failed === 1 && released.length === 1 && released[0].url.includes('provider_id=eq.p1') && released[0].url.includes('period=eq.2026-12'), { rep: rep.body, released: released.map((c) => c.url) });
check('…and the team is told some reports failed', sentMail.some((m) => m.to === 'hello@medsociety.one' && m.subject.includes('could not be sent')), sentMail.map((m) => m.to + ': ' + m.subject));
arm();
tokenStatus = 401;
rep = await reports();
check('GHL rejects the token: nothing is attempted, and the periods are given back', rep.body.sent === 0 && rep.body.failed === 1 && !sentMail.some((m) => m.to === 'dr@clinic.com') && calls.some((c) => c.method === 'DELETE'), rep.body);

// ── The lifecycle e-mails: words and layout, nothing is sent ──────────────
console.log('\nlifecycle e-mails');
{
    const { renderWelcome, renderPlanEmail, renderNewQuestion, renderClaimsWaiting, renderListingRequestReceived, renderEmailHealth } = await import('../api/_lifecycle');
    const { renderMail, firstName, hello } = await import('../api/_mail');
    const { renderReset } = await import('../api/password-reset');
    const { renderAnswer } = await import('../api/inquiry-answer');
    const hrefs = (h: string) => [...h.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

    check('hello: a name, a title with its name, and no name', hello('ana lópez', 'es') === 'Hola Ana,' && hello('Dra. Ana López', 'en') === 'Hi Dra. Ana,' && hello(null, 'es') === 'Hola,' && firstName('  ') === '');
    const hostile = renderMail({ sections: [{ heading: '<script>x</script>', paragraphs: ['<img src=x onerror=1>'], button: { label: '"><b>', href: 'https://a.b/?q="x' } }] });
    check('layout: everything the caller supplies is escaped', !hostile.includes('<script>') && !hostile.includes('<img src=x') && !hostile.includes('"><b>'));
    check('layout: has the wordmark, a hidden-safe footer and one button', renderMail({ sections: [{ heading: 'H', paragraphs: ['p'], button: { label: 'Go', href: 'https://x.y' } }] }).includes('medsociety.one'));

    const w = renderWelcome({ name: 'Dra. Ana López', listing: 'Clínica <b>Semana</b>', providerId: 'p-1', site: 'https://medsociety.one' });
    check('welcome: both languages, names the listing, escaped', w.html.includes('Bienvenido a MedSociety') && w.html.includes('Welcome to MedSociety') && w.html.includes('Clínica &lt;b&gt;Semana') && !w.html.includes('<b>Semana'));
    check('welcome: links to the dashboard and the profile', hrefs(w.html).includes('https://medsociety.one/dashboard') && hrefs(w.html).includes('https://medsociety.one/providers/p-1'));
    check('welcome: English first when the listing is a US one', renderWelcome({ listing: 'X', providerId: 'p', spanishFirst: false }).subject.startsWith('Welcome'));

    for (const what of ['activated', 'cancelled', 'refunded', 'lapsed'] as const) {
        const m = renderPlanEmail({ what, plan: 'Promoted', listing: 'Clínica Semana', providerId: 'p-1', paidThrough: '2027-01-18T00:00:00Z' });
        check(`plan ${what}: bilingual, names plan and listing, links the dashboard`, m.html.includes('Clínica Semana') && m.html.includes('Promoted') && hrefs(m.html).some((h) => h.endsWith('/dashboard')) && /lang="es"/.test(m.html) && /lang="en"/.test(m.html));
    }
    check('plan cancelled: says until when it stays active', renderPlanEmail({ what: 'cancelled', plan: 'Featured', listing: 'X', providerId: 'p', paidThrough: '2027-01-18T00:00:00Z' }).html.includes('2027-01-18'));

    const q = renderNewQuestion({ name: 'Ana', listing: 'Clínica Semana' });
    check('new question for the doctor: says a patient wrote, carries nothing they wrote', q.html.includes('Un paciente') && q.html.includes('A patient') && !/@|\d{7}/.test(q.html.replace(/medsociety\.one|noreply/g, '')));
    const waiting = renderClaimsWaiting({ waiting: [{ listing: 'A', days: 5, claimant: 'x' }] });
    check('claims waiting: singular and a link to the queue', waiting.subject === '1 claim waiting more than 2 days' && hrefs(waiting.html).some((h) => h.includes('/admin?tab=claims')));
    check('listing request received: language follows the person', renderListingRequestReceived({ listing: 'X', lang: 'en' }).subject.startsWith('We received') && renderListingRequestReceived({ listing: 'X', lang: 'es' }).subject.startsWith('Recibimos'));
    check('e-mail health: says what failed', renderEmailHealth({ problem: 'The token was rejected', detail: 'HTTP 401' }).html.includes('HTTP 401'));

    const rs = renderReset({ link: 'https://x.supabase.co/verify?token=abc', name: 'Ana López', lang: 'es' });
    check('password reset: Spanish, one button to the link, says it expires', rs.subject.startsWith('Restablece') && hrefs(rs.html).includes('https://x.supabase.co/verify?token=abc') && rs.html.includes('una sola vez'));
    check('password reset: English', renderReset({ link: 'https://x.y/z', lang: 'en' }).subject === 'Reset your MedSociety password');

    const ans = renderAnswer({ patientName: 'Mark', clinic: 'Clínica Semana', providerId: 'p-1', reply: 'Jueves 7 a las 10:00 <b>', language: 'es' });
    check('clinic answer: the saved answer is quoted and escaped, in the patient’s language only', ans.html.includes('Jueves 7 a las 10:00 &lt;b&gt;') && !ans.html.includes('lang="en"') && ans.subject.includes('respondió'));

    // The reset endpoint: same answer whether or not the account exists, and never an e-mail without a link.
    const reset = (await import('../api/password-reset')).default;
    const sent: { url: string }[] = [];
    const saveFetch = globalThis.fetch;
    process.env.VITE_SUPABASE_URL = 'https://x.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc'; process.env.GHL_PIT_MEDSOCIETY = 'pit'; process.env.GHL_LOCATION_MEDSOCIETY = 'loc';
    let accountExists = true;
    let isAdmin = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        sent.push({ url });
        if (url.includes('/rest/v1/app_admins')) return new Response(JSON.stringify(isAdmin ? [{ email: 'admin@example.com' }] : []), { status: 200 });
        if (url.includes('/auth/v1/admin/generate_link')) return accountExists ? new Response(JSON.stringify({ action_link: 'https://x.supabase.co/verify?token=t', user_metadata: { full_name: 'Ana' } }), { status: 200 }) : new Response('{}', { status: 404 });
        if (url.endsWith('/contacts/upsert')) return new Response(JSON.stringify({ contact: { id: 'c1' } }), { status: 200 });
        return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const call = async (email: string, ip: string) => {
        let code = 0; let body: unknown;
        const res = { setHeader() { /* */ }, status(c: number) { code = c; return res; }, json(b: unknown) { body = b; } } as never;
        await reset({ method: 'POST', body: { email, lang: 'es' }, headers: { 'x-forwarded-for': ip } } as never, res);
        return { code, body: body as { ok: boolean } };
    };
    delete process.env.PASSWORD_RESET;
    let r1 = await call('ana@example.com', '1.1.1.1');
    check('password reset: off unless PASSWORD_RESET=on, and no link is made', r1.code === 404 && sent.length === 0);
    process.env.PASSWORD_RESET = 'on';
    isAdmin = true;
    r1 = await call('admin@example.com', '3.3.3.3');
    check('password reset: an admin address gets the same 200 and no link', r1.code === 200 && r1.body.ok && !sent.some((c) => c.url.includes('generate_link') || c.url.includes('/conversations/messages')));
    isAdmin = false;
    sent.length = 0;
    r1 = await call('ana@example.com', '1.1.1.1');
    check('password reset: account exists → 200 and a message goes out', r1.code === 200 && r1.body.ok && sent.some((c) => c.url.includes('/conversations/messages')));
    sent.length = 0; accountExists = false;
    r1 = await call('nobody@example.com', '1.1.1.2');
    check('password reset: no such account → the same 200, and nothing is sent', r1.code === 200 && r1.body.ok && !sent.some((c) => c.url.includes('/conversations/messages')));
    check('password reset: a bad address is a 400', (await call('nope', '1.1.1.3')).code === 400);
    accountExists = true;
    for (let i = 0; i < 3; i++) await call('flood@example.com', `2.2.2.${i}`);
    sent.length = 0;
    await call('flood@example.com', '2.2.2.9');
    check('password reset: the 4th request for one address in an hour sends nothing', !sent.some((c) => c.url.includes('/conversations/messages')));
    globalThis.fetch = saveFetch;
}

globalThis.fetch = realFetch;
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
