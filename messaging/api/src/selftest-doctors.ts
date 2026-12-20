// Self-test for step 3: the clinic's doctors, and the care team of a patient's one
// conversation: adding a doctor, taking one off (they read up to then, never write, lose
// the summary), bringing one back; and thread status. Runs after the step 2 checks on the
// same database, so it builds on what they left (see the comments). It ends with Dr. López
// off Ana's care team (he stepped off) and Dra. Ruiz on both Ana's and Luis's.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { demoResolver } from './context.js';
import type { Db } from './db.js';
import { demoDoctors } from './doctors.js';
import { demoListings } from './listings.js';
import { createApp } from './server.js';

type Check = (label: string, fn: () => Promise<void> | void) => Promise<void>;

const P = {
    ana: 'b1000000-0000-4000-8000-000000000001',
    luis: 'b1000000-0000-4000-8000-000000000002',
    desk: 'f1000000-0000-4000-8000-000000000001',
    lopez: 'e1000000-0000-4000-8000-000000000001',
    ruiz: 'e1000000-0000-4000-8000-000000000002',
    tijuana: 'f1000000-0000-4000-8000-000000000003',
};
const L = {
    juarez: 'c1000000-0000-4000-8000-000000000001',
    tijuana: 'c1000000-0000-4000-8000-000000000002',
    lopez: 'd1000000-0000-4000-8000-000000000001',
    ruiz: 'd1000000-0000-4000-8000-000000000002',
    soto: 'd1000000-0000-4000-8000-000000000003',
};
const T = {
    anaDesk: 'a0000000-0000-4000-8000-000000000001',   // Ana at Juárez
    luisDesk: 'a0000000-0000-4000-8000-000000000003',
};

