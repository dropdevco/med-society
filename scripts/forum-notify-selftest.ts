/**
 * Checks for api/forum-notify.ts: the "a doctor answered your question" e-mail
 * names the doctor and links to the answer, in the patient's language, and
 * quotes neither the patient's question nor the doctor's answer (team
 * decision 2026-12-14: symptoms and procedures stay out of e-mail).
 *
 * Runs the real POST /api/forum-notify {kind:'reply'} handler with fetch
 * stubbed (Supabase REST and GoHighLevel, which sends every e-mail since PR 155),
 * so nothing touches the network and no real key is needed. GoHighLevel sends
 * the html part only, with no headers of our own, so the checks read the html.
 *
 *   npx tsx scripts/forum-notify-selftest.ts
 */
import { Readable } from 'node:stream';

process.env.SUPABASE_URL = 'https://sb.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test';
process.env.GHL_PIT_MEDSOCIETY = 'ghl-test';
process.env.PUBLIC_SITE_URL = 'https://medsociety.one';

const { default: handler, renderAnswerMail } = await import('../api/forum-notify');

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const REPLY_ID = '22222222-2222-4222-8222-222222222222';
const QUESTION = 'Bulto en el pecho después de mi implante de mama';
const QUESTION_BODY = 'Me hice un aumento hace 3 semanas y tengo dolor e inflamación.';
const ANSWER = 'Una inflamación así a las 3 semanas puede ser un seroma; necesita ultrasonido.';

type Sent = { to: string[]; subject: string; html: string };

/** One reply notification through the real handler; returns what GoHighLevel was asked to send. */
async function runReply(lang: 'en' | 'es' | null): Promise<{ status: number; body: unknown; sent: Sent[] }> {
    const sent: Sent[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        if (url.startsWith('https://sb.test/rest/v1/forum_replies?id=eq.') && (init?.method ?? 'GET') === 'GET') {
            return json([{ id: REPLY_ID, thread_id: THREAD_ID, author_id: 'doc-user', author_name: 'Dra. Ana López', provider_id: 'p-1', body: ANSWER, hidden: false, notified_at: null }]);
        }
        if (url.startsWith('https://sb.test/rest/v1/forum_threads?id=eq.')) {
            return json([{ id: THREAD_ID, forum: 'patients', author_id: 'patient-user', title: QUESTION, body: QUESTION_BODY, specialty: 'plastic_surgery', is_prompt: false, hidden: false, lang, notified_at: null, created_at: new Date().toISOString() }]);
        }
        if (url.startsWith('https://sb.test/rest/v1/forum_replies?id=eq.') && init?.method === 'PATCH') return json([{ id: REPLY_ID }]);
        if (url === 'https://sb.test/rest/v1/rpc/forum_user_contact') return json([{ email: 'patient@example.test', token: '33333333-3333-4333-8333-333333333333' }]);
        // GoHighLevel: the token check, then a contact per address, then the message to that contact.
        if (url.startsWith('https://services.leadconnectorhq.com/contacts/?')) return json({ contacts: [] });
        if (url === 'https://services.leadconnectorhq.com/contacts/upsert') {
            return json({ contact: { id: `c:${(JSON.parse(String(init?.body)) as { email: string }).email}` } });
        }
        if (url === 'https://services.leadconnectorhq.com/conversations/messages') {
            const m = JSON.parse(String(init?.body)) as { contactId: string; subject: string; html: string };
            sent.push({ to: [m.contactId.replace(/^c:/, '')], subject: m.subject, html: m.html });
            return json({ messageId: 'msg-1' });
        }
        return json({ message: `unexpected ${url}` }, 500);
    }) as typeof fetch;

    const req = Object.assign(Readable.from([]), { method: 'POST', url: '/api/forum-notify', headers: {}, body: { kind: 'reply', id: REPLY_ID } });
    let status = 0;
    let body: unknown = null;
    const res = {
        statusCode: 200,
        setHeader() { return res; },
        status(code: number) { status = code; return res; },
        json(b: unknown) { body = b; },
        end() {},
    };
    await handler(req as never, res as never);
    return { status, body, sent };
}

const leaks = (m: Sent) => [QUESTION, QUESTION_BODY, ANSWER, 'implante', 'seroma', 'inflamación']
    .filter((s) => m.subject.includes(s) || m.html.includes(s));

// ── Spanish question ─────────────────────────────────────────────────────────
{
    const { status, body, sent } = await runReply('es');
    check('ES: handler answers 200 and sends one e-mail', status === 200 && sent.length === 1, { status, body, n: sent.length });
    const m = sent[0];
    if (m) {
        check('ES: goes to the patient who asked', m.to[0] === 'patient@example.test', m.to);
        check('ES: quotes neither the question nor the answer', leaks(m).length === 0, leaks(m));
        check('ES: subject names the doctor, in Spanish', m.subject === 'Dra. Ana López respondió tu pregunta', m.subject);
        // The forum's path is unlisted on purpose (src/lib/forumRoutes.ts), so it is matched, not copied here.
        const answerLink = new RegExp(`https://medsociety\\.one/[^"\\s/]+/${THREAD_ID}`);
        check('ES: links to the answer on the site', answerLink.test(m.html));
        check('ES: says why the text is not in the e-mail', m.html.includes('no copiamos preguntas ni respuestas'));
        check('ES: html lang and button in Spanish', m.html.includes('<html lang="es">') && m.html.includes('Leer la respuesta'));
        check('ES: keeps the unsubscribe link for answers', /job=unsubscribe[^"]*k=answers/.test(m.html.replace(/&amp;/g, '&')));
    }
}

// ── English (and a thread with no language set) ──────────────────────────────
for (const lang of ['en', null] as const) {
    const { sent } = await runReply(lang);
    const m = sent[0];
    check(`${lang ?? 'no lang'}: one e-mail, in English`, sent.length === 1 && m.subject === 'Dra. Ana López answered your question' && m.html.includes('<html lang="en">'), m?.subject);
    if (m) {
        check(`${lang ?? 'no lang'}: quotes neither the question nor the answer`, leaks(m).length === 0, leaks(m));
        check(`${lang ?? 'no lang'}: says why the text is not in the e-mail`, m.html.includes('we don’t copy questions or answers into e-mail'));
    }
}

// ── Parity: both languages carry the same parts ──────────────────────────────
{
    const en = renderAnswerMail('Dr. X', 'en', 'https://medsociety.one/q/1', 'https://u');
    const es = renderAnswerMail('Dr. X', 'es', 'https://medsociety.one/q/1', 'https://u');
    const parts = (t: string) => t.split('\n').filter(Boolean).length;
    check('EN and ES text versions have the same number of lines', parts(en.text) === parts(es.text), [parts(en.text), parts(es.text)]);
    const hostile = renderAnswerMail('<img src=x onerror=alert(1)>', 'en', 'https://medsociety.one/q/1', 'https://u');
    check('the doctor name is escaped in the html', !hostile.html.includes('<img src=x'));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall forum-notify checks passed');
process.exit(failures ? 1 : 0);
