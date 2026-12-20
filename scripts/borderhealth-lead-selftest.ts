/**
 * Checks for api/borderhealth-lead.ts: the public Border Health form may create
 * a new CRM contact, but never changes one that already exists.
 * Runs the real handler with `fetch` stubbed, so nothing reaches GHL.
 *
 *   npx tsx scripts/borderhealth-lead-selftest.ts
 */
import handler from '../api/borderhealth-lead';

/* Spelled out, not imported, so this test also runs (and fails) against the old handler. */
const EXISTING_TAG = 'borderhealth-existing-contact';

process.env.GHL_PIT_MEDSOCIETY = 'test-pit';
process.env.GHL_LOCATION_MEDSOCIETY = 'loc-test';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

// ── stubbed GHL ─────────────────────────────────────────────────────────────
interface Call { url: string; method: string; body: Record<string, unknown> | null }
let calls: Call[] = [];
let known: { email?: string; number?: string } = {};
let lookupStatus = 200;
/* What GHL's create endpoint does with a contact it already holds under a
 * format the lookup missed: refuse it (the location does not allow
 * duplicates) and name the contact. Upsert would update it instead. */
let createRefuses: { contactId?: string } | null = null;
let createFailsWith = 0;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    if (url.includes('/contacts/search/duplicate')) {
        if (lookupStatus !== 200) return new Response('{"message":"down"}', { status: lookupStatus });
        const q = new URL(url).searchParams;
        const hit = (q.get('email') && q.get('email') === known.email) || (q.get('number') && q.get('number') === known.number);
        return new Response(JSON.stringify({ contact: hit ? { id: 'existing-1' } : null }), { status: 200 });
    }
    if (url.endsWith('/contacts/upsert')) return new Response(JSON.stringify({ contact: { id: 'upserted-1' } }), { status: 200 });
    if (url.endsWith('/contacts/') && method === 'POST') {
        if (createFailsWith) return new Response('{"message":"unavailable"}', { status: createFailsWith });
        if (createRefuses) {
            return new Response(JSON.stringify({ statusCode: 400, message: 'This location does not allow duplicated contacts.',
                meta: { ...createRefuses, matchingField: 'phone' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ contact: { id: 'new-1' } }), { status: 201 });
    }
    if (/\/contacts\/[^/]+\/(notes|tags)$/.test(url)) return new Response('{}', { status: 201 });
    throw new Error(`unexpected fetch ${method} ${url}`);
}) as typeof fetch;

const reset = (k: typeof known = {}, status = 200, refuse: typeof createRefuses = null) => {
    calls = []; known = k; lookupStatus = status; createRefuses = refuse;
};
const creates = () => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/contacts/'));
const hits = (needle: string) => calls.filter((c) => c.url.includes(needle));

// ── fake request / response ─────────────────────────────────────────────────
let ipCounter = 0;
async function post(body: Record<string, unknown>) {
    const req = { method: 'POST', headers: {}, body, socket: { remoteAddress: `10.1.0.${++ipCounter}` } };
    const out: { status: number; json: Record<string, unknown> | null } = { status: 0, json: null };
    const res = {
        setHeader() { return res; },
        status(code: number) { out.status = code; return res; },
        json(b: unknown) { out.json = b as Record<string, unknown>; },
    };
    await handler(req as unknown as Parameters<typeof handler>[0], res as unknown as Parameters<typeof handler>[1]);
    return out;
}

const form = (over: Record<string, unknown> = {}) => ({
    segment: 'provider',
    lang: 'es',
    email: 'Doctor@Example.com',
    phone: '+526640000000',
    name: 'Ana Pérez',
    org: 'Clínica Ejemplo',
    follow_up: true,
    submission_key: '00000000-0000-4000-8000-000000000001',
    answers: { specialty: 'Cardiología' },
    ...over,
});

