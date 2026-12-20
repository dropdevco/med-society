// Self-test for how the clinic keeps its inbox (ADR 0021): a conversation is open or
// closed (finished, not a good fit), how long the patient has been quiet, the colleagues'
// asks that make a front-desk to-do, and the urgent flag on a patient's message. The
// patient is told none of it. The alerts an urgent flag sends are in selftest-alerts.ts.
// Runs last, on the state the other files leave: Dra. Ruiz and Dr. López on Luis's care
// team at Juárez (López off Ana's), Luis writing to Dra. Soto's own listing and to Tijuana.
// It brings the conversations it uses back to a known state first, and ends with them open.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Db } from './db.js';
import { rateLimiter } from './limits.js';
import { closeQuiet } from './sweep.js';
import { L, P, endAsks, startApp, type Check } from './selftest-helpers.js';

const T = {
    anaDesk: 'a0000000-0000-4000-8000-000000000001',
    luisDesk: 'a0000000-0000-4000-8000-000000000003',
    luisSoto: 'a0000000-0000-4000-8000-000000000005',
};

interface Ask { listingId: string; since: string; byDoctorId: string | null }
interface Msg { id: string; seq: number; side: string; body: string | null; flaggedAt: string | null; createdAt: string; takenBack: boolean }

export async function workflowChecks(db: Db, check: Check): Promise<void> {
    const { call, patients, close } = await startApp(db, { sendLimiter: rateLimiter(10_000, 60_000), writeLimiter: rateLimiter(10_000, 60_000) });
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });

    const say = (who: string, thread: string, body: string, extra: Record<string, unknown> = {}) =>
        call('POST', `/v1/threads/${thread}/messages`, who, { body, clientId: randomUUID(), ...extra });
    const thread = async (who: string, id: string) => (await call('GET', `/v1/threads/${id}`, who)).json.thread;
    const open = (who: string, id: string) => call('GET', `/v1/threads/${id}`, who);
    const ids = async (who: string, query: string) => ((await call('GET', `/v1/threads${query}`, who)).json.threads as { id: string }[]).map((t) => t.id);
    const status = (who: string | undefined, id: string, body: unknown) => call('POST', `/v1/threads/${id}/status`, who, body);
    const flag = (who: string | undefined, message: string, urgent: unknown) => call('POST', `/v1/messages/${message}/flag`, who, { urgent });
    const kindsOf = async (who: string, id: string, kind: string) =>
        ((await open(who, id)).json.events as { kind: string }[]).filter((e) => e.kind === kind);
    /** The patients list's row for one patient, as that person. */
    const rowOf = async (listing: string, who: string, patient: string, query = '') =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (await patients(listing, who, query)).json.patients.find((p: any) => p.patient.userId === patient);
    const askedOf = async (who: string, id: string) => ((await thread(who, id)).askedOf as Ask[]).map((a) => [a.listingId, a.byDoctorId]);
    /** What happened to one message's flag, oldest first: ["flagged", "unflagged", ...]. */
    const flagEvents = async (who: string, id: string, message: string) =>
        ((await open(who, id)).json.events as { kind: string; messageId?: string }[]).filter((e) => e.messageId === message).map((e) => e.kind);
    const audited = async (action: string) =>
        Number((await admin.query<{ n: string }>('select count(*) n from messaging.audit_log where action = $1', [action])).rows[0]?.n);
    /** Move a whole conversation back in time, as if it all happened `days` earlier. */
    const backdate = async (id: string, days: number) => {
        await admin.query(`update messaging.messages set created_at = created_at - make_interval(days => $2) where conversation_id = $1`, [id, days]);
        await admin.query(
            `update messaging.conversations set last_patient_message_at = last_patient_message_at - make_interval(days => $2),
                    last_clinic_message_at = last_clinic_message_at - make_interval(days => $2) where id = $1`, [id, days]);
    };
    /** Luis's conversation at Juárez: open, nobody waiting, nobody asked (open asks marked done); Dra. Ruiz and Dr. López on it. */
    const settle = async () => {
        await status(P.desk, T.luisDesk, { status: 'open' });
        for (const doctor of [L.ruiz, L.lopez]) {
            const team = (await thread(P.desk, T.luisDesk)).careTeam as { doctorId: string; removedAt: string | null }[];
            if (!team.some((m) => m.doctorId === doctor && m.removedAt === null)) {
                assert.equal((await call('POST', `/v1/threads/${T.luisDesk}/care-team`, P.desk, { doctorId: doctor })).status, 200);
            }
        }
        for (const who of [P.desk, P.ruiz, P.lopez, P.desk]) assert.equal((await say(who, T.luisDesk, 'Noted. (selftest workflow)')).status, 201);
        await endAsks(call, T.luisDesk, P.desk); // writing does not end an ask: each is marked done by the person asked
        assert.deepEqual(await askedOf(P.desk, T.luisDesk), []);
    };
    /** A new patient message from Luis at Juárez, returning its id. */
    const luisWrites = async (text: string) => (await say(P.luis, T.luisDesk, `${text} (selftest workflow)`)).json.message.id as string;

    try {
        // ------------------------------------------------ the patient has been quiet
        await check('quiet: when the clinic wrote last, the clinic side sees since when and how many days; the patient never does', async () => {
            await settle();
            for (const who of [P.desk, P.owner, P.ruiz, P.lopez]) {
                const t = await thread(who, T.luisDesk);
                assert.deepEqual([t.quiet.days, t.quiet.followUp, t.quiet.noResponse, t.quiet.since], [0, false, false, t.lastClinicMessageAt], who);
            }
            const hers = await thread(P.luis, T.luisDesk);
            assert.equal(hers.quiet, null);
            assert.ok(!JSON.stringify((await call('GET', '/v1/threads?limit=100', P.luis)).json).includes('followUp'), 'the patient\'s inbox mentions a follow-up');
            // The patient wrote last: the clinic owes the reply, nobody is "quiet".
            await luisWrites('Thank you');
            assert.equal((await thread(P.desk, T.luisDesk)).quiet, null);
            await say(P.desk, T.luisDesk, 'You are welcome. (selftest workflow)');
        });
        await check('quiet: 2 days is still waiting; at 3 days the clinic is offered a follow-up; at 7 days it is "no response"', async () => {
            await backdate(T.luisDesk, 2);
            let t = await thread(P.desk, T.luisDesk);
            assert.deepEqual([t.quiet.days, t.quiet.followUp, t.quiet.noResponse], [2, false, false]);
            let row = await rowOf(L.juarez, P.desk, P.luis);
            assert.deepEqual(row.standing.stage === 'waiting_on_patient' && [row.standing.stage, row.standing.followUp], ['waiting_on_patient', false]);

            await backdate(T.luisDesk, 1);
            t = await thread(P.desk, T.luisDesk);
            assert.deepEqual([t.quiet.days, t.quiet.followUp, t.quiet.noResponse], [3, true, false]);
            row = await rowOf(L.juarez, P.ruiz, P.luis);
            assert.deepEqual([row.standing.stage, row.standing.followUp], ['waiting_on_patient', true]);
            assert.equal(await rowOf(L.juarez, P.desk, P.luis, '?filter=no_response'), undefined, 'not yet');

            await backdate(T.luisDesk, 3);
            t = await thread(P.owner, T.luisDesk);
            assert.deepEqual([t.quiet.days, t.quiet.followUp, t.quiet.noResponse], [6, true, false], 'six days is still a follow-up');
            await backdate(T.luisDesk, 1);
            for (const who of [P.desk, P.owner, P.ruiz, P.lopez]) {
                t = await thread(who, T.luisDesk);
                assert.deepEqual([t.quiet.days, t.quiet.followUp, t.quiet.noResponse], [7, true, true], who);
            }
            row = await rowOf(L.juarez, P.desk, P.luis);
            assert.deepEqual([row.standing.stage, 'followUp' in row.standing], ['no_response', false]);
            const none = await patients(L.juarez, P.desk, '?filter=no_response');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.deepEqual(none.json.patients.map((p: any) => p.patient.userId), [P.luis]);
            assert.equal(none.json.counts.no_response, 1);
            assert.ok(await rowOf(L.juarez, P.desk, P.luis, '?filter=all'), '"all" still holds a patient who has not answered');
            assert.equal(await rowOf(L.juarez, P.desk, P.luis, '?filter=needs_reply'), undefined, 'nothing is owed to him');
            assert.equal((await rowOf(L.juarez, P.desk, P.luis)).waitingOnMe, false);
            assert.equal((await thread(P.luis, T.luisDesk)).quiet, null, 'the patient is not told');
        });
        await check('quiet: a team note does not restart it; the patient writing ends it; a reply starts it again', async () => {
            assert.equal((await say(P.ruiz, T.luisDesk, 'Note: still no answer. (selftest workflow)', { teamOnly: true })).status, 201);
            assert.equal((await thread(P.desk, T.luisDesk)).quiet.days, 7);
            await luisWrites('Sorry, I was travelling');
            const t = await thread(P.desk, T.luisDesk);
            assert.deepEqual([t.quiet, t.needsReply], [null, true]);
            assert.equal((await rowOf(L.juarez, P.desk, P.luis)).standing.stage, 'waiting_on_clinic');
            assert.equal(await rowOf(L.juarez, P.desk, P.luis, '?filter=no_response'), undefined);
            await say(P.desk, T.luisDesk, 'No problem. (selftest workflow)');
            assert.deepEqual([(await thread(P.desk, T.luisDesk)).quiet.days, (await thread(P.desk, T.luisDesk)).quiet.noResponse], [0, false]);
        });
        await check('quiet: a message taken back does not count: the earlier clinic message is the one the days run from', async () => {
            await backdate(T.luisDesk, 4);
            const before = await thread(P.desk, T.luisDesk);
            assert.equal(before.quiet.days, 4);
            const reply = (await say(P.desk, T.luisDesk, 'Oops. (selftest workflow)')).json.message.id;
            assert.equal((await thread(P.desk, T.luisDesk)).quiet.days, 0);
            assert.equal((await call('POST', `/v1/messages/${reply}/take-back`, P.desk)).status, 200);
            const after = await thread(P.desk, T.luisDesk);
            assert.deepEqual([after.quiet.days, after.quiet.since], [4, before.quiet.since]);
        });
        await check('quiet: a closed conversation has none, and it is back when it is reopened', async () => {
            assert.equal((await status(P.desk, T.luisDesk, { status: 'closed', reason: 'finished' })).json.thread.quiet, null);
            assert.equal((await thread(P.ruiz, T.luisDesk)).quiet, null);
            const row = await rowOf(L.juarez, P.desk, P.luis, '?filter=closed');
            assert.deepEqual([row.standing.stage, row.standing.reason, 'followUp' in row.standing], ['closed', 'finished', false]);
            assert.equal((await status(P.desk, T.luisDesk, { status: 'open' })).json.thread.quiet.days, 4);
        });
        await check('quiet: a doctor on her own listing sees it too, and it is the clinic\'s own to see, never the patient\'s', async () => {
            await say(P.soto, T.luisSoto, 'Yes, Fridays too. (selftest workflow)');
            await backdate(T.luisSoto, 3);
            const t = await thread(P.soto, T.luisSoto);
            assert.deepEqual([t.quiet.days, t.quiet.followUp], [3, true]);
            const row = await rowOf(L.soto, P.soto, P.luis);
            assert.deepEqual([row.standing.stage, row.standing.followUp], ['waiting_on_patient', true]);
            assert.equal((await thread(P.luis, T.luisSoto)).quiet, null);
            assert.equal((await call('GET', `/v1/threads/${T.luisSoto}`, P.desk)).status, 404, 'Juárez has no part in it');
        });

        // ------------------------------------------------ open and closed
        await check('closed: a doctor on the care team closes it for the whole clinic; "all" no longer holds it, "closed" does, whoever asks', async () => {
            await settle();
            await luisWrites('Can you call me?');
            const r = await status(P.ruiz, T.luisDesk, { status: 'closed', reason: 'not_a_fit' });
            assert.deepEqual([r.status, r.json.thread.status, r.json.thread.closeReason, r.json.thread.needsReply], [200, 'closed', 'not_a_fit', false]);
            for (const who of [P.desk, P.owner, P.ruiz, P.lopez]) {
                assert.ok((await ids(who, '?view=closed')).includes(T.luisDesk), `${who}: not in "closed"`);
                assert.ok(!(await ids(who, '?view=all')).includes(T.luisDesk), `${who}: still in "all"`);
                assert.ok(!(await ids(who, '?view=needs_reply')).includes(T.luisDesk), `${who}: a closed conversation owes no reply`);
            }
            assert.ok(!(await ids(P.soto, '?view=closed')).includes(T.luisDesk));
            assert.ok(!(await ids(P.tijuana, '?view=closed')).includes(T.luisDesk));
            assert.ok((await ids(P.desk, '?q=luis')).includes(T.luisDesk), 'a search finds a closed one');
            assert.deepEqual([(await rowOf(L.juarez, P.desk, P.luis)), (await rowOf(L.juarez, P.desk, P.luis, '?filter=needs_reply'))], [undefined, undefined]);
            const row = await rowOf(L.juarez, P.lopez, P.luis, '?filter=closed');
            assert.deepEqual([row.standing.stage, row.standing.reason, row.waitingOnMe], ['closed', 'not_a_fit', false]);
        });
        await check('closed: the patient sees an ordinary open conversation, still waiting for her answer, and no "closed" view', async () => {
            const hers = await thread(P.luis, T.luisDesk);
            assert.deepEqual([hers.status, hers.closeReason, hers.needsReply], ['open', null, true]);
            assert.ok((await ids(P.luis, '?view=all')).includes(T.luisDesk));
            assert.ok(!(await ids(P.luis, '?view=closed')).includes(T.luisDesk));
            assert.ok(!JSON.stringify((await open(P.luis, T.luisDesk)).json).includes('not_a_fit'));
            assert.deepEqual(((await open(P.luis, T.luisDesk)).json.events as { kind: string }[]).filter((e) => ['closed', 'reopened'].includes(e.kind)), []);
        });
        await check('closed: closing again with another reason changes the reason once; the same reason again changes nothing', async () => {
            const was = (await kindsOf(P.desk, T.luisDesk, 'closed')).length;
            assert.equal((await status(P.lopez, T.luisDesk, { status: 'closed', reason: 'finished' })).json.thread.closeReason, 'finished');
            assert.equal((await status(P.desk, T.luisDesk, { status: 'closed', reason: 'finished' })).status, 200);
            const reasons = ((await open(P.desk, T.luisDesk)).json.events as { kind: string; reason?: string }[]).filter((e) => e.kind === 'closed').map((e) => e.reason);
            assert.equal(reasons.length, was + 1);
            assert.equal(reasons.at(-1), 'finished');
        });
        await check('closed: the patient writing reopens it for the clinic, with a "reopened" in its history the patient never sees', async () => {
            const was = (await kindsOf(P.desk, T.luisDesk, 'reopened')).length;
            await luisWrites('Hello? Anyone?');
            const t = await thread(P.owner, T.luisDesk);
            assert.deepEqual([t.status, t.closeReason, t.needsReply], ['open', null, true]);
            assert.equal((await kindsOf(P.owner, T.luisDesk, 'reopened')).length, was + 1);
            assert.ok((await ids(P.desk, '?view=needs_reply')).includes(T.luisDesk));
            assert.deepEqual(await kindsOf(P.luis, T.luisDesk, 'reopened'), []);
            // A clinic reply to a closed conversation does not reopen it.
            await status(P.desk, T.luisDesk, { status: 'closed', reason: 'finished' });
            await say(P.desk, T.luisDesk, 'One last thing. (selftest workflow)');
            assert.equal((await thread(P.desk, T.luisDesk)).status, 'closed');
            assert.equal((await status(P.ruiz, T.luisDesk, { status: 'open' })).json.thread.status, 'open');
            assert.equal((await status(P.ruiz, T.luisDesk, { status: 'open' })).status, 200, 'opening an open one does nothing');
        });
        await check('closed: who may not: a doctor at another listing, another clinic, the patient and nobody signed in', async () => {
            assert.equal((await status(P.soto, T.anaDesk, { status: 'closed', reason: 'finished' })).status, 404);
            assert.equal((await status(P.tijuana, T.anaDesk, { status: 'open' })).status, 404);
            assert.deepEqual((await status(P.luis, T.luisDesk, { status: 'closed', reason: 'finished' })).json, { error: 'cannot_change_status' });
            assert.equal((await status(undefined, T.luisDesk, { status: 'open' })).status, 401);
            assert.equal((await thread(P.desk, T.anaDesk)).status, 'open', 'nothing changed');
        });

        // ------------------------------------------------ colleagues' asks
        const markDone = (who: string | undefined, id: string, body: unknown) => call('POST', `/v1/threads/${id}/asks/done`, who, body);
        await check('asks: a doctor\'s team note to the front desk is on the front desk\'s to-do; the front desk writing to the patient does not end it, marking it done does', async () => {
            // The seed's ask (Dr. López\'s note in Ana\'s conversation) was marked done by the checks on threads.
            await say(P.desk, T.anaDesk, 'Ana, we are checking. (selftest workflow)');
            assert.deepEqual(await askedOf(P.desk, T.anaDesk), []);
            const note = await say(P.ruiz, T.anaDesk, 'Front desk, please book the X-ray. (selftest workflow)', { teamOnly: true, mentions: [L.juarez] });
            assert.equal(note.status, 201);
            assert.deepEqual(await askedOf(P.owner, T.anaDesk), [[L.juarez, L.ruiz]]);
            assert.ok((await ids(P.desk, '?view=needs_reply')).includes(T.anaDesk), 'on the front desk\'s to-do though Ana owes nothing');
            assert.ok(!(await ids(P.ruiz, '?view=needs_reply')).includes(T.anaDesk), 'not on hers: she asked');
            assert.equal((await thread(P.desk, T.anaDesk)).needsReply, false);
            // Writing, to the patient or to the team, does not do what was asked.
            await say(P.desk, T.anaDesk, 'Ana, one more thing. (selftest workflow)');
            await say(P.owner, T.anaDesk, 'Booked? (selftest workflow team)', { teamOnly: true });
            assert.deepEqual(await askedOf(P.desk, T.anaDesk), [[L.juarez, L.ruiz]]);
            assert.ok((await ids(P.desk, '?view=needs_reply')).includes(T.anaDesk));
            const r = await markDone(P.desk, T.anaDesk, { listingId: L.juarez });
            assert.deepEqual([r.status, r.json.done, r.json.thread.askedOf], [200, 1, []]);
            assert.deepEqual(await askedOf(P.desk, T.anaDesk), []);
            assert.ok(!(await ids(P.desk, '?view=needs_reply')).includes(T.anaDesk));
        });
        await check('asks: a colleague asked in a team note: on that person\'s to-do and patients list; nobody else\'s, and the patient is never told', async () => {
            await settle();
            const note = await say(P.desk, T.luisDesk, 'Dra. Ruiz, please check the quote. (selftest workflow)', { teamOnly: true, mentions: [L.ruiz] });
            for (const who of [P.desk, P.owner, P.ruiz, P.lopez]) {
                const asked = (await thread(who, T.luisDesk)).askedOf as Ask[];
                assert.deepEqual(asked.map((a) => [a.listingId, a.byDoctorId]), [[L.ruiz, null]], who);
                assert.equal(asked[0]!.since, note.json.message.createdAt);
            }
            assert.equal((await thread(P.desk, T.luisDesk)).needsReply, false, 'the patient is not waiting: this is a colleague\'s ask');
            assert.deepEqual(await ids(P.ruiz, '?view=needs_reply'), [T.luisDesk]);
            for (const who of [P.desk, P.owner, P.lopez, P.soto]) assert.ok(!(await ids(who, '?view=needs_reply')).includes(T.luisDesk), `${who} was not asked`);
            const hers = await rowOf(L.juarez, P.ruiz, P.luis);
            assert.deepEqual([hers.waitingOnMe, hers.askedMe.byDoctorId, hers.askedMe.since], [true, null, note.json.message.createdAt]);
            assert.equal(hers.standing.stage, 'waiting_on_patient', 'the patient\'s own wait is separate from the ask');
            assert.ok(await rowOf(L.juarez, P.ruiz, P.luis, '?filter=needs_reply'));
            for (const who of [P.desk, P.lopez]) {
                const row = await rowOf(L.juarez, who, P.luis);
                assert.deepEqual([row.waitingOnMe, row.askedMe], [false, null], who);
                assert.equal(await rowOf(L.juarez, who, P.luis, '?filter=needs_reply'), undefined);
            }
            const asked = ((await call('GET', `/v1/listings/${L.juarez}/patients/${P.luis}`, P.desk)).json.thread.askedOf as { listingId: string }[]).map((a) => a.listingId);
            assert.ok(asked.includes(L.ruiz) && !asked.includes(L.lopez), 'Dra. Ruiz is asked, Dr. López is not');
            // The patient: nothing of it, not even that an ask exists.
            const luis = await open(P.luis, T.luisDesk);
            assert.deepEqual(luis.json.thread.askedOf, []);
            assert.ok(!JSON.stringify(luis.json).includes('check the quote'));
            assert.deepEqual((await call('GET', '/v1/threads?limit=100', P.luis)).json.threads.find((t: { id: string }) => t.id === T.luisDesk).askedOf, []);
        });
        await check('asks: writing ends no ask: not the front desk, a colleague, the patient, and not even the person asked; she marks it done', async () => {
            await say(P.desk, T.luisDesk, 'Front desk here. (selftest workflow)');
            await say(P.lopez, T.luisDesk, 'Dr. López here. (selftest workflow)');
            await say(P.owner, T.luisDesk, 'Owner here. (selftest workflow team)', { teamOnly: true });
            await luisWrites('Anyone there');
            assert.equal((await say(P.ruiz, T.luisDesk, 'Dra. Ruiz here. (selftest workflow)')).status, 201);
            assert.equal((await say(P.ruiz, T.luisDesk, 'And a note. (selftest workflow team)', { teamOnly: true })).status, 201);
            for (const who of [P.desk, P.ruiz, P.lopez]) assert.deepEqual(await askedOf(who, T.luisDesk), [[L.ruiz, null]], who);
            assert.ok((await ids(P.ruiz, '?view=needs_reply')).includes(T.luisDesk), 'still on her to-do after she replied');
            assert.deepEqual([(await rowOf(L.juarez, P.ruiz, P.luis)).waitingOnMe, (await rowOf(L.juarez, P.ruiz, P.luis)).askedMe.byDoctorId], [true, null]);
            const r = await markDone(P.ruiz, T.luisDesk, { listingId: L.ruiz });
            assert.deepEqual([r.status, r.json.done, r.json.thread.askedOf], [200, 1, []]);
            for (const who of [P.desk, P.ruiz, P.lopez]) assert.deepEqual(await askedOf(who, T.luisDesk), [], who);
            assert.ok(!(await ids(P.ruiz, '?view=needs_reply')).includes(T.luisDesk));
            assert.equal((await rowOf(L.juarez, P.ruiz, P.luis)).askedMe, null);
            assert.equal(await rowOf(L.juarez, P.ruiz, P.luis, '?filter=needs_reply'), undefined);
            assert.deepEqual((await markDone(P.ruiz, T.luisDesk, { listingId: L.ruiz })).json.done, 0, 'again: nothing left');
        });
        await check('asks: a doctor asks the front desk: on the front desk\'s and the owner\'s to-do; the front desk or the owner marks it done, a doctor marking it does nothing', async () => {
            await settle();
            await say(P.ruiz, T.luisDesk, 'Front desk, please call him. (selftest workflow)', { teamOnly: true, mentions: [L.juarez] });
            assert.deepEqual(await askedOf(P.lopez, T.luisDesk), [[L.juarez, L.ruiz]]);
            for (const who of [P.desk, P.owner]) {
                assert.ok((await ids(who, '?view=needs_reply')).includes(T.luisDesk), who);
                const row = await rowOf(L.juarez, who, P.luis);
                assert.deepEqual([row.waitingOnMe, row.askedMe.byDoctorId], [true, L.ruiz], who);
            }
            for (const who of [P.ruiz, P.lopez]) assert.ok(!(await ids(who, '?view=needs_reply')).includes(T.luisDesk), who);
            await say(P.ruiz, T.luisDesk, 'And again. (selftest workflow)');
            await say(P.lopez, T.luisDesk, 'Me too. (selftest workflow)');
            assert.equal((await say(P.owner, T.luisDesk, 'I will call him. (selftest workflow)')).status, 201);
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), [[L.juarez, L.ruiz]], 'the answer is not the doing');
            // López is neither asked nor the asker: nothing changes. The owner is the clinic team, so may.
            assert.deepEqual((await markDone(P.lopez, T.luisDesk, { listingId: L.juarez })).json.done, 0);
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), [[L.juarez, L.ruiz]]);
            const r = await markDone(P.owner, T.luisDesk, { listingId: L.juarez });
            assert.deepEqual([r.status, r.json.done, r.json.thread.askedOf], [200, 1, []]);
            assert.ok(!(await ids(P.desk, '?view=needs_reply')).includes(T.luisDesk));
            assert.ok(!(await ids(P.owner, '?view=needs_reply')).includes(T.luisDesk));
            assert.deepEqual([(await rowOf(L.juarez, P.desk, P.luis)).waitingOnMe, (await rowOf(L.juarez, P.desk, P.luis)).askedMe], [false, null]);
        });
        await check('asks: the asker can mark it done too (and is told "byMe"); nobody else is; a stranger to the ask gets done: 0', async () => {
            await settle();
            await say(P.ruiz, T.luisDesk, 'Front desk, please call him. (selftest workflow)', { teamOnly: true, mentions: [L.juarez] });
            const byMe = async (who: string) => ((await thread(who, T.luisDesk)).askedOf as (Ask & { byMe: boolean })[]).map((a) => a.byMe);
            assert.deepEqual([await byMe(P.ruiz), await byMe(P.desk), await byMe(P.owner), await byMe(P.lopez)], [[true], [false], [false], [false]]);
            assert.deepEqual((await markDone(P.lopez, T.luisDesk, { listingId: L.juarez })).json.done, 0, 'neither asked nor the asker');
            assert.deepEqual((await markDone(P.soto, T.luisDesk, { listingId: L.juarez })).status, 404, 'not on the conversation');
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), [[L.juarez, L.ruiz]]);
            // The asker withdraws it.
            const r = await markDone(P.ruiz, T.luisDesk, { listingId: L.juarez });
            assert.deepEqual([r.status, r.json.done, r.json.thread.askedOf], [200, 1, []]);
            // A desk member asking Dra. Ruiz is "byMe" for the desk and the owner is not.
            await say(P.desk, T.luisDesk, 'Dra. Ruiz, please check. (selftest workflow)', { teamOnly: true, mentions: [L.ruiz] });
            assert.deepEqual([await byMe(P.desk), await byMe(P.owner), await byMe(P.ruiz)], [[true], [false], [false]]);
            assert.deepEqual((await markDone(P.desk, T.luisDesk, { listingId: L.ruiz })).json.done, 1, 'the asker may end it for her');
            assert.deepEqual(await askedOf(P.ruiz, T.luisDesk), []);
        });
        await check('asks: marking done ends every open ask of that listing in the conversation, and only that listing\'s', async () => {
            await settle();
            await say(P.ruiz, T.luisDesk, 'Front desk, please call him. (selftest workflow)', { teamOnly: true, mentions: [L.juarez] });
            await say(P.lopez, T.luisDesk, 'Front desk, and send the quote. (selftest workflow)', { teamOnly: true, mentions: [L.juarez, L.ruiz] });
            assert.equal(((await thread(P.desk, T.luisDesk)).askedOf as Ask[]).length, 2);
            const r = await markDone(P.desk, T.luisDesk, { listingId: L.juarez });
            assert.deepEqual([r.json.done, (r.json.thread.askedOf as Ask[]).map((a) => a.listingId)], [2, [L.ruiz]], 'both asks of the desk; Ruiz\'s stands');
            assert.deepEqual((await markDone(P.ruiz, T.luisDesk, { listingId: L.ruiz })).json.done, 1);
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), []);
        });
        await check('asks: a reply that asks a colleague in also counts; two asks stand until each is marked done', async () => {
            await settle();
            await say(P.desk, T.luisDesk, 'Dra. Ruiz and Dr. López, please both confirm. (selftest workflow)', { mentions: [L.ruiz, L.lopez] });
            assert.deepEqual((await askedOf(P.desk, T.luisDesk)).map((a) => a[0]).sort(), [L.lopez, L.ruiz].sort());
            await say(P.lopez, T.luisDesk, 'Confirmed. (selftest workflow)');
            assert.equal((await askedOf(P.desk, T.luisDesk)).length, 2, 'writing confirms nothing');
            assert.equal((await markDone(P.lopez, T.luisDesk, { listingId: L.lopez })).json.done, 1);
            assert.deepEqual((await askedOf(P.desk, T.luisDesk)).map((a) => a[0]), [L.ruiz]);
            assert.ok(!(await ids(P.lopez, '?view=needs_reply')).includes(T.luisDesk));
            assert.ok((await ids(P.ruiz, '?view=needs_reply')).includes(T.luisDesk));
            assert.equal((await markDone(P.ruiz, T.luisDesk, { listingId: L.ruiz })).json.done, 1);
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), []);
        });
        await check('asks: a message taken back neither asks nor stays asked: the ask taken back counts for nothing, so there is nothing to mark done', async () => {
            await settle();
            const ask = (await say(P.ruiz, T.luisDesk, 'Front desk, please call. (selftest workflow)', { teamOnly: true, mentions: [L.juarez] })).json.message.id;
            const answer = (await say(P.owner, T.luisDesk, 'Will do. (selftest workflow)')).json.message.id;
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), [[L.juarez, L.ruiz]], 'an answer is no ending');
            assert.equal((await call('POST', `/v1/messages/${answer}/take-back`, P.owner)).status, 200);
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), [[L.juarez, L.ruiz]]);
            assert.equal((await call('POST', `/v1/messages/${ask}/take-back`, P.ruiz)).status, 200);
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), [], 'the ask was taken back: nobody is asked');
            assert.deepEqual((await markDone(P.desk, T.luisDesk, { listingId: L.juarez })).json.done, 0);
            assert.ok(!(await ids(P.desk, '?view=needs_reply')).includes(T.luisDesk));
        });
        await check('asks: what the patient mentions is her wait, not an ask; a patient message ends no ask', async () => {
            await settle();
            await luisWrites('Dra. Ruiz, a question');
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), []);
            assert.equal((await say(P.luis, T.luisDesk, 'Dra. Ruiz, are you there? (selftest workflow)', { mentions: [L.ruiz] })).status, 201);
            assert.deepEqual([await askedOf(P.desk, T.luisDesk), (await thread(P.desk, T.luisDesk)).waitingOn], [[], [L.ruiz]]);
            assert.equal((await rowOf(L.juarez, P.ruiz, P.luis)).askedMe, null);
            assert.equal((await markDone(P.ruiz, T.luisDesk, { listingId: L.ruiz })).json.done, 0, 'nothing was asked of her');
            assert.deepEqual((await thread(P.desk, T.luisDesk)).waitingOn, [L.ruiz], 'her wait is not an ask: marking done leaves it');
            // A patient message does not end an ask either.
            await say(P.desk, T.luisDesk, 'Dr. López, please look. (selftest workflow)', { teamOnly: true, mentions: [L.lopez] });
            await luisWrites('Hello again');
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), [[L.lopez, null]]);
        });
        await check('asks: marking done: the patient is 403, a conversation you cannot see is 404, and a missing or bad listing is 400', async () => {
            await settle();
            await say(P.desk, T.luisDesk, 'Dra. Ruiz, please look. (selftest workflow)', { teamOnly: true, mentions: [L.ruiz] });
            assert.deepEqual((await markDone(P.luis, T.luisDesk, { listingId: L.ruiz })).json, { error: 'cannot_mark_done' });
            assert.equal((await markDone(P.luis, T.luisDesk, { listingId: L.ruiz })).status, 403);
            assert.equal((await markDone(P.tijuana, T.luisDesk, { listingId: L.ruiz })).status, 404, 'another clinic');
            assert.equal((await markDone(P.soto, T.luisDesk, { listingId: L.ruiz })).status, 404, 'a doctor not on the team');
            assert.equal((await markDone(P.ana, T.luisDesk, { listingId: L.ruiz })).status, 404, 'another patient');
            assert.equal((await markDone(undefined, T.luisDesk, { listingId: L.ruiz })).status, 401);
            assert.equal((await markDone(P.desk, randomUUID(), { listingId: L.ruiz })).status, 404);
            for (const bad of [{}, { listingId: 'nope' }, { listingId: 5 }, { listingId: null }]) {
                const r = await markDone(P.desk, T.luisDesk, bad);
                assert.deepEqual([r.status, r.json], [400, { error: 'invalid_request', field: 'listingId' }], JSON.stringify(bad));
            }
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), [[L.ruiz, null]], 'nothing changed');
            // A doctor taken off the care team still answers for the clinic, but this ask is neither his nor by him.
            assert.equal((await call('POST', `/v1/threads/${T.luisDesk}/care-team/remove`, P.desk, { doctorId: L.lopez })).status, 200);
            assert.deepEqual(await markDone(P.lopez, T.luisDesk, { listingId: L.ruiz }).then((r) => [r.status, r.json.done]), [200, 0]);
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), [[L.ruiz, null]]);
        });
        await check('asks: marking done is an event and an activity item for the clinic side, never for the patient, and it is audited', async () => {
            await settle();
            const before = await audited('conversation.ask_done');
            await say(P.ruiz, T.luisDesk, 'Front desk, please call him. (selftest workflow)', { teamOnly: true, mentions: [L.juarez] });
            const eventsBefore = (await kindsOf(P.desk, T.luisDesk, 'ask_done')).length;
            assert.equal((await markDone(P.lopez, T.luisDesk, { listingId: L.juarez })).json.done, 0);
            assert.equal(await audited('conversation.ask_done'), before, 'nothing changed: nothing audited');
            assert.equal((await kindsOf(P.desk, T.luisDesk, 'ask_done')).length, eventsBefore, 'nothing changed: no event');
            assert.equal((await markDone(P.desk, T.luisDesk, { listingId: L.juarez })).json.done, 1);
            assert.equal(await audited('conversation.ask_done'), before + 1);
            for (const who of [P.desk, P.owner, P.ruiz, P.lopez]) {
                const events = (await kindsOf(who, T.luisDesk, 'ask_done')) as unknown as { doctorId: string }[];
                assert.equal(events.length, eventsBefore + 1, who);
                assert.equal(events[events.length - 1]!.doctorId, L.juarez, who);
            }
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const activity = (await call('GET', `/v1/listings/${L.juarez}/patients/${P.luis}`, P.desk)).json.activity as any[];
            assert.ok(activity.some((a) => a.kind === 'ask_done' && a.doctorId === L.juarez));
            assert.ok(!JSON.stringify(activity).includes('call him'));
            // The patient: no event, no activity (she has no overview), no sign in the thread or the list.
            const hers = await open(P.luis, T.luisDesk);
            assert.deepEqual((hers.json.events as { kind: string }[]).filter((e) => e.kind === 'ask_done'), []);
            assert.ok(!JSON.stringify(hers.json).includes('ask_done'));
            assert.ok(!JSON.stringify((await call('GET', '/v1/threads?limit=100', P.luis)).json).includes('ask_done'));
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/patients/${P.luis}`, P.luis)).status === 200, false);
        });
        await check('asks: a doctor taken off is not asked any more, and sees none; a closed conversation has no asks', async () => {
            await settle();
            await say(P.desk, T.luisDesk, 'Dr. López, please look at this. (selftest workflow)', { teamOnly: true, mentions: [L.lopez] });
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), [[L.lopez, null]]);
            assert.ok((await ids(P.lopez, '?view=needs_reply')).includes(T.luisDesk));
            assert.equal((await call('POST', `/v1/threads/${T.luisDesk}/care-team/remove`, P.desk, { doctorId: L.lopez })).status, 200);
            for (const who of [P.desk, P.lopez]) assert.deepEqual(await askedOf(who, T.luisDesk), [], who);
            assert.ok(!(await ids(P.lopez, '?view=needs_reply')).includes(T.luisDesk));
            const row = await rowOf(L.juarez, P.lopez, P.luis);
            assert.deepEqual([row.waitingOnMe, row.askedMe], [false, null]);
            assert.equal((await rowOf(L.juarez, P.desk, P.luis)).askedMe, null);

            await settle();
            await say(P.desk, T.luisDesk, 'Dra. Ruiz, please look at this. (selftest workflow)', { teamOnly: true, mentions: [L.ruiz] });
            assert.deepEqual(await askedOf(P.ruiz, T.luisDesk), [[L.ruiz, null]]);
            assert.equal((await status(P.desk, T.luisDesk, { status: 'closed', reason: 'finished' })).status, 200);
            for (const who of [P.desk, P.owner, P.ruiz, P.lopez]) assert.deepEqual(await askedOf(who, T.luisDesk), [], who);
            assert.ok(!(await ids(P.ruiz, '?view=needs_reply')).includes(T.luisDesk));
            const closed = await rowOf(L.juarez, P.ruiz, P.luis, '?filter=closed');
            assert.deepEqual([closed.standing.stage, closed.waitingOnMe, closed.askedMe], ['closed', false, null]);
            await status(P.desk, T.luisDesk, { status: 'open' });
        });
        await check('asks: only a colleague who can be asked is asked: a doctor not on the care team and a stranger are a 400', async () => {
            await settle();
            for (const bad of [[L.soto], [randomUUID()], ['nope']]) {
                const r = await say(P.desk, T.luisDesk, 'x', { teamOnly: true, mentions: bad });
                assert.deepEqual([r.status, r.json.field], [400, 'mentions'], JSON.stringify(bad));
            }
            assert.deepEqual(await askedOf(P.desk, T.luisDesk), []);
        });

        // ------------------------------------------------ urgent flags
        let urgentMessage = '';
        await check('urgent: the front desk flags a patient message: the clinic sees the flag on it and on the conversation; the patient sees nothing', async () => {
            await settle();
            urgentMessage = await luisWrites('My tooth is bleeding and I cannot stop it');
            const was = await audited('message.flag');
            const r = await flag(P.desk, urgentMessage, true);
            assert.equal(r.status, 200);
            assert.deepEqual([typeof r.json.message.flaggedAt, r.json.message.id, r.json.thread.urgent], ['string', urgentMessage, true]);
            assert.equal(await audited('message.flag'), was + 1);
            for (const who of [P.desk, P.owner, P.ruiz, P.lopez]) {
                const o = await open(who, T.luisDesk);
                assert.equal(o.json.thread.urgent, true, who);
                assert.equal((o.json.messages as Msg[]).find((m) => m.id === urgentMessage)!.flaggedAt, r.json.message.flaggedAt, who);
                assert.deepEqual(await flagEvents(who, T.luisDesk, urgentMessage), ['flagged'], who);
                assert.equal((await call('GET', '/v1/threads?limit=100', who)).json.threads.find((t: { id: string }) => t.id === T.luisDesk).urgent, true);
            }
            const hers = await open(P.luis, T.luisDesk);
            assert.equal(hers.json.thread.urgent, false);
            assert.ok((hers.json.messages as Msg[]).every((m) => m.flaggedAt === null));
            assert.deepEqual((hers.json.events as { kind: string }[]).filter((e) => e.kind === 'flagged' || e.kind === 'unflagged'), []);
            assert.ok(!/flagged"|urgent":true/.test(JSON.stringify(hers.json)), 'the patient\'s answer shows a flag');
            const poll = await call('GET', `/v1/threads/${T.luisDesk}/messages?after=0`, P.luis);
            assert.ok(!/flagged"|urgent":true/.test(JSON.stringify(poll.json)), 'the patient\'s poll shows a flag');
            assert.ok((poll.json.messages as Msg[]).every((m) => m.flaggedAt === null) && poll.json.thread.urgent === false);
            assert.ok(!JSON.stringify((await call('GET', '/v1/threads?limit=100', P.luis)).json).includes('"urgent":true'));
        });
        await check('urgent: flagging again changes nothing (no second event or audit record); a reply does not clear it', async () => {
            const was = await audited('message.flag');
            const again = await flag(P.ruiz, urgentMessage, true);
            assert.equal(again.status, 200);
            assert.deepEqual(await flagEvents(P.desk, T.luisDesk, urgentMessage), ['flagged']);
            assert.equal(await audited('message.flag'), was);
            await say(P.desk, T.luisDesk, 'We are on it. (selftest workflow)');
            assert.equal((await thread(P.desk, T.luisDesk)).urgent, true);
        });
        await check('urgent: the patients list marks the patient, puts urgent ones first whatever else happened, and has an "urgent" filter and count', async () => {
            // Ana wrote more recently than Luis: urgent still goes first.
            await say(P.ana, T.anaDesk, 'Is the X-ray booked? (selftest workflow)');
            for (const sort of ['recent', 'waiting']) {
                for (const who of [P.desk, P.owner, P.ruiz]) {
                    const list = (await patients(L.juarez, who, `?sort=${sort}`)).json.patients as { patient: { userId: string }; urgent: boolean }[];
                    assert.deepEqual([list[0]!.patient.userId, list[0]!.urgent], [P.luis, true], `${who} ${sort}`);
                    assert.ok(list.slice(1).every((p) => !p.urgent));
                }
            }
            for (const who of [P.desk, P.ruiz]) {
                const only = await patients(L.juarez, who, '?filter=urgent');
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                assert.deepEqual(only.json.patients.map((p: any) => p.patient.userId), [P.luis], who);
                assert.equal(only.json.counts.urgent, 1);
            }
            assert.equal((await rowOf(L.juarez, P.lopez, P.luis)).urgent, true, 'a doctor on the care team sees it');
            assert.equal((await patients(L.juarez, P.lopez, '?filter=urgent')).json.total, 1);
            assert.equal((await patients(L.juarez, P.desk, '?filter=urgent')).json.counts.all, (await patients(L.juarez, P.desk)).json.total);
        });
        await check('urgent: closing takes it out of the "urgent" filter; reopening puts it back', async () => {
            await status(P.desk, T.luisDesk, { status: 'closed', reason: 'finished' });
            assert.equal((await patients(L.juarez, P.desk, '?filter=urgent')).json.total, 0);
            assert.equal((await patients(L.juarez, P.desk)).json.counts.urgent, 0);
            await status(P.desk, T.luisDesk, { status: 'open' });
            assert.equal((await patients(L.juarez, P.desk, '?filter=urgent')).json.total, 1);
        });
        await check('urgent: any colleague who answers can clear it; the conversation is then not urgent, and clearing twice does nothing', async () => {
            const was = await audited('message.flag');
            const r = await flag(P.lopez, urgentMessage, false);
            assert.deepEqual([r.status, r.json.message.flaggedAt, r.json.thread.urgent], [200, null, false]);
            assert.equal((await flag(P.owner, urgentMessage, false)).json.thread.urgent, false);
            assert.equal(await audited('message.flag'), was + 1);
            assert.deepEqual(await flagEvents(P.desk, T.luisDesk, urgentMessage), ['flagged', 'unflagged']);
            assert.equal((await patients(L.juarez, P.desk, '?filter=urgent')).json.total, 0);
            // Flagged again later: a new flag.
            assert.equal((await flag(P.ruiz, urgentMessage, true)).json.thread.urgent, true);
            assert.deepEqual(await flagEvents(P.desk, T.luisDesk, urgentMessage), ['flagged', 'unflagged', 'flagged']);
            await flag(P.desk, urgentMessage, false);
        });
        await check('urgent: Dra. Soto flags on her own listing; the Tijuana owner on his', async () => {
            const soto = (await say(P.luis, T.luisSoto, 'It is urgent, my knee is locked. (selftest workflow)')).json.message.id as string;
            assert.equal((await flag(P.soto, soto, true)).json.thread.urgent, true);
            assert.equal((await rowOf(L.soto, P.soto, P.luis)).urgent, true);
            assert.equal((await thread(P.luis, T.luisSoto)).urgent, false);
            assert.equal((await flag(P.soto, soto, false)).json.thread.urgent, false);
            const tij = ((await call('GET', `/v1/threads?listing=${L.tijuana}&view=all`, P.tijuana)).json.threads as { id: string; patient: { userId: string } }[]).find((t) => t.patient.userId === P.luis)!.id;
            const m = (await say(P.luis, tij, 'Please, it hurts a lot. (selftest workflow)')).json.message.id as string;
            const r = await flag(P.tijuana, m, true);
            assert.deepEqual([r.status, r.json.thread.urgent], [200, true]);
            assert.equal((await rowOf(L.tijuana, P.tijuana, P.luis, '?filter=urgent')).urgent, true);
            await flag(P.tijuana, m, false);
        });
        await check('urgent: not for the patient, a clinic message or a message taken back (403); nor one you cannot see (404)', async () => {
            const mine = await luisWrites('Another thing');
            assert.deepEqual((await flag(P.luis, mine, true)).json, { error: 'cannot_flag' }, 'the patient flagged her own message');
            const clinic = ((await open(P.desk, T.luisDesk)).json.messages as Msg[]).filter((m) => m.side === 'clinic' && !m.takenBack).at(-1)!;
            assert.deepEqual((await flag(P.desk, clinic.id, true)).json, { error: 'cannot_flag' });
            const gone = await luisWrites('Wrong thread');
            assert.equal((await call('POST', `/v1/messages/${gone}/take-back`, P.luis)).status, 200);
            assert.deepEqual((await flag(P.desk, gone, true)).json, { error: 'cannot_flag' });
            // A message of someone else's conversation does not exist for you.
            assert.equal((await flag(P.soto, mine, true)).status, 404, 'a doctor not on the care team');
            assert.equal((await flag(P.tijuana, mine, true)).status, 404, 'another clinic');
            assert.equal((await flag(P.ana, mine, true)).status, 404, 'another patient');
            assert.equal((await flag(P.desk, randomUUID(), true)).status, 404);
            assert.equal((await call('POST', '/v1/messages/nope/flag', P.desk, { urgent: true })).status, 404);
            assert.equal((await flag(undefined, mine, true)).status, 401);
            assert.equal((await thread(P.desk, T.luisDesk)).urgent, false);
        });
        await check('urgent: "urgent" must be true or false (400)', async () => {
            const mine = ((await open(P.desk, T.luisDesk)).json.messages as Msg[]).filter((m) => m.side === 'patient' && !m.takenBack).at(-1)!.id;
            for (const bad of ['yes', 1, null, undefined]) {
                assert.deepEqual((await flag(P.desk, mine, bad)).json, { error: 'invalid_request', field: 'urgent' }, String(bad));
            }
            assert.equal((await call('POST', `/v1/messages/${mine}/flag`, P.desk, {})).json.field, 'urgent');
        });
        await check('urgent: taking a flagged message back ends the flag\'s effect: the conversation is not urgent', async () => {
            const m = await luisWrites('Oops, urgent by mistake');
            assert.equal((await flag(P.desk, m, true)).json.thread.urgent, true);
            assert.equal((await call('POST', `/v1/messages/${m}/take-back`, P.luis)).status, 200);
            assert.equal((await thread(P.desk, T.luisDesk)).urgent, false);
            assert.equal((await patients(L.juarez, P.desk, '?filter=urgent')).json.total, 0);
        });
        await check('urgent: "Mark resolved" clears every flag in the conversation at once, for the clinic side only; again changes nothing', async () => {
            await settle();
            const resolve = (who: string | undefined) => call('POST', `/v1/threads/${T.luisDesk}/urgent/resolve`, who);
            const a = await luisWrites('It hurts a lot');
            const b = await luisWrites('Now it is swelling too');
            await flag(P.desk, a, true);
            await flag(P.desk, b, true);
            assert.equal((await thread(P.desk, T.luisDesk)).urgent, true);
            const patientTry = await resolve(P.luis);
            assert.deepEqual([patientTry.status, patientTry.json], [403, { error: 'cannot_flag' }], 'the patient resolved it');
            assert.equal((await resolve(P.tijuana)).status, 404, 'another clinic');
            assert.equal((await resolve(P.ana)).status, 404, 'another patient');
            assert.equal((await resolve(undefined)).status, 401);
            assert.equal((await call('POST', `/v1/threads/${randomUUID()}/urgent/resolve`, P.desk)).status, 404);
            assert.equal((await thread(P.desk, T.luisDesk)).urgent, true, 'a refused try changed something');
            const was = await audited('message.flag');
            // Any doctor at the clinic answers the conversation, so may resolve it (ADR 0022).
            const r = await resolve(P.ruiz);
            assert.equal(r.status, 200);
            assert.ok(r.json.cleared.includes(a) && r.json.cleared.includes(b), JSON.stringify(r.json.cleared));
            assert.equal(r.json.thread.urgent, false);
            assert.equal(await audited('message.flag'), was + r.json.cleared.length);
            for (const m of [a, b]) assert.deepEqual(await flagEvents(P.desk, T.luisDesk, m), ['flagged', 'unflagged'], m);
            const msgs = (await open(P.desk, T.luisDesk)).json.messages as Msg[];
            assert.ok(msgs.every((m) => m.flaggedAt === null), 'a flag is left');
            assert.equal((await patients(L.juarez, P.desk, '?filter=urgent')).json.total, 0);
            const again = await resolve(P.desk);
            assert.deepEqual([again.status, again.json.cleared], [200, []]);
            assert.equal(await audited('message.flag'), was + r.json.cleared.length, 'resolving again was audited');
        });
        await check('urgent: the flag never carries words: the conversation list and the patients list hold no message text', async () => {
            const m = await luisWrites('Secret symptom words');
            await flag(P.desk, m, true);
            const text = JSON.stringify((await patients(L.juarez, P.desk)).json);
            assert.ok(!text.includes('Secret symptom') && !text.includes('"body"'));
            const audit = JSON.stringify((await admin.query(`select * from messaging.audit_log where action = 'message.flag'`)).rows);
            assert.ok(!audit.includes('Secret symptom'));
            await flag(P.desk, m, false);
            await status(P.desk, T.luisDesk, { status: 'open' });
        });
        await check('urgent: closing settles it (not urgent while closed); reopening shows the mark again', async () => {
            const m = await luisWrites('Bleeding again (selftest close)');
            assert.equal((await flag(P.desk, m, true)).json.thread.urgent, true);
            await status(P.desk, T.luisDesk, { status: 'closed', reason: 'finished' });
            assert.equal((await thread(P.desk, T.luisDesk)).urgent, false);
            assert.equal((await patients(L.juarez, P.desk, '?filter=closed')).json.patients[0].urgent, false);
            await status(P.desk, T.luisDesk, { status: 'open' });
            assert.equal((await thread(P.desk, T.luisDesk)).urgent, true);
            await flag(P.desk, m, false);
        });
        await check('urgent: an open screen gets a flag through polling; a doctor taken off still sees it, outside her own patients', async () => {
            const m = await luisWrites('Feeling faint (selftest poll)');
            const seq = Math.max(...((await call('GET', `/v1/threads/${T.luisDesk}`, P.ruiz)).json.messages as Msg[]).map((x) => x.seq));
            await flag(P.desk, m, true);
            const polled = (await call('GET', `/v1/threads/${T.luisDesk}/messages?after=${seq}`, P.ruiz)).json;
            assert.ok((polled.messages as Msg[]).some((x) => x.id === m && x.flaggedAt !== null), 'the flagged message comes with the poll');
            assert.equal(polled.thread.urgent, true);
            // Dra. Ruiz is taken off: as a doctor at the clinic she still sees the mark, under all patients, not her own.
            await call('POST', `/v1/threads/${T.luisDesk}/care-team/remove`, P.desk, { doctorId: L.ruiz });
            assert.equal((await thread(P.ruiz, T.luisDesk)).urgent, true);
            assert.equal((await patients(L.juarez, P.ruiz, '?filter=urgent')).json.total, 1);
            assert.equal((await patients(L.juarez, P.ruiz, '?filter=urgent&scope=mine')).json.total, 0);
            await call('POST', `/v1/threads/${T.luisDesk}/care-team`, P.desk, { doctorId: L.ruiz });
            await flag(P.desk, m, false);
        });
        await check('urgent contacts: turning urgent alerts on or off is audited as its own action', async () => {
            const n = Number((await admin.query<{ n: string }>(`select count(*) n from messaging.audit_log where action = 'alerts.contact_urgent'`)).rows[0]?.n);
            assert.ok(n >= 1, 'recorded as alerts.contact_urgent');
        });
        // ------------------------------------------------ closing by itself after 30 days
        await check('no response: 29 days quiet is left open; at 30 days the sweep closes it as no_response, and only that one', async () => {
            await settle();
            await backdate(T.luisDesk, 29);
            assert.equal(await closeQuiet(db), 0, 'nothing is 30 days quiet yet');
            assert.equal((await thread(P.desk, T.luisDesk)).status, 'open');
            await backdate(T.luisDesk, 2);
            assert.equal(await closeQuiet(db), 1, 'only Luis at Juárez');
            assert.equal(await closeQuiet(db), 0, 'a second sweep closes nothing');
            assert.deepEqual([(await thread(P.desk, T.anaDesk)).status, (await thread(P.soto, T.luisSoto)).status], ['open', 'open']);
        });
        await check('no response: the clinic sees it closed, with the event (reason no_response, by no one); the closed view and patients filter hold it', async () => {
            for (const who of [P.desk, P.owner, P.ruiz, P.lopez]) {
                const t = await thread(who, T.luisDesk);
                assert.deepEqual([t.status, t.closeReason, t.needsReply, t.quiet, t.urgent, t.careDone], ['closed', 'no_response', false, null, false, false], who);
                const closed = ((await open(who, T.luisDesk)).json.events as { kind: string; reason?: string; byMe: boolean }[]).filter((e) => e.kind === 'closed');
                assert.deepEqual([closed.at(-1)?.reason, closed.at(-1)?.byMe], ['no_response', false], who);
                assert.equal(closed.filter((e) => e.reason === 'no_response').length, 1, who);
                assert.ok((await ids(who, '?view=closed')).includes(T.luisDesk), `${who}: in "closed"`);
                assert.ok(!(await ids(who, '?view=all')).includes(T.luisDesk), `${who}: not in "all"`);
            }
            const row = await rowOf(L.juarez, P.desk, P.luis, '?filter=closed');
            assert.deepEqual([row.standing.stage, row.standing.reason], ['closed', 'no_response']);
            assert.equal(await rowOf(L.juarez, P.desk, P.luis, '?filter=no_response'), undefined, 'closed is its own stage, not "no response"');
        });
        await check('no response: the patient is not told; it still reads open, with no closing in her events', async () => {
            const hers = await thread(P.luis, T.luisDesk);
            assert.deepEqual([hers.status, hers.closeReason, hers.needsReply], ['open', null, false]);
            assert.ok((await ids(P.luis, '?view=all')).includes(T.luisDesk));
            assert.ok(!(await ids(P.luis, '?view=closed')).includes(T.luisDesk));
            assert.deepEqual(((await open(P.luis, T.luisDesk)).json.events as { kind: string }[]).filter((e) => ['closed', 'reopened'].includes(e.kind)), []);
            assert.ok(!JSON.stringify((await open(P.luis, T.luisDesk)).json).includes('no_response'));
        });
        await check('no response: nobody can give it as a reason by hand (400, field reason); closing stays as it was', async () => {
            await status(P.desk, T.luisDesk, { status: 'open' });
            for (const who of [P.desk, P.ruiz]) {
                assert.deepEqual((await status(who, T.luisDesk, { status: 'closed', reason: 'no_response' })).json, { error: 'invalid_request', field: 'reason' }, who);
            }
            assert.equal((await thread(P.desk, T.luisDesk)).status, 'open');
            await status(P.desk, T.luisDesk, { status: 'closed', reason: 'finished' });
            assert.equal((await status(P.desk, T.luisDesk, { status: 'closed', reason: 'no_response' })).json.field, 'reason');
            assert.equal((await thread(P.desk, T.luisDesk)).closeReason, 'finished');
            await status(P.desk, T.luisDesk, { status: 'open' });
        });
        await check('no response: the patient\'s message reopens it, the reason goes, and it owes a reply again', async () => {
            await backdate(T.luisDesk, 31);
            assert.equal(await closeQuiet(db), 1);
            assert.equal((await thread(P.desk, T.luisDesk)).closeReason, 'no_response');
            await luisWrites('Sorry, I was away');
            const t = await thread(P.desk, T.luisDesk);
            assert.deepEqual([t.status, t.closeReason, t.needsReply], ['open', null, true]);
            assert.ok((await ids(P.desk, '?view=needs_reply')).includes(T.luisDesk));
            const kinds = ((await open(P.desk, T.luisDesk)).json.events as { kind: string }[]).map((e) => e.kind).filter((k) => ['closed', 'reopened'].includes(k));
            assert.equal(kinds.at(-1), 'reopened');
            assert.equal(await closeQuiet(db), 0, 'the patient wrote last: nothing to close');
            await settle();
        });
        await check('no response: a failing database is not thrown, the sweep just reports nothing closed', async () => {
            const broken = { query: async () => { throw new Error('boom'); } } as unknown as Db;
            const log = console.error;
            console.error = () => undefined;
            try { assert.equal(await closeQuiet(broken), 0); } finally { console.error = log; }
        });

        // ------------------------------------------------ care done suggestion
        await check('care done: a reason, then ended, is "care done" for the front desk and a care-team doctor, never for the patient', async () => {
            await settle();
            const base = `/v1/listings/${L.juarez}/patients/${P.luis}/summary`;
            const care = async (who: string) => (await thread(who, T.luisDesk)).careDone;
            // Luis's summary at Juárez may hold a reason from earlier tests: end them so the starting point is known.
            const current = async () => ((await call('GET', base, P.desk)).json.sections.reason ?? []) as { id: string }[];
            for (const e of await current()) await call('POST', `${base}/entries`, P.desk, { section: 'reason', kind: 'ended', replacesId: e.id, endedOn: new Date().toISOString().slice(0, 7) });
            assert.deepEqual(await current(), [], 'no current reason left');
            const added = await call('POST', `${base}/entries`, P.desk, { section: 'reason', body: 'Dental implants, lower left (selftest care done)' });
            assert.equal(added.status, 201);
            const reason = added.json.entries[0].id as string;
            for (const who of [P.desk, P.ruiz]) assert.equal(await care(who), false, `${who}: a current reason`);
            const ended = await call('POST', `${base}/entries`, P.desk, { section: 'reason', kind: 'ended', replacesId: reason, endedOn: new Date().toISOString().slice(0, 7) });
            assert.equal(ended.status, 201);
            const endId = ended.json.entries[0].id as string;
            for (const who of [P.desk, P.owner, P.ruiz, P.lopez]) assert.equal(await care(who), true, who);
            assert.equal(await care(P.luis), false, 'the patient never gets it');
            // A new current reason: not done.
            const second = await call('POST', `${base}/entries`, P.desk, { section: 'reason', body: 'Also a crown (selftest care done)' });
            assert.equal(await care(P.desk), false, 'a new current reason');
            const secondId = second.json.entries[0].id as string;
            await call('POST', `${base}/entries`, P.desk, { section: 'reason', kind: 'ended', replacesId: secondId, endedOn: new Date().toISOString().slice(0, 7) });
            assert.equal(await care(P.desk), true, 'both ended again');
            // The end is replaced (brought back): a current reason again.
            const back = await call('POST', `${base}/entries`, P.desk, { section: 'reason', body: 'Dental implants, lower left (selftest care done)', replacesId: endId });
            assert.equal(back.status, 201);
            assert.equal(await care(P.desk), false, 'the end was replaced: brought back');
            assert.equal(await care(P.luis), false);
            // End it again and close: closed conversations are not suggested.
            await call('POST', `${base}/entries`, P.desk, { section: 'reason', kind: 'ended', replacesId: back.json.entries[0].id, endedOn: new Date().toISOString().slice(0, 7) });
            assert.equal(await care(P.desk), true);
            assert.equal((await status(P.desk, T.luisDesk, { status: 'closed', reason: 'finished' })).json.thread.careDone, false);
            for (const who of [P.desk, P.ruiz]) assert.equal(await care(who), false, `${who}: closed`);
            assert.equal((await status(P.desk, T.luisDesk, { status: 'open' })).json.thread.careDone, true, 'reopened: suggested again');
        });
        await check('care done: it is on the conversation list too, and a doctor off the care team does not see it', async () => {
            const list = (await call('GET', '/v1/threads?limit=100', P.desk)).json.threads as { id: string; careDone: boolean }[];
            assert.equal(list.find((t) => t.id === T.luisDesk)?.careDone, true);
            const hers = (await call('GET', '/v1/threads?limit=100', P.luis)).json.threads as { id: string; careDone: boolean }[];
            assert.ok(hers.every((t) => t.careDone === false));
        });
    } finally {
        close();
        await admin.end();
    }
}
