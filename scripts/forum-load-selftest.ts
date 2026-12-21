/**
 * A forum question (/ask-a-doctor/:id and /society/:id) tells "the read failed"
 * apart from "this post isn't available", and its replies tell "could not be
 * read" apart from "no doctor has answered yet".
 *
 *   npx tsx scripts/forum-load-selftest.ts
 *
 * `loadThread` and `loadReplies` (src/utils/forumLoad.ts) are what
 * ForumThreadPage calls with the real `getThread` and `listReplies`. Those two
 * cannot be imported under plain tsx (src/lib/supabase.ts reads
 * import.meta.env), so the same supabase-js queries run here against a client
 * whose fetch answers like the network would; the last checks read the page and
 * src/lib/forum.ts to make sure they are still wired that way. No network, no secrets.
 */
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { loadReplies, loadThread, type ReadResult } from '../src/utils/forumLoad';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
    if (!ok) failures++;
}

type Thread = { id: string; forum: string; title: string };
type Reply = { id: string; provider_id: string | null };

const patientsThread: Thread = { id: 't1', forum: 'patients', title: 'Knee pain' };
const answer = <T>(data: T | null, error: unknown = null) => async (): Promise<ReadResult<T>> => ({ data, error });

/** A supabase-js client whose every request is answered by `respond` (no network). */
function clientAnswering(respond: () => Promise<Response>) {
    return createClient('http://offline.invalid', 'anon-key-not-used', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: async () => respond() },
    });
}
const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The query getThread() in src/lib/forum.ts makes, returned the way it returns it. */
async function getThreadVia(client: ReturnType<typeof clientAnswering>, id: string): Promise<ReadResult<Thread>> {
    const { data, error } = await client.from('forum_threads').select('id,forum,title').eq('id', id).maybeSingle();
    return { data: (data as Thread | null) ?? null, error };
}
/** The query listReplies() in src/lib/forum.ts makes, returned the way it returns it. */
async function listRepliesVia(client: ReturnType<typeof clientAnswering>, thread: Thread): Promise<ReadResult<Reply[]>> {
    const { data, error } = await client.from('forum_replies').select('id,provider_id').eq('thread_id', thread.id).order('created_at', { ascending: true });
    if (error) return { data: null, error };
    return { data: (data ?? []) as Reply[], error: null };
}

// ------------------------------------------------ the question
{
    const r = await loadThread('t1', 'patients', answer(patientsThread));
    check('a question that exists is shown', r.state === 'found' && r.thread === patientsThread, JSON.stringify(r));
}
{
    const r = await loadThread('t1', 'patients', answer<Thread>(null));
    check('no such question (the database answered, no row) is "missing"', r.state === 'missing', JSON.stringify(r));
}
{
    const r = await loadThread('t1', 'society', answer(patientsThread));
    check('a question from the other forum under this URL is "missing" (a wrong link)', r.state === 'missing', JSON.stringify(r));
}
{
    const r = await loadThread('t1', 'patients', answer<Thread>(null, { message: 'boom' }));
    check('a read error is "failed", not "missing"', r.state === 'failed', JSON.stringify(r));
}
{
    const r = await loadThread('t1', 'patients', async () => { throw new TypeError('Failed to fetch'); });
    check('a read that throws is "failed", not stuck on the skeleton', r.state === 'failed', JSON.stringify(r));
}
{
    let seen = '';
    await loadThread('abc', 'patients', async (id) => { seen = id; return { data: null, error: null }; });
    check('the id from the URL is the one read', seen === 'abc', seen);
}
{
    const offline = clientAnswering(async () => { throw new TypeError('Failed to fetch'); });
    const raw = await getThreadVia(offline, 't1');
    check('offline: supabase-js returns an error, it does not throw', raw.data === null && !!raw.error, JSON.stringify(raw.error));
    const r = await loadThread('t1', 'patients', (id) => getThreadVia(offline, id));
    check('offline (real supabase-js result) is "failed", not "missing"', r.state === 'failed', JSON.stringify(r));
}
{
    const throttled = clientAnswering(json(429, { message: 'Too many requests' }));
    const r = await loadThread('t1', 'patients', (id) => getThreadVia(throttled, id));
    check('throttled (HTTP 429, real supabase-js result) is "failed"', r.state === 'failed', JSON.stringify(r));
}
{
    // forum_threads.id is a uuid: Postgres rejects `/q-…/abc` or a link cut short
    // with 22P02 (HTTP 400). That is an answer (no question can have that id),
    // and retrying never helps, so it must read "not available", not "try again".
    const notAUuid = clientAnswering(json(400, { code: '22P02', message: 'invalid input syntax for type uuid: "abc"', details: null, hint: null }));
    const raw = await getThreadVia(notAUuid, 'abc');
    check('a malformed id: supabase-js returns the 22P02 error', (raw.error as { code?: string } | null)?.code === '22P02', JSON.stringify(raw.error));
    const r = await loadThread('abc', 'patients', (id) => getThreadVia(notAUuid, id));
    check('a malformed id (HTTP 400 22P02, real supabase-js result) is "missing", not "failed"', r.state === 'missing', JSON.stringify(r));
}
{
    const r = await loadThread('t1', 'patients', answer<Thread>(null, { code: '42501', message: 'permission denied' }));
    check('another error with a code is still "failed"', r.state === 'failed', JSON.stringify(r));
}
{
    const empty = clientAnswering(json(200, []));
    const r = await loadThread('t1', 'patients', (id) => getThreadVia(empty, id));
    check('an empty answer (HTTP 200, no row, real supabase-js result) is "missing"', r.state === 'missing', JSON.stringify(r));
}

