/**
 * Forum e-mails and profile reports link to the site in the reader's language
 * (`?lng=`, read first by src/i18n/index.ts), so a Spanish e-mail opened on a
 * phone set to English does not land on an English page.
 *
 * The forum e-mails go through the real handler (api/forum-notify.ts): a team
 * prompt (POST {kind:'thread'}), an answer to a patient (POST {kind:'reply'}),
 * and the daily digest (GET ?job=digest). fetch is stubbed (Supabase REST and
 * GoHighLevel) and every e-mail GoHighLevel is asked to send is read. The
 * profile report is built by `reportMail`, the function api/stats.ts sends.
 * No network.
 *
 *   npx tsx scripts/forum-links-lang-selftest.ts
 */
import { Readable } from 'node:stream';

process.env.SUPABASE_URL = 'https://sb.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test';
process.env.GHL_PIT_MEDSOCIETY = 'ghl-test';
process.env.PUBLIC_SITE_URL = 'https://medsociety.one';
process.env.CRON_SECRET = 'cron-test';

const { default: handler, inLanguage } = await import('../api/forum-notify');
const { reportMail } = await import('../api/stats');

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const SITE = 'https://medsociety.one';
const THREAD = '11111111-1111-4111-8111-111111111111';
const REPLY = '22222222-2222-4222-8222-222222222222';
const Q2 = '44444444-4444-4444-8444-444444444444';
type Sent = { to: string; html: string };

/** Site links in an e-mail, minus the unsubscribe endpoint (an API call with no page). */
const siteLinks = (html: string) => [...html.matchAll(/href="([^"]+)"/g)]
    .map((m) => m[1].replace(/&amp;/g, '&'))
    .filter((h) => h.startsWith(SITE) && !h.includes('/api/'))
    .map((h) => new URL(h));

const thread = (over: Record<string, unknown>) => ({ id: THREAD, forum: 'patients', author_id: 'patient-user', title: 'Pregunta', body: 'Texto', specialty: null, is_prompt: false, hidden: false, lang: 'es', notified_at: null, created_at: new Date().toISOString(), ...over });
const clinicians = [
    { user_id: 'doc-es', email: 'es@example.test', lang: 'es', token: '55555555-5555-4555-8555-555555555555', specialties: [] },
    { user_id: 'doc-en', email: 'en@example.test', lang: 'en', token: '66666666-6666-4666-8666-666666666666', specialties: [] },
];

/** Runs the handler once with Supabase answering from `rows`; returns what GoHighLevel was asked to send. */
async function run(reqInit: { method: string; url: string; body?: unknown; headers?: Record<string, string> }, rows: { thread?: object; questions?: object[] }): Promise<{ status: number; sent: Sent[] }> {
    const sent: Sent[] = [];
    const contacts = new Map<string, string>();
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        const rest = 'https://sb.test/rest/v1/';
        if (url.startsWith(`${rest}forum_replies?id=eq.`)) return json(method === 'PATCH' ? [{ id: REPLY }] : [{ id: REPLY, thread_id: THREAD, author_id: 'doc-user', author_name: 'Dra. Ana López', provider_id: 'p-1', body: 'x', hidden: false, notified_at: null }]);
        if (url.startsWith(`${rest}forum_threads?id=eq.`)) return json(method === 'PATCH' ? [{ id: THREAD }] : [rows.thread]);
        if (url.startsWith(`${rest}forum_threads?select=`) && url.includes('is_prompt=is.true')) return json([]);
        if (url.startsWith(`${rest}forum_replies?select=`)) return json([]);
        if (url.startsWith(`${rest}forum_threads?select=`) && url.includes('forum=eq.patients')) return json(rows.questions ?? []);
        if (url.startsWith(`${rest}forum_digest_log?select=`)) return json([]);
        if (url.startsWith(`${rest}forum_digest_log?on_conflict=`)) return json([{ ok: true }]);
        if (url === `${rest}rpc/forum_clinician_recipients`) return json(clinicians);
        if (url === `${rest}rpc/forum_user_contact`) return json([{ email: 'patient@example.test', token: '33333333-3333-4333-8333-333333333333' }]);
        if (url.startsWith('https://services.leadconnectorhq.com/contacts/?')) return json({ contacts: [] });
        if (url === 'https://services.leadconnectorhq.com/contacts/upsert') {
            const email = (JSON.parse(String(init?.body)) as { email: string }).email;
            contacts.set(`c:${email}`, email);
            return json({ contact: { id: `c:${email}` } });
        }
        if (url === 'https://services.leadconnectorhq.com/conversations/messages') {
            const m = JSON.parse(String(init?.body)) as { contactId: string; html: string };
            sent.push({ to: contacts.get(m.contactId) ?? m.contactId, html: m.html });
            return json({ messageId: 'msg' });
        }
        return json({ message: `unexpected ${method} ${url}` }, 500);
    }) as typeof fetch;

    const req = Object.assign(Readable.from([]), { method: reqInit.method, url: reqInit.url, headers: reqInit.headers ?? {}, body: reqInit.body });
    let status = 0;
    const res = { statusCode: 200, setHeader() { return res; }, status(code: number) { status = code; return res; }, json() {}, end() {} };
    await handler(req as never, res as never);
    return { status, sent };
}

