// Self-test for live updates: GET /v1/live on real servers over the local database, read as the site
// reads it. Two servers share the database, as they will behind a load balancer: what one saves, the
// tabs connected to the other are told.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { connect as connectTo } from 'node:net';
import pg from 'pg';
import { demoResolver, type ContextResolver } from './context.js';
import type { Db } from './db.js';
import { HttpError } from './errors.js';
import { createLive } from './live.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';
import { createApp } from './server.js';
import { demoDoctors } from './doctors.js';
import { demoListings } from './listings.js';

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
/** Until it holds; false after 3 seconds. */
async function until(holds: () => boolean | Promise<boolean>, ms = 3_000): Promise<boolean> {
    for (const end = Date.now() + ms; Date.now() < end; await wait(20)) if (await holds()) return true;
    return holds();
}

interface Told { kind: string; thread?: string; listing?: string; patient?: string }

/** One open tab. `told`: what it has been sent; `ended`: the server let it go. */
async function tab(base: string, who: string, thread?: string) {
    const stop = new AbortController();
    const res = await fetch(`${base}/v1/live${thread ? `?thread=${thread}` : ''}`, { headers: { authorization: `Bearer demo:${who}` }, signal: stop.signal });
    const t = { status: res.status, type: res.headers.get('content-type'), told: [] as Told[], raw: '', ready: false, ended: false, close: () => stop.abort() };
    if (!res.ok) { t.raw = await res.text(); return t; }
    void (async () => {
        let rest = '';
        const text = new TextDecoder();
        for await (const bytes of res.body!) {
            const now = text.decode(bytes as Uint8Array, { stream: true });
            t.raw += now;
            const parts = (rest + now).split('\n\n');
            rest = parts.pop()!;
            for (const p of parts) {
                if (p.startsWith('event: ready')) t.ready = true;
                else if (p.startsWith('data: ')) t.told.push(JSON.parse(p.slice(6)) as Told);
            }
        }
        t.ended = true;
    })().catch(() => { t.ended = true; });
    assert.ok(await until(() => t.ready), 'the connection never said it was ready');
    return t;
}

