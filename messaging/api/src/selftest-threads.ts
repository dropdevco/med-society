// Self-test for step 2: threads and messages, over HTTP as the screens will use them.
// Runs against the local database right after a reset (npm run selftest does both), and
// changes its data; the npm script resets again afterwards.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { demoResolver } from './context.js';
import { createDb, type Db } from './db.js';
import { rateLimiter } from './limits.js';
import { demoDoctors } from './doctors.js';
import { demoListings } from './listings.js';
import { createApp } from './server.js';

type Check = (label: string, fn: () => Promise<void> | void) => Promise<void>;

const P = {
    ana: 'b1000000-0000-4000-8000-000000000001',
    luis: 'b1000000-0000-4000-8000-000000000002',
    desk: 'f1000000-0000-4000-8000-000000000001',
    owner: 'f1000000-0000-4000-8000-000000000002',
    lopez: 'e1000000-0000-4000-8000-000000000001',
    ruiz: 'e1000000-0000-4000-8000-000000000002',
    soto: 'e1000000-0000-4000-8000-000000000003',
    tijuana: 'f1000000-0000-4000-8000-000000000003',
};
const L = {
    juarez: 'c1000000-0000-4000-8000-000000000001',
    tijuana: 'c1000000-0000-4000-8000-000000000002',
    lopez: 'd1000000-0000-4000-8000-000000000001',
    ruiz: 'd1000000-0000-4000-8000-000000000002',
    soto: 'd1000000-0000-4000-8000-000000000003',
};
// One conversation per patient and listing (ADR 0020).
const T = {
    anaDesk: 'a0000000-0000-4000-8000-000000000001',   // Ana at Juárez; Dr. López is on its care team
    anaTijuana: 'a0000000-0000-4000-8000-000000000002',
    luisDesk: 'a0000000-0000-4000-8000-000000000003',  // Luis at Juárez; nobody on its care team
    luisSoto: 'a0000000-0000-4000-8000-000000000005',  // Luis at Dra. Soto's own listing
};

interface Thread { id: string; listingId: string; needsReply: boolean; waitingOn: string[]; unread: number | null;
    careTeam: { doctorId: string; removedAt: string | null }[];
    me: { role: string; canRead: boolean; canReply: boolean; doctorId: string | null; onCareTeam: boolean }; lastMessage: unknown; status: string }
interface Message { id: string; seq: number; side: string; mine: boolean; body: string; aboutDoctorId: string | null; clientId: string | null;
    senderDoctorId: string | null; senderName: string | null; teamOnly: boolean; mentions: string[]; takenBack: boolean }