/** Every site link in `m` opens in `lang`, and there is at least one. */
function allIn(name: string, m: Sent | undefined, lang: 'es' | 'en') {
    const links = m ? siteLinks(m.html) : [];
    check(`${name}: has a link to the site`, links.length > 0);
    for (const u of links) check(`${name}: ${u.pathname.replace(/\/[^/]+-[^/]+$/, '/<id>')}${u.search} opens in ${lang}`, u.searchParams.get('lng') === lang && u.searchParams.getAll('lng').length === 1);
}

console.log('inLanguage');
check('adds lng', inLanguage(`${SITE}/x/1`, 'es') === `${SITE}/x/1?lng=es`);
check('after other parameters', inLanguage(`${SITE}/x?sort=unanswered`, 'en') === `${SITE}/x?sort=unanswered&lng=en`);
check('no language, no change', inLanguage(`${SITE}/x/1`, null) === `${SITE}/x/1`);

console.log('an answer to a patient');
for (const [lang, expect] of [['es', 'es'], ['en', 'en'], [null, 'en']] as const) {
    const { status, sent } = await run({ method: 'POST', url: '/api/forum-notify', body: { kind: 'reply', id: REPLY } }, { thread: thread({ lang }) });
    check(`answer (${lang ?? 'no lang'}): one e-mail`, status === 200 && sent.length === 1, { status, n: sent.length });
    allIn(`answer (${lang ?? 'no lang'})`, sent[0], expect);
    check(`answer (${lang ?? 'no lang'}): still links to the question itself`, sent[0] ? siteLinks(sent[0].html).some((u) => u.pathname.endsWith(`/${THREAD}`)) : false);
}

console.log('a team prompt to every clinician');
{
    const { status, sent } = await run({ method: 'POST', url: '/api/forum-notify', body: { kind: 'thread', id: THREAD } }, { thread: thread({ forum: 'society', is_prompt: true, lang: null }) });
    check('prompt: one e-mail per clinician', status === 200 && sent.length === 2, { status, n: sent.length });
    allIn('prompt to the Spanish reader', sent.find((m) => m.to === 'es@example.test'), 'es');
    allIn('prompt to the English reader', sent.find((m) => m.to === 'en@example.test'), 'en');
}

console.log('the daily digest');
{
    const questions = [thread({ id: THREAD }), thread({ id: Q2, title: 'Otra' })];
    const { status, sent } = await run({ method: 'GET', url: '/api/forum-notify?job=digest', headers: { authorization: 'Bearer cron-test' } }, { questions });
    check('digest: one e-mail per clinician', status === 200 && sent.length === 2, { status, n: sent.length });
    for (const [to, lang] of [['es@example.test', 'es'], ['en@example.test', 'en']] as const) {
        const m = sent.find((x) => x.to === to);
        allIn(`digest to the ${lang} reader`, m, lang);
        const links = m ? siteLinks(m.html) : [];
        check(`digest (${lang}): the button keeps sort=unanswered`, links.some((u) => u.searchParams.get('sort') === 'unanswered'));
        check(`digest (${lang}): each question links to itself`, [THREAD, Q2].every((id) => links.some((u) => u.pathname.endsWith(`/${id}`))));
    }
}

console.log('profile reports');
for (const lang of ['es', 'en'] as const) {
    const r = { user_id: 'u', email: 'dr@example.com', lang, token: 't', provider_id: 'p-1', provider_name: 'Clínica Sol', tier: 'basic' as const };
    const basic = reportMail(r, { tier: 'basic', ready: true, views_30d: 120 }, 'monthly');
    allIn(`basic report (${lang})`, { to: '', html: basic.html }, lang);
    check(`basic report (${lang}): still opens the plan tab`, siteLinks(basic.html).some((u) => u.pathname === '/dashboard' && u.searchParams.get('tab') === 'plan'));
    check(`basic report (${lang}): plain text links in ${lang} too`, basic.text.includes(`${SITE}/dashboard?tab=plan&lng=${lang}`));
    const paid = reportMail({ ...r, tier: 'promoted' }, { tier: 'promoted', ready: true, totals: { views: 10, contacts: 1, inquiries: 1 } } as never, 'monthly');
    allIn(`promoted report (${lang})`, { to: '', html: paid.html }, lang);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall passing');
process.exit(failures ? 1 : 0);