// ------------------------------------------------ its replies
{
    const rows: Reply[] = [{ id: 'r1', provider_id: 'p1' }];
    const r = await loadReplies(patientsThread, answer(rows));
    check('replies that were read are shown', r === rows, JSON.stringify(r));
}
{
    const r = await loadReplies(patientsThread, answer<Reply[]>([]));
    check('no replies yet is an empty list (the page says "Waiting for a doctor")', Array.isArray(r) && r.length === 0, JSON.stringify(r));
}
{
    const offline = clientAnswering(async () => { throw new TypeError('Failed to fetch'); });
    const r = await loadReplies(patientsThread, (th) => listRepliesVia(offline, th));
    check('offline replies are null (Try again), never an empty list read as "no answer yet"', r === null, JSON.stringify(r));
}
{
    const erroring = clientAnswering(json(500, { message: 'internal' }));
    const r = await loadReplies(patientsThread, (th) => listRepliesVia(erroring, th));
    check('a server error on replies is null, not an empty list', r === null, JSON.stringify(r));
}
{
    const r = await loadReplies(patientsThread, async () => { throw new Error('x'); });
    check('a replies read that throws is null', r === null, JSON.stringify(r));
}

// ------------------------------------------------ the wiring
{
    const lib = readFileSync(new URL('../src/lib/forum.ts', import.meta.url), 'utf8');
    check('getThread passes the read error on', /export async function getThread[\s\S]{0,400}return \{ data: [^}]*, error \};/.test(lib));
    check('listReplies passes the read error on, never an empty list in its place', /export async function listReplies[\s\S]{0,500}if \(error\) return \{ data: null, error \};/.test(lib));

    const page = readFileSync(new URL('../src/pages/ForumThreadPage.tsx', import.meta.url), 'utf8');
    check('ForumThreadPage reads the question through loadThread(threadId, forum, getThread)', /loadThread\(threadId,\s*forum,\s*getThread\)/.test(page));
    check('ForumThreadPage reads replies through loadReplies(th, listReplies)', /loadForumReplies\(th,\s*listReplies\)/.test(page));
    check('Try again reads the question again (attempt is an effect dependency)', /\[threadId, forum, gated, loadReplies, attempt\]/.test(page));
    check('the failed question screen has Try again, before the "not available" screen', /threadFailed\)[\s\S]{0,500}inquiry\.retry[\s\S]*forum\.notFound/.test(page));
    check('failed replies show Try again instead of "Waiting for a doctor"', /repliesFailed \?[\s\S]{0,400}inquiry\.retry[\s\S]{0,400}forum\.awaitingDoctor/.test(page));
}
{
    const en = JSON.parse(readFileSync(new URL('../src/i18n/locales/en.json', import.meta.url), 'utf8'));
    const es = JSON.parse(readFileSync(new URL('../src/i18n/locales/es.json', import.meta.url), 'utf8'));
    for (const [ns, key] of [['forum', 'loadFailed'], ['inquiry', 'retry'], ['forum', 'backToList']] as const) {
        const a = en[ns]?.[key];
        const b = es[ns]?.[key];
        check(`${ns}.${key} exists in EN and ES`, typeof a === 'string' && typeof b === 'string' && a !== b, `${a} / ${b}`);
    }
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall forum-load checks passed');
process.exit(failures ? 1 : 0);
