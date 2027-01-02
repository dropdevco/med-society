/**
 * Checks for api/claim-notify.ts: rendering of every claim e-mail in both
 * languages, escaping, auth, and the whole drain with `fetch` stubbed, so
 * nothing reaches Supabase or GHL.
 *
 * Also the profile-link e-mail to a doctor from /add-doctor (0068) and the
 * publish/decline e-mail for a new listing (0099), which share the drain.
 *
 * The queueing itself lives in Postgres (0048_claim_emails.sql,
 * 0068_admin_add_doctor.sql, 0099_listing_reviews.sql) and is not covered here.
 *
 *   npx tsx scripts/claim-notify-selftest.ts
 */
import { renderMail } from '../api/_mail';
import handler, { parseBand, renderDoctorEmail, renderEmail, renderListingReview, renderPendingDigest, renderReviewDigest, welcomeEs, type NearBarItem, type QueuedDoctorEmail, type QueuedEmail, type QueuedListingEmail } from '../api/claim-notify';

process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
process.env.VITE_SUPABASE_ANON_KEY = 'anon-key';
process.env.GHL_PIT_MEDSOCIETY = 'pit';
process.env.GHL_LOCATION_MEDSOCIETY = 'loc-1';
process.env.CLAIM_NOTIFY_TO = 'team@example.com, ops@example.com, not-an-email';
process.env.CRON_SECRET = 'cron-secret';
process.env.REVIEW_ALERT_TO = 'david@example.com';
process.env.PUBLIC_SITE_URL = 'https://medsociety.one';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const base: QueuedEmail = {
    id: 'e-1', kind: 'claimant_received', claim_id: 'c-1', attempts: 1,
    claimant_email: 'Doc@Example.com', legal_name: 'María López', claimant_role: 'doctor', review_note: null,
    provider_id: 'p-1', provider_name: 'Clínica Dental López', provider_city: 'Ciudad Juárez', provider_country: 'MX',
};

// ── Rendering ───────────────────────────────────────────────────────────────
console.log('rendering');
for (const kind of ['claimant_received', 'claimant_needs_info', 'claimant_approved', 'claimant_rejected', 'team_new_claim'] as const) {
    const r = renderEmail({ ...base, kind, review_note: 'Need a clearer INE' }, 'https://medsociety.one');
    check(`${kind}: subject names the listing`, r.subject.includes('Clínica Dental López'), r.subject);
    check(`${kind}: no unescaped listing HTML`, !/<script/i.test(r.html));
}
const mx = renderEmail(base, 'https://medsociety.one');
check('MX listing: Spanish first in subject', mx.subject.startsWith('Recibimos'), mx.subject);
check('MX listing: Spanish first in body', mx.html.indexOf('Recibimos tu solicitud') < mx.html.indexOf('We received your claim'));
check('received: links to the claim page', mx.html.includes('https://medsociety.one/claim/p-1'));
check('received: says the clinic will be called', mx.html.includes('phone already on the listing'));
const us = renderEmail({ ...base, provider_country: 'US' }, 'https://medsociety.one');
check('US listing: English first', us.subject.startsWith('We received') && us.html.indexOf('We received your claim') < us.html.indexOf('Recibimos tu solicitud'));
const hostile = renderEmail({ ...base, kind: 'claimant_needs_info', review_note: '<img src=x onerror=alert(1)>', provider_name: '<b>X</b>' }, 'https://medsociety.one');
check('review note and listing name are escaped', !hostile.html.includes('<img src=x') && hostile.html.includes('&lt;img') && !hostile.html.includes('<b>X</b>'));
check('needs_info: shows the reviewer note', renderEmail({ ...base, kind: 'claimant_needs_info', review_note: 'Need a clearer INE' }, 'https://medsociety.one').html.includes('Need a clearer INE'));
check('rejected: mentions the 30-day wait', renderEmail({ ...base, kind: 'claimant_rejected', review_note: 'x' }, 'https://medsociety.one').html.includes('30'));
{
    // "The reason:" / "El motivo:" introduce the reviewer's note: the note must come right after them, then the 30-day line.
    const html = renderEmail({ ...base, kind: 'claimant_rejected', review_note: 'The ID photo is unreadable' }, 'https://medsociety.one').html;
    const order = (intro: string, wait: string) => {
        const a = html.indexOf(intro), q = html.indexOf('<blockquote', a), w = html.indexOf(wait, a);
        return a >= 0 && q > a && w > q && html.slice(a, q).indexOf('</p>') === html.slice(a, q).lastIndexOf('</p>');
    };
    check('rejected (es): "El motivo:" is followed by the note, then the 30-day line', order('El motivo:', '30 días'));
    check('rejected (en): "The reason:" is followed by the note, then the 30-day line', order('The reason:', '30 days'));
    const bare = renderEmail({ ...base, kind: 'claimant_rejected', review_note: '  ' }, 'https://medsociety.one').html;
    check('rejected without a note: no dangling "reason:" and no empty quote', !bare.includes('El motivo:') && !bare.includes('The reason:') && !bare.includes('<blockquote') && bare.includes('30 días') && bare.includes('30 days'));
}
delete process.env.WELCOME_EMAIL;
check('approved, switch off: the plain approval, not the welcome', !renderEmail({ ...base, kind: 'claimant_approved' }, 'https://medsociety.one').subject.includes('Welcome to MedSociety'));
process.env.WELCOME_EMAIL = 'on';
const welcomed = renderEmail({ ...base, kind: 'claimant_approved' }, 'https://medsociety.one');
check('approved, WELCOME_EMAIL=on: the welcome, with dashboard and profile links', welcomed.subject.includes('Welcome to MedSociety') && welcomed.html.includes('/dashboard') && welcomed.html.includes(`/providers/${base.provider_id}`));
delete process.env.WELCOME_EMAIL;
check('approved: links to the dashboard', renderEmail({ ...base, kind: 'claimant_approved' }, 'https://medsociety.one').html.includes('/dashboard'));
const approvedMx = renderEmail({ ...base, kind: 'claimant_approved' }, 'https://medsociety.one');
const approvedUs = renderEmail({ ...base, kind: 'claimant_approved', provider_country: 'US' }, 'https://medsociety.one');
check('approved: tells them to invite their team from the Team tab, instead of more claims',
    approvedMx.html.includes('pestaña Equipo') && approvedMx.html.includes('su propia solicitud')
    && approvedUs.html.includes('Invite them from the Team tab') && approvedUs.html.includes('a claim of their own'));
