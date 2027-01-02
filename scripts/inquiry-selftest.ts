/**
 * Checks for api/inquiry.ts: a patient needs an account to message a clinic.
 * Runs the real handler with `fetch` stubbed, so nothing reaches Supabase,
 * GoHighLevel or the network (every e-mail goes through GoHighLevel).
 *
 *   npx tsx scripts/inquiry-selftest.ts
 */
import handler, { bearerToken, getAuthUser } from '../api/inquiry';

process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
process.env.VITE_SUPABASE_ANON_KEY = 'anon-key';
process.env.EMAIL_FROM = 'MedSociety <hi@example.com>';
process.env.TEAM_NOTIFY_TO = 'team@example.com';
process.env.GHL_PIT_MEDSOCIETY = 'ghl-pit-token';
process.env.PATIENT_EMAIL_FROM = 'MedSociety Care <care@example.com>';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

// ── stubbed network ─────────────────────────────────────────────────────────
interface Call { url: string; init?: RequestInit }
let calls: Call[] = [];
let authReply: { status: number; body: unknown } = { status: 200, body: {} };
let authThrows = false;
let ghlStatus = 200;
/** Team addresses GoHighLevel refuses, to test an alert that reaches only part of the team. */
let ghlRefuses: string[] = [];
let resendDelayMs = 0;
let resendInFlight = 0;
let resendMaxInFlight = 0;

const USER_ID = '3f2b8c1e-5a47-4d0b-9c63-1e2d4f6a8b90';
const goodUser = { id: USER_ID, email: 'patient@example.com', email_confirmed_at: '2026-10-01T00:00:00Z', is_anonymous: false };

let claimedBy: string | null = null;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes('/auth/v1/user')) {
        if (authThrows) throw new Error('network down');
        return new Response(JSON.stringify(authReply.body), { status: authReply.status });
    }
    if (url.includes('/rest/v1/patient_inquiries')) return new Response('', { status: 201 });
    // Who manages the listing, for the doctor's notice (claimedBy = null: nobody).
    if (url.includes('/rest/v1/provider_claims')) return new Response(JSON.stringify(claimedBy ? [{ user_id: 'doc-1' }] : []), { status: 200 });
    if (url.includes('/auth/v1/admin/users/doc-1')) return new Response(JSON.stringify({ email: 'doc@example.com', email_confirmed_at: '2026-01-01', user_metadata: { full_name: 'Dra. Ana López' } }), { status: 200 });
    if (url.includes('leadconnectorhq.com')) {
        resendInFlight++;
        resendMaxInFlight = Math.max(resendMaxInFlight, resendInFlight);
        try {
            if (resendDelayMs) await new Promise((ok) => setTimeout(ok, resendDelayMs));
            // The contact id carries the address, so a message can be matched to who it went to.
            const email = url.endsWith('/contacts/upsert') ? String(JSON.parse(String(init?.body)).email) : '';
            return url.endsWith('/contacts/upsert')
                ? new Response(JSON.stringify({ contact: { id: `c:${email}` } }), { status: ghlRefuses.includes(email) ? 500 : ghlStatus })
                : new Response(JSON.stringify({ messageId: 'msg-1' }), { status: ghlStatus });
        } finally {
            resendInFlight--;
        }
    }
    throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;

