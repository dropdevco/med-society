// Self-test for what a message tells whom: the patient isn't told about closing and
// never loses a thread; "from Dr. X's page" must name a doctor at that clinic; colleagues
// see which of them wrote while the patient sees only the clinic; team notes the patient
// never sees; mentions say whom the patient waits on; taking a message back (ADR 0020).
// Runs after the doctors and patients checks: Luis's conversation at Juárez has Dra. Ruiz
// on its care team and the front desk owes him a reply.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Db } from './db.js';
import { L, P, endAsks, startApp, type Check } from './selftest-helpers.js';

const T = {
    luisDesk: 'a0000000-0000-4000-8000-000000000003',
    anaDesk: 'a0000000-0000-4000-8000-000000000001',
};
interface Msg { id: string; seq: number; body: string | null; mine: boolean; teamOnly: boolean; takenBack: boolean; takeBackUntil: string | null; mentions: string[]; senderDoctorId: string | null }

export async function messageChecks(db: Db, check: Check): Promise<void> {
    const { call, close } = await startApp(db);
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const say = (who: string, thread: string, body: string, extra: Record<string, unknown> = {}) =>
        call('POST', `/v1/threads/${thread}/messages`, who, { body, clientId: randomUUID(), ...extra });
    const thread = async (who: string, id: string) => (await call('GET', `/v1/threads/${id}`, who)).json.thread;
    const messages = async (who: string, id: string) => (await call('GET', `/v1/threads/${id}`, who)).json.messages as Msg[];

    try {
        // ------------------------------------------------ the patient isn't told about closing
        await check('patient: Tijuana closes Ana\'s thread; she still has it and sees nothing of it: open, no reason, no event', async () => {
            const owner = await call('GET', `/v1/threads?listing=${L.tijuana}&view=all`, P.tijuana);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const ana = owner.json.threads.find((t: any) => t.patient.userId === P.ana);
            assert.equal((await call('POST', `/v1/threads/${ana.id}/status`, P.tijuana, { status: 'closed', reason: 'not_a_fit' })).status, 200);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok((await call('GET', '/v1/threads?view=all', P.ana)).json.threads.some((t: any) => t.id === ana.id && t.status === 'open' && t.closeReason === null), 'closed thread left her list, or told her');
            const hers = await call('GET', `/v1/threads/${ana.id}`, P.ana);
            assert.deepEqual([hers.json.thread.status, hers.json.thread.closeReason, hers.json.thread.quiet, hers.json.thread.askedOf, hers.json.thread.urgent], ['open', null, null, [], false]);
            assert.ok(hers.json.events.every((e: { kind: string }) => !['closed', 'reopened', 'flagged', 'unflagged'].includes(e.kind)));
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(!(await call('GET', '/v1/threads?view=closed', P.ana)).json.threads.some((t: any) => t.id === ana.id), 'her own conversations are never in "closed"');
            // The clinic's side: closed with its reason, in its own "closed" view, not in "all".
            const theirs = await call('GET', `/v1/threads/${ana.id}`, P.tijuana);
            assert.deepEqual([theirs.json.thread.status, theirs.json.thread.closeReason], ['closed', 'not_a_fit']);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok((await call('GET', `/v1/threads?listing=${L.tijuana}&view=closed`, P.tijuana)).json.threads.some((t: any) => t.id === ana.id));
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(!(await call('GET', `/v1/threads?listing=${L.tijuana}&view=all`, P.tijuana)).json.threads.some((t: any) => t.id === ana.id));
            assert.deepEqual(theirs.json.events.filter((e: { kind: string }) => e.kind === 'closed').map((e: { reason: string }) => e.reason), ['not_a_fit']);
            // She writes again: it reopens for the clinic, and she is told nothing.
            await call('POST', `/v1/threads/${ana.id}/messages`, P.ana, { body: 'Any news?', clientId: randomUUID() });
            const after = await call('GET', `/v1/threads/${ana.id}`, P.ana);
            assert.ok(after.json.events.every((e: { kind: string }) => e.kind !== 'reopened'));
            const reopened = await call('GET', `/v1/threads/${ana.id}`, P.tijuana);
            assert.deepEqual([reopened.json.thread.status, reopened.json.thread.closeReason, reopened.json.thread.needsReply], ['open', null, true]);
            assert.deepEqual(reopened.json.events.map((e: { kind: string }) => e.kind).filter((k: string) => k === 'closed' || k === 'reopened'), ['closed', 'reopened']);
            // The overview is the clinic's, not hers.
            assert.equal((await call('GET', `/v1/listings/${L.tijuana}/patients/${P.ana}`, P.ana)).status, 404);
        });

        await check('patient: a closed (finished) thread reads as open to her, and the clinic keeps its "closed" pile', async () => {
            const owner = await call('GET', `/v1/threads?listing=${L.tijuana}&view=all`, P.tijuana);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const ana = owner.json.threads.find((t: any) => t.patient.userId === P.ana);
            const closed = await call('POST', `/v1/threads/${ana.id}/status`, P.tijuana, { status: 'closed', reason: 'finished' });
            assert.deepEqual([closed.json.thread.status, closed.json.thread.closeReason], ['closed', 'finished']);
            const hers = (await call('GET', `/v1/threads/${ana.id}`, P.ana)).json;
            assert.equal(hers.thread.status, 'open');
            assert.ok(hers.events.every((e: { kind: string }) => e.kind !== 'closed'), 'she was told it was closed');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok((await call('GET', '/v1/threads?view=all', P.ana)).json.threads.some((t: any) => t.id === ana.id && t.status === 'open'));
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok((await call('GET', `/v1/threads?listing=${L.tijuana}&view=closed`, P.tijuana)).json.threads.some((t: any) => t.id === ana.id), 'the clinic keeps its pile');
            assert.equal((await call('GET', '/v1/threads?view=resolved', P.tijuana)).status, 400, 'there is no "resolved" view');
        });

        await check('waiting: counted from her first unanswered message; writing again doesn\'t restart it; a reply ends it', async () => {
            const owner = await call('GET', `/v1/threads?listing=${L.tijuana}&view=closed`, P.tijuana);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const id = owner.json.threads.find((t: any) => t.patient.userId === P.ana).id;
            await call('POST', `/v1/threads/${id}/messages`, P.tijuana, { body: 'We open at 9.', clientId: randomUUID() });
            const answered = (await call('GET', `/v1/threads/${id}`, P.ana)).json.thread;
            assert.deepEqual([answered.needsReply, answered.waitingSince], [false, null]);
            const first = await call('POST', `/v1/threads/${id}/messages`, P.ana, { body: 'And on Saturdays?', clientId: randomUUID() });
            await new Promise((ok) => setTimeout(ok, 20));
            await call('POST', `/v1/threads/${id}/messages`, P.ana, { body: 'Hello?', clientId: randomUUID() });
            const waiting = (await call('GET', `/v1/threads/${id}`, P.ana)).json.thread;
            assert.deepEqual([waiting.needsReply, waiting.waitingSince], [true, first.json.message.createdAt]);
            assert.equal((await call('GET', `/v1/threads/${id}`, P.tijuana)).json.thread.waitingSince, first.json.message.createdAt);
            await call('POST', `/v1/threads/${id}/messages`, P.tijuana, { body: 'Saturdays until 1.', clientId: randomUUID() });
            assert.equal((await call('GET', `/v1/threads/${id}`, P.ana)).json.thread.waitingSince, null);
        });

        await check('waiting: a patient the clinic closed without answering is still waiting, to her', async () => {
            const owner = await call('GET', `/v1/threads?listing=${L.tijuana}&view=all`, P.tijuana);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const id = owner.json.threads.find((t: any) => t.patient.userId === P.ana).id;
            const asked = await call('POST', `/v1/threads/${id}/messages`, P.ana, { body: 'Is anyone there?', clientId: randomUUID() });
            for (const reason of ['finished', 'not_a_fit']) {
                assert.equal((await call('POST', `/v1/threads/${id}/status`, P.tijuana, { status: 'closed', reason })).status, 200);
                const hers = (await call('GET', `/v1/threads/${id}`, P.ana)).json.thread;
                assert.deepEqual([hers.status, hers.needsReply, hers.waitingSince], ['open', true, asked.json.message.createdAt], `after ${reason}`);
                // For the clinic a closed thread owes nothing.
                assert.equal((await call('GET', `/v1/threads/${id}`, P.tijuana)).json.thread.needsReply, false);
            }
            await call('POST', `/v1/threads/${id}/messages`, P.tijuana, { body: 'Yes, sorry for the wait.', clientId: randomUUID() });
            assert.equal((await call('GET', `/v1/threads/${id}`, P.ana)).json.thread.needsReply, false);
            const mine = (await call('GET', `/v1/threads/${id}`, P.tijuana)).json.thread;
            assert.equal(mine.status, 'closed', 'a clinic reply does not reopen what it closed');
        });

        await check('search: the name can travel in a header instead of the address', async () => {
            const byHeader = (await call('GET', '/v1/threads', P.desk, undefined, { 'x-search': encodeURIComponent('prúeba') })).json.threads;
            assert.ok(byHeader.length >= 1 && byHeader.every((t: { patient: { name: string } }) => t.patient.name === 'Ana Prueba'));
            const list = (await call('GET', `/v1/listings/${L.juarez}/patients`, P.desk, undefined, { 'x-search': 'LUIS' })).json;
            assert.deepEqual(list.patients.map((p: { patient: { name: string } }) => p.patient.name), ['Luis Ejemplo']);
            assert.equal((await call('GET', '/v1/threads', P.desk, undefined, { 'x-search': '%E0%A4%A' })).json.field, 'q', 'a broken header is a 400');
        });

        await check('first message: "from Dr. X\'s page" must name a doctor at that clinic', async () => {
            const soto = 'd1000000-0000-4000-8000-000000000003';
            const r = await call('POST', '/v1/threads', P.luis, { listingId: L.juarez, displayName: 'Luis Ejemplo', body: 'Hola', clientId: randomUUID(), aboutDoctorId: soto });
            assert.deepEqual([r.status, r.json.field], [400, 'aboutDoctorId']);
        });

        // ------------------------------------------------ who wrote, inside the clinic
        await check('names: colleagues see which of them wrote; the patient sees only the clinic (and which doctor, by id)', async () => {
            const sent = await say(P.desk, T.luisDesk, 'Yes, Saturdays until noon.');
            assert.equal(sent.json.message.senderName, 'Sofía Demo');
            const owner = (await call('GET', `/v1/threads/${T.luisDesk}`, P.owner)).json;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.equal(owner.messages.find((m: any) => m.id === sent.json.message.id).senderName, 'Sofía Demo');
            assert.equal(owner.thread.lastMessage.senderName, 'Sofía Demo');
            const luis = (await call('GET', `/v1/threads/${T.luisDesk}`, P.luis)).json;
            assert.ok(!JSON.stringify(luis).includes('Sofía'), 'the patient saw a staff name');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(luis.messages.every((m: any) => m.senderName === null));
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(luis.messages.some((m: any) => m.senderDoctorId === L.ruiz), 'Dra. Ruiz\'s message carries her listing id');
            assert.equal(luis.thread.lastMessage.senderName, null);
        });

        // ------------------------------------------------ team notes
        let note = '';
        let luisBefore: { unread: number | null; lastMessageAt: string; lastClinicMessageAt: string | null; needsReply: boolean } | undefined;
        await check('team note: the clinic writes one; it does not change whether a reply is owed, nor the conversation\'s times', async () => {
            await say(P.luis, T.luisDesk, 'Is there a discount for cash? (selftest note)');
            const was = await thread(P.desk, T.luisDesk);
            const hers = (await call('GET', '/v1/threads', P.luis)).json.threads.find((t: { id: string }) => t.id === T.luisDesk);
            luisBefore = { unread: hers.unread, lastMessageAt: was.lastMessageAt, lastClinicMessageAt: was.lastClinicMessageAt, needsReply: was.needsReply };
            assert.equal(was.needsReply, true);
            const r = await say(P.ruiz, T.luisDesk, 'Dra. Ruiz to the front desk: please quote cash prices. (selftest team note)', { teamOnly: true, mentions: [L.juarez] });
            assert.equal(r.status, 201);
            note = r.json.message.id;
            assert.deepEqual([r.json.message.teamOnly, r.json.message.mentions, r.json.message.senderDoctorId], [true, [L.juarez], L.ruiz]);
            const now = await thread(P.desk, T.luisDesk);
            assert.deepEqual([now.needsReply, now.lastMessageAt, now.lastClinicMessageAt], [true, was.lastMessageAt, was.lastClinicMessageAt]);
            assert.ok((await call('GET', '/v1/threads?view=needs_reply', P.desk)).json.threads.some((t: { id: string }) => t.id === T.luisDesk), 'still on the front desk\'s plate');
        });
        await check('team note: the clinic side reads it, as a note, in its history, the list preview and by polling', async () => {
            for (const who of [P.desk, P.owner, P.ruiz]) {
                const mine = (await messages(who, T.luisDesk)).find((m) => m.id === note);
                assert.ok(mine?.teamOnly && mine.body?.includes('quote cash prices'), `missing for ${who}`);
                const poll = (await call('GET', `/v1/threads/${T.luisDesk}/messages?after=0`, who)).json.messages as Msg[];
                assert.ok(poll.some((m) => m.id === note));
            }
            const listed = (await call('GET', '/v1/threads', P.owner)).json.threads.find((t: { id: string }) => t.id === T.luisDesk);
            assert.deepEqual([listed.lastMessage.teamOnly, listed.lastMessage.preview.includes('cash prices')], [true, true]);
        });
        await check('team note: the patient never sees it: not in the conversation, a poll, the preview, her unread or the menu count', async () => {
            const open = await call('GET', `/v1/threads/${T.luisDesk}`, P.luis);
            assert.ok(!JSON.stringify(open.json).includes('cash prices') && !(open.json.messages as Msg[]).some((m) => m.id === note || m.teamOnly));
            const poll = await call('GET', `/v1/threads/${T.luisDesk}/messages?after=0`, P.luis);
            assert.ok(!JSON.stringify(poll.json).includes('cash prices'));
            const list = await call('GET', '/v1/threads?limit=100', P.luis);
            assert.ok(!JSON.stringify(list.json).includes('cash prices'));
            const hers = list.json.threads.find((t: { id: string }) => t.id === T.luisDesk);
            assert.deepEqual([hers.unread, hers.lastMessage.teamOnly, hers.lastMessage.mine], [luisBefore!.unread, false, true], 'her last message is still hers');
            assert.equal((await call('GET', '/v1/unread', P.luis)).json.threads, list.json.threads.filter((t: { unread: number | null }) => (t.unread ?? 0) > 0).length);
            assert.equal(hers.needsReply, true, 'she still waits for an answer');
        });
        await check('team note: only the clinic side can send one: a patient\'s is a 400, and "teamOnly" must be true or false', async () => {
            assert.deepEqual((await say(P.luis, T.luisDesk, 'Secret? (selftest)', { teamOnly: true })).json, { error: 'invalid_request', field: 'teamOnly' });
            assert.deepEqual((await say(P.desk, T.luisDesk, 'x', { teamOnly: 'yes' })).json, { error: 'invalid_request', field: 'teamOnly' });
            assert.ok(!(await messages(P.luis, T.luisDesk)).some((m) => m.body?.includes('Secret?')));
        });
        await check('team note: a doctor at the clinic on no care team writes one, and stays off the care team (ADR 0022)', async () => {
            const r = await say(P.lopez, T.luisDesk, 'I can see him Friday. (selftest note)', { teamOnly: true });
            assert.deepEqual([r.status, r.json.message.teamOnly, r.json.thread.me.onCareTeam], [201, true, false]);
            assert.ok(!(await messages(P.luis, T.luisDesk)).some((m) => m.body?.includes('see him Friday')), 'Luis never sees it');
            // The checks after this one expect none of it.
            await admin.query('delete from messaging.messages where id = $1', [r.json.message.id]);
        });

        // ------------------------------------------------ mentions
        await check('mentions: a patient may ask for the listing itself or for doctors on the care team, not for anyone else (400)', async () => {
            const ok = await say(P.luis, T.luisDesk, 'Could the front desk answer me? (selftest mention)', { mentions: [L.juarez] });
            assert.deepEqual([ok.status, ok.json.message.mentions], [201, [L.juarez]]);
            for (const bad of [[L.lopez], [L.soto], [randomUUID()], ['nope'], [L.ruiz, L.lopez], 'ruiz', Array.from({ length: 11 }, () => randomUUID())]) {
                const r = await say(P.luis, T.luisDesk, 'x', { mentions: bad });
                assert.deepEqual([r.status, r.json], [400, { error: 'invalid_request', field: 'mentions' }], JSON.stringify(bad));
            }
        });
        await check('mentions: a doctor taken off the care team can no longer be asked for; asking for one twice counts once', async () => {
            assert.deepEqual((await say(P.ana, T.anaDesk, 'x', { mentions: [L.lopez] })).json, { error: 'invalid_request', field: 'mentions' });
            const r = await say(P.ana, T.anaDesk, 'Dra. Ruiz, one more question. (selftest mention)', { mentions: [L.ruiz, L.ruiz] });
            assert.deepEqual([r.status, r.json.message.mentions], [201, [L.ruiz]]);
        });
        await check('mentions: the clinic answers; asking for Dra. Ruiz then puts the wait on her, not on the front desk', async () => {
            await endAsks(call, T.luisDesk, P.desk); // the team note's ask to the front desk stands until marked done
            assert.equal((await say(P.desk, T.luisDesk, 'Of course. (selftest mention)')).status, 201);
            const answered = await thread(P.desk, T.luisDesk);
            assert.deepEqual([answered.needsReply, answered.waitingOn], [false, []]);
            const asked = await say(P.luis, T.luisDesk, 'Dra. Ruiz, what do you think? (selftest mention)', { mentions: [L.ruiz] });
            assert.equal(asked.status, 201);
            const waiting = await thread(P.desk, T.luisDesk);
            assert.deepEqual([waiting.needsReply, waiting.waitingOn], [true, [L.ruiz]]);
            assert.deepEqual((await call('GET', '/v1/threads?view=needs_reply', P.desk)).json.threads.map((t: { id: string }) => t.id).filter((id: string) => id === T.luisDesk), [],
                'not on the front desk\'s plate');
            assert.ok((await call('GET', '/v1/threads?view=needs_reply', P.ruiz)).json.threads.some((t: { id: string }) => t.id === T.luisDesk));
            assert.deepEqual((await thread(P.luis, T.luisDesk)).waitingOn, [], 'the patient is not shown whom');
        });
        await check('mentions: asking for both adds up; the answer of anyone on the clinic side ends the wait', async () => {
            await say(P.luis, T.luisDesk, 'And the front desk too. (selftest mention)', { mentions: [L.juarez] });
            assert.deepEqual((await thread(P.desk, T.luisDesk)).waitingOn, [L.juarez, L.ruiz]);
            const clinic = await say(P.desk, T.luisDesk, 'Dra. Ruiz, please answer him. (selftest mention)', { mentions: [L.ruiz] });
            assert.deepEqual(clinic.json.message.mentions, [L.ruiz], 'the clinic can mention a colleague too');
            assert.deepEqual([clinic.json.thread.needsReply, clinic.json.thread.waitingOn], [false, []]);
        });

        // ------------------------------------------------ taking a message back
        await check('take back: the writer takes their own message back; everyone sees "removed", with no words', async () => {
            const sent = await say(P.luis, T.luisDesk, 'Wrong clinic, sorry! (selftest take back)');
            const id = sent.json.message.id as string;
            assert.ok(sent.json.message.takeBackUntil, 'the writer is told until when');
            const r = await call('POST', `/v1/messages/${id}/take-back`, P.luis);
            assert.equal(r.status, 200);
            assert.deepEqual([r.json.message.id, r.json.message.body, r.json.message.takenBack, r.json.message.takeBackUntil], [id, null, true, null]);
            for (const who of [P.luis, P.desk, P.owner, P.ruiz]) {
                const m = (await messages(who, T.luisDesk)).find((x) => x.id === id)!;
                assert.deepEqual([m.body, m.takenBack], [null, true], `as ${who}`);
                assert.ok(!JSON.stringify(await call('GET', `/v1/threads/${T.luisDesk}`, who)).includes('Wrong clinic'));
            }
            const last = (await call('GET', '/v1/threads', P.desk)).json.threads.find((t: { id: string }) => t.id === T.luisDesk).lastMessage;
            assert.deepEqual([last.takenBack, last.preview], [true, null]);
        });
        await check('take back: an open screen is told by polling, even for a message older than the one it asked after', async () => {
            const mine = (await messages(P.luis, T.luisDesk));
            const sent = (await say(P.luis, T.luisDesk, 'Oops (selftest take back)')).json.message as Msg;
            const later = await say(P.desk, T.luisDesk, 'No problem. (selftest take back)');
            assert.equal((await call('POST', `/v1/messages/${sent.id}/take-back`, P.luis)).status, 200);
            const poll = (await call('GET', `/v1/threads/${T.luisDesk}/messages?after=${later.json.message.seq}`, P.desk)).json.messages as Msg[];
            assert.deepEqual(poll.filter((m) => m.id === sent.id).map((m) => [m.takenBack, m.body]), [[true, null]]);
            assert.ok(mine.length > 0);
        });
        await check('take back: only your own message: someone else\'s, a made-up one and a badly written id are a 404', async () => {
            const luisMsg = (await messages(P.luis, T.luisDesk)).filter((m) => m.mine && !m.takenBack).at(-1)!;
            assert.equal((await call('POST', `/v1/messages/${luisMsg.id}/take-back`, P.desk)).status, 404, 'the front desk took back the patient\'s');
            assert.equal((await call('POST', `/v1/messages/${luisMsg.id}/take-back`, P.ruiz)).status, 404);
            assert.equal((await call('POST', `/v1/messages/${luisMsg.id}/take-back`, P.ana)).status, 404, 'another patient');
            const deskMsg = (await messages(P.desk, T.luisDesk)).filter((m) => m.mine && !m.takenBack).at(-1)!;
            assert.equal((await call('POST', `/v1/messages/${deskMsg.id}/take-back`, P.luis)).status, 404, 'the patient took back the clinic\'s');
            assert.equal((await call('POST', `/v1/messages/${deskMsg.id}/take-back`, P.owner)).status, 404, 'a colleague took back the front desk\'s');
            assert.equal((await call('POST', `/v1/messages/${randomUUID()}/take-back`, P.luis)).status, 404);
            assert.equal((await call('POST', '/v1/messages/nope/take-back', P.luis)).status, 404);
            assert.equal((await call('POST', `/v1/messages/${deskMsg.id}/take-back`)).status, 401);
            assert.equal((await messages(P.luis, T.luisDesk)).find((m) => m.id === luisMsg.id)!.takenBack, false, 'nothing changed');
            // Others never get a "take back until" on a message that isn't theirs.
            assert.ok((await messages(P.desk, T.luisDesk)).filter((m) => !m.mine).every((m) => m.takeBackUntil === null));
        });
        await check('take back: twice does nothing more; a team note can be taken back by its writer, and colleagues see it removed', async () => {
            const n = (await say(P.ruiz, T.luisDesk, 'Wrong thread (selftest team note take back)', { teamOnly: true })).json.message.id as string;
            assert.equal((await call('POST', `/v1/messages/${n}/take-back`, P.ruiz)).status, 200);
            const again = await call('POST', `/v1/messages/${n}/take-back`, P.ruiz);
            assert.deepEqual([again.status, again.json.message.takenBack], [200, true]);
            assert.deepEqual((await messages(P.desk, T.luisDesk)).filter((m) => m.id === n).map((m) => [m.teamOnly, m.takenBack, m.body]), [[true, true, null]]);
        });
        await check('take back: after 10 minutes it is a 409 "too_late" and the message stays', async () => {
            const sent = (await say(P.luis, T.luisDesk, 'Not this one (selftest take back)')).json.message as Msg;
            await admin.query(`update messaging.messages set created_at = now() - interval '11 minutes' where id = $1`, [sent.id]);
            const r = await call('POST', `/v1/messages/${sent.id}/take-back`, P.luis);
            assert.deepEqual([r.status, r.json], [409, { error: 'too_late' }]);
            assert.equal((await messages(P.desk, T.luisDesk)).find((m) => m.id === sent.id)!.body, 'Not this one (selftest take back)');
            const hers = (await messages(P.luis, T.luisDesk)).find((m) => m.id === sent.id)!;
            assert.deepEqual([hers.takenBack, hers.takeBackUntil !== null], [false, true]);
        });
        await check('take back: the words are kept out of the API\'s reach, and the take-back is audited', async () => {
            const kept = await admin.query<{ body: string }>('select body from messaging.taken_back_messages');
            assert.ok(kept.rows.some((r) => r.body.includes('Wrong clinic')), 'kept where the API cannot read it');
            const n = Number((await admin.query<{ n: string }>(`select count(*) n from messaging.audit_log where action = 'message.take_back'`)).rows[0]?.n);
            assert.ok(n >= 3);
            assert.ok(!JSON.stringify((await admin.query(`select * from messaging.audit_log where action = 'message.take_back'`)).rows).includes('Wrong clinic'));
        });
        // ------------------------------------------------ what a take-back or a removal does to the wait
        await check('take back: the clinic\'s only answer taken back leaves the patient waiting again', async () => {
            await say(P.luis, T.luisDesk, 'Are you open on Sunday? (selftest wait)');
            const answer = (await say(P.desk, T.luisDesk, 'Yes (selftest wait)')).json.message as Msg;
            assert.equal((await thread(P.desk, T.luisDesk)).needsReply, false);
            assert.equal((await call('POST', `/v1/messages/${answer.id}/take-back`, P.desk)).status, 200);
            assert.equal((await thread(P.desk, T.luisDesk)).needsReply, true, 'the clinic owes the reply again');
            const his = await thread(P.luis, T.luisDesk);
            assert.ok(his.needsReply && his.waitingSince !== null, 'he is shown as waiting again');
        });
        await check('a patient waiting on a doctor who is then taken off waits on the front desk again', async () => {
            await say(P.luis, T.luisDesk, 'Dra. Ruiz, one question (selftest wait)', { mentions: [L.ruiz] });
            assert.deepEqual((await thread(P.desk, T.luisDesk)).waitingOn, [L.ruiz]);
            assert.equal((await call('POST', `/v1/threads/${T.luisDesk}/care-team/remove`, P.desk, { doctorId: L.ruiz })).status, 200);
            assert.deepEqual((await thread(P.desk, T.luisDesk)).waitingOn, [L.juarez]);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok((await call('GET', '/v1/threads?view=needs_reply', P.desk)).json.threads.some((t: any) => t.id === T.luisDesk), 'in the front desk\'s queue');
            // Taken off, Dra. Ruiz still sees the conversation as it is, as a doctor at the clinic: it waits on the front desk.
            const hers = await thread(P.ruiz, T.luisDesk);
            assert.deepEqual([hers.me.onCareTeam, hers.needsReply, hers.waitingOn], [false, true, [L.juarez]]);
            // Back on the care team, as the checks after this one expect.
            assert.equal((await call('POST', `/v1/threads/${T.luisDesk}/care-team`, P.desk, { doctorId: L.ruiz })).json.result, 'readded');
        });
    } finally {
        close();
        await admin.end();
    }
}