check('approved, MX listing: Spanish only, subject, body and footer',
    approvedMx.subject === '¡Te damos la bienvenida a MedSociety, Clínica Dental López!'
    && !/lang="en"|Welcome to|We approved|Go to my dashboard|You get this because/.test(approvedMx.html), approvedMx.subject);
check('approved, no country on the listing: Spanish only too',
    !renderEmail({ ...base, kind: 'claimant_approved', provider_country: null }, 'https://medsociety.one').html.includes('lang="en"'));
check('approved, US listing: English first, Spanish after',
    approvedUs.subject.startsWith('Welcome to MedSociety, Clínica Dental López!') && approvedUs.html.indexOf('We approved your claim') < approvedUs.html.indexOf('Aprobamos tu solicitud'));
check('approved: Bienvenido to a doctor, Bienvenida to a doctora, no gender for anyone else',
    welcomeEs('Dr. Omar Ejemplo', 'doctor') === '¡Bienvenido a MedSociety' && welcomeEs('Dra. Ana Ejemplo', 'doctor') === '¡Bienvenida a MedSociety' && welcomeEs('DRA Ana Ejemplo', 'doctor') === '¡Bienvenida a MedSociety'
    && [['Clínica Dental López', 'doctor'], ['Dr. Omar Ejemplo', 'manager'], ['Draco Dental', 'doctor'], ['Ana Ejemplo', null]].every(([l, r]) => welcomeEs(l as string, r) === '¡Te damos la bienvenida a MedSociety'));
check('approved: still says the claim was approved', approvedMx.html.includes('Aprobamos tu solicitud') && approvedUs.html.includes('We approved your claim'));
check('approved: a doctor is never told "Dr. X is yours"',
    !/(López<\/h1>)|López ya es tuy|López is now yours/.test(approvedMx.html + approvedUs.html + approvedMx.subject + approvedUs.subject));
const team = renderEmail({ ...base, kind: 'team_new_claim' }, 'https://medsociety.one');
check('team: links to the admin queue', team.html.includes('/admin?tab=claims'));

// ── Footer and page language follow the e-mail ──────────────────────────────
const TAG_ES = 'Atención médica sin fronteras', TAG_EN = 'Care across the border';
const footer = (html: string) => html.slice(html.lastIndexOf('medsociety.one</a>'));
const englishOnly = (label: string, html: string) => check(`${label}: marked English, English footer, site link in English`,
    html.includes('<html lang="en">') && footer(html).includes(TAG_EN) && !footer(html).includes(TAG_ES) && html.includes('medsociety.one/?lng=en') && !html.includes('lng=es'));
