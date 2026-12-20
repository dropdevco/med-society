// Self-test for step 4: the patient summary. Runs after the step 3 checks on the same
// database, which leave Dr. López off Ana's care team (he stepped off) and Dra. Ruiz on
// both Ana's and Luis's. Ana's summary at Juárez comes from seed.sql (entries 5e..01 to
// 5e..06). An entry may rest on a message of the patient's conversation (ADR 0020).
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
const JUAREZ = 'c1000000-0000-4000-8000-000000000001';
const L = { lopez: 'd1000000-0000-4000-8000-000000000001' };
const T = { anaDesk: 'a0000000-0000-4000-8000-000000000001' };
const E = {
    symptom: '5e000000-0000-4000-8000-000000000002',
    allergy: '5e000000-0000-4000-8000-000000000003',
    assessment: '5e000000-0000-4000-8000-000000000005',
};
const MSG = {
    anaFirst: '9e000000-0000-4000-8000-000000000001',      // Ana at Juárez: her first message
    anaPenicillin: '9e000000-0000-4000-8000-000000000003', // Ana at Juárez: the one entry 5e..02 rests on
    lopezToAna: '9e000000-0000-4000-8000-000000000004',    // Dr. López, in Ana's conversation
    teamNote: '9e000000-0000-4000-8000-000000000010',      // Dr. López's note to the front desk: a team note
    anaTijuana: '9e000000-0000-4000-8000-000000000006',    // Ana at Tijuana, another clinic
    luisWalkIns: '9e000000-0000-4000-8000-000000000007',   // Luis at Juárez, another patient
};

interface Entry { id: string; section: string; kind: string; body: string | null; author: { role: string; mine: boolean };
    checks: { count: number; byMe: boolean }; replacesId: string | null;
    message: { id: string; side: string; body: string | null; takenBack: boolean; senderDoctorId: string | null } | null }