export async function liveChecks(db: Db, check: Check): Promise<void> {
    const one = await startApp(db);
    const two = await startApp(db);
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 2 });
    const admin2 = async (sql: string, p: unknown[]) => (await admin.query<{ id: string }>(sql, p)).rows;
    const open: { close: () => void }[] = [];
    const tabOf = async (base: string, who: string, thread?: string) => { const t = await tab(base, who, thread); open.push(t); return t; };
    const closeAll = () => { for (const t of open.splice(0)) t.close(); };
    const say = (who: string, thread: string, body: string, extra: Record<string, unknown> = {}) =>
        one.call('POST', `/v1/threads/${thread}/messages`, who, { body, clientId: randomUUID(), ...extra });
    /** Long past: nothing said before this is told again to a tab that connects now. */
    const quiet = async () => { closeAll(); await admin.query(`update messaging.changes set at = at - interval '1 minute'`); await wait(50); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const threadOf = async (listing: string, patient: string) => (await one.call('GET', '/v1/threads?limit=50', patient)).json.threads.find((t: any) => t.listingId === listing)?.id as string;
    const luis = await threadOf(L.juarez, P.luis);
    const ana = await threadOf(L.juarez, P.ana);
    assert.ok(luis && ana, 'the seed\'s conversations');

    try {
        await check('live: a message saved on one server is told to the tabs on the other, in well under 2 seconds: ids only, to both sides and no one else', async () => {
            await quiet();
            const all = { patient: await tabOf(two.base, P.luis, luis), desk: await tabOf(two.base, P.desk), doctor: await tabOf(one.base, P.ruiz), other: await tabOf(two.base, P.tijuana), ana: await tabOf(two.base, P.ana) };
            assert.match(all.desk.type!, /^text\/event-stream/);
            const from = Date.now();
            assert.equal((await say(P.luis, luis, 'A live question (selftest live)')).status, 201);
            assert.ok(await until(() => all.patient.told.length > 0 && all.desk.told.length > 0 && all.doctor.told.length > 0), 'someone was not told');
            assert.ok(Date.now() - from < 2_000, `${Date.now() - from} ms`);
            assert.deepEqual(all.desk.told[0], { kind: 'thread', thread: luis });
            await wait(700);
            assert.deepEqual([all.other.told, all.ana.told], [[], []], 'another clinic or another patient was told');
            assert.ok(Object.values(all).every((t) => !t.raw.includes('live question') && !t.raw.includes('Luis') && !t.raw.includes(P.luis)));
        });
        await check('live: the patient is not told that there is a team note, a flag, a closing or somebody typing; the clinic is', async () => {
            await quiet();
            const asked = (await say(P.luis, luis, 'Something to flag (selftest live)')).json.message.id as string;
            await quiet();
            const patient = await tabOf(two.base, P.luis, luis);
            const desk = await tabOf(two.base, P.desk, luis);
            const note = await say(P.ruiz, luis, 'Call him later (selftest live)', { teamOnly: true });
            assert.equal(note.status, 201);
            assert.ok(await until(() => desk.told.length > 0), 'the note');
            const steps: [string, () => Promise<{ status: number }>][] = [
                ['typing', () => one.call('POST', `/v1/threads/${luis}/typing`, P.ruiz)],
                ['flagging', () => one.call('POST', `/v1/messages/${asked}/flag`, P.ruiz, { urgent: true })],
                ['clearing the flag', () => one.call('POST', `/v1/messages/${asked}/flag`, P.ruiz, { urgent: false })],
                ['closing', () => one.call('POST', `/v1/threads/${luis}/status`, P.ruiz, { status: 'closed', reason: 'finished' })],
                ['reopening', () => one.call('POST', `/v1/threads/${luis}/status`, P.ruiz, { status: 'open' })],
            ];
            for (const [what, step] of steps) {
                const before = desk.told.length;
                assert.equal((await step()).status, 200, what);
                assert.ok(await until(() => desk.told.length > before), what);
            }
            await wait(700);
            assert.deepEqual(patient.told, [], 'the patient was told that something happened');
        });
        await check('live: typing is told to colleagues with that conversation open, on any server; not to whoever types, nor elsewhere', async () => {
            await quiet();
            const desk = await tabOf(two.base, P.desk, luis);
            const owner = await tabOf(two.base, P.owner, ana);
            const writer = await tabOf(two.base, P.ruiz, luis);
            await admin.query('delete from messaging.presence');
            assert.equal((await one.call('POST', `/v1/threads/${luis}/typing`, P.ruiz)).status, 200);
            assert.equal((await one.call('POST', `/v1/threads/${luis}/typing`, P.ruiz)).status, 200);
            assert.ok(await until(() => desk.told.length > 0));
            await wait(700);
            assert.deepEqual(desk.told, [{ kind: 'typing', thread: luis }], 'told once, when it starts');
            assert.deepEqual([owner.told, writer.told], [[], []]);
            assert.equal((await two.call('GET', `/v1/threads/${luis}/messages?after=0`, P.desk)).json.typing.length, 1, 'the other server says who');
        });
        await check('live: reading it somewhere is told to that person\'s other tabs, and to nobody else (not that the patient has read it)', async () => {
            await quiet();
            const mine = await tabOf(two.base, P.luis);
            const desk = await tabOf(two.base, P.desk, luis);
            assert.equal((await one.call('POST', `/v1/threads/${luis}/read`, P.luis)).status, 200);
            assert.ok(await until(() => mine.told.length > 0));
            await wait(700);
            assert.deepEqual([mine.told, desk.told], [[{ kind: 'read', thread: luis }], []]);
        });
        await check('live: a change saved by a slow transaction is not skipped by a quicker one that began later', async () => {
            await quiet();
            const desk = await tabOf(two.base, P.desk);
            const slow = new pg.Client({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging' });
            await slow.connect();
            try {
                await slow.query('begin');
                await slow.query(`select messaging.tell_thread($1, false)`, [luis]);
                await admin.query(`select messaging.tell_thread($1, false)`, [ana]);
                assert.ok(await until(() => desk.told.length === 1));
                await wait(1_200);
                assert.equal(desk.told.length, 1, 'told before it was saved');
                await slow.query('commit');
                assert.ok(await until(() => desk.told.length === 2), 'the slow one was skipped');
                await wait(700);
                assert.deepEqual(desk.told.map((t) => t.thread), [ana, luis], 'each once');
            } finally { await slow.end(); }
        });
        await check('live: a tab that connects again is told what happened in the last seconds, so nothing falls in between', async () => {
            await quiet();
            const before = await tabOf(two.base, P.desk);
            before.close();
            await wait(50);
            await admin.query(`select messaging.tell_thread($1, false)`, [ana]);
            assert.ok(await until(async () => (await tabOf(two.base, P.desk)).told.length === 1, 1_500));
        });
        await check('live: an appointment is told to its patient and its clinic, by both ids', async () => {
            await quiet();
            const row = (await admin.query<{ id: string; provider_id: string; patient_user_id: string }>('select id, provider_id, patient_user_id from messaging.appointments where provider_id = $1 limit 1', [L.juarez])).rows[0]!;
            const [patient, desk, other] = [await tabOf(one.base, row.patient_user_id), await tabOf(two.base, P.desk), await tabOf(two.base, P.tijuana)];
            await admin.query('update messaging.appointments set updated_at = updated_at where id = $1', [row.id]);
            assert.ok(await until(() => patient.told.length > 0 && desk.told.length > 0));
            assert.deepEqual(desk.told, [{ kind: 'appointment', listing: L.juarez, patient: row.patient_user_id }]);
            await wait(700);
            assert.deepEqual(other.told, []);
        });
        await check('live: somebody at the clinic who is also its patient is told as its patient about their own conversation', async () => {
            await quiet();
            // Luis, were he on the clinic's team.
            const demo = demoResolver();
            const both: ContextResolver = { resolve: async (a) => { const c = await demo.resolve(a); return c.userId === P.luis ? { ...c, providerIds: [L.juarez] } : c; } };
            const app = await startApp(db, { resolver: both });
            try {
                const t = await tabOf(app.base, P.luis);
                await admin.query(`select messaging.tell_thread($1, true)`, [luis]);
                await admin.query(`select messaging.tell_thread($1, true)`, [ana]);
                assert.ok(await until(() => t.told.length > 0));
                await wait(700);
                assert.deepEqual(t.told, [{ kind: 'thread', thread: ana }], 'told of a team note about themselves');
            } finally { app.close(); }
        });
        await check('live: an open tab is let go once the sign-in ends or the clinic takes them off its team, and not while Supabase is only slow to answer', async () => {
            await quiet();
            const demo = demoResolver();
            let now: 'as before' | 'signed out' | 'removed' | 'down' = 'as before';
            const changing: ContextResolver = { resolve: async (a) => {
                if (now === 'signed out') throw new HttpError(401, 'not_signed_in');
                if (now === 'down') throw new HttpError(503, 'unavailable');
                const c = await demo.resolve(a);
                return now === 'removed' ? { ...c, providerIds: [], doctorLinks: [] } : c;
            } };
            const app = await startApp(db, { resolver: changing, live: { checkMs: 100 } });
            try {
                for (const why of ['signed out', 'removed'] as const) {
                    now = 'as before';
                    const t = await tabOf(app.base, P.desk);
                    await wait(300);
                    now = 'down';
                    await wait(300);
                    assert.equal(t.ended, false, 'let go while nothing had changed');
                    now = why;
                    assert.ok(await until(() => t.ended), why);
                }
            } finally { app.close(); }
        });
        await check('live: nobody signed in gets 401; a conversation that isn\'t theirs opens nothing and marks nobody as looking; the 21st tab is refused', async () => {
            await quiet();
            assert.equal((await fetch(`${one.base}/v1/live`)).status, 401);
            await admin.query('delete from messaging.presence');
            const stranger = await tabOf(one.base, P.tijuana, luis);
            assert.equal(stranger.status, 200, 'told of their own clinic only');
            assert.equal((await admin.query('select 1 from messaging.presence')).rowCount, 0);
            const many = await Promise.all(Array.from({ length: 20 }, () => tabOf(one.base, P.ana)));
            assert.ok(many.every((t) => t.status === 200));
            assert.equal((await tabOf(one.base, P.ana)).status, 429);
            assert.equal((await one.call('GET', '/v1/unread', P.ana)).status, 200, 'and open tabs don\'t count as requests in progress');
        });
        await check('live: an open tab counts as looking, on every server, and still does when another of theirs on another server is closed', async () => {
            await quiet();
            await admin.query('delete from messaging.presence');
            const looking = async () => (await admin.query<{ open: boolean }>(`select messaging.seems_open($1, 'clinic', $2) as open`, [luis, L.juarez])).rows[0]!.open;
            assert.equal(await looking(), false);
            const [a] = [await tabOf(one.base, P.desk, luis), await tabOf(two.base, P.desk, luis)];
            assert.equal(await looking(), true);
            a.close();
            await wait(300);
            assert.equal(await looking(), true, 'the tab on the other server is still open');
            await admin.query(`update messaging.presence set open_until = open_until - interval '25 seconds'`);
            assert.equal(await looking(), false, 'and for no longer than a server that stopped is believed');
        });
        await check('live: a tab that takes nothing of what it is sent is let go for good: nothing more is asked about it', async () => {
            await quiet();
            let asked = 0;
            const demo = demoResolver();
            const app = await startApp(db, { resolver: { resolve: (a) => { asked += 1; return demo.resolve(a); } }, live: { checkMs: 100 } });
            const socket = connectTo(Number(new URL(app.base).port), '127.0.0.1');
            try {
                socket.write(`GET /v1/live HTTP/1.1\r\nHost: local\r\nAuthorization: Bearer demo:${P.desk}\r\n\r\n`);
                await new Promise((ok) => socket.once('data', ok));
                socket.pause();
                const before = asked;
                assert.ok(await until(() => asked > before), 'its sign-in is looked at again');
                // More than the network between them holds.
                await admin.query(`insert into messaging.changes (provider_id, patient_user_id, kind, conversation_id) select $1, $2, 'thread', $3 from generate_series(1, 60000)`, [L.juarez, P.luis, luis]);
                await wait(2_500);
                const then = asked;
                await wait(600);
                assert.equal(asked, then, 'still looked at, though nobody is there');
            } finally {
                socket.destroy();
                app.close();
                await admin.query(`delete from messaging.changes where conversation_id = $1`, [luis]);
            }
        });
        await check('live: while the changes can\'t be read no tab is told that it has missed nothing, and nobody new is connected; then it is told what it missed', async () => {
            await quiet();
            const app = await startApp(db, { live: { beatMs: 200 } });
            const lock = await admin.connect();
            const luis = (await admin2(`select id from messaging.conversations where patient_user_id = $1 and provider_id = $2`, [P.luis, L.juarez]))[0]!.id;
            try {
                const t = await tabOf(app.base, P.desk);
                assert.ok(await until(() => t.raw.includes('\n:\n\n')), 'no sign of life');
                // The reading waits, as on a database connection that died without closing.
                await lock.query('begin');
                await lock.query(`insert into messaging.changes (provider_id, patient_user_id, kind, conversation_id) values ($1, $2, 'thread', $3)`, [L.juarez, P.luis, luis]);
                await lock.query('lock table messaging.changes in access exclusive mode');
                await wait(2_500);
                const then = t.raw.length;
                const late = tab(app.base, P.desk);
                await wait(1_000);
                assert.equal(t.raw.length, then, 'told that it has missed nothing');
                assert.equal((await late).status, 503);
                assert.equal(t.ended, false);
                await lock.query('commit');
                assert.ok(await until(() => t.told.some((n) => n.thread === luis), 5_000), 'not told afterwards');
                assert.ok(await until(() => t.raw.slice(then).includes(':\n\n')), 'no sign of life afterwards');
            } finally { lock.release(true); app.close(); }
        });
        await check('live: a clinic that takes somebody off its team ends their updates at the next look, whatever is remembered of their sign-in', async () => {
            const demo = demoResolver();
            let removed = false;
            // As the real one (supabaseResolver): what it last heard, unless asked to look anew.
            const remembers: ContextResolver = { resolve: async (a, anew) => { const c = await demo.resolve(a); return removed && anew ? { ...c, providerIds: [], doctorLinks: [] } : c; } };
            const app = await startApp(db, { resolver: remembers, live: { checkMs: 100 } });
            try {
                const t = await tabOf(app.base, P.desk);
                await wait(250);
                assert.equal(t.ended, false);
                removed = true;
                assert.ok(await until(() => t.ended), 'still connected');
            } finally { app.close(); }
        });
        await check('live: with nobody connected the changes are not read, and a paused server connects nobody', async () => {
            let reads = 0;
            const counted = new Proxy(db, { get: (t, k) => (k === 'query' ? (...a: unknown[]) => { if (JSON.stringify(a[0]).includes('changes_since')) reads += 1; return (t.query as (...x: unknown[]) => unknown)(...a); } : Reflect.get(t, k)) });
            const app = await startApp(counted);
            try {
                await wait(1_100);
                assert.equal(reads, 0);
                const t = await tabOf(app.base, P.desk);
                await wait(1_100);
                assert.ok(reads >= 2 && reads <= 4, `${reads} readings`);
                t.close();
                await wait(200);
                const then = reads;
                await wait(1_100);
                assert.equal(reads, then, 'it went on reading');
            } finally { app.close(); }
            const paused = createApp({ db, resolver: demoResolver(), listings: demoListings(), doctors: demoDoctors(), demo: true, paused: true, live: createLive(db) });
            await new Promise<void>((ok) => paused.listen(0, '127.0.0.1', ok));
            try {
                const { port } = paused.address() as { port: number };
                assert.equal((await fetch(`http://127.0.0.1:${port}/v1/live`, { headers: { authorization: `Bearer demo:${P.desk}` } })).status, 503);
            } finally { paused.close(); }
        });
    } finally {
        closeAll();
        one.close(); two.close();
        await admin.end();
    }
}
