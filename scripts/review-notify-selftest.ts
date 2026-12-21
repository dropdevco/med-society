/**
 * Checks for api/review-notify.ts: every e-mail in both languages, no review or
 * reply text, escaping, fixed reasons, the REVIEWS server flag (off: no database
 * call, no e-mail), auth, the cron's enqueue-then-drain, and the drain with
 * `fetch` stubbed, so nothing reaches Supabase or GHL.
 *
 * The queueing itself lives in Postgres (0090_patient_reviews.sql, tested by
 * supabase/tests/patient-reviews/run.sh).
 *
 *   npx tsx scripts/review-notify-selftest.ts
 */
import handler, { reasonPhrase, renderEmail, reviewsOn, type EmailKind, type QueuedReviewEmail } from '../api/review-notify';

process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
process.env.VITE_SUPABASE_ANON_KEY = 'anon-key';
process.env.GHL_PIT_MEDSOCIETY = 'pit';
process.env.GHL_LOCATION_MEDSOCIETY = 'loc-1';
process.env.REVIEW_NOTIFY_TO = 'team@example.com, ops@example.com, not-an-email';
process.env.CRON_SECRET = 'cron-secret';
process.env.PUBLIC_SITE_URL = 'https://medsociety.one/';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};
const SITE = 'https://medsociety.one';

const base: QueuedReviewEmail = {
    id: 'e-1', kind: 'writer_published', attempts: 1, recipients: ['Pat@Example.com'], language: 'es',
    provider_name: 'Clínica <b>Dental</b> López', provider_country: 'MX', provider_id: 'p-1', rating: 4, reason: null,
};
const KINDS: EmailKind[] = ['team_waiting', 'writer_published', 'writer_rejected', 'writer_reply', 'owner_new_review', 'owner_reply_rejected', 'review_request'];
const REASONS = ['private_info', 'insult', 'not_a_visit', 'advert', 'unreadable', 'other_person'];

// A body that must never appear: the database never sends it, and nothing here can read it.
const SECRET = 'SECRET-REVIEW-TEXT';

console.log('rendering');
for (const kind of KINDS) for (const language of ['es', 'en'] as const) for (const provider_country of ['MX', 'US']) {
    const r = renderEmail({ ...base, kind, language, provider_country, reason: 'insult' }, SITE);
    const text = `${r.subject} ${r.html}`;
    check(`${kind}/${language}/${provider_country}: no exclamation mark, em dash or script`, !/[!—–]/.test(text.replace(/<[^>]*>/g, '')) && !/<script/i.test(r.html) && !/<b>Dental/.test(r.html), text.slice(0, 80));
    check(`${kind}/${language}/${provider_country}: no review text, no specialty`, !text.includes(SECRET) && !/especialidad|specialty|dentist|cardiolog/i.test(text.replace('Dental', '')));
}
check('the listing name is escaped in HTML', renderEmail(base, SITE).html.includes('Cl&iacute;nica') === false && renderEmail(base, SITE).html.includes('&lt;b&gt;Dental&lt;/b&gt;'));

const published = renderEmail(base, SITE);
check('writer_published (es): tú, the stars, links to the profile and My reviews', published.subject.startsWith('Tu reseña de') && published.html.includes('tu reseña') === false && published.html.includes('Tu reseña ya está publicada') && published.html.includes('★★★★☆') && published.html.includes(`${SITE}/providers/p-1`) && published.html.includes(`${SITE}/my-reviews`), published.subject);
check('writer_published (en)', renderEmail({ ...base, language: 'en' }, SITE).subject.startsWith('Your review of') && renderEmail({ ...base, language: 'en' }, SITE).html.includes('4 out of 5 stars'));
check('a writer e-mail is in one language only', !published.html.includes('Your review'));
const rej = renderEmail({ ...base, kind: 'writer_rejected', reason: 'advert' }, SITE);
check('writer_rejected: the fixed reason phrase and the link to edit', rej.html.includes('se leía como publicidad') && rej.html.includes(`${SITE}/providers/p-1/review`) && rej.html.includes('nunca es un motivo'), rej.html);
check('writer_rejected (en)', renderEmail({ ...base, kind: 'writer_rejected', language: 'en', reason: 'insult' }, SITE).html.includes('it used insulting or threatening language'));
check('every reason has a phrase in both languages', REASONS.every((c) => reasonPhrase('es', c) !== reasonPhrase('es', null) && reasonPhrase('en', c) !== reasonPhrase('en', null)));
check('an unknown reason (even text) never appears: the generic phrase is used', (() => { const r = renderEmail({ ...base, kind: 'writer_rejected', reason: SECRET }, SITE); return !r.html.includes(SECRET) && r.html.includes('no seguía nuestras normas'); })());
check('writer_reply: links to My reviews, says nothing of the reply', (() => { const r = renderEmail({ ...base, kind: 'writer_reply' }, SITE); return r.html.includes(`${SITE}/my-reviews`) && r.subject.includes('respondió'); })());
const req = renderEmail({ ...base, kind: 'review_request', rating: null, language: 'en' }, SITE);
check('review_request: asks, links to write, no stars, says a person checks it', req.html.includes(`${SITE}/providers/p-1/review`) && !req.html.includes('★') && req.html.includes('A person checks every review') && req.html.includes('private health details'));
check('review_request (es) uses tú', renderEmail({ ...base, kind: 'review_request', rating: null }, SITE).html.includes('preguntaste'));

