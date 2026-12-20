// Self-test for the Patients screen: the clinic's patient list (one row per person,
// where things stand, filters and counts), one patient's overview and activity, and the
// care team. One conversation per patient and listing (ADR 0020). The standing rules are
// checked first without a database; the rest runs after the other checks on the same
// database, so it uses the Tijuana clinic, which they barely touch, for the step-by-step
// story, and the Juárez state they leave (Dr. López off Ana's care team, Dra. Ruiz on both).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Db } from './db.js';
import { matches, standingOf } from './patients.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';

const T = {
    anaDesk: 'a0000000-0000-4000-8000-000000000001',
    luisDesk: 'a0000000-0000-4000-8000-000000000003',
};

// ---------------------------------------------------------------- standing rules, no database

const at = (h: number) => new Date(Date.UTC(2026, 11, 1, h));
type StandingRow = Parameters<typeof standingOf>[0];
function row(over: Partial<StandingRow>): StandingRow {
    return {
        provider_id: L.juarez, status: 'open', close_reason: null, last_sender_side: null, needs_response: false, waiting_on: [], waiting_since: null,
        last_clinic_message_at: null, last_patient_message_at: null, created_at: at(0), ...over,
    };
}

export async function standingChecks(check: Check): Promise<void> {
    await check('standing: a first message nobody answered is "needs reply, first message", owed by the front desk', () => {
        const s = standingOf(row({ needs_response: true, waiting_on: [L.juarez], waiting_since: at(1), last_patient_message_at: at(1) }));
        assert.deepEqual([s.stage, s.doctorId, s.since], ['awaiting_first_reply', null, at(1)]);
        assert.ok(matches('needs_reply', s, 0, true) && matches('no_doctor', s, 0, true) && !matches('with_doctor', s, 0, true));
        assert.ok(!matches('needs_reply', s, 0, false), 'on someone else\'s plate it is not "needs reply" for this person');
    });
    await check('standing: after the clinic has answered once, the front desk owing a reply is "waiting on the clinic"', () => {
        const s = standingOf(row({ needs_response: true, waiting_on: [L.juarez], waiting_since: at(5), last_patient_message_at: at(5), last_clinic_message_at: at(4) }));
        assert.deepEqual([s.stage, s.since], ['waiting_on_clinic', at(5)]);
    });
    await check('standing: a patient who asked for a doctor waits on that doctor, not on the front desk', () => {
        const s = standingOf(row({ needs_response: true, waiting_on: [L.lopez], waiting_since: at(6), last_patient_message_at: at(6), last_clinic_message_at: at(3) }));
        assert.deepEqual([s.stage, s.doctorId, s.since], ['waiting_on_doctor', L.lopez, at(6)]);
        assert.ok(matches('with_doctor', s, 1, false) && !matches('needs_reply', s, 1, false) && matches('needs_reply', s, 1, true));
    });
    await check('standing: waited on by the front desk and a doctor, each sees their own part first (as the inbox does)', () => {
        const both = row({ needs_response: true, waiting_on: [L.juarez, L.lopez], waiting_since: at(4), last_patient_message_at: at(4), last_clinic_message_at: at(2) });
        assert.deepEqual([standingOf(both, (w) => w === L.juarez).stage, standingOf(both, (w) => w === L.juarez).doctorId], ['waiting_on_clinic', null], 'the front desk');
        assert.deepEqual([standingOf(both, (w) => w === L.lopez).stage, standingOf(both, (w) => w === L.lopez).doctorId], ['waiting_on_doctor', L.lopez], 'the doctor');
        assert.equal(standingOf(both).doctorId, L.lopez, 'someone else: the doctor');
    });
    await check('standing: nothing owed is "waiting on the patient", since the clinic\'s last word', () => {
        const s = standingOf(row({ last_patient_message_at: at(1), last_clinic_message_at: at(2) }));
        assert.deepEqual([s.stage, s.since], ['waiting_on_patient', at(2)]);
        assert.ok(!matches('needs_reply', s, 1, false));
    });
    await check('standing: closed outranks what is owed, with its reason', () => {
        const owed = { needs_response: true, waiting_on: [L.lopez], last_patient_message_at: at(3) };
        const done = standingOf(row({ ...owed, status: 'closed', close_reason: 'finished' }));
        assert.deepEqual([done.stage, done.reason], ['closed', 'finished']);
        assert.ok(matches('closed', done, 1, false) && !matches('all', done, 1, false) && !matches('no_doctor', done, 0, false));
        assert.equal(standingOf(row({ ...owed, status: 'closed', close_reason: 'not_a_fit' })).reason, 'not_a_fit');
    });
    await check('standing: closed patients are only under "closed", not "all", "needs reply", "urgent" or "no response"', () => {
        const s = standingOf(row({ status: 'closed', close_reason: 'not_a_fit', needs_response: true, last_patient_message_at: at(1) }));
        assert.equal(s.stage, 'closed');
        assert.ok(matches('closed', s, 0, false) && !matches('all', s, 0, false) && !matches('needs_reply', s, 0, false));
        assert.ok(!matches('urgent', s, 0, false, 0, true) && !matches('no_response', s, 0, false));
    });
    await check('standing: the clinic wrote last: "waiting on the patient" and a follow-up after 3 days; 7 days is "no response"', () => {
        const day = 86_400_000;
        const wrote = (days: number) => row({ last_sender_side: 'clinic', last_patient_message_at: at(1), last_clinic_message_at: new Date(Date.now() - days * day - 60_000) });
        const fresh = standingOf(wrote(2));
        assert.deepEqual([fresh.stage, fresh.followUp], ['waiting_on_patient', false]);
        const follow = standingOf(wrote(3));
        assert.deepEqual([follow.stage, follow.followUp], ['waiting_on_patient', true]);
        assert.equal(standingOf(wrote(6)).stage, 'waiting_on_patient');
        const none = standingOf(wrote(7));
        assert.equal(none.stage, 'no_response');
        assert.ok(matches('no_response', none, 0, false) && matches('all', none, 0, false) && !matches('needs_reply', none, 0, false));
        assert.ok(!matches('no_response', fresh, 0, false) && !matches('no_response', follow, 0, false));
        // The patient wrote last: owed, never "no response", however old the clinic's word.
        assert.equal(standingOf(row({ needs_response: true, waiting_on: [L.juarez], last_sender_side: 'patient', last_patient_message_at: at(9), last_clinic_message_at: new Date(Date.now() - 30 * day) })).stage, 'waiting_on_clinic');
    });
    await check('standing: "urgent" holds flagged patients that are not closed, and the other filters ignore the flag', () => {
        const s = standingOf(row({ needs_response: true, waiting_on: [L.juarez], waiting_since: at(1), last_patient_message_at: at(1) }));
        assert.ok(matches('urgent', s, 0, true, 0, true) && !matches('urgent', s, 0, true, 0, false));
        assert.ok(matches('needs_reply', s, 0, true, 0, true));
    });
}