const reset = (reply = { status: 200, body: goodUser as unknown }) => {
    calls = [];
    authReply = reply;
    authThrows = false;
    ghlStatus = 200;
    ghlRefuses = [];
    resendDelayMs = 0;
    resendMaxInFlight = 0;
};
const called = (needle: string) => calls.filter((c) => c.url.includes(needle));
const decodeHtml = (h: string) => h.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
/** Every e-mail sent through GoHighLevel: who it went to (from the contact it was matched to), and what it says. */
function ghlMails() {
    return called('/conversations/messages').map((c) => {
        const b = JSON.parse(String(c.init?.body)) as { contactId: string; subject: string; html: string; emailFrom?: string };
        return { to: b.contactId.replace(/^c:/, ''), subject: b.subject, html: b.html, emailFrom: b.emailFrom, text: decodeHtml(b.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')) };
    });
}

// ── fake request / response ─────────────────────────────────────────────────
let ipCounter = 0;
async function post(opts: { token?: string | null; body?: unknown; ip?: string; method?: string } = {}) {
    const headers: Record<string, string> = {};
    if (opts.token !== null) headers.authorization = `Bearer ${opts.token ?? 'valid.jwt.token'}`;
    const req = {
        method: opts.method ?? 'POST',
        headers,
        body: opts.body ?? validBody(),
        socket: { remoteAddress: opts.ip ?? `10.0.0.${++ipCounter}` },
    };
    const out: { code: number; json: { ok?: boolean; error?: string; team_alert?: string; receipt?: string } | null } = { code: 0, json: null };
    const res = {
        setHeader() {},
        status(code: number) { out.code = code; return res; },
        json(b: unknown) { out.json = b as typeof out.json; },
    };
    await handler(req as unknown as Parameters<typeof handler>[0], res as unknown as Parameters<typeof handler>[1]);
    return out;
}

function validBody(over: Record<string, unknown> = {}) {
    return {
        providerId: '4ab36f31-0e06-4bf7-9ea5-9c2564c4270b',
        providerName: 'Grupo IMAGINEM',
        name: 'Ana López',
        contact: 'ana@example.com',
        message: 'How much does a first visit cost?',
        preferredTime: 'morning',
        language: 'en',
        sourceUrl: 'https://medsociety.one/providers/4ab36f31',
        website: '',
        ...over,
    };
}

async function main() {
    console.log('\nbearerToken');
    check('plain token', bearerToken('Bearer abc.def.ghi') === 'abc.def.ghi');
    check('case-insensitive scheme is NOT accepted (Bearer only)', bearerToken('bearer abc') === null);
    check('missing header', bearerToken(undefined) === null);
    check('empty token', bearerToken('Bearer ') === null);
    check('no scheme', bearerToken('abc.def.ghi') === null);
    check('injection-y value', bearerToken('Bearer abc def') === null && bearerToken('Bearer a;b') === null);
    check('array header uses the first', bearerToken(['Bearer one', 'Bearer two']) === 'one');

    console.log('\ngetAuthUser');
    reset();
    check('good user', (await getAuthUser('t', 'https://x.co', 'k'))?.email === 'patient@example.com');
    check('asks /auth/v1/user with the user token and the apikey', (() => {
        const c = called('/auth/v1/user')[0];
        const h = (c.init?.headers ?? {}) as Record<string, string>;
        return c.url === 'https://x.co/auth/v1/user' && h.Authorization === 'Bearer t' && h.apikey === 'k';
    })());
    reset({ status: 401, body: { msg: 'bad jwt' } });
    check('rejected token → null', (await getAuthUser('t', 'https://x.co', 'k')) === null);
    reset({ status: 200, body: { ...goodUser, is_anonymous: true } });
    check('anonymous sign-in → null', (await getAuthUser('t', 'https://x.co', 'k')) === null);
    reset({ status: 200, body: { ...goodUser, email_confirmed_at: null } });
    check('unconfirmed email → null', (await getAuthUser('t', 'https://x.co', 'k')) === null);
    reset({ status: 200, body: { ...goodUser, email: undefined } });
    check('no email → null', (await getAuthUser('t', 'https://x.co', 'k')) === null);
    reset({ status: 200, body: { ...goodUser, id: 'not-a-uuid' } });
    check('malformed id → null', (await getAuthUser('t', 'https://x.co', 'k')) === null);
    reset();
    authThrows = true;
    check('auth service unreachable → null (fails closed)', (await getAuthUser('t', 'https://x.co', 'k')) === null);

    console.log('\nhandler: the account gate');
    reset();
    let r = await post({ token: null });
    check('no Authorization header → 401', r.code === 401 && r.json?.error === 'auth_required', r);
    check('…and nothing was called (no auth lookup, no insert, no email)', calls.length === 0, calls.map((c) => c.url));

    reset();
    r = await post({ token: 'bad token with spaces' });
    check('malformed header → 401', r.code === 401, r);
    check('…without calling anything', calls.length === 0);

    reset({ status: 401, body: { msg: 'invalid JWT' } });
    r = await post();
    check('token Supabase rejects → 401', r.code === 401 && r.json?.error === 'auth_required', r);
    check('…and nothing was stored or emailed', called('/rest/v1/').length === 0 && called('leadconnectorhq.com').length === 0);

    reset({ status: 200, body: { ...goodUser, is_anonymous: true } });
    r = await post();
    check('anonymous sign-in → 401', r.code === 401 && called('/rest/v1/').length === 0, r);

    reset({ status: 200, body: { ...goodUser, email_confirmed_at: null } });
    r = await post();
    check('unconfirmed account → 401', r.code === 401 && called('/rest/v1/').length === 0, r);

    reset();
    authThrows = true;
    r = await post();
    check('auth service down → 401, nothing stored', r.code === 401 && called('/rest/v1/').length === 0, r);

    console.log('\nhandler: a signed-in patient');
    reset();
    r = await post();
    check('valid token + valid body → 200', r.code === 200 && r.json?.ok === true, r);
    check('…and says the team alert and the receipt were both sent', r.json?.team_alert === 'sent' && r.json?.receipt === 'sent', r.json);
    check('…with no address or GoHighLevel text in the answer', !JSON.stringify(r.json).includes('@') && Object.keys(r.json ?? {}).sort().join() === 'ok,receipt,team_alert', r.json);
    const ins = called('/rest/v1/patient_inquiries')[0];
    const stored = ins ? JSON.parse(String(ins.init?.body)) : null;
    check('row is stored with the account id', stored?.user_id === USER_ID, stored);
    check('row keeps the question and who to answer', stored?.message === 'How much does a first visit cost?' && stored?.contact === 'ana@example.com' && stored?.patient_name === 'Ana López', stored);
    check('insert uses the service role, not the patient token', (ins.init?.headers as Record<string, string>).Authorization === 'Bearer service-key');
    const auth = called('/auth/v1/user')[0];
    check('token is verified with the anon key', (auth.init?.headers as Record<string, string>).apikey === 'anon-key');
    const teamMail = ghlMails().find((m) => m.to === 'team@example.com');
    check('team email shows the verified account', Boolean(teamMail?.text.includes('Account') && teamMail.text.includes('patient@example.com')), teamMail?.text);
    check('the chosen contact is in the body (GHL cannot set a reply-to)', Boolean(teamMail?.text.includes('ana@example.com')), teamMail?.text);

    reset();
    r = await post({ body: validBody({ contact: '(619) 555-0123' }) });
    const mail2 = ghlMails().find((m) => m.to === 'team@example.com');
    check('phone contact → the team still gets the account e-mail to reach them', r.code === 200 && Boolean(mail2?.text.includes('(619) 555-0123') && mail2.text.includes('patient@example.com')), mail2?.text);

    reset();
    r = await post({ body: validBody({ website: 'http://spam.example' }) });
    check('honeypot filled → looks like success, stores nothing', r.code === 200 && called('/rest/v1/').length === 0 && called('/auth/v1/').length === 0, r);
    check('…and says nothing about e-mail (a bot learns nothing)', JSON.stringify(r.json) === '{"ok":true}', r.json);

    reset();
    r = await post({ body: validBody({ contact: 'nope' }) });
    check('invalid body → 400', r.code === 400 && r.json?.error === 'bad_contact', r);
    check('…rejected before any auth round trip', called('/auth/v1/').length === 0);

    reset();
    r = await post({ method: 'GET' });
    check('GET → 405', r.code === 405, r);

    console.log('\nhandler: a claimed listing tells its doctor, without the question');
    claimedBy = 'doc-1';
    reset({ status: 200, body: { ...goodUser, id: '00000000-0000-4000-8000-0000000000d1', email: 'pd@example.com' } as unknown });
    r = await post();
    const docMail = called('/conversations/messages').map((c) => JSON.parse(String(c.init?.body)) as { contactId: string; subject: string; html: string }).find((m) => m.contactId === 'c:doc@example.com');
    check('the doctor who manages the listing is told a patient wrote', r.code === 200 && Boolean(docMail?.subject.includes('Un paciente escribió')));
    check('the doctor notice does not carry the question', Boolean(docMail && !docMail.html.includes('How much does a first visit')));
    claimedBy = null;

    console.log('\nhandler: the patient gets a receipt');
    // Own accounts: each one has its own allowance of 5, and USER_ID has used some above.
    const patient = (n: number) => ({ status: 200, body: { ...goodUser, id: `00000000-0000-4000-8000-00000000000${n}`, email: `p${n}@example.com` } as unknown });
    const alerts = () => ghlMails().filter((m) => m.to === 'team@example.com');
    const decode = decodeHtml;
    /** What the patient was sent through GoHighLevel: the contact, and the message in their conversation. */
    const receipt = () => {
        // The patient's e-mail is the one that did not go to the team.
        const msg = called('/conversations/messages').find((c) => JSON.parse(String(c.init?.body)).contactId !== 'c:team@example.com');
        const up = msg ? called('/contacts/upsert').find((c) => `c:${JSON.parse(String(c.init?.body)).email}` === JSON.parse(String(msg.init?.body)).contactId) : undefined;
        if (!up || !msg) return null;
        const contact = JSON.parse(String(up.init?.body)) as { email: string; name?: string; tags?: unknown };
        const body = JSON.parse(String(msg.init?.body)) as { type: string; contactId: string; subject: string; html: string; emailFrom?: string };
        return { contact, ...body, text: decode(body.html), auth: (msg.init?.headers as Record<string, string>).Authorization };
    };

    reset(patient(1));
    r = await post();
    const en = receipt();
    check('the team alert and the receipt both go through GoHighLevel, to different people', r.code === 200 && alerts().length === 1 && alerts()[0].subject.startsWith('Patient question') && en?.type === 'Email', alerts().map((m) => m.subject));
    check('receipt goes to the verified account', en?.contact.email === 'p1@example.com' && en.contact.name === 'Ana López', en?.contact);
    check('the GHL token is used and the contact carries no tags', en?.auth === 'Bearer ghl-pit-token' && en.contact.tags === undefined);
    check('from the patient-facing address', en?.emailFrom === 'MedSociety Care <care@example.com>', en?.emailFrom);
    check('English question → English subject', en?.subject === 'We received your question for Grupo IMAGINEM', en?.subject);
    check('receipt says where we will answer, and does not quote the question', Boolean(en?.text.includes('get back to you at ana@example.com') && !en.text.includes('How much does a first visit cost?') && !en.html.includes('blockquote')), en?.text);
    check('receipt links the profile', Boolean(en?.html.includes('https://medsociety.one/providers/4ab36f31-0e06-4bf7-9ea5-9c2564c4270b')));
    check('the receipt is not sent to the team address', ghlMails().filter((m) => m.to !== 'team@example.com').every((m) => m.to === 'p1@example.com'), ghlMails().map((m) => m.to));

    reset(patient(2));
    await post({ body: validBody({ language: 'es', contact: '(664) 555-0123' }) });
    const es = receipt();
    check('Spanish question → Spanish receipt', es?.subject === 'Recibimos tu pregunta para Grupo IMAGINEM' && Boolean(es.html.includes('lang="es"') && es.text.includes('te responderemos a (664) 555-0123')), es?.subject);
    check('Spanish and English say the same parts', ['Hola, Ana López:', 'Recibimos tu pregunta', 'Qué sigue:', 'Responde a este correo.', 'Solo MedSociety ve tus datos.'].every((s) => es?.text.includes(s)) &&
        ['Hi Ana López,', 'We received your question', 'What happens next:', 'Reply to this e-mail.', 'Only MedSociety sees your details.'].every((s) => en?.text.includes(s)));

    reset(patient(3));
    await post({ body: validBody({ contact: 'someone-else@example.com' }) });
    check('a typed e-mail that is not the account gets no receipt', receipt()?.contact.email === 'p3@example.com' && !calls.some((c) => c.url.includes('leadconnectorhq.com') && String(c.init?.body).includes('"someone-else@example.com"') && !String(c.init?.body).includes('p3@example.com') && String(c.init?.body).includes('"email":"someone')), receipt()?.contact);

    reset(patient(4));
    await post({ body: validBody({ message: 'My private question zqx about <b>surgery</b>', providerName: '<img src=x>' }) });
    check('the question is not in the receipt; the clinic name is escaped', Boolean(receipt() && !receipt()!.html.includes('zqx') && !receipt()!.html.includes('surgery') && !receipt()!.html.includes('<img')), receipt()?.html);
    // Team decision 2026-12-14: medical content stays out of e-mail, the team's own alert included.
    const alert = alerts()[0];
    check('the team alert does not quote the question either', Boolean(alert && !`${alert.subject}${alert.html}`.includes('zqx') && !alert.html.includes('surgery')), alert);
    check('…it links Admin → Inquiries, where the question is read', Boolean(alert?.html.includes('href="https://medsociety.one/admin?tab=inquiries"')), alert?.text);
    check('…and still says who asked and how to reach them', Boolean(alert?.text.includes('Ana López') && alert.text.includes('ana@example.com') && alert.text.includes('p4@example.com')), alert?.text);
    check('…with the clinic name escaped', Boolean(alert && !alert.html.includes('<img')), alert?.html);

    reset(patient(5));
    ghlStatus = 500;
    r = await post();
    check('GoHighLevel down → still 200, the question is stored', r.code === 200 && called('/rest/v1/patient_inquiries').length === 1, r);
    check('…and the answer says neither e-mail went', r.json?.team_alert === 'failed' && r.json?.receipt === 'failed', r.json);

    reset(patient(6));
    ghlStatus = 401;
    r = await post();
    check('GoHighLevel refuses the token → still 200, no message attempted, token not logged or returned', r.code === 200 && called('/conversations/messages').length === 0 && !JSON.stringify(r).includes('ghl-pit-token'), r);

    const savedPit = process.env.GHL_PIT_MEDSOCIETY;
    delete process.env.GHL_PIT_MEDSOCIETY;
    reset(patient(7));
    r = await post();
    check('no GHL token → still 200, nothing is sent, the question is stored', r.code === 200 && called('leadconnectorhq.com').length === 0 && called('/rest/v1/patient_inquiries').length === 1, r);
    check('…and the answer says both were skipped, not sent', r.json?.team_alert === 'not_configured' && r.json?.receipt === 'not_configured', r.json);
    process.env.GHL_PIT_MEDSOCIETY = savedPit;

    const savedTo = process.env.TEAM_NOTIFY_TO;
    delete process.env.TEAM_NOTIFY_TO;
    reset(patient(9));
    r = await post();
    check('team inbox not set → still 200, no team alert, the receipt still goes', r.code === 200 && alerts().length === 0 && receipt() !== null, r);
    check('…and the answer says the alert was skipped, the receipt sent', r.json?.team_alert === 'not_configured' && r.json?.receipt === 'sent', r.json);

    // Two team addresses, GoHighLevel refuses the second: someone on the team was not told.
    process.env.TEAM_NOTIFY_TO = 'team@example.com, second@example.com';
    reset(patient(8));
    ghlRefuses = ['second@example.com'];
    r = await post();
    check('alert reaches only part of the team → team_alert failed, receipt sent', r.code === 200 && alerts().length === 1 && r.json?.team_alert === 'failed' && r.json?.receipt === 'sent', r.json);
    reset({ status: 200, body: { ...goodUser, id: '00000000-0000-4000-8000-0000000000ae', email: 'pe@example.com' } });
    r = await post();
    check('both team addresses reached → team_alert sent', r.json?.team_alert === 'sent' && ghlMails().filter((m) => m.to === 'team@example.com' || m.to === 'second@example.com').length === 2, r.json);
    process.env.TEAM_NOTIFY_TO = savedTo;

    const savedFrom = process.env.PATIENT_EMAIL_FROM;
    delete process.env.PATIENT_EMAIL_FROM;
    reset({ status: 200, body: { ...goodUser, id: '00000000-0000-4000-8000-0000000000aa', email: 'pa@example.com' } });
    await post();
    check('no PATIENT_EMAIL_FROM: the site-wide EMAIL_FROM', receipt() !== null && receipt()!.emailFrom === 'MedSociety <hi@example.com>', receipt()?.emailFrom);
    const savedSite = process.env.EMAIL_FROM;
    delete process.env.EMAIL_FROM;
    reset({ status: 200, body: { ...goodUser, id: '00000000-0000-4000-8000-0000000000ac', email: 'pc@example.com' } });
    await post();
    check('neither set: GHL’s default sender', receipt() !== null && receipt()!.emailFrom === undefined);
    process.env.EMAIL_FROM = savedSite;
    process.env.PATIENT_EMAIL_FROM = savedFrom;

    // A slow mail service must not stack waits before the patient sees "sent".
    reset({ status: 200, body: { ...goodUser, id: '00000000-0000-4000-8000-0000000000bb', email: 'pb@example.com' } });
    resendDelayMs = 50;
    r = await post();
    check('team alert and receipt are sent at the same time', r.code === 200 && alerts().length === 1 && receipt() !== null && resendMaxInFlight === 2, { resendMaxInFlight });
    check('every mail call has a timeout', called('leadconnectorhq.com').length === 4 && called('leadconnectorhq.com').every((c) => c.init?.signal instanceof AbortSignal));

    console.log('\nhandler: one account, one allowance');
    // A fresh account: the allowance is shared state, and USER_ID has already sent a few above.
    reset({ status: 200, body: { ...goodUser, id: '11111111-2222-4333-8444-555555555555', email: 'fresh@example.com' } });
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await post({ ip: `192.0.2.${i + 1}` })).code); // a new IP every time
    check('5 messages go through, then 429 for the same account from fresh IPs', codes.slice(0, 5).every((c) => c === 200) && codes.slice(5).every((c) => c === 429), codes);

    reset({ status: 200, body: { ...goodUser, id: '8a7b6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c5d', email: 'other@example.com' } });
    r = await post({ ip: '198.51.100.9' });
    check('a different account is not affected', r.code === 200, r);

    console.log(failures ? `\n${failures} failing` : '\nall checks passed');
    process.exit(failures ? 1 : 0);
}

main();