const spanishOnly = (label: string, html: string) => check(`${label}: marked Spanish, Spanish footer only`,
    html.includes('<html lang="es">') && footer(html).includes(TAG_ES) && !footer(html).includes(TAG_EN));
englishOnly('team: new claim', team.html);
englishOnly('team: auto-approved', renderEmail({ ...base, kind: 'team_auto_approved' }, 'https://medsociety.one').html);
englishOnly('team: needs a person', renderEmail({ ...base, kind: 'team_needs_person', auto_reasons: ['Name does not match'] }, 'https://medsociety.one').html);
englishOnly('team: pending digest', renderPendingDigest({ pending: [{ claim_id: 'c1', provider_name: 'Clínica Dental López', city: 'Tijuana', country: 'MX', legal_name: 'Ana', claimant_role: 'doctor', submitted_at: null, waiting_days: 3, rules: 'hold', rule_reasons: ['x'] }], needs_info: 0 },'https://medsociety.one').html);
spanishOnly('approved, MX listing', approvedMx.html);
check('approved, US listing (English first): footer says both, English first',
    footer(approvedUs.html).includes(`${TAG_EN} · ${TAG_ES}`));
check('rejected, MX listing (Spanish first): footer says both, Spanish first',
    footer(renderEmail({ ...base, kind: 'claimant_rejected' }, 'https://medsociety.one').html).includes(`${TAG_ES} · ${TAG_EN}`));
{
    const en = renderMail({ sections: [{ heading: 'Hi', paragraphs: ['x'], lang: 'en' }] });
    const es = renderMail({ sections: [{ heading: 'Hola', paragraphs: ['x'] }] });
    check('renderMail: one English section, no page language → English footer', footer(en).includes(TAG_EN) && !footer(en).includes(TAG_ES));
    check('renderMail: nothing says a language → Spanish, as before', es.includes('<html lang="es">') && footer(es).includes(TAG_ES) && !footer(es).includes(TAG_EN));
}
check('no name: neutral greeting', renderEmail({ ...base, legal_name: null }, 'https://medsociety.one').html.includes('Hola,'));

// ── Scorer alert (job=review) ───────────────────────────────────────────────
const near = (over: Partial<NearBarItem>): NearBarItem => ({
    source_slug: 'baja-health-cluster-doctors', external_id: 'x', score: 82, verdict: 'approve', reason: 'Unique name.', scored_at: '2026-11-18T00:00:00Z',
    status: 'confirmed', tier: 3, name: 'Rosa Ejemplo Rio', label: 'Member doctor', region: 'sandiego-tijuana', candidate: 'Dra. Rosa Ejemplo Rio', linked: true, ...over,
});
const digest = renderReviewDigest([
    near({ external_id: 'a' }),
    near({ external_id: 'b', score: 74, linked: false, status: 'probable', verdict: 'needs_human', name: 'Pablo <b>Ejemplo</b>' }),
    near({ external_id: 'c', score: 40, tier: 1, linked: false, status: 'probable', verdict: 'reject', name: 'Lucia Prueba' }),
], 'https://medsociety.one', { low: 70, high: 89 });
check('review: subject counts the matches', digest.subject.includes('3 AI matches'), digest.subject);
check('review: cédula conflicts come first, then linked, then waiting',
    digest.html.indexOf('Cédula conflicts') < digest.html.indexOf('Linked, badge live') && digest.html.indexOf('Linked, badge live') < digest.html.indexOf('Waiting for a person'));
check('review: links to Verification', digest.html.includes('https://medsociety.one/admin?tab=verification'));
check('review: names are escaped', !digest.html.includes('<b>Ejemplo</b>') && digest.html.includes('&lt;b&gt;'));
check('review: says the band it used', digest.html.includes('70-89'));
const decided = renderReviewDigest([near({ external_id: 'a' }), near({ external_id: 'd', name: 'Decidido Por Persona', linked: false, status: 'confirmed', score: 75 })], 'https://medsociety.one', { low: 70, high: 89 });
check('review: a record a person already confirmed is left out', !decided.html.includes('Decidido Por Persona') && decided.subject.includes('1 AI match '), decided.subject);
check('review: band parses, and a bad one falls back to 70-89',
    JSON.stringify(parseBand('75-85')) === '{"low":75,"high":85}' && JSON.stringify(parseBand('90-10')) === '{"low":70,"high":89}' && JSON.stringify(parseBand(undefined)) === '{"low":70,"high":89}');