export async function summaryChecks(db: Db, check: Check): Promise<void> {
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
    const summary = (who: string, patient: string, query = '') => call('GET', `/v1/listings/${JUAREZ}/patients/${patient}/summary${query}`, who);
    const add = (who: string, patient: string, body: unknown) => call('POST', `/v1/listings/${JUAREZ}/patients/${patient}/summary/entries`, who, body);
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const audited = async (action: string) =>
        Number((await admin.query<{ n: string }>('select count(*) n from messaging.audit_log where action = $1', [action])).rows[0]?.n);

    try {
        // ------------------------------------------------ reading
        await check('summary: Ana reads her whole summary, assessment included', async () => {
            const r = await summary(P.ana, P.ana);
            assert.equal(r.status, 200);
            assert.deepEqual(r.json.me, { role: 'patient', canAdd: false, canSeeAssessments: true, canCheck: false });
            const s = r.json.sections;
            assert.deepEqual(Object.keys(s), ['reason', 'symptom', 'history', 'medication', 'allergy', 'assessment', 'logistics']);
            assert.deepEqual([s.reason.length, s.symptom.length, s.history.length, s.allergy.length, s.assessment.length], [1, 1, 0, 1, 1]);
            assert.equal(s.medication[0].kind, 'none_reported');
            assert.equal(s.allergy[0].checks.count, 1, 'Dr. López checked the allergy');
            assert.equal(s.symptom[0].onset !== null, true);
            assert.equal(s.symptom[0].message.id, MSG.anaPenicillin, 'the symptom rests on her own message');
            assert.deepEqual([s.symptom[0].message.side, s.symptom[0].message.takenBack, s.symptom[0].message.senderDoctorId], ['patient', false, null]);
            assert.ok(s.symptom[0].message.body.includes('penicillin'));
            assert.equal(s.reason[0].message, null, 'an entry written by hand has no message');
        });
        await check('summary: the front desk gets every section except assessments', async () => {
            const r = await summary(P.desk, P.ana);
            assert.equal(r.json.me.role, 'front_desk');
            assert.equal(r.json.me.canSeeAssessments, false);
            assert.ok(!('assessment' in r.json.sections));
        });
        await check('summary: Dra. Ruiz, on Ana\'s care team, gets assessments and may review', async () => {
            const r = await summary(P.ruiz, P.ana);
            assert.deepEqual([r.json.me.role, r.json.me.canCheck, r.json.sections.assessment.length], ['doctor', true, 1]);
        });
        await check('summary: Dr. López, off Ana\'s care team, still reads it, assessments included, as a doctor at the clinic (ADR 0022)', async () => {
            const r = await summary(P.lopez, P.ana);
            assert.deepEqual([r.status, r.json.me.role, r.json.me.canCheck, r.json.sections.assessment.length], [200, 'doctor', true, 1]);
        });
        await check('summary: another clinic, or a patient who never wrote here, is a 404', async () => {
            assert.equal((await summary(P.tijuana, P.ana)).status, 404);
            assert.equal((await summary(P.desk, randomUUID())).status, 404);
        });
        await check('summary: Luis has none yet; it reads as empty', async () => {
            const r = await summary(P.desk, P.luis);
            assert.ok(!('summaryId' in r.json) && !('listingId' in r.json), 'nothing the screen does not read');
            assert.ok(Object.values(r.json.sections).every((v) => (v as unknown[]).length === 0));
            assert.equal(r.json.patient.name, 'Luis Ejemplo');
        });

        // ------------------------------------------------ adding
        await check('add: the front desk writes down Luis\'s reason; the summary is created; the old fromMessageId is ignored', async () => {
            const r = await add(P.desk, P.luis, { section: 'reason', body: 'Walk-in visit on a Saturday (test)', fromMessageId: MSG.lopezToAna });
            assert.equal(r.status, 201);
            assert.ok(r.json.summaryId);
            assert.deepEqual(r.json.entries[0].author, { role: 'front_desk', mine: true });
            assert.equal(r.json.entries[0].message, null);
        });
        let logistics = '';
        await check('add: several entries in one call', async () => {
            const r = await add(P.desk, P.luis, { entries: [
                { section: 'symptom', body: 'Knee pain (test)', onset: '2026-11-01' },
                { section: 'logistics', body: 'Prefers Saturdays (test)' },
                { section: 'allergy', kind: 'none_reported' },
            ] });
            assert.equal(r.status, 201);
            assert.deepEqual(r.json.entries.map((e: Entry) => e.section), ['symptom', 'logistics', 'allergy']);
            logistics = r.json.entries[1].id;
        });
        await check('add: a batch is all or nothing', async () => {
            const before = (await summary(P.desk, P.luis)).json.sections.history.length;
            const r = await add(P.desk, P.luis, { entries: [
                { section: 'history', body: 'Should not stay (test)' },
                { section: 'assessment', body: 'x' },
            ] });
            assert.equal(r.status, 403);
            assert.equal((await summary(P.desk, P.luis)).json.sections.history.length, before);
        });
        await check('add: only doctors write assessments', async () => {
            assert.deepEqual((await add(P.desk, P.luis, { section: 'assessment', body: 'x' })).json, { error: 'doctors_only' });
            assert.deepEqual((await add(P.luis, P.luis, { section: 'assessment', body: 'x' })).json, { error: 'cannot_add' });
        });
        await check('add: "none reported" has no text and only fits history, medication, allergy', async () => {
            assert.deepEqual((await add(P.desk, P.luis, { section: 'history', kind: 'none_reported', body: 'x' })).json,
                { error: 'invalid_request', field: 'body' });
            assert.deepEqual((await add(P.desk, P.luis, { section: 'symptom', kind: 'none_reported' })).json,
                { error: 'invalid_request', field: 'kind' });
        });
        await check('add: fields are checked (section, body, onset)', async () => {
            assert.deepEqual((await add(P.desk, P.luis, { section: 'diagnosis', body: 'x' })).json, { error: 'invalid_request', field: 'section' });
            assert.deepEqual((await add(P.desk, P.luis, { section: 'symptom' })).json, { error: 'invalid_request', field: 'body' });
            assert.deepEqual((await add(P.desk, P.luis, { section: 'symptom', body: 'x', onset: '2026-02-30' })).json, { error: 'invalid_request', field: 'onset' });
            assert.deepEqual((await add(P.desk, P.luis, { entries: [{ section: 'symptom', body: 'x' }, { section: 'nope' }] })).json,
                { error: 'invalid_request', field: 'entries[1].section' });
        });
        await check('add: a patient reads their summary but cannot add to it, correct it or withdraw from it (403)', async () => {
            const before = (await summary(P.desk, P.luis, '?history=true')).json.history.length;
            const r = await add(P.luis, P.luis, { section: 'medication', body: 'Ibuprofen 400 mg (test)' });
            assert.deepEqual([r.status, r.json], [403, { error: 'cannot_add' }]);
            assert.equal((await add(P.ana, P.ana, { section: 'allergy', body: 'x', replacesId: E.allergy })).status, 403);
            assert.equal((await add(P.ana, P.ana, { section: 'allergy', kind: 'retraction', replacesId: E.allergy })).status, 403);
            assert.equal((await summary(P.desk, P.luis, '?history=true')).json.history.length, before, 'something was written');
            assert.equal((await summary(P.luis, P.luis)).status, 200, 'he still reads it');
        });
        let ruizAssessment = '';
        await check('add: Dra. Ruiz writes an assessment for Luis', async () => {
            const r = await add(P.ruiz, P.luis, { section: 'assessment', body: 'Possible meniscus tear; exam needed (test)' });
            assert.deepEqual([r.status, r.json.entries[0].author.role], [201, 'doctor']);
            ruizAssessment = r.json.entries[0].id;
        });

        // ------------------------------------------------ resting on a message
        const asAna = (text: string) => call('POST', `/v1/threads/${T.anaDesk}/messages`, P.ana, { body: text, clientId: randomUUID() });
        let cited = '';
        await check('message: an entry can rest on a message of the patient\'s; it comes back with the message\'s words', async () => {
            const r = await add(P.desk, P.ana, { section: 'history', body: 'Penicillin allergy, in her words (test)', messageId: MSG.anaPenicillin });
            assert.equal(r.status, 201);
            cited = r.json.entries[0].id;
            assert.deepEqual([r.json.entries[0].message.id, r.json.entries[0].message.side, r.json.entries[0].message.takenBack],
                [MSG.anaPenicillin, 'patient', false]);
            assert.ok(r.json.entries[0].message.body.includes('penicillin'));
        });
        await check('message: an entry can rest on the message alone, with no words of its own', async () => {
            const r = await add(P.desk, P.ana, { section: 'symptom', messageId: MSG.anaFirst });
            assert.deepEqual([r.status, r.json.entries[0].body, r.json.entries[0].message.id], [201, null, MSG.anaFirst]);
        });
        await check('message: a clinic message (Dr. López\'s, with his listing id) can be cited too; the patient reads the entry', async () => {
            const r = await add(P.ruiz, P.ana, { section: 'assessment', body: 'Panoramic X-ray requested by Dr. López (test)', messageId: MSG.lopezToAna });
            assert.equal(r.status, 201);
            assert.deepEqual([r.json.entries[0].message.side, r.json.entries[0].message.senderDoctorId], ['clinic', L.lopez]);
            const hers = (await summary(P.ana, P.ana)).json.sections;
            assert.ok(hers.assessment.some((e: Entry) => e.message?.id === MSG.lopezToAna));
        });
        await check('message: a team note cannot be cited, by the front desk or a doctor (400 cannot_cite): the patient could not read it', async () => {
            for (const who of [P.desk, P.ruiz]) {
                const r = await add(who, P.ana, { section: 'logistics', body: 'x', messageId: MSG.teamNote });
                assert.deepEqual([r.status, r.json.error], [400, 'cannot_cite']);
            }
        });
        await check('message: another patient\'s message or another clinic\'s cannot be cited (400 cannot_cite)', async () => {
            assert.deepEqual((await add(P.desk, P.ana, { section: 'logistics', body: 'x', messageId: MSG.luisWalkIns })).json, { error: 'cannot_cite' });
            assert.deepEqual((await add(P.desk, P.ana, { section: 'logistics', body: 'x', messageId: MSG.anaTijuana })).json, { error: 'cannot_cite' });
            assert.deepEqual((await add(P.desk, P.ana, { section: 'logistics', body: 'x', messageId: randomUUID() })).json, { error: 'cannot_cite' });
        });
        await check('message: one that is not an id, or on something that is not an entry, is refused', async () => {
            assert.deepEqual((await add(P.desk, P.ana, { section: 'logistics', body: 'x', messageId: 'nope' })).json, { error: 'invalid_request', field: 'messageId' });
            assert.deepEqual((await add(P.desk, P.ana, { section: 'logistics', kind: 'retraction', replacesId: cited, messageId: MSG.anaFirst })).json,
                { error: 'invalid_request', field: 'messageId' });
        });
        await check('message: a batch with one citation that is refused writes nothing', async () => {
            const before = (await summary(P.desk, P.ana, '?history=true')).json.history.length;
            const r = await add(P.desk, P.ana, { entries: [
                { section: 'logistics', body: 'Should not stay (test)' },
                { section: 'logistics', body: 'x', messageId: MSG.teamNote },
            ] });
            assert.deepEqual([r.status, r.json.error, r.json.entry], [400, 'cannot_cite', 1]);
            assert.equal((await summary(P.desk, P.ana, '?history=true')).json.history.length, before);
        });
        await check('message: a message taken back cannot be cited; one already cited can no longer be taken back (its entry would go blank)', async () => {
            const gone = (await asAna('Typed by mistake (selftest)')).json.message.id as string;
            assert.equal((await call('POST', `/v1/messages/${gone}/take-back`, P.ana)).status, 200);
            assert.deepEqual((await add(P.desk, P.ana, { section: 'logistics', body: 'x', messageId: gone })).json, { error: 'cannot_cite' });
            const kept = (await asAna('My ankle also hurts (selftest)')).json.message.id as string;
            const entry = (await add(P.desk, P.ana, { section: 'symptom', body: 'Ankle pain (test)', messageId: kept })).json.entries[0].id as string;
            const r = await call('POST', `/v1/messages/${kept}/take-back`, P.ana);
            assert.deepEqual([r.status, r.json], [409, { error: 'in_summary' }]);
            for (const who of [P.ana, P.desk, P.ruiz]) {
                const e = ((await summary(who, P.ana)).json.sections.symptom as Entry[]).find((x) => x.id === entry)!;
                assert.deepEqual([e.body, e.message!.body, e.message!.takenBack], ['Ankle pain (test)', 'My ankle also hurts (selftest)', false], `as ${who}`);
            }
        });
        await check('message: the history carries the message too', async () => {
            const h = (await summary(P.desk, P.ana, '?history=true')).json.history as Entry[];
            assert.ok(h.some((e) => e.id === cited && e.message?.id === MSG.anaPenicillin));
        });

        // ------------------------------------------------ corrections and retractions
        let corrected = '';
        await check('correct: Dra. Ruiz corrects her assessment; only the new one is current', async () => {
            const r = await add(P.ruiz, P.luis, { section: 'assessment', body: 'Meniscus tear likely; MRI first (test)', replacesId: ruizAssessment });
            assert.equal(r.status, 201);
            corrected = r.json.entries[0].id;
            const now = (await summary(P.ruiz, P.luis)).json.sections.assessment;
            assert.deepEqual(now.map((e: Entry) => e.id), [corrected]);
        });
        await check('correct: an entry already corrected can\'t be corrected again (409)', async () => {
            const r = await add(P.ruiz, P.luis, { section: 'assessment', body: 'x', replacesId: ruizAssessment });
            assert.deepEqual([r.status, r.json.error], [409, 'already_replaced']);
        });
        await check('correct: only its author corrects an assessment', async () => {
            assert.equal((await add(P.ruiz, P.ana, { section: 'assessment', body: 'x', replacesId: E.assessment })).json.error, 'cannot_replace');
        });
        await check('correct: a correction stays in its section', async () => {
            assert.equal((await add(P.desk, P.luis, { section: 'history', body: 'x', replacesId: logistics })).json.error, 'cannot_replace');
        });
        await check('retract: the front desk withdraws Luis\'s logistics; it leaves the current summary', async () => {
            const r = await add(P.desk, P.luis, { section: 'logistics', kind: 'retraction', replacesId: logistics });
            assert.equal(r.status, 201);
            assert.equal((await summary(P.desk, P.luis)).json.sections.logistics.length, 0);
        });
        await check('retract: a retraction must name what it withdraws', async () => {
            assert.deepEqual((await add(P.desk, P.luis, { section: 'logistics', kind: 'retraction' })).json,
                { error: 'invalid_request', field: 'replacesId' });
        });
        await check('history: ?history=true lists every version, with what replaced what', async () => {
            const r = await summary(P.ruiz, P.luis, '?history=true');
            const h = r.json.history as (Entry & { replacedBy: string | null })[];
            const first = h.find((e) => e.id === ruizAssessment)!;
            assert.equal(first.replacedBy, corrected);
            assert.ok(h.some((e) => e.kind === 'retraction'));
            // Now holds only what stands: never a replaced version, a retraction or an ended one.
            const now = Object.values((await summary(P.ruiz, P.luis)).json.sections as Record<string, Entry[]>).flat();
            assert.ok(now.every((e) => e.kind !== 'retraction' && e.kind !== 'ended' && !h.some((x) => x.replacesId === e.id)));
            assert.ok(!now.some((e) => e.id === ruizAssessment) && now.some((e) => e.id === corrected));
        });
        await check('history: the front desk\'s history has no assessments either', async () => {
            const h = (await summary(P.desk, P.luis, '?history=true')).json.history as Entry[];
            assert.ok(h.length > 0 && h.every((e) => e.section !== 'assessment'));
        });

        // ------------------------------------------------ doctors' checks
        await check('check: Dra. Ruiz checks Ana\'s symptom; checking again later is kept and moves "last checked"', async () => {
            const first = await call('POST', `/v1/summary/entries/${E.symptom}/check`, P.ruiz);
            assert.deepEqual([first.status, first.json.entry.checks.count, first.json.entry.checks.byMe], [200, 1, true]);
            await new Promise((ok) => setTimeout(ok, 20));
            const again = await call('POST', `/v1/summary/entries/${E.symptom}/check`, P.ruiz);
            assert.equal(again.json.entry.checks.count, 1, 'one doctor, however many times');
            assert.ok(again.json.entry.lastCheckedAt > first.json.entry.lastCheckedAt);
        });
        await check('check: only doctors at the clinic check, on the care team or not (front desk, patient refused; another clinic 404)', async () => {
            assert.deepEqual((await call('POST', `/v1/summary/entries/${E.allergy}/check`, P.desk)).json, { error: 'cannot_check' });
            assert.deepEqual((await call('POST', `/v1/summary/entries/${E.allergy}/check`, P.ana)).json, { error: 'cannot_check' });
            assert.equal((await call('POST', `/v1/summary/entries/${E.allergy}/check`, P.lopez)).status, 200, 'off the care team, still a doctor at the clinic');
            assert.equal((await call('POST', `/v1/summary/entries/${E.allergy}/check`, P.tijuana)).status, 404);
        });
        await check('check: an assessment the front desk can\'t see is a 404 to it', async () => {
            assert.equal((await call('POST', `/v1/summary/entries/${E.assessment}/check`, P.desk)).status, 404);
        });

        // ------------------------------------------------ audit
        await check('audit: reads, history, additions and checks are recorded', async () => {
            assert.ok((await audited('summary.open')) >= 5);
            assert.ok((await audited('summary.history')) >= 2);
            assert.ok((await audited('summary.add_entry')) >= 7);
            assert.ok((await audited('summary.check_entry')) >= 2);
        });
    } finally {
        server.close();
        await admin.end();
    }
}