// ---------------------------------------------------------------- over HTTP

export async function patientChecks(db: Db, check: Check): Promise<void> {
    const { call, patients, close } = await startApp(db);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const luisAt = (list: any) => list.json.patients.find((p: any) => p.patient.userId === P.luis);

    try {
        await check('patients: the clinic team and its doctors; other clinics and patients get 403, no sign-in 401', async () => {
            // The team gets no check counts; a doctor does (checking is a doctor's job).
            assert.ok((await patients(L.juarez, P.desk)).json.patients.every((p: { toCheck: number | null }) => p.toCheck === null));
            assert.ok((await patients(L.juarez, P.lopez)).json.patients.every((p: { toCheck: number | null }) => p.toCheck !== null));
            for (const who of [P.tijuana, P.ana]) {
                const r = await patients(L.juarez, who);
                assert.deepEqual([r.status, r.json.error], [403, 'not_clinic_team']);
            }
            assert.equal((await patients(L.juarez)).status, 401);
        });
        await check('patients: a bad filter, sort, limit or listing id is refused', async () => {
            assert.equal((await patients(L.juarez, P.desk, '?filter=everyone')).status, 400);
            assert.equal((await patients(L.juarez, P.desk, '?sort=age')).status, 400);
            assert.equal((await patients(L.juarez, P.desk, '?limit=0')).status, 400);
            assert.equal((await patients('nope', P.desk)).status, 404);
        });

        await check('patients: one row per person at Juárez, with counts per filter and no message text', async () => {
            const r = await patients(L.juarez, P.desk);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const ids = r.json.patients.map((p: any) => p.patient.userId);
            assert.equal(new Set(ids).size, ids.length);
            assert.ok(ids.includes(P.ana));
            assert.deepEqual(Object.keys(r.json.counts).sort(), ['all', 'closed', 'needs_reply', 'no_doctor', 'no_response', 'to_check', 'urgent', 'with_doctor']);
            assert.equal(r.json.counts.all, r.json.total);
            const text = JSON.stringify(r.json);
            for (const key of ['"body"', '"preview"', '"lastMessage"']) assert.ok(!text.includes(key), key);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const ana = r.json.patients.find((p: any) => p.patient.userId === P.ana);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.deepEqual(ana.doctors.map((d: any) => [d.doctorId, d.removed]), [[L.ruiz, false], [L.lopez, true]], 'the care team in the order they joined; López stepped off and came back, then off');
            assert.ok(!('deskThreadId' in ana) && !('threads' in ana) && !('threadId' in ana) && !('unread' in ana));
        });
        await check('patients: each filter holds only what it says, and "With a doctor" matches the count', async () => {
            const owed = await patients(L.juarez, P.desk, '?filter=needs_reply');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(owed.json.patients.every((p: any) => p.waitingOnMe && ['awaiting_first_reply', 'waiting_on_clinic'].includes(p.standing.stage)));
            assert.equal(owed.json.total, owed.json.counts.needs_reply);
            const withDoctor = await patients(L.juarez, P.desk, '?filter=with_doctor');
            assert.equal(withDoctor.json.total, withDoctor.json.counts.with_doctor);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(withDoctor.json.patients.every((p: any) => p.doctors.some((d: any) => !d.removed)));
        });
        await check('patients: a search by part of the name finds Ana in any filter; by name sorts A to Z', async () => {
            const found = await patients(L.juarez, P.desk, '?filter=closed&q=prue');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.deepEqual(found.json.patients.map((p: any) => p.patient.userId), [P.ana]);
            assert.equal((await patients(L.juarez, P.desk, '?q=%25')).json.total, 0);
            // Accents don't matter: "lopez"-style searches, here "PRUEBA" and "prúeba".
            assert.ok((await patients(L.juarez, P.desk, `?q=${encodeURIComponent('prúeba')}`)).json.total >= 1);
            const named = await patients(L.juarez, P.desk, '?sort=name');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const names = named.json.patients.map((p: any) => p.patient.name);
            assert.deepEqual(names, [...names].sort((a: string, b: string) => a.localeCompare(b, 'es')));
        });

        await check('patients: a doctor at the clinic sees its patients, through the same one conversation; never message text', async () => {
            const r = await patients(L.juarez, P.ruiz);
            assert.equal(r.status, 200);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.deepEqual(r.json.patients.map((p: any) => p.patient.userId).sort(), [P.ana, P.luis].sort());
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            for (const p of r.json.patients as any[]) assert.ok(p.doctors.some((d: any) => d.doctorId === L.ruiz && !d.removed), 'a patient she is not on the team of leaked');
            const text = JSON.stringify(r.json);
            for (const key of ['"body"', '"preview"', '"lastMessage"']) assert.ok(!text.includes(key), key);
        });
        await check('patients: a doctor off every care team lists all the clinic\'s patients, none as his own, waited on by none (ADR 0022)', async () => {
            const r = await patients(L.juarez, P.lopez);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.deepEqual(r.json.patients.map((p: any) => [p.patient.userId, p.waitingOnMe]).sort(), [[P.ana, false], [P.luis, false]].sort());
            assert.deepEqual([(await patients(L.juarez, P.lopez, '?scope=mine')).json.total, (await patients(L.juarez, P.ruiz, '?scope=mine')).json.total], [0, 2]);
            assert.equal((await patients(L.juarez, P.lopez, '?filter=needs_reply')).json.total, 0);
            assert.equal((await patients(L.juarez, P.desk, '?scope=mine')).json.total, (await patients(L.juarez, P.desk)).json.total, 'the front desk\'s own are all of them');
            assert.deepEqual((await patients(L.juarez, P.lopez, '?scope=nobody')).json, { error: 'invalid_request', field: 'scope' });
        });
        await check('patients: a patient who asks for a doctor waits on that doctor: Ana asks Dra. Ruiz, it is on Ruiz\'s plate, not the front desk\'s', async () => {
            const asked = await call('POST', `/v1/threads/${T.anaDesk}/messages`, P.ana, { body: 'Dra. Ruiz, is the X-ray needed? (selftest)', clientId: randomUUID(), mentions: [L.ruiz] });
            assert.equal(asked.status, 201);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const ana = (list: any) => list.json.patients.find((p: any) => p.patient.userId === P.ana);
            const hers = ana(await patients(L.juarez, P.ruiz, '?filter=needs_reply'));
            assert.deepEqual([hers.standing.stage, hers.standing.doctorId, hers.waitingOnMe], ['waiting_on_doctor', L.ruiz, true]);
            assert.equal(ana(await patients(L.juarez, P.desk, '?filter=needs_reply')), undefined, 'not on the front desk\'s plate');
            const deskRow = ana(await patients(L.juarez, P.desk));
            assert.deepEqual([deskRow.standing.stage, deskRow.waitingOnMe], ['waiting_on_doctor', false]);
            assert.ok((await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.desk)).json.thread.waitingOn.includes(L.ruiz));
            // Her answer ends the wait.
            await call('POST', `/v1/threads/${T.anaDesk}/messages`, P.ruiz, { body: 'Yes, a panoramic one. (selftest)', clientId: randomUUID() });
            assert.equal(ana(await patients(L.juarez, P.ruiz)).standing.stage, 'waiting_on_patient');
        });

        // ------------------------------------------------ Luis at Tijuana, step by step
        let luisDesk = '';
        await check('patients: Luis writes to Tijuana and shows up there needing a reply', async () => {
            const w = await call('POST', '/v1/threads', P.luis, { listingId: L.tijuana, displayName: 'Luis Ejemplo', body: 'Do you do crowns?', clientId: randomUUID() });
            assert.ok([200, 201].includes(w.status));
            luisDesk = w.json.thread.id;
            const luis = luisAt(await patients(L.tijuana, P.tijuana, '?filter=needs_reply'));
            assert.ok(['awaiting_first_reply', 'waiting_on_clinic'].includes(luis.standing.stage));
            assert.deepEqual(luis.doctors, []);
        });
        await check('patients: once Tijuana replies Luis waits on himself and leaves "Needs reply"', async () => {
            await call('POST', `/v1/threads/${luisDesk}/messages`, P.tijuana, { body: 'Yes, we do.', clientId: randomUUID() });
            assert.equal(luisAt(await patients(L.tijuana, P.tijuana)).standing.stage, 'waiting_on_patient');
            assert.equal(luisAt(await patients(L.tijuana, P.tijuana, '?filter=needs_reply')), undefined);
            assert.ok(luisAt(await patients(L.tijuana, P.tijuana, '?filter=no_doctor')));
        });
        await check('patients: closing moves Luis to "Closed" with its reason, out of "All"; writing again brings him back', async () => {
            assert.equal((await call('POST', `/v1/threads/${luisDesk}/status`, P.tijuana, { status: 'closed', reason: 'finished' })).status, 200);
            const closed = await patients(L.tijuana, P.tijuana, '?filter=closed');
            assert.deepEqual([luisAt(closed).standing.stage, luisAt(closed).standing.reason], ['closed', 'finished']);
            assert.equal(luisAt(await patients(L.tijuana, P.tijuana)), undefined, 'a closed patient is not in "All"');
            const overview = (await call('GET', `/v1/listings/${L.tijuana}/patients/${P.luis}`, P.tijuana)).json;
            assert.deepEqual([overview.standing.stage, overview.standing.reason], ['closed', 'finished']);
            assert.ok(overview.activity.some((a: { kind: string; reason: string }) => a.kind === 'closed' && a.reason === 'finished'));
            await call('POST', `/v1/threads/${luisDesk}/messages`, P.luis, { body: 'One more question.', clientId: randomUUID() });
            assert.equal(luisAt(await patients(L.tijuana, P.tijuana, '?filter=needs_reply')).standing.stage, 'waiting_on_clinic');
            assert.equal(luisAt(await patients(L.tijuana, P.tijuana, '?filter=closed')), undefined);
            assert.ok((await call('GET', `/v1/listings/${L.tijuana}/patients/${P.luis}`, P.tijuana)).json.activity.some((a: { kind: string }) => a.kind === 'reopened'));
        });

        // ------------------------------------------------ the patient page's activity
        await check('activity: the front desk sees Ana\'s first contact, care-team events and summary saves, never words', async () => {
            const r = await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.desk);
            assert.equal(r.status, 200);
            assert.deepEqual(Object.keys(r.json).sort(), ['activity', 'firstContact', 'listingId', 'patient', 'standing', 'thread']);
            assert.equal(typeof r.json.firstContact.at, 'string');
            assert.equal(r.json.thread.id, T.anaDesk);
            const listed = (await patients(L.juarez, P.desk, '?q=Ana')).json.patients[0];
            assert.deepEqual(r.json.standing, listed.standing);
            const kinds = new Set(r.json.activity.map((a: { kind: string }) => a.kind));
            for (const k of ['patient_wrote', 'clinic_wrote', 'connected', 'disconnected', 'summary_added']) assert.ok(kinds.has(k), k);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(r.json.activity.some((a: any) => a.kind === 'connected' && a.doctorId === L.lopez));
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const saved = r.json.activity.filter((a: any) => a.kind === 'summary_added');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(saved.every((a: any) => Array.isArray(a.sections) && !a.sections.includes('assessment')));
            const times = r.json.activity.map((a: { at: string }) => a.at);
            assert.deepEqual(times, [...times].sort().reverse());
            // Stepping off and being taken off are told apart: López left on his own twice (newest first), after the front desk had taken him off.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const offs = r.json.activity.filter((a: any) => a.kind === 'disconnected' && a.doctorId === L.lopez);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.deepEqual(offs.map((a: any) => [a.byDoctor, a.byMe]), [[true, false], [true, false], [false, true]]);
            // Not one word of the conversation, team notes included, appears in the answer.
            // The conversation's own summary line (thread.lastMessage.preview) is what the clinic reads in its inbox anyway; the
            // overview's own parts (standing, care team, activity) carry none of it.
            const text = JSON.stringify({ ...r.json, thread: { ...r.json.thread, lastMessage: null } });
            const conversation = (await call('GET', `/v1/threads/${T.anaDesk}`, P.desk)).json.messages;
            for (const m of conversation.filter((x: { body: string | null }) => x.body)) assert.ok(!text.includes(m.body), `message text leaked: ${text.slice(Math.max(0, text.indexOf(m.body) - 200), text.indexOf(m.body) + 100)}`);
        });
        await check('activity: the care team in the overview marks who has stepped off and who is waited on', async () => {
            const r = (await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.desk)).json;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.deepEqual(r.thread.careTeam.map((m: any) => [m.doctorId, m.removedAt !== null]), [[L.ruiz, false], [L.lopez, true]]);
            assert.deepEqual([r.thread.waitingOn.filter((w: string) => w !== L.juarez), r.thread.askedOf.filter((a: { listingId: string }) => a.listingId !== L.juarez)], [[], []], 'no doctor waited on');
        });
        await check('activity: Dr. López, off the care team, still opens the overview as a doctor at the clinic; the patient has no overview of herself', async () => {
            const r = await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.lopez);
            assert.deepEqual([r.status, r.json.thread.me.role, r.json.thread.me.onCareTeam], [200, 'doctor', false]);
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.ana)).status, 404);
        });
        await check('activity: a patient you have no conversation with, a doctor not on the team and another clinic are a 404', async () => {
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/patients/${randomUUID()}`, P.desk)).status, 404);
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.tijuana)).status, 404);
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.soto)).status, 404, 'Dra. Soto has no part at Juárez');
        });

        // ------------------------------------------------ paging
        await check('patients: pages of the list with limit and offset; total stays the whole count', async () => {
            const all = await patients(L.juarez, P.desk, '?sort=name');
            const second = await patients(L.juarez, P.desk, '?sort=name&limit=1&offset=1');
            assert.deepEqual([second.json.total, second.json.offset, second.json.patients.length], [all.json.total, 1, 1]);
            assert.equal(second.json.patients[0].patient.userId, all.json.patients[1].patient.userId);
            assert.equal((await patients(L.juarez, P.desk, '?offset=-1')).status, 400);
            // Past the end: the last page that has patients, never an empty one.
            const past = await patients(L.juarez, P.desk, `?sort=name&limit=1&offset=${all.json.total + 5}`);
            assert.deepEqual([past.json.offset, past.json.patients.length], [all.json.total - 1, 1]);
        });

        // ------------------------------------------------ colleagues on the care team
        await check('care team: Dra. Ruiz sees the whole care team of Ana, López marked removed; López opens Luis, whose care team he was never on', async () => {
            const r = (await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.ruiz)).json;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.deepEqual(r.thread.careTeam.map((m: any) => [m.doctorId, m.removedAt !== null]), [[L.ruiz, false], [L.lopez, true]]);
            assert.equal(r.standing.stage, 'waiting_on_patient');
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/patients/${P.luis}`, P.lopez)).status, 200, 'a doctor at the clinic');
        });
    } finally {
        close();
    }
}