async function listen(server: ReturnType<typeof createApp>): Promise<string> {
    server.listen(0, '127.0.0.1');
    await new Promise((ok) => server.once('listening', ok));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export async function threadChecks(db: Db, check: Check): Promise<void> {
    const server = createApp({ db, resolver: demoResolver(), listings: demoListings(), doctors: demoDoctors(), demo: true });
    const base = await listen(server);
    const call = async (method: string, path: string, who?: string, body?: unknown, headers: Record<string, string> = {}) => {
        const res = await fetch(base + path, {
            method,
            headers: {
                ...(who ? { authorization: `Bearer demo:${who}` } : {}),
                ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
                ...headers,
            },
            body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return { status: res.status, headers: res.headers, json: (await res.json()) as any };
    };
    const threads = async (who: string, query = '') => (await call('GET', `/v1/threads${query}`, who)).json.threads as Thread[];
    const say = (who: string, thread: string, text: string, clientId: string = randomUUID()) =>
        call('POST', `/v1/threads/${thread}/messages`, who, { body: text, clientId });

    // The audit log is readable only by the database owner, never the API: check it as the owner.
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const audited = async (action: string) =>
        Number((await admin.query<{ n: string }>('select count(*) n from messaging.audit_log where action = $1', [action])).rows[0]?.n);

    try {
        // ------------------------------------------------ the inbox
        await check('threads: Ana sees her 2 conversations, newest first, as the patient: one per clinic', async () => {
            const list = await threads(P.ana);
            assert.deepEqual(list.map((t) => t.id), [T.anaTijuana, T.anaDesk]);
            assert.ok(list.every((t) => t.me.role === 'patient' && t.me.canRead && t.me.canReply && t.me.doctorId === null));
            assert.deepEqual(new Set(list.map((t) => t.listingId)).size, list.length, 'two conversations with one listing');
            assert.deepEqual(list.find((t) => t.id === T.anaDesk)?.careTeam.map((m) => m.doctorId), [L.lopez]);
        });
        await check('threads: the front desk reads every conversation at its clinic: Luis\'s and Ana\'s, the one with a doctor too', async () => {
            const list = await threads(P.desk);
            assert.deepEqual(list.map((t) => t.id), [T.luisDesk, T.anaDesk]);
            assert.ok(list.every((t) => t.me.role === 'front_desk' && t.me.canRead && t.me.canReply && t.me.doctorId === null));
            const ana = (await call('GET', `/v1/threads/${T.anaDesk}`, P.desk)).json;
            assert.ok(ana.messages.length >= 6 && ana.messages.every((m: Message) => typeof m.body === 'string'), 'the front desk reads the doctor\'s words');
            assert.ok(ana.messages.some((m: Message) => m.senderDoctorId === L.lopez));
        });
        await check('threads: the owner reads what the front desk reads', async () => {
            assert.deepEqual((await threads(P.owner)).map((t) => t.id), [T.luisDesk, T.anaDesk]);
        });
        await check('threads: Ana\'s last message asked for Dr. López, so she waits on him and not on the front desk', async () => {
            const hers = (await call('GET', `/v1/threads/${T.anaDesk}`, P.desk)).json.thread;
            assert.deepEqual([hers.needsReply, hers.waitingOn], [true, [L.lopez]]);
            const luis = (await call('GET', `/v1/threads/${T.luisDesk}`, P.desk)).json.thread;
            assert.deepEqual([luis.needsReply, luis.waitingOn], [true, [L.juarez]], 'nobody was asked for: the listing\'s front desk owes it');
            assert.deepEqual((await call('GET', `/v1/threads/${T.anaDesk}`, P.ana)).json.thread.waitingOn, [], 'the patient is not told whom');
        });
        await check('threads: "needs reply" holds what is waiting on you: the front desk\'s is Luis, and Dr. López\'s team note asking it about Ana; Dr. López\'s is Ana', async () => {
            assert.deepEqual((await threads(P.desk, '?view=needs_reply')).map((t) => t.id), [T.luisDesk, T.anaDesk]);
            assert.deepEqual((await threads(P.owner, '?view=needs_reply')).map((t) => t.id), [T.luisDesk, T.anaDesk]);
            assert.deepEqual((await threads(P.lopez, '?view=needs_reply')).map((t) => t.id), [T.anaDesk]);
            assert.deepEqual((await threads(P.soto, '?view=needs_reply')).map((t) => t.id), [T.luisSoto]);
        });
        await check('threads: the seed\'s team note makes Ana\'s conversation a to-do for the front desk, asked by Dr. López; nobody else is told of it', async () => {
            const desk = (await call('GET', `/v1/threads/${T.anaDesk}`, P.desk)).json.thread;
            assert.deepEqual(desk.askedOf.map((a: { listingId: string; byDoctorId: string | null }) => [a.listingId, a.byDoctorId]), [[L.juarez, L.lopez]]);
            assert.equal(typeof desk.askedOf[0].since, 'string');
            assert.deepEqual([desk.needsReply, desk.waitingOn], [true, [L.lopez]], 'Ana\'s own wait is on Dr. López, apart from the ask');
            assert.deepEqual((await call('GET', `/v1/threads/${T.anaDesk}`, P.lopez)).json.thread.askedOf.length, 1, 'he sees what he asked');
            assert.deepEqual((await call('GET', `/v1/threads/${T.anaDesk}`, P.ana)).json.thread.askedOf, [], 'Ana is not told');
            assert.deepEqual((await call('GET', `/v1/threads/${T.luisDesk}`, P.desk)).json.thread.askedOf, []);
            assert.deepEqual([desk.status, desk.closeReason, desk.urgent, desk.quiet], ['open', null, false, null]);
        });
        await check('threads: the front desk marks the seed\'s ask done (writing to Ana does not end it); the front desk\'s Ana to-do goes, her wait on Dr. López stays', async () => {
            const done = await call('POST', `/v1/threads/${T.anaDesk}/asks/done`, P.desk, { listingId: L.juarez });
            assert.deepEqual([done.status, done.json.done, done.json.thread.askedOf], [200, 1, []]);
            assert.deepEqual((await threads(P.desk, '?view=needs_reply')).map((t) => t.id), [T.luisDesk]);
            assert.deepEqual((await call('GET', `/v1/threads/${T.anaDesk}`, P.lopez)).json.thread.askedOf, []);
        });
        await check('threads: there is no "with doctor" view any more', async () => {
            assert.equal((await call('GET', '/v1/threads?view=with_doctor', P.desk)).status, 400);
        });
        await check('threads: Dr. López sees every patient at his clinic (ADR 0022), as the doctor writing as himself; ?scope=mine keeps those he is on', async () => {
            const list = await threads(P.lopez);
            assert.deepEqual(list.map((t) => [t.id, t.me.role, t.me.canReply, t.me.doctorId, t.me.onCareTeam]).sort(),
                [[T.anaDesk, 'doctor', true, L.lopez, true], [T.luisDesk, 'doctor', true, L.lopez, false]].sort());
            assert.deepEqual((await threads(P.lopez, '?scope=mine')).map((t) => t.id), [T.anaDesk]);
        });
        await check('threads: a doctor on no care team sees the clinic\'s patients under all, none under mine; the front desk\'s are all its own', async () => {
            assert.deepEqual((await threads(P.ruiz)).map((t) => t.id).sort(), [T.anaDesk, T.luisDesk].sort());
            assert.deepEqual(await threads(P.ruiz, '?scope=mine'), []);
            assert.equal((await threads(P.desk, '?scope=mine')).length, (await threads(P.desk)).length);
            assert.deepEqual((await call('GET', '/v1/threads?scope=everyone', P.ruiz)).json, { error: 'invalid_request', field: 'scope' });
        });
        await check('threads: Dra. Soto answers her own listing\'s thread as the doctor', async () => {
            assert.deepEqual((await threads(P.soto)).map((t) => [t.id, t.me.role, t.me.doctorId]), [[T.luisSoto, 'doctor', L.soto]]);
        });
        await check('threads: the Tijuana owner sees only Tijuana', async () => {
            assert.deepEqual((await threads(P.tijuana)).map((t) => t.id), [T.anaTijuana]);
        });
        await check('threads: ?listing= narrows to one listing', async () => {
            assert.equal((await threads(P.desk, `?listing=${L.tijuana}`)).length, 0);
            assert.deepEqual((await threads(P.ana, `?listing=${L.juarez}`)).map((t) => t.id), [T.anaDesk], 'one conversation with Juárez');
        });
        await check('threads: ?limit= pages with nextBefore', async () => {
            const first = (await call('GET', '/v1/threads?limit=1', P.ana)).json;
            assert.equal(first.threads.length, 1);
            assert.ok(first.nextBefore);
            const rest = (await call('GET', `/v1/threads?limit=1&before=${encodeURIComponent(first.nextBefore)}`, P.ana)).json;
            assert.deepEqual(rest.threads.map((t: Thread) => t.id), [T.anaDesk]);
            assert.equal(rest.nextBefore, null);
        });
        await check('search: ?q= finds a patient by part of their name, any case', async () => {
            assert.deepEqual((await threads(P.desk, '?q=luis')).map((t) => t.id), [T.luisDesk]);
            const ana = (await threads(P.desk, '?q=PRUEBA')).map((t) => t.id);
            assert.deepEqual(ana, [T.anaDesk], 'her one conversation at Juárez');
        });
        await check('search: looks through every status, and never outside your clinic', async () => {
            assert.equal((await threads(P.desk, '?q=luis&view=closed')).length, 1, 'a search ignores the view');
            assert.equal((await threads(P.tijuana, '?q=luis')).length, 0);
        });
        await check('search: % and _ are plain characters, and over 100 characters is a 400', async () => {
            assert.equal((await threads(P.desk, '?q=%25')).length, 0);
            assert.equal((await threads(P.desk, '?q=_')).length, 0);
            assert.deepEqual((await call('GET', `/v1/threads?q=${'x'.repeat(101)}`, P.desk)).json, { error: 'invalid_request', field: 'q' });
        });
        await check('threads: a bad view is a 400 naming the field', async () => {
            const r = await call('GET', '/v1/threads?view=everything', P.ana);
            assert.deepEqual([r.status, r.json], [400, { error: 'invalid_request', field: 'view' }]);
        });
        await check('threads: listing threads is audited', async () => assert.ok((await audited('conversation.list')) >= 1));

        // ------------------------------------------------ one thread
        await check('open: Ana reads her conversation at Juárez with its whole history: the front desk\'s and Dr. López\'s words, no team note', async () => {
            const r = await call('GET', `/v1/threads/${T.anaDesk}`, P.ana);
            assert.equal(r.status, 200);
            assert.deepEqual(r.json.messages.map((m: Message) => m.side), ['patient', 'clinic', 'patient', 'clinic', 'clinic', 'patient']);
            assert.deepEqual(r.json.events.map((e: { kind: string }) => e.kind), ['connected']);
            assert.ok(r.json.messages.every((m: Message) => !m.teamOnly && !JSON.stringify(m).includes('radiology')));
        });
        await check('open: messages say which doctor wrote (front desk: null), and the patient sees that but never a staff name', async () => {
            const hers = (await call('GET', `/v1/threads/${T.anaDesk}`, P.ana)).json.messages as Message[];
            assert.deepEqual(hers.map((m) => m.senderDoctorId), [null, null, null, null, L.lopez, null]);
            assert.ok(hers.every((m) => m.senderName === null), 'the patient saw a name');
            assert.ok(!JSON.stringify(hers).includes('Sofía') && !JSON.stringify(hers).includes('Demo López'));
            const theirs = (await call('GET', `/v1/threads/${T.anaDesk}`, P.desk)).json.messages as Message[];
            assert.deepEqual(theirs.filter((m) => m.side === 'clinic').map((m) => [m.senderName, m.senderDoctorId]),
                [['Sofía Demo', null], ['Sofía Demo', null], ['Dr. Demo López', L.lopez], ['Dr. Demo López', L.lopez]]);
        });
        await check('open: Dr. López reads from before he joined (Ana\'s first message), the front desk\'s team note and his own', async () => {
            const mine = (await call('GET', `/v1/threads/${T.anaDesk}`, P.lopez)).json;
            const desk = (await call('GET', `/v1/threads/${T.anaDesk}`, P.desk)).json;
            assert.deepEqual(mine.messages.map((m: Message) => m.id), desk.messages.map((m: Message) => m.id), 'same history as the clinic team');
            assert.equal(mine.messages[0].side, 'patient');
            assert.ok(mine.messages.some((m: Message) => m.teamOnly));
            assert.deepEqual([mine.thread.me.role, mine.thread.me.doctorId, mine.thread.me.canReply], ['doctor', L.lopez, true]);
        });
        await check('open: a doctor at the clinic opens any of its conversations, on its care team or not; another clinic\'s front desk gets a 404', async () => {
            const hers = await call('GET', `/v1/threads/${T.anaDesk}`, P.ruiz);
            assert.deepEqual([hers.status, hers.json.thread.me.role, hers.json.thread.me.onCareTeam, hers.json.thread.me.canReply], [200, 'doctor', false, true]);
            assert.ok(hers.json.messages.some((m: Message) => m.teamOnly), 'team notes too');
            assert.equal((await call('GET', `/v1/threads/${T.anaDesk}`, P.tijuana)).status, 404);
            assert.equal((await call('GET', `/v1/threads/${T.anaDesk}/messages?after=0`, P.ruiz)).status, 200);
            assert.equal((await call('GET', `/v1/threads/${T.luisDesk}`, P.lopez)).status, 200, 'not on Luis\'s care team, still a doctor at the clinic');
            assert.ok(!(await threads(P.ruiz, '?scope=mine')).length, 'opening does not put her on the care team');
        });
        await check('open: a thread you cannot see is a 404, never a 403', async () => {
            assert.equal((await call('GET', `/v1/threads/${T.luisDesk}`, P.ana)).status, 404);
            assert.equal((await call('GET', `/v1/threads/${T.anaTijuana}`, P.desk)).status, 404);
            assert.equal((await call('GET', '/v1/threads/not-a-thread', P.ana)).status, 404);
        });
        await check('open: ?limit= and ?beforeSeq= page back through older messages', async () => {
            const page = (await call('GET', `/v1/threads/${T.anaDesk}?limit=3`, P.ana)).json;
            assert.deepEqual([page.messages.length, page.hasMore], [3, true]);
            const older = (await call('GET', `/v1/threads/${T.anaDesk}?limit=3&beforeSeq=${page.messages[0].seq}`, P.ana)).json;
            assert.deepEqual([older.messages.length, older.hasMore], [3, false], 'six she may read: the team note is not one');
            assert.ok(older.messages[2].seq < page.messages[0].seq);
        });
        await check('open: opening a thread is audited', async () => assert.ok((await audited('conversation.open')) >= 2));

        // ------------------------------------------------ sending
        const before = await audited('message.create');
        const clientId = randomUUID();
        let lopezMessage: Message | undefined;
        await check('send: Dr. López replies in Ana\'s conversation under his own listing id; it no longer needs a reply', async () => {
            const r = await say(P.lopez, T.anaDesk, 'Yes, same day is fine. (selftest)', clientId);
            assert.equal(r.status, 201);
            lopezMessage = r.json.message;
            assert.deepEqual([lopezMessage!.side, lopezMessage!.mine, lopezMessage!.clientId, lopezMessage!.senderDoctorId, lopezMessage!.senderName],
                ['clinic', true, clientId, L.lopez, 'Dr. Demo López']);
            assert.deepEqual([r.json.thread.needsReply, r.json.thread.waitingOn], [false, []]);
        });
        await check('send: the front desk writes in the same conversation as the front desk (no doctor id)', async () => {
            const r = await say(P.desk, T.anaDesk, 'We will see you on the day. (selftest)');
            assert.equal(r.status, 201);
            assert.deepEqual([r.json.message.senderDoctorId, r.json.message.senderName], [null, 'Sofía Demo']);
        });
        await check('send: Dra. Soto, writing on her own listing, carries her listing id; Luis sees that and no name', async () => {
            const r = await say(P.soto, T.luisSoto, 'Yes, I see knee pain on Thursdays. (selftest)');
            assert.equal(r.status, 201);
            assert.equal(r.json.message.senderDoctorId, L.soto);
            const luis = (await call('GET', `/v1/threads/${T.luisSoto}`, P.luis)).json.messages as Message[];
            assert.deepEqual([luis.at(-1)!.senderDoctorId, luis.at(-1)!.senderName], [L.soto, null]);
        });
        await check('send: a retry with the same clientId returns the first message (200), stored once', async () => {
            const r = await say(P.lopez, T.anaDesk, 'Yes, same day is fine. (selftest)', clientId);
            assert.deepEqual([r.status, r.json.message.id], [200, lopezMessage!.id]);
            assert.equal(await audited('message.create'), before + 3, 'the retry added no audit row (three messages were sent before it)');
        });
        await check('send: reusing a clientId in another thread is a 409', async () => {
            const id = randomUUID();
            assert.equal((await say(P.ana, T.anaDesk, 'First (selftest)', id)).status, 201);
            assert.deepEqual((await say(P.ana, T.anaTijuana, 'Second (selftest)', id)).json, { error: 'client_id_reused' });
        });
        await check('send: a doctor on no care team writes; a team note leaves her off it, writing to the patient puts her on it', async () => {
            const note = await call('POST', `/v1/threads/${T.anaDesk}/messages`, P.ruiz, { body: 'Seen her X-ray. (selftest note)', clientId: randomUUID(), teamOnly: true });
            assert.deepEqual([note.status, note.json.thread.me.onCareTeam], [201, false]);
            const reply = await say(P.ruiz, T.anaDesk, 'Hello Ana, I am Dra. Ruiz. (selftest)');
            assert.deepEqual([reply.status, reply.json.thread.me.onCareTeam], [201, true]);
            assert.ok(reply.json.thread.careTeam.some((m: { doctorId: string; removedAt: string | null }) => m.doctorId === L.ruiz && !m.removedAt));
            // The checks after these expect her off Ana's care team, with none of this said.
            await admin.query(`delete from messaging.messages where conversation_id = $1 and sender_practitioner_id = $2`, [T.anaDesk, L.ruiz]);
            await admin.query(`delete from messaging.conversation_events where conversation_id = $1 and practitioner_id = $2`, [T.anaDesk, L.ruiz]);
            await admin.query(`delete from messaging.care_team where conversation_id = $1 and practitioner_id = $2`, [T.anaDesk, L.ruiz]);
        });
        await check('send: writing to a thread you cannot see is a 404', async () => {
            assert.equal((await say(P.desk, T.anaTijuana, 'x')).status, 404);
        });
        await check('send: the text must be 1 to 4,000 characters', async () => {
            assert.deepEqual((await say(P.ana, T.anaDesk, '   ')).json, { error: 'invalid_request', field: 'body' });
            assert.equal((await say(P.ana, T.anaDesk, 'x'.repeat(4001))).status, 400);
            // Control characters (NUL among them) are never part of what a person writes.
            for (const bad of ['a\u0000b', 'a\u001bb', '\u007f']) assert.deepEqual((await say(P.ana, T.anaDesk, bad)).json, { error: 'invalid_request', field: 'body' });
            assert.equal((await say(P.ana, T.anaDesk, 'é'.repeat(4000))).status, 201);
        });
        await check('send: a clientId is required', async () => {
            const r = await call('POST', `/v1/threads/${T.anaDesk}/messages`, P.ana, { body: 'x' });
            assert.deepEqual(r.json, { error: 'invalid_request', field: 'clientId' });
        });
        await check('send: the body must be JSON, under 16 KB', async () => {
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/messages`, P.ana, 'body=x', { 'content-type': 'text/plain' })).status, 415);
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/messages`, P.ana, '{nope')).json.error, 'invalid_json');
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/messages`, P.ana, { body: 'x'.repeat(20_000), clientId: randomUUID() })).status, 413);
        });

        // ------------------------------------------------ unread and read
        await check('read: Ana has an unread reply from the clinic, then marks it read', async () => {
            await say(P.lopez, T.anaDesk, 'Please bring your ID. (selftest)');
            const unread = (await threads(P.ana)).find((t) => t.id === T.anaDesk)!.unread;
            assert.ok(unread !== null && unread >= 1, `expected unread, got ${unread}`);
            const r = await call('POST', `/v1/threads/${T.anaDesk}/read`, P.ana);
            assert.deepEqual([r.status, r.json.thread.unread, Object.keys(r.json)], [200, 0, ['thread']]);
        });
        await check('read: a doctor at the clinic on no care team marks it read for herself; another clinic cannot (404)', async () => {
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/read`, P.ruiz)).status, 200);
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/read`, P.tijuana)).status, 404);
        });
        await check('read: reading is each person\'s own: Dr. López\'s marker does not move Ana\'s or the front desk\'s', async () => {
            await call('POST', `/v1/threads/${T.anaDesk}/read`, P.lopez);
            const ana = (await threads(P.ana)).find((t) => t.id === T.anaDesk)!;
            assert.equal(ana.unread, 0);
            assert.ok(((await threads(P.desk)).find((t) => t.id === T.anaDesk)!.unread ?? 0) >= 1, 'the front desk had not read Ana\'s newer messages');
        });

        // ------------------------------------------------ polling
        await check('poll: ?after= returns what is newer, with the thread\'s state', async () => {
            const r = await call('GET', `/v1/threads/${T.anaDesk}/messages?after=${lopezMessage!.seq - 1}`, P.ana);
            assert.equal(r.status, 200);
            assert.ok(r.json.messages.some((m: Message) => m.id === lopezMessage!.id));
            assert.equal(r.json.thread.id, T.anaDesk);
        });
        await check('poll: nothing newer gives nothing past ?after= (recent ones may repeat; drop them by id)', async () => {
            const newest = Math.max(...(await call('GET', `/v1/threads/${T.anaDesk}`, P.ana)).json.messages.map((m: Message) => m.seq));
            const r = await call('GET', `/v1/threads/${T.anaDesk}/messages?after=${newest}`, P.ana);
            assert.ok(r.json.messages.every((m: Message) => m.seq <= newest));
        });
        await check('poll: ?eventsAfter= brings the history newer than the screen has, and the last few seconds again; without it, all of it', async () => {
            type E = { id: number; kind: string; at: string };
            const poll = async (q: string) => (await call('GET', `/v1/threads/${T.anaDesk}/messages?after=0${q}`, P.desk)).json.events as E[];
            const all = await poll('');
            assert.ok(all.length >= 1 && all.every((e, i) => Number.isSafeInteger(e.id) && (i === 0 || e.id > all[i - 1]!.id)), 'ids in order');
            const newest = all[all.length - 1]!.id;
            assert.ok((await poll(`&eventsAfter=${newest}`)).every((e) => e.id <= newest && Date.now() - Date.parse(e.at) < 15_000), 'nothing new, only the last seconds again');
            // Close and reopen: both come, and they come again on the next poll (one saved late isn't skipped).
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/status`, P.desk, { status: 'closed', reason: 'finished' })).status, 200);
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/status`, P.desk, { status: 'open' })).status, 200);
            try {
                const fresh = (await poll(`&eventsAfter=${newest}`)).filter((e) => e.id > newest);
                assert.deepEqual(fresh.map((e) => e.kind), ['closed', 'reopened']);
                assert.ok((await poll(`&eventsAfter=${fresh[1]!.id}`)).some((e) => e.id === fresh[1]!.id), 'the newest comes again for a few seconds');
            } finally {
                // The checks after these count Ana's closings: these two go.
                await admin.query(`delete from messaging.conversation_events where conversation_id = $1 and id > $2 and kind in ('closed', 'reopened')`, [T.anaDesk, newest]);
            }
            assert.deepEqual((await call('GET', `/v1/threads/${T.anaDesk}/messages?after=0&eventsAfter=x`, P.desk)).json, { error: 'invalid_request', field: 'eventsAfter' });
        });
        await check('poll: ?after= is required; the front desk polls the whole conversation, the patient never gets a team note', async () => {
            assert.equal((await call('GET', `/v1/threads/${T.anaDesk}/messages`, P.ana)).json.field, 'after');
            const desk = await call('GET', `/v1/threads/${T.anaDesk}/messages?after=0`, P.desk);
            assert.equal(desk.status, 200);
            assert.ok(desk.json.messages.some((m: Message) => m.teamOnly));
            const ana = await call('GET', `/v1/threads/${T.anaDesk}/messages?after=0`, P.ana);
            assert.ok(ana.json.messages.length >= 6 && ana.json.messages.every((m: Message) => !m.teamOnly));
        });

        // ------------------------------------------------ starting a thread
        let newThread = '';
        await check('start: Luis writes to Tijuana for the first time (201, created)', async () => {
            const r = await call('POST', '/v1/threads', P.luis,
                { listingId: L.tijuana, displayName: 'Luis Ejémplo', body: 'Hola, ¿tienen citas el lunes? (selftest)', clientId: randomUUID() });
            assert.deepEqual([r.status, r.json.created, r.json.thread.listingId, r.json.thread.me.role], [201, true, L.tijuana, 'patient']);
            assert.equal(r.json.thread.needsReply, true);
            newThread = r.json.thread.id;
        });
        await check('start: writing again lands in the same thread (200, not created)', async () => {
            const r = await call('POST', '/v1/threads', P.luis,
                { listingId: L.tijuana, displayName: 'Luis', body: 'Otra pregunta (selftest)', clientId: randomUUID() });
            assert.deepEqual([r.status, r.json.created, r.json.thread.id], [200, false, newThread]);
            assert.equal(r.json.thread.patient.name, 'Luis Ejémplo', 'the first display name stays');
        });
        await check('start: the Tijuana owner now sees Luis\'s thread waiting', async () => {
            const list = await threads(P.tijuana, '?view=needs_reply');
            assert.ok(list.some((t) => t.id === newThread));
        });
        await check('search: accents don\'t matter, in the name or in what is typed', async () => {
            assert.deepEqual((await threads(P.tijuana, '?q=ejemplo')).map((t) => t.id), [newThread], 'a plain search finds an accented name');
            assert.deepEqual((await threads(P.tijuana, `?q=${encodeURIComponent('EJÉMPLO')}`)).map((t) => t.id), [newThread]);
            assert.deepEqual((await threads(P.desk, `?q=${encodeURIComponent('prúeba')}`)).map((t) => t.id), [T.anaDesk], 'an accented search finds a plain name');
        });
        await check('threads: ?limit= goes up to 500, for "show more"', async () => {
            assert.equal((await call('GET', '/v1/threads?limit=500', P.desk)).status, 200);
            assert.deepEqual((await call('GET', '/v1/threads?limit=501', P.desk)).json, { error: 'invalid_request', field: 'limit' });
        });

        // ------------------------------------------------ the menu's unread count
        await check('unread: counts the conversations with something unread for you, and reading one lowers it', async () => {
            const count = async (who: string) => ({ threads: (await call('GET', '/v1/unread', who)).json.threads as number });
            const listed = async (who: string) => ({ threads: (await threads(who, '?limit=100')).filter((t) => (t.unread ?? 0) > 0).length });
            const before = await count(P.tijuana);
            assert.deepEqual(before, await listed(P.tijuana), 'the count and the inbox disagree');
            assert.ok(before.threads >= 1, 'Luis wrote');
            assert.equal((await call('POST', `/v1/threads/${newThread}/read`, P.tijuana)).status, 200);
            assert.deepEqual(await count(P.tijuana), { threads: before.threads - 1 });
            // Each person has their own: Luis has nothing unread there, and the front desk never counts a doctor's thread.
            assert.deepEqual(await count(P.luis), await listed(P.luis));
            assert.deepEqual(await count(P.desk), await listed(P.desk));
            assert.equal((await call('GET', '/v1/unread')).status, 401);
        });
        await check('start: from a doctor\'s page, the message is marked about that doctor', async () => {
            const r = await call('POST', '/v1/threads', P.luis,
                { listingId: L.juarez, displayName: 'Luis Ejemplo', body: 'Can Dra. Ruiz see me? (selftest)', clientId: randomUUID(), aboutDoctorId: L.ruiz });
            assert.deepEqual([r.status, r.json.thread.id, r.json.message.aboutDoctorId], [200, T.luisDesk, L.ruiz]);
        });
        await check('start: a listing that does not exist is a 404', async () => {
            const r = await call('POST', '/v1/threads', P.luis,
                { listingId: randomUUID(), displayName: 'Luis', body: 'x', clientId: randomUUID() });
            assert.deepEqual([r.status, r.json], [404, { error: 'listing_not_found' }]);
        });
        await check('start: you cannot write to your own listing as a patient', async () => {
            const r = await call('POST', '/v1/threads', P.desk,
                { listingId: L.juarez, displayName: 'Desk', body: 'x', clientId: randomUUID() });
            assert.deepEqual([r.status, r.json], [400, { error: 'own_listing' }]);
        });
        await check('start: a doctor at a clinic cannot write to it as a patient (they would read the team notes about themself)', async () => {
            const r = await call('POST', '/v1/threads', P.ruiz,
                { listingId: L.juarez, displayName: 'Ruiz', body: 'x', clientId: randomUUID() });
            assert.deepEqual([r.status, r.json], [400, { error: 'own_listing' }]);
        });
        await check('start: a display name is required', async () => {
            const r = await call('POST', '/v1/threads', P.luis, { listingId: L.tijuana, body: 'x', clientId: randomUUID() });
            assert.deepEqual(r.json, { error: 'invalid_request', field: 'displayName' });
        });
        await check('start: a new thread is audited as created', async () => assert.ok((await audited('conversation.create')) >= 1));
        await check('audit: no audit row holds message text', async () => {
            const cols = (await admin.query<{ column_name: string }>(
                `select column_name from information_schema.columns where table_schema = 'messaging' and table_name = 'audit_log'`)).rows.map((r) => r.column_name);
            assert.ok(!cols.includes('body'));
        });
    } finally {
        server.close();
        await admin.end();
    }

    // ------------------------------------------------ limits and outages
    const limited = createApp({ db, resolver: demoResolver(), listings: demoListings(), doctors: demoDoctors(), demo: true, sendLimiter: rateLimiter(2, 60_000) });
    const limitedBase = await listen(limited);
    await check('limit: past the per-minute limit, sending is a 429 with Retry-After', async () => {
        const send = () => fetch(`${limitedBase}/v1/threads/${T.luisSoto}/messages`, {
            method: 'POST',
            headers: { authorization: `Bearer demo:${P.soto}`, 'content-type': 'application/json' },
            body: JSON.stringify({ body: 'Rate test (selftest)', clientId: randomUUID() }),
        });
        assert.equal((await send()).status, 201);
        assert.equal((await send()).status, 201);
        const third = await send();
        assert.equal(third.status, 429);
        assert.ok(Number(third.headers.get('retry-after')) >= 1);
        assert.equal(((await third.json()) as { error: string }).error, 'rate_limited');
    });
    limited.close();

    const downDb = createDb('postgres://messaging_api:localdev@127.0.0.1:1/messaging');
    const down = createApp({ db: downDb, resolver: demoResolver(), listings: demoListings(), doctors: demoDoctors(), demo: true });
    const downBase = await listen(down);
    await check('outage: with the database down, health and requests answer 503', async () => {
        const health = await fetch(`${downBase}/v1/health`);
        assert.deepEqual([health.status, await health.json()], [503, { error: 'unavailable' }]);
        const me = await fetch(`${downBase}/v1/threads`, { headers: { authorization: `Bearer demo:${P.ana}` } });
        assert.equal(me.status, 503);
    });
    await check('outage: the log says which service failed, the answer does not', async () => {
        const lines: string[] = [];
        const log = console.error;
        console.error = (...a: unknown[]) => { lines.push(a.join(' ')); };
        let body = '';
        try { body = await (await fetch(`${downBase}/v1/threads`, { headers: { authorization: `Bearer demo:${P.ana}` } })).text(); } finally { console.error = log; }
        assert.ok(lines.some((l) => /unavailable: The messaging database is unreachable \(ECONNREFUSED\)/.test(l)), lines.join('|') || 'nothing logged');
        assert.ok(!lines.join().includes(P.ana), 'the log names the person');
        assert.equal(body, '{"error":"unavailable"}');
    });
    down.close();
    await downDb.end();
}