const ownerMx = renderEmail({ ...base, kind: 'owner_new_review', language: null, rating: 5 }, SITE);
check('owner_new_review MX: Spanish first, both languages, usted', ownerMx.subject.startsWith('Nueva reseña') && ownerMx.html.indexOf('Hay una reseña nueva') < ownerMx.html.indexOf('You have a new review') && ownerMx.html.includes('Puede responder') && !ownerMx.html.includes('Puedes responder'));
const ownerUs = renderEmail({ ...base, kind: 'owner_new_review', language: null, provider_country: 'US' }, SITE);
check('owner_new_review US: English first', ownerUs.subject.startsWith('New review') && ownerUs.html.indexOf('You have a new review') < ownerUs.html.indexOf('Hay una reseña nueva'));
check('owner_new_review: links to the dashboard tab', ownerMx.html.includes(`${SITE}/dashboard?tab=reviews`));
const lowOwner = renderEmail({ ...base, kind: 'owner_new_review', language: null, rating: 1 }, SITE);
check('owner_new_review: a low rating reads kindly and never asks for removal', lowOwner.html.includes('Not every review is a happy one') && !/remove|delete|quitar|eliminar|report/i.test(lowOwner.html.replace('no se quitan', '').replace('are not removed', '')), lowOwner.html);
check('owner_new_review: a high rating has no consoling line', !ownerMx.html.includes('Not every review'));
const ownerRej = renderEmail({ ...base, kind: 'owner_reply_rejected', language: null, reason: 'private_info', provider_country: 'US' }, SITE);
check('owner_reply_rejected: both languages, fixed reason in both, link to the dashboard', ownerRej.html.includes('it included private information') && ownerRej.html.includes('incluía información privada') && ownerRej.html.includes(`${SITE}/dashboard?tab=reviews`));
const team = renderEmail({ ...base, kind: 'team_waiting', recipients: [] }, SITE);
check('team_waiting: links to the admin tab, names no listing', team.html.includes(`${SITE}/admin?tab=reviews`) && !team.html.includes('Dental') && !team.subject.includes('Dental'));
check('the stars line is left out when there is no rating', !renderEmail({ ...base, rating: null }, SITE).html.includes('★'));

// ── Stubbed network ─────────────────────────────────────────────────────────
interface Call { url: string; body: Record<string, unknown> | null; headers: Record<string, string> }
let calls: Call[] = [];
let queue: QueuedReviewEmail[] = [];
let userOk = true;
let failSendTo: string | null = null;
let enqueueFails = false;
const enqueued = 3;

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    calls.push({ url, body, headers: (init?.headers ?? {}) as Record<string, string> });
    const reply = (status: number, json: unknown) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/auth/v1/user')) return userOk ? reply(200, { id: 'u-1' }) : reply(401, {});
    if (url.endsWith('/rpc/review_requests_enqueue')) return enqueueFails ? reply(500, { message: 'boom' }) : reply(200, enqueued);
    if (url.endsWith('/rpc/review_emails_take')) { const q = queue; queue = []; return reply(200, q); }
    if (url.endsWith('/rpc/review_emails_done')) return new Response(null, { status: 204 });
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
const names = (fn: string) => calls.filter((c) => c.url.endsWith(`/rpc/${fn}`));
const dones = () => names('review_emails_done').map((c) => c.body);
const sends = () => calls.filter((c) => c.url.endsWith('/conversations/messages'));