export async function doctorChecks(db: Db, check: Check): Promise<void> {
    const server = createApp({ db, resolver: demoResolver(), listings: demoListings(), doctors: demoDoctors(), demo: true });
    server.listen(0, '127.0.0.1');
    await new Promise((ok) => server.once('listening', ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = async (method: string, path: string, who?: string, body?: unknown) => {
        const res = await fetch(base + path, {
            method,
            headers: {
                ...(who ? { authorization: `Bearer demo:${who}` } : {}),
                ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return { status: res.status, json: (await res.json()) as any };
    };
    const addDoctor = (who: string, thread: string, doctorId: string) => call('POST', `/v1/threads/${thread}/care-team`, who, { doctorId });
    const removeDoctor = (who: string, thread: string, doctorId: string) => call('POST', `/v1/threads/${thread}/care-team/remove`, who, { doctorId });
    const say = (who: string, thread: string, text: string, extra: Record<string, unknown> = {}) =>
        call('POST', `/v1/threads/${thread}/messages`, who, { body: text, clientId: randomUUID(), ...extra });
    const open = async (who: string, thread: string) => (await call('GET', `/v1/threads/${thread}`, who));
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const audited = async (action: string) =>
        Number((await admin.query<{ n: string }>('select count(*) n from messaging.audit_log where action = $1', [action])).rows[0]?.n);
    const bodies = (r: { json: { messages: { body: string | null }[] } }) => r.json.messages.map((m) => m.body ?? '');

    try {
        // ------------------------------------------------ the clinic's doctors
        await check('doctors: the Juárez clinic lists Dr. López and Dra. Ruiz, with names', async () => {
            const r = await call('GET', `/v1/listings/${L.juarez}/doctors`, P.desk);
            assert.deepEqual(r.json.doctors, [
                { doctorId: L.lopez, name: 'Dr. Demo López' },
                { doctorId: L.ruiz, name: 'Dra. Demo Ruiz' },
            ]);
        });
        await check('doctors: a clinic with no linked doctors lists none; a sign-in is required', async () => {
            assert.deepEqual((await call('GET', `/v1/listings/${L.tijuana}/doctors`, P.tijuana)).json, { doctors: [] });
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/doctors`)).status, 401);
        });

        // ------------------------------------------------ adding a doctor to the care team
        await check('add: the front desk adds Dra. Ruiz to Luis\'s conversation; the conversation is the same one', async () => {
            const r = await addDoctor(P.desk, T.luisDesk, L.ruiz);
            assert.equal(r.status, 200);
            assert.equal(r.json.result, 'added');
            assert.equal(r.json.thread.id, T.luisDesk, 'no new conversation: one per patient and listing');
            assert.deepEqual(r.json.thread.careTeam.map((m: { doctorId: string; removedAt: string | null }) => [m.doctorId, m.removedAt]), [[L.ruiz, null]]);
            assert.equal(r.json.thread.me.role, 'front_desk', 'the front desk is still the front desk');
        });
        await check('add: adding her again is harmless: "already"', async () => {
            const r = await addDoctor(P.desk, T.luisDesk, L.ruiz);
            assert.deepEqual([r.status, r.json.result, r.json.thread.careTeam.length], [200, 'already', 1]);
        });
        await check('add: Dra. Ruiz now has Luis under her own patients, reads from before she joined, and writes as herself', async () => {
            const list = (await call('GET', '/v1/threads?scope=mine', P.ruiz)).json.threads;
            assert.deepEqual(list.map((t: { id: string; me: { role: string; doctorId: string; onCareTeam: boolean } }) => [t.id, t.me.role, t.me.doctorId, t.me.onCareTeam]), [[T.luisDesk, 'doctor', L.ruiz, true]]);
            const r = await open(P.ruiz, T.luisDesk);
            assert.equal(r.json.messages[0].side, 'patient', 'Luis\'s first message, written before she was added');
            const hers = await say(P.ruiz, T.luisDesk, 'Hola Luis, soy la Dra. Ruiz. (selftest)');
            assert.deepEqual([hers.status, hers.json.message.senderDoctorId], [201, L.ruiz]);
        });
        await check('add: a doctor at the clinic adds a colleague: Dr. López adds Dra. Ruiz to Ana', async () => {
            const r = await addDoctor(P.lopez, T.anaDesk, L.ruiz);
            assert.deepEqual([r.status, r.json.result], [200, 'added']);
            assert.deepEqual(r.json.thread.careTeam.map((m: { doctorId: string }) => m.doctorId), [L.lopez, L.ruiz]);
            assert.equal((await open(P.ruiz, T.anaDesk)).json.messages[0].side, 'patient', 'she reads Ana\'s history from the start');
        });
        await check('add: a doctor who does not work at the clinic is refused', async () => {
            assert.deepEqual((await addDoctor(P.desk, T.luisDesk, L.soto)).json, { error: 'doctor_not_at_clinic' });
        });
        await check('add: the clinic is not its own doctor', async () => {
            assert.deepEqual((await addDoctor(P.desk, T.luisDesk, L.juarez)).json, { error: 'invalid_request', field: 'doctorId' });
        });
        await check('add: a patient cannot add a doctor (403)', async () => {
            assert.deepEqual((await addDoctor(P.luis, T.luisDesk, L.ruiz)).json, { error: 'cannot_connect' });
        });
        await check('add: any doctor at the clinic may, on the care team or not; through a conversation you cannot see, it is a 404', async () => {
            assert.deepEqual(await addDoctor(P.lopez, T.luisDesk, L.ruiz).then((r) => [r.status, r.json.result]), [200, 'already'], 'he is not on Luis\'s care team');
            assert.equal((await addDoctor(P.tijuana, T.luisDesk, L.ruiz)).status, 404);
        });
        await check('take: Dr. López takes Luis himself; he is on the care team and nobody is alerted', async () => {
            const r = await addDoctor(P.lopez, T.luisDesk, L.lopez);
            assert.deepEqual([r.status, r.json.result, r.json.thread.me.onCareTeam], [200, 'added', true]);
            const event = (await open(P.desk, T.luisDesk)).json.events.find((e: { kind: string; doctorId: string }) => e.kind === 'connected' && e.doctorId === L.lopez);
            assert.ok(event, 'the history says he joined');
            const told = await admin.query('select 1 from messaging.alerts where conversation_id = $1 and recipient_id = $2', [T.luisDesk, L.lopez]);
            assert.equal(told.rowCount, 0, 'he is not told he added himself');
            // The checks after these expect him on Ana's care team alone.
            await admin.query('delete from messaging.conversation_events where conversation_id = $1 and practitioner_id = $2', [T.luisDesk, L.lopez]);
            await admin.query('delete from messaging.care_team where conversation_id = $1 and practitioner_id = $2', [T.luisDesk, L.lopez]);
        });
        await check('add: is audited', async () => assert.ok((await audited('conversation.connect_doctor')) >= 2));

        // ------------------------------------------------ status
        await check('status: the front desk closes Luis\'s conversation (finished); it no longer needs a reply', async () => {
            const r = await call('POST', `/v1/threads/${T.luisDesk}/status`, P.desk, { status: 'closed', reason: 'finished' });
            assert.deepEqual([r.status, r.json.thread.status, r.json.thread.closeReason, r.json.thread.needsReply], [200, 'closed', 'finished', false]);
        });
        await check('status: Luis writing reopens it, and it needs a reply again', async () => {
            const r = await say(P.luis, T.luisDesk, 'One more thing. (selftest)');
            assert.deepEqual([r.json.thread.status, r.json.thread.needsReply], ['open', true]);
            assert.equal((await open(P.desk, T.luisDesk)).json.thread.closeReason, null);
        });
        await check('status: a patient cannot change it (403), nor can another clinic (404)', async () => {
            assert.deepEqual((await call('POST', `/v1/threads/${T.anaDesk}/status`, P.ana, { status: 'closed', reason: 'finished' })).json, { error: 'cannot_change_status' });
            assert.deepEqual((await call('POST', `/v1/threads/${T.anaDesk}/status`, P.ana, { status: 'open' })).json, { error: 'cannot_change_status' });
            assert.equal((await call('POST', `/v1/threads/${T.luisDesk}/status`, P.tijuana, { status: 'closed', reason: 'finished' })).status, 404);
        });
        await check('status: only open or closed, and closing says why (finished or not a fit); reopening takes no reason', async () => {
            const set = (body: unknown) => call('POST', `/v1/threads/${T.luisDesk}/status`, P.desk, body);
            for (const status of ['resolved', 'archived', 7]) assert.deepEqual((await set({ status, reason: 'finished' })).json, { error: 'invalid_request', field: 'status' }, String(status));
            assert.deepEqual((await set({})).json, { error: 'invalid_request', field: 'status' });
            assert.deepEqual((await set({ status: 'closed' })).json, { error: 'invalid_request', field: 'reason' });
            assert.deepEqual((await set({ status: 'closed', reason: 'bored' })).json, { error: 'invalid_request', field: 'reason' });
            assert.deepEqual((await set({ status: 'open', reason: 'finished' })).json, { error: 'invalid_request', field: 'reason' });
            assert.equal((await open(P.desk, T.luisDesk)).json.thread.status, 'open', 'nothing changed');
        });
        await check('status: Dr. López closes Ana\'s conversation (not a fit): the clinic sees it closed with the reason, then the front desk reopens it', async () => {
            const r = await call('POST', `/v1/threads/${T.anaDesk}/status`, P.lopez, { status: 'closed', reason: 'not_a_fit' });
            assert.deepEqual([r.json.thread.status, r.json.thread.closeReason], ['closed', 'not_a_fit']);
            const theirs = await open(P.desk, T.anaDesk);
            assert.deepEqual([theirs.json.thread.status, theirs.json.thread.closeReason], ['closed', 'not_a_fit'], 'one conversation: the front desk sees what the doctor did');
            assert.deepEqual(theirs.json.events.filter((e: { kind: string }) => e.kind === 'closed').map((e: { reason: string }) => e.reason), ['not_a_fit']);
            const closed = (await call('GET', '/v1/threads?view=closed', P.lopez)).json.threads;
            assert.deepEqual(closed.map((t: { id: string }) => t.id), [T.anaDesk]);
            assert.ok(!(await call('GET', '/v1/threads?view=all', P.lopez)).json.threads.some((t: { id: string }) => t.id === T.anaDesk), 'closed is not in "all"');
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/status`, P.desk, { status: 'open' })).json.thread.status, 'open');
            const after = await open(P.desk, T.anaDesk);
            assert.deepEqual([after.json.thread.closeReason, after.json.events.map((e: { kind: string }) => e.kind).filter((k: string) => k === 'closed' || k === 'reopened')], [null, ['closed', 'reopened']]);
        });
        await check('status: is audited', async () => assert.ok((await audited('conversation.set_status')) >= 3));

        // ------------------------------------------------ taking a doctor off
        let beforeRemoval: string[] = [];
        await check('remove: the front desk takes Dr. López off Ana\'s care team; the conversation goes on without him', async () => {
            beforeRemoval = bodies(await open(P.lopez, T.anaDesk));
            const r = await removeDoctor(P.desk, T.anaDesk, L.lopez);
            assert.equal(r.status, 200);
            const him = r.json.thread.careTeam.find((m: { doctorId: string }) => m.doctorId === L.lopez);
            assert.ok(him.removedAt, 'marked removed, not deleted');
            assert.equal(r.json.thread.careTeam.find((m: { doctorId: string }) => m.doctorId === L.ruiz).removedAt, null);
            assert.equal((await removeDoctor(P.desk, T.anaDesk, L.lopez)).status, 200, 'taking him off twice does nothing');
        });
        await check('remove: off the care team he still reads everything, what is said afterwards included, and still answers (ADR 0022)', async () => {
            await say(P.ana, T.anaDesk, 'Is anyone still there? (selftest after removal)');
            await say(P.desk, T.anaDesk, 'Yes, we are. (selftest after removal)');
            const r = await open(P.lopez, T.anaDesk);
            assert.equal(r.status, 200);
            assert.ok(beforeRemoval.every((b) => bodies(r).includes(b)) && bodies(r).some((b) => b.includes('after removal')));
            assert.deepEqual([r.json.thread.me.role, r.json.thread.me.canRead, r.json.thread.me.canReply, r.json.thread.me.onCareTeam],
                ['doctor', true, true, false]);
        });
        await check('remove: a team note from him leaves him off the care team; the patient can still write', async () => {
            const note = await say(P.lopez, T.anaDesk, 'Noted. (selftest note after removal)', { teamOnly: true });
            assert.deepEqual([note.status, note.json.thread.me.onCareTeam], [201, false]);
            assert.equal((await say(P.ana, T.anaDesk, 'Thank you. (selftest after removal)')).status, 201);
        });
        await check('remove: he still reads Ana\'s summary', async () => {
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}/summary`, P.lopez)).status, 200);
        });
        await check('remove: Ana leaves his own patients and stays under all of them, not waiting on him', async () => {
            const list = (scope: string) => call('GET', `/v1/listings/${L.juarez}/patients?scope=${scope}`, P.lopez).then((r) => r.json.patients as { patient: { userId: string }; waitingOnMe: boolean; standing: { stage: string } }[]);
            assert.ok(!(await list('mine')).some((p) => p.patient.userId === P.ana));
            const row = (await list('all')).find((p) => p.patient.userId === P.ana)!;
            assert.equal(row.waitingOnMe, false);
        });
        await check('remove: the care team of the conversation shows both, he marked removed', async () => {
            const r = (await open(P.desk, T.anaDesk)).json;
            assert.deepEqual(r.thread.careTeam.map((m: { doctorId: string; removedAt: string | null }) => [m.doctorId, m.removedAt !== null]), [[L.lopez, true], [L.ruiz, false]]);
            assert.ok(r.events.some((e: { kind: string; doctorId: string }) => e.kind === 'disconnected' && e.doctorId === L.lopez));
        });
        await check('remove: he sees the conversation as it is now: closed after he left, and its latest message', async () => {
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/status`, P.desk, { status: 'closed', reason: 'not_a_fit' })).status, 200);
            const his = (await open(P.lopez, T.anaDesk)).json.thread;
            const theirs = (await open(P.desk, T.anaDesk)).json.thread;
            assert.deepEqual([his.status, his.closeReason, his.lastMessageAt], ['closed', 'not_a_fit', theirs.lastMessageAt]);
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/status`, P.desk, { status: 'open' })).status, 200);
        });
        await check('remove: a patient cannot take a doctor off (403), nor can another clinic (404); nobody off who is not on it', async () => {
            assert.deepEqual((await removeDoctor(P.ana, T.anaDesk, L.ruiz)).json, { error: 'cannot_disconnect' });
            assert.equal((await removeDoctor(P.tijuana, T.anaDesk, L.ruiz)).status, 404);
            assert.deepEqual((await removeDoctor(P.desk, T.luisDesk, L.lopez)).json, { error: 'cannot_disconnect' }, 'López was never on Luis\'s');
        });

        // ------------------------------------------------ bringing him back
        await check('re-add: adding him again restores everything: "readded", he reads what he missed and writes', async () => {
            const r = await addDoctor(P.desk, T.anaDesk, L.lopez);
            assert.deepEqual([r.status, r.json.result], [200, 'readded']);
            assert.equal(r.json.thread.careTeam.find((m: { doctorId: string }) => m.doctorId === L.lopez).removedAt, null);
            const back = await open(P.lopez, T.anaDesk);
            assert.ok(bodies(back).some((b) => b.includes('after removal')), 'what was said while he was off is there');
            assert.deepEqual([back.json.thread.me.canReply, back.json.thread.me.onCareTeam], [true, true]);
            assert.equal((await say(P.lopez, T.anaDesk, 'I am back on your case. (selftest)')).status, 201);
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}/summary`, P.lopez)).status, 200, 'the summary is his again');
        });
        await check('re-add: he can take himself off, and a colleague cannot do it for him', async () => {
            assert.deepEqual((await removeDoctor(P.ruiz, T.anaDesk, L.lopez)).json, { error: 'cannot_disconnect' });
            const r = await removeDoctor(P.lopez, T.anaDesk, L.lopez);
            assert.equal(r.status, 200);
            assert.ok(r.json.thread.careTeam.find((m: { doctorId: string }) => m.doctorId === L.lopez).removedAt);
            const event = (await open(P.desk, T.anaDesk)).json.events.filter((e: { kind: string }) => e.kind === 'disconnected').at(-1);
            assert.equal(event.byDoctor, true, 'the events tell stepping off from being taken off');
        });
        await check('step off: writing to the patient puts him back on the care team ("reconnected", by himself); he steps off again', async () => {
            const r = await say(P.lopez, T.anaDesk, 'One more thing about your X-ray. (selftest)');
            assert.deepEqual([r.status, r.json.thread.me.onCareTeam], [201, true]);
            const back = (await open(P.desk, T.anaDesk)).json.events.filter((e: { doctorId: string }) => e.doctorId === L.lopez).at(-1);
            assert.deepEqual([back.kind, back.byMe], ['reconnected', false]);
            assert.equal((await removeDoctor(P.lopez, T.anaDesk, L.lopez)).status, 200);
        });
        await check('remove: is audited', async () => assert.ok((await audited('conversation.disconnect_doctor')) >= 3));
    } finally {
        server.close();
        await admin.end();
    }
}