// ── Doctor profile links (/add-doctor) ──────────────────────────────────────
console.log('doctor profile link');
const dbase: QueuedDoctorEmail = {
    id: 'd-1', request_id: 'r-1', attempts: 1, to_email: 'Dr.Cesar@Example.com',
    doctor_name: 'Dr. César Prueba', country: 'MX', provider_id: 'p-9', claimed: false,
};
const dMx = renderDoctorEmail(dbase, 'https://medsociety.one');
check('profile and claim links', dMx.html.includes('https://medsociety.one/providers/p-9') && dMx.html.includes('https://medsociety.one/claim/p-9'));
check('MX: Spanish first', dMx.subject.startsWith('Su perfil') && dMx.html.indexOf('Su perfil en MedSociety') < dMx.html.indexOf('Your MedSociety profile'));
check('US: English first', renderDoctorEmail({ ...dbase, country: 'US' }, 'https://medsociety.one').subject.startsWith('Your MedSociety'));
check('says how to correct or remove it', dMx.html.includes('rather not be listed') && dMx.html.includes('no desea aparecer'));
check('a claimed listing gets no claim link', !renderDoctorEmail({ ...dbase, claimed: true }, 'https://medsociety.one').html.includes('/claim/'));
check('doctor name is escaped', !renderDoctorEmail({ ...dbase, doctor_name: '<img src=x>' }, 'https://medsociety.one').html.includes('<img src=x'));

// ── Stubbed network ─────────────────────────────────────────────────────────
interface Call { url: string; body: Record<string, unknown> | null; headers: Record<string, string> }
let calls: Call[] = [];
let queue: QueuedEmail[] = [];
let userOk = true;
let failSendTo: string | null = null;
let nearBar: NearBarItem[] = [];
let dqueue: QueuedDoctorEmail[] = [];
let doctorTableMissing = false;
let lqueue: QueuedListingEmail[] = [];

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    calls.push({ url, body, headers: (init?.headers ?? {}) as Record<string, string> });
    const reply = (status: number, json: unknown) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/auth/v1/user')) return userOk ? reply(200, { id: 'u-1' }) : reply(401, {});
    if (url.endsWith('/rpc/claim_emails_take')) { const q = queue; queue = []; return reply(200, q); }
    if (url.endsWith('/rpc/claim_emails_done')) return new Response(null, { status: 204 });
    if (url.endsWith('/rpc/doctor_request_emails_take')) { if (doctorTableMissing) return reply(404, { message: 'function not found' }); const q = dqueue; dqueue = []; return reply(200, q); }
    if (url.endsWith('/rpc/doctor_request_emails_done')) return new Response(null, { status: 204 });
    if (url.endsWith('/rpc/listing_review_emails_take')) { const q = lqueue; lqueue = []; return reply(200, q); }
    if (url.endsWith('/rpc/listing_review_emails_done')) return new Response(null, { status: 204 });
    if (url.endsWith('/rpc/review_near_bar')) return reply(200, nearBar);
    if (url.endsWith('/contacts/upsert')) return reply(200, { contact: { id: `ct-${String(body?.email)}` } });
    if (url.endsWith('/conversations/messages')) {
        const contact = String(body?.contactId ?? '');
        if (failSendTo && contact.includes(failSendTo)) return reply(422, { message: 'email service not set up' });
        return reply(200, { messageId: `m-${contact}` });
    }
    return reply(404, {});
}) as typeof fetch;

interface Out { code: number; body: unknown }
async function call(method: string, headers: Record<string, string>, query: Record<string, string> = {}): Promise<Out> {
    let code = 0; let out: unknown = null;
    const res = {
        statusCode: 200,
        setHeader: () => undefined,
        status(c: number) { code = c; return res; },
        json(b: unknown) { out = b; },
    };
    await handler({ method, headers, query } as never, res as never);
    return { code, body: out };
}
const dones = () => calls.filter((c) => c.url.endsWith('/rpc/claim_emails_done')).map((c) => c.body);

