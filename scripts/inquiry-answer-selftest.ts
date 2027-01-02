/**
 * Checks for api/inquiry-answer.ts: after the clinic's answer is e-mailed, the
 * send is recorded on the question (0105), and only then. Runs the real handler
 * with `fetch` stubbed, so nothing reaches Supabase or GoHighLevel. The stub
 * answers the way PostgREST and GoHighLevel do for the calls the handler makes:
 * `is_app_admin` returns a JSON boolean, a select returns an array of rows, a
 * PATCH with return=minimal returns 204 (400 with a message when a column is missing).
 *
 *   npx tsx scripts/inquiry-answer-selftest.ts
 */
import { createHash } from 'node:crypto';
import handler from '../api/inquiry-answer';

process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
process.env.VITE_SUPABASE_ANON_KEY = 'anon-key';
process.env.GHL_PIT_MEDSOCIETY = 'ghl-pit-token';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

const ID = '10000000-0000-4000-8000-00000000000a';
// Stored as typed: a trailing newline and accents, so the hash is of the stored text, not the trimmed one.
const STORED = 'Sí, el jueves a las 10:00.\nTraiga sus estudios.\n';
const MD5_OF_STORED = '13d245063f9b30870a254e48b77025a8';

interface Call { url: string; method: string; body: string }
let calls: Call[] = [];
let ghlStatus = 200;
let patchStatus = 204;
let patchThrows = false;
// What 0105 has on record for the question: null = never sent; 'missing' = 0105 not applied (PostgREST 400).
let onRecord: { answer_emailed_at: string | null; answer_emailed_md5: string | null } | 'missing' | null = null;
const SENT_AT = '2027-01-02T14:03:27.123+00:00';

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: String(init?.body ?? '') });
    if (url.endsWith('/rest/v1/rpc/is_app_admin')) return new Response('true', { status: 200 });
    if (url.includes('/rest/v1/patient_inquiries?select=answer_emailed_at,answer_emailed_md5&') && method === 'GET') {
        if (onRecord === 'missing') return new Response('{"message":"column patient_inquiries.answer_emailed_at does not exist"}', { status: 400 });
        return new Response(JSON.stringify([onRecord ?? { answer_emailed_at: null, answer_emailed_md5: null }]), { status: 200 });
    }
    if (url.includes('/rest/v1/patient_inquiries') && method === 'GET') {
        return new Response(JSON.stringify([{ patient_name: 'Ana', contact: 'ana@example.com', contact_kind: 'email', language: 'es', user_id: null, provider_id: null, provider_name: 'Clínica Uno', clinic_reply: STORED }]), { status: 200 });
    }
    if (url.includes('/rest/v1/patient_inquiries') && method === 'PATCH') {
        if (patchThrows) throw new Error('network down');
        return patchStatus === 204 ? new Response(null, { status: 204 }) : new Response('{"message":"Could not find the \'answer_emailed_at\' column"}', { status: patchStatus });
    }
    if (url.includes('leadconnectorhq.com')) {
        return url.endsWith('/contacts/upsert')
            ? new Response(JSON.stringify({ contact: { id: 'c-1' } }), { status: ghlStatus })
            : new Response(JSON.stringify({ messageId: 'm-1' }), { status: ghlStatus });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
}) as typeof fetch;

async function post(body: unknown = { inquiryId: ID }) {
    const req = { method: 'POST', headers: { authorization: 'Bearer admin.jwt' }, body };
    const out: { code: number; json: Record<string, unknown> | null } = { code: 0, json: null };
    const res = { setHeader() {}, status(c: number) { out.code = c; return res; }, json(b: unknown) { out.json = b as Record<string, unknown>; } };
    await handler(req as unknown as Parameters<typeof handler>[0], res as unknown as Parameters<typeof handler>[1]);
    return out;
}
const reset = () => { calls = []; ghlStatus = 200; patchStatus = 204; patchThrows = false; onRecord = null; };
const patches = () => calls.filter((c) => c.method === 'PATCH');
const ghlSends = () => calls.filter((c) => c.url.includes('leadconnectorhq.com'));