async function main() {
    console.log('\nnew person');
    reset();
    let r = await post(form());
    check('200 ok', r.status === 200 && r.json?.ok === true, r);
    check('looks up e-mail and phone first', hits('/contacts/search/duplicate').length === 2 && calls[0].url.includes('/contacts/search/duplicate'));
    check('lookup is a GET with the location', calls[0].method === 'GET' && calls[0].url.includes('locationId=loc-test'));
    const up = creates();
    check('creates the contact once, with the create-only endpoint', up.length === 1 && hits('/contacts/upsert').length === 0, calls.map((c) => c.url));
    check('with name, phone, company and study tags', up[0]?.body?.name === 'Ana Pérez' && up[0]?.body?.phone === '+526640000000'
        && up[0]?.body?.companyName === 'Clínica Ejemplo' && (up[0]?.body?.tags as string[]).includes('borderhealth-followup'), up[0]?.body);
    check('adds the study note', hits('/contacts/new-1/notes').length === 1);
    check('reply carries no CRM id', !('id' in (r.json ?? {})), r.json);

    console.log('\nsomeone types the e-mail of an existing contact');
    reset({ email: 'doctor@example.com' });
    r = await post(form({ name: 'Somebody Else', phone: '+10000000000' }));
    check('200 ok, same reply as a new person', r.status === 200 && JSON.stringify(r.json) === '{"ok":true}', r.json);
    check('never upserts', hits('/contacts/upsert').length === 0);
    const note = hits('/contacts/existing-1/notes');
    check('leaves one note saying nothing changed', note.length === 1 && String(note[0].body?.body).includes('nothing on the contact was changed'), note[0]?.body);
    check('note shows what the form claimed', String(note[0]?.body?.body).includes('Somebody Else') && String(note[0]?.body?.body).includes('+10000000000'));
    const tag = hits('/contacts/existing-1/tags');
    check('adds only the review tag, on its own', tag.length === 1 && JSON.stringify(tag[0].body) === JSON.stringify({ tags: [EXISTING_TAG] }), tag[0]?.body);
    check('no follow-up or segment tag reaches the contact', !calls.some((c) => JSON.stringify(c.body ?? {}).includes('borderhealth-followup')));
    check('the only writes are the note and the tag', calls.filter((c) => c.method === 'POST').length === 2, calls.map((c) => c.url));

    console.log('\nsomeone types the phone of an existing contact');
    reset({ number: '+526640000000' });
    r = await post(form({ email: 'new@example.com' }));
    check('200 ok', r.status === 200 && r.json?.ok === true, r);
    check('never upserts', hits('/contacts/upsert').length === 0);
    check('notes and tags the phone match', hits('/contacts/existing-1/notes').length === 1 && hits('/contacts/existing-1/tags').length === 1);

    console.log('\nphone only, existing contact');
    reset({ number: '+526640000000' });
    r = await post(form({ email: '' }));
    check('one lookup, by phone', hits('/contacts/search/duplicate').length === 1 && hits('number=').length === 1);
    check('never upserts', hits('/contacts/upsert').length === 0);

    console.log('\ntest session on an existing contact');
    reset({ email: 'doctor@example.com' });
    await post(form({ session: 'test' }));
    const testTag = hits('/contacts/existing-1/tags');
    check('gets only the review tag, never borderhealth-test (the test-cleanup tag)',
        testTag.length === 1 && JSON.stringify(testTag[0]?.body) === JSON.stringify({ tags: [EXISTING_TAG] }), testTag[0]?.body);
    check('the note still says TEST', String(hits('/contacts/existing-1/notes')[0]?.body?.body).includes('TEST'));

    console.log('\nphone typed in another format: the lookup misses, GHL refuses the create');
    reset({ number: '+526640000000' }, 200, { contactId: 'existing-1' });
    r = await post(form({ email: 'new@example.com', phone: '664 000 0000', name: 'Somebody Else' }));
    check('200 ok, same reply', r.status === 200 && JSON.stringify(r.json) === '{"ok":true}', r.json);
    check('never upserts', hits('/contacts/upsert').length === 0, calls.map((c) => c.url));
    check('only the create was tried on the contact data', creates().length === 1, calls.map((c) => c.url));
    check('falls back to note + review tag on the contact GHL named',
        hits('/contacts/existing-1/notes').length === 1
        && JSON.stringify(hits('/contacts/existing-1/tags')[0]?.body) === JSON.stringify({ tags: [EXISTING_TAG] }), calls.map((c) => c.url));
    check('no study note on a new id', hits('/contacts/new-1/').length === 0);

    console.log('\nGHL refuses the create without naming the contact');
    reset({}, 200, {});
    r = await post(form({ phone: '664 000 0000' }));
    check('200 ok, same reply', r.status === 200 && JSON.stringify(r.json) === '{"ok":true}', r.json);
    check('nothing else written', calls.filter((c) => c.method === 'POST').length === 1, calls.map((c) => c.url));

    console.log('\nGHL create fails for another reason');
    reset();
    createFailsWith = 503;
    r = await post(form());
    createFailsWith = 0;
    check('502 create_failed, no note', r.status === 502 && r.json?.error === 'create_failed' && hits('/notes').length === 0, r);

    console.log('\nGHL lookup fails');
    reset({}, 500);
    r = await post(form());
    check('502 lookup_failed', r.status === 502 && r.json?.error === 'lookup_failed', r);
    check('nothing written', calls.every((c) => c.method === 'GET'), calls.map((c) => c.url));

    console.log('\nbad input still refused before GHL');
    reset();
    r = await post(form({ email: '', phone: '' }));
    check('400 no_reach, no call', r.status === 400 && calls.length === 0, r);

    console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
    process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