console.log('server flag');
(async () => {
    // Off (REVIEWS unset or anything but 'on'): 200 { off: true }, before any setting, database call or e-mail.
    check('reviewsOn: only the exact value on', reviewsOn({ REVIEWS: 'on' }) && !reviewsOn({}) && !reviewsOn({ REVIEWS: 'ON' }) && !reviewsOn({ REVIEWS: 'true' }) && !reviewsOn({ REVIEWS: '1' }));
    for (const value of [undefined, '', 'off', 'ON', 'true']) {
        if (value === undefined) delete process.env.REVIEWS; else process.env.REVIEWS = value;
        calls = [];
        queue = [{ ...base, id: 'off-1' }, { ...base, id: 'off-2', kind: 'team_waiting', recipients: [] }];
        const post = await call('POST', { authorization: 'Bearer abc.def' });
        const cron = await call('GET', { authorization: 'Bearer cron-secret' }, { job: 'drain' });
        const anon = await call('POST', {});
        const label = value === undefined ? 'unset' : JSON.stringify(value);
        check(`REVIEWS ${label}: POST answers 200 { off: true }`, post.code === 200 && JSON.stringify(post.body) === '{"off":true}', post);
        check(`REVIEWS ${label}: cron GET answers 200 { off: true }`, cron.code === 200 && JSON.stringify(cron.body) === '{"off":true}', cron);
        check(`REVIEWS ${label}: even without a token, 200 { off: true } and no sign-in check`, anon.code === 200 && JSON.stringify(anon.body) === '{"off":true}', anon);
        check(`REVIEWS ${label}: no call at all (no database, no GHL)`, calls.length === 0, calls.map((c) => c.url));
    }
    delete process.env.REVIEWS;
    const offPut = await call('PUT', {});
    check('REVIEWS off: other methods still get 405', offPut.code === 405, offPut);
    // Off even with no other setting at all: the flag is read first.
    const savedUrl = process.env.VITE_SUPABASE_URL;
    delete process.env.VITE_SUPABASE_URL;
    calls = [];
    const bare = await call('POST', {});
    check('REVIEWS off: 200 even when Supabase is not configured (not 503)', bare.code === 200 && calls.length === 0, bare);
    process.env.VITE_SUPABASE_URL = savedUrl;

    // On: the function works. Every check below runs with REVIEWS=on.
    process.env.REVIEWS = 'on';
    queue = [];
    calls = [];
    const onEmpty = await call('POST', { authorization: 'Bearer abc.def' });
    check('REVIEWS on: POST reaches the database (take) and answers the counts', onEmpty.code === 200 && names('review_emails_take').length === 1 && JSON.stringify(onEmpty.body) === JSON.stringify({ sent: 0, failed: 0, skipped: 0 }), onEmpty);

    console.log('handler');
    let r = await call('POST', {});
    check('POST without a token is refused', r.code === 401, r);
    userOk = false;
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('POST with a bad token is refused', r.code === 401, r);
    userOk = true;
    r = await call('GET', { authorization: 'Bearer wrong' });
    check('cron GET with the wrong secret is refused', r.code === 401, r);
    r = await call('GET', {});
    check('cron GET with no secret is refused', r.code === 401, r);
    r = await call('PUT', {});
    check('other methods get 405', r.code === 405, r);

    // POST: sends what is queued, never queues requests.
    calls = [];
    queue = [
        { ...base, id: 'e-1', kind: 'writer_published' },
        { ...base, id: 'e-2', kind: 'team_waiting', recipients: [], provider_name: null, provider_id: null, rating: null },
        { ...base, id: 'e-3', kind: 'owner_new_review', language: null, recipients: ['owner@example.com'] },
        { ...base, id: 'e-4', kind: 'writer_reply', recipients: [] },
    ];
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('POST drains and reports', r.code === 200 && JSON.stringify(r.body) === JSON.stringify({ sent: 3, failed: 0, skipped: 1 }), r);
    check('POST does not queue review requests', names('review_requests_enqueue').length === 0);
    check('the writer, two team inboxes and the owner: four sends, no bad address', sends().length === 4 && !calls.some((c) => c.body?.email === 'not-an-email'), sends().length);
    check('the writer address is lower-cased', calls.some((c) => c.url.endsWith('/contacts/upsert') && c.body?.email === 'pat@example.com'));
    check('upsert sends no tags and uses the location', calls.filter((c) => c.url.endsWith('/contacts/upsert')).every((c) => !('tags' in (c.body ?? {})) && c.body?.locationId === 'loc-1'));
    check('messages are e-mails with API version 2021-04-15', sends().every((c) => c.body?.type === 'Email' && typeof c.body?.html === 'string' && c.headers.Version === '2021-04-15'));
    check('contacts come from MedSociety reviews', calls.filter((c) => c.url.endsWith('/contacts/upsert')).every((c) => c.body?.source === 'MedSociety reviews'));
    const d = dones();
    check('three rows marked sent, the one with no recipient recorded as failed', d.filter((x) => x?.p_ok === true).length === 3 && d.some((x) => x?.p_id === 'e-4' && x?.p_ok === false && String(x?.p_error).includes('no recipient')), d);
    check('the service role is used for the database', calls.filter((c) => c.url.includes('/rest/v1/rpc/')).every((c) => c.headers.Authorization === 'Bearer service-key'));
    check('the site URL has no double slash', sends().every((c) => !String(c.body?.html).includes('.one//')));

    // GET: queue the requests, then send.
    calls = [];
    queue = [{ ...base, id: 'e-5', kind: 'review_request', rating: null, language: 'en' }];
    r = await call('GET', { authorization: 'Bearer cron-secret' }, { job: 'drain' });
    check('cron: queues the requests, then sends', r.code === 200 && JSON.stringify(r.body) === JSON.stringify({ sent: 1, failed: 0, skipped: 0, requests: { queued: 3 } }), r);
    const order = calls.filter((c) => c.url.includes('/rpc/')).map((c) => c.url.split('/rpc/')[1]);
    check('cron: enqueue comes before take', order.indexOf('review_requests_enqueue') === 0 && order.indexOf('review_emails_take') === 1, order);

    // A failure of the enqueue does not stop the drain.
    calls = [];
    enqueueFails = true;
    queue = [{ ...base, id: 'e-6' }];
    r = await call('GET', { authorization: 'Bearer cron-secret' }, { job: 'drain' });
    check('cron: an enqueue failure still drains', r.code === 200 && (r.body as { sent: number }).sent === 1 && JSON.stringify((r.body as { requests: unknown }).requests) === '{"error":"enqueue_failed"}', r);
    enqueueFails = false;

    // A send failure is recorded and the row stays queued.
    calls = [];
    failSendTo = 'pat@example.com';
    queue = [{ ...base, id: 'e-7' }];
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('a GHL failure is recorded, not thrown', r.code === 200 && (r.body as { failed: number }).failed === 1 && dones().some((x) => x?.p_id === 'e-7' && x?.p_ok === false && String(x?.p_error).includes('422')), r);

    // Partial failure for the team: counts as sent, one inbox failed.
    calls = [];
    failSendTo = 'ops@example.com';
    queue = [{ ...base, id: 'e-8', kind: 'team_waiting', recipients: [] }];
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('team row: one inbox failing does not make a retry repeat the other', (r.body as { sent: number }).sent === 1 && dones().some((x) => x?.p_id === 'e-8' && x?.p_ok === true), r);
    failSendTo = null;

    // No team address configured.
    calls = [];
    const saved = process.env.REVIEW_NOTIFY_TO;
    process.env.REVIEW_NOTIFY_TO = '';
    delete process.env.TEAM_NOTIFY_TO; delete process.env.CLAIM_NOTIFY_TO; delete process.env.LEAD_NOTIFY_TO;
    queue = [{ ...base, id: 'e-9', kind: 'team_waiting', recipients: [] }];
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('no team address: recorded as failed, nothing sent', sends().length === 0 && dones().some((x) => x?.p_id === 'e-9' && x?.p_ok === false && String(x?.p_error).includes('REVIEW_NOTIFY_TO')), r);
    process.env.TEAM_NOTIFY_TO = 'team-all@example.com';
    process.env.CLAIM_NOTIFY_TO = 'claims@example.com';
    calls = [];
    queue = [{ ...base, id: 'e-10', kind: 'team_waiting', recipients: [] }];
    await call('POST', { authorization: 'Bearer abc.def' });
    const teamTo = calls.filter((c) => c.url.endsWith('/contacts/upsert')).map((c) => c.body?.email);
    check('the team falls back to TEAM_NOTIFY_TO (teamRecipients), not CLAIM_NOTIFY_TO', teamTo.length === 1 && teamTo[0] === 'team-all@example.com', teamTo);
    delete process.env.TEAM_NOTIFY_TO;
    process.env.LEAD_NOTIFY_TO = 'leads@example.com';
    calls = [];
    queue = [{ ...base, id: 'e-11', kind: 'team_waiting', recipients: [] }];
    await call('POST', { authorization: 'Bearer abc.def' });
    check('then to LEAD_NOTIFY_TO', calls.some((c) => c.url.endsWith('/contacts/upsert') && c.body?.email === 'leads@example.com'));
    delete process.env.CLAIM_NOTIFY_TO; delete process.env.LEAD_NOTIFY_TO;
    process.env.REVIEW_NOTIFY_TO = saved;

    // Not configured.
    const pit = process.env.GHL_PIT_MEDSOCIETY;
    delete process.env.GHL_PIT_MEDSOCIETY;
    r = await call('POST', { authorization: 'Bearer abc.def' });
    check('without a GHL token: 503, nothing sent', r.code === 503, r);
    process.env.GHL_PIT_MEDSOCIETY = pit;

    console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
    process.exit(failures ? 1 : 0);
})();