async function main() {
    console.log('\nthe answer is sent, then recorded');
    reset();
    let r = await post();
    check('200, sent, and recorded', r.code === 200 && r.json?.ok === true && r.json?.sentTo === 'an•••@example.com' && r.json?.recorded === true, r);
    const p = patches()[0];
    check('one PATCH, on this question only', patches().length === 1 && p.url === `https://example.supabase.co/rest/v1/patient_inquiries?id=eq.${ID}`, calls.map((c) => `${c.method} ${c.url}`));
    const sent = p ? JSON.parse(p.body) as { answer_emailed_at?: string; answer_emailed_md5?: string } : {};
    check('the hash is of the answer exactly as stored (what 0105 compares with md5(clinic_reply))',
        sent.answer_emailed_md5 === createHash('md5').update(STORED, 'utf8').digest('hex'), sent);
    // supabase/tests/answer-emailed checks that Postgres's md5() of the same stored text gives this same value.
    check('…which for this text is the value the database test uses', sent.answer_emailed_md5 === MD5_OF_STORED, sent);
    check('the time is now, as an ISO time', typeof sent.answer_emailed_at === 'string' && Math.abs(Date.parse(sent.answer_emailed_at) - Date.now()) < 5000, sent);
    check('only the two columns are written (no answer text copied)', Object.keys(sent).sort().join() === 'answer_emailed_at,answer_emailed_md5', sent);
    const send = calls.findIndex((c) => c.url.endsWith('/conversations/messages'));
    check('recorded after GoHighLevel accepted it, not before', send >= 0 && calls.indexOf(p) > send);

    console.log('\nnothing is recorded when nothing was sent');
    reset();
    ghlStatus = 500;
    r = await post();
    check('GoHighLevel refuses → 502 send_failed, no PATCH', r.code === 502 && r.json?.error === 'send_failed' && patches().length === 0, r);
    reset();
    r = await post({ inquiryId: 'not-a-uuid' });
    check('malformed id → 400, no PATCH', r.code === 400 && patches().length === 0, r);

    console.log('\nthe e-mail went, the record did not');
    reset();
    patchStatus = 400; // 0105 not applied: PostgREST names the missing column
    r = await post();
    check('still 200 with sentTo (an error would invite a second send), recorded: false', r.code === 200 && typeof r.json?.sentTo === 'string' && r.json?.recorded === false, r);
    reset();
    patchThrows = true;
    r = await post();
    check('the record call fails on the network → still 200, recorded: false', r.code === 200 && r.json?.recorded === false, r);

    console.log('\nthis answer was already sent (a page loaded before the send)');
    reset();
    onRecord = { answer_emailed_at: SENT_AT, answer_emailed_md5: MD5_OF_STORED };
    r = await post();
    check('409 already_sent with the time, and nothing goes to GoHighLevel', r.code === 409 && r.json?.error === 'already_sent' && r.json?.sentAt === SENT_AT && ghlSends().length === 0 && patches().length === 0, r);
    reset();
    onRecord = { answer_emailed_at: SENT_AT, answer_emailed_md5: MD5_OF_STORED };
    r = await post({ inquiryId: ID, again: true });
    check('again: true → sent and recorded once more', r.code === 200 && r.json?.recorded === true && ghlSends().length > 0 && patches().length === 1, r);
    reset();
    onRecord = { answer_emailed_at: SENT_AT, answer_emailed_md5: MD5_OF_STORED };
    r = await post({ inquiryId: ID, again: 'true' });
    check('only a JSON true counts as again ("true" as a string is refused)', r.code === 409 && ghlSends().length === 0, r);
    reset();
    onRecord = { answer_emailed_at: SENT_AT, answer_emailed_md5: createHash('md5').update('an earlier answer', 'utf8').digest('hex') };
    r = await post();
    check('an earlier, different answer was sent → this one is sent', r.code === 200 && r.json?.recorded === true && ghlSends().length > 0, r);
    reset();
    onRecord = 'missing';
    patchStatus = 400; // before 0105 neither the read nor the stamp knows the columns
    r = await post();
    check('before 0105 (the read names a missing column) → sent, recorded: false', r.code === 200 && r.json?.recorded === false && ghlSends().length > 0, r);

    console.log(failures ? `\n${failures} failing` : '\nall checks passed');
    process.exit(failures ? 1 : 0);
}

main();