console.log('handler');
(async () => {
    let r = await call('POST', {});
    check('POST without a token is refused', r.code === 401, r);
    userOk = false;
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('POST with a bad token is refused', r.code === 401, r);
    userOk = true;
    r = await call('GET', { authorization: 'Bearer wrong' });
    check('cron GET with the wrong secret is refused', r.code === 401, r);
    r = await call('PUT', {});
    check('other methods get 405', r.code === 405, r);

    calls = [];
    queue = [
        { ...base, id: 'e-1', kind: 'claimant_received' },
        { ...base, id: 'e-2', kind: 'team_new_claim' },
        { ...base, id: 'e-3', kind: 'claimant_approved', claimant_email: null },
    ];
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('drain reports sent / skipped', r.code === 200 && JSON.stringify(r.body) === JSON.stringify({ sent: 2, failed: 0, skipped: 1, doctors: { sent: 0, failed: 0 }, listings: { sent: 0, failed: 0 }, auto: { mode: 'off', evaluated: 0, approved: 0, held: 0, notApplied: 0, errors: 0 } }), r);
    const sends = calls.filter((c) => c.url.endsWith('/conversations/messages'));
    check('one claimant send + two team sends', sends.length === 3, sends.length);
    check('claimant address is lower-cased', calls.some((c) => c.url.endsWith('/contacts/upsert') && c.body?.email === 'doc@example.com'));
    check('invalid team address is ignored', !calls.some((c) => c.body?.email === 'not-an-email'));
    check('upsert never sends tags (billing tags stay intact)', calls.filter((c) => c.url.endsWith('/contacts/upsert')).every((c) => !('tags' in (c.body ?? {}))));
    check('upsert uses the location', calls.filter((c) => c.url.endsWith('/contacts/upsert')).every((c) => c.body?.locationId === 'loc-1'));
    check('messages use API version 2021-04-15', sends.every((c) => c.headers.Version === '2021-04-15'));
    check('messages are e-mails', sends.every((c) => c.body?.type === 'Email' && typeof c.body?.html === 'string'));
    const d = dones();
    check('both sent rows marked done', d.filter((x) => x?.p_ok === true).length === 2, d);
    check('row without an address recorded as failed', d.some((x) => x?.p_id === 'e-3' && x?.p_ok === false && String(x?.p_error).includes('no e-mail')), d);
    check('service role used for the database', calls.filter((c) => c.url.includes('/rest/v1/rpc/')).every((c) => c.headers.Authorization === 'Bearer service-key'));


    // Doctor profile links ride the same drain.
    calls = [];
    dqueue = [{ ...dbase, id: 'd-1' }];
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('doctor drain: counts', r.code === 200 && JSON.stringify((r.body as { doctors: unknown }).doctors) === '{"sent":1,"failed":0}', r);
    const up = calls.find((c) => c.url.endsWith('/contacts/upsert'));
    check('doctor drain: goes to the doctor only, lower-cased', up?.body?.email === 'dr.cesar@example.com' && calls.filter((c) => c.url.endsWith('/conversations/messages')).length === 1, up);
    check('doctor drain: contact source says outreach, no tags', up?.body?.source === 'MedSociety doctor outreach' && !('tags' in (up?.body ?? {})), up);
    check('doctor drain: marked done', calls.some((c) => c.url.endsWith('/rpc/doctor_request_emails_done') && c.body?.p_ok === true));
    calls = [];
    failSendTo = 'dr.cesar@example.com';
    dqueue = [{ ...dbase, id: 'd-2' }];
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('doctor drain: a GHL failure is recorded', calls.some((c) => c.url.endsWith('/rpc/doctor_request_emails_done') && c.body?.p_ok === false && String(c.body?.p_error).includes('422')), r);
    failSendTo = null;
    doctorTableMissing = true;
    queue = [{ ...base, id: 'e-20', kind: 'claimant_received' }];
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('doctor drain failing does not fail the claim drain', r.code === 200 && (r.body as { sent: number }).sent === 1 && JSON.stringify((r.body as { doctors: unknown }).doctors) === '{"error":"doctor_drain_failed"}', r);
    doctorTableMissing = false;

    // A decision on a new listing (0099).
    const listing: QueuedListingEmail = { id: 'l-1', attempts: 1, to_email: 'Nueva@Clinic.test', decision: 'published', reason: null, provider_id: 'p-9', provider_name: 'Clínica Nueva', country: 'MX' };
    const site = 'https://medsociety.one';
    const yes = renderListingReview(listing, site);
    check('listing published: Spanish only for a Mexican listing', yes.subject === 'Clínica Nueva ya está en MedSociety' && yes.html.includes('ya está publicado') && !yes.html.includes('is now public'), yes.subject);
    check('listing published: links to the dashboard and the profile', yes.html.includes(`${site}/dashboard`) && yes.html.includes(`${site}/providers/p-9`));
    const no = renderListingReview({ ...listing, decision: 'declined', reason: 'Ya tenemos <b>este</b> perfil' }, site);
    check('listing declined: says why, escaped, with no link to the hidden profile', no.html.includes('Ya tenemos &lt;b&gt;este&lt;/b&gt; perfil') && !no.html.includes('<b>este</b>') && !no.html.includes('/providers/p-9'), no.subject);
    const abroad = renderListingReview({ ...listing, country: 'US' }, site);
    check('listing published: a US listing gets both, English first', abroad.subject.startsWith('Clínica Nueva is now on MedSociety') && abroad.html.indexOf('is now public') < abroad.html.indexOf('ya está publicado'), abroad.subject);
    calls = [];
    lqueue = [listing];
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('listing drain: counts', r.code === 200 && JSON.stringify((r.body as { listings: unknown }).listings) === '{"sent":1,"failed":0}', r);
    check('listing drain: goes to the sender only, lower-cased', calls.filter((c) => c.url.endsWith('/contacts/upsert')).map((c) => c.body?.email).join() === 'nueva@clinic.test');
    check('listing drain: marked done', calls.some((c) => c.url.endsWith('/rpc/listing_review_emails_done') && c.body?.p_ok === true));
    calls = [];
    failSendTo = 'nueva@clinic.test';
    lqueue = [listing];
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('listing drain: a failure is recorded to be tried again', calls.some((c) => c.url.endsWith('/rpc/listing_review_emails_done') && c.body?.p_ok === false), r);
    failSendTo = null;

    calls = [];
    failSendTo = 'doc@example.com';
    queue = [{ ...base, id: 'e-9', kind: 'claimant_needs_info', review_note: 'more please' }];
    r = await call('GET', { authorization: 'Bearer cron-secret' });
    check('cron drain counts a GHL failure', r.code === 200 && (r.body as { failed: number }).failed === 1, r);
    check('the failure is recorded with GHL\'s reason', dones().some((x) => x?.p_id === 'e-9' && x?.p_ok === false && String(x?.p_error).includes('422')), dones());
    failSendTo = null;

    // job=review: one digest to REVIEW_ALERT_TO, only when something is near the bar.
    calls = [];
    nearBar = [];
    r = await call('GET', { authorization: 'Bearer cron-secret' }, { job: 'review' });
    const nothing = calls.filter((c) => c.url.endsWith('/conversations/messages')).length;
    check('review: nothing near the bar sends nothing', r.code === 200 && (r.body as { items: number }).items === 0 && nothing === 0, r);
    calls = [];
    nearBar = [near({ linked: false, status: 'confirmed' })];
    r = await call('GET', { authorization: 'Bearer cron-secret' }, { job: 'review' });
    check('review: only already-decided records sends nothing', r.code === 200 && (r.body as { items: number }).items === 0 && !calls.some((c) => c.url.endsWith('/conversations/messages')), r);
    calls = [];
    nearBar = [near({}), near({ external_id: 'b', score: 75, linked: false })];
    r = await call('GET', { authorization: 'Bearer cron-secret' }, { job: 'review' });
    const reviewSends = calls.filter((c) => c.url.endsWith('/conversations/messages'));
    check('review: one e-mail to REVIEW_ALERT_TO', r.code === 200 && reviewSends.length === 1 && calls.some((c) => c.url.endsWith('/contacts/upsert') && c.body?.email === 'david@example.com'), r);
    const asked = calls.find((c) => c.url.endsWith('/rpc/review_near_bar'))?.body;
    check('review: asks for the last day, band 70-89', asked?.p_low === 70 && asked?.p_high === 89 && Date.now() - Date.parse(String(asked?.p_since)) > 23 * 3600_000, asked);
    check('review: the claim queue is not drained by it', !calls.some((c) => c.url.endsWith('/rpc/claim_emails_take')));
    r = await call('GET', { authorization: 'Bearer wrong' }, { job: 'review' });
    check('review: the wrong cron secret is refused', r.code === 401, r);
    r = await call('POST', { authorization: 'Bearer abc.def' }, { job: 'review' });
    check('review: a signed-in POST cannot trigger it', r.code === 405, r);

    delete process.env.GHL_PIT_MEDSOCIETY;
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('missing GHL token answers 503', r.code === 503, r);

    console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
    process.exit(failures ? 1 : 0);
})();
