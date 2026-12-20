// Self-test for a patient's rights over their data (ARCO): a copy of everything messaging
// holds about them as a patient, and its deletion 7 days after they ask. Runs last: it
// deletes Ana's conversations.
import assert from 'node:assert/strict';
import pg from 'pg';
import type { Db } from './db.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';
import { eraseDue } from './sweep.js';

const T = { anaDesk: 'a0000000-0000-4000-8000-000000000001', luisDesk: 'a0000000-0000-4000-8000-000000000003' };

export async function rightsChecks(db: Db, check: Check): Promise<void> {
    const { call, close } = await startApp(db);
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const audited = async (action: string, user: string) => Number((await admin.query<{ n: string }>(
        'select count(*) n from messaging.audit_log where action = $1 and actor_user_id = $2 and patient_user_id = $2', [action, user])).rows[0]?.n);
    try {
        await check('rights: Ana\'s copy holds her conversations, messages and whole summary, never a team note', async () => {
            const r = await call('GET', '/v1/me/export', P.ana);
            assert.equal(r.status, 200);
            const { conversations, summaries, consents, alertContacts } = r.json;
            assert.ok(conversations.some((c: { id: string }) => c.id === T.anaDesk));
            assert.ok(!conversations.some((c: { id: string }) => c.id === T.luisDesk), 'only her own conversations');
            const desk = conversations.find((c: { id: string }) => c.id === T.anaDesk);
            assert.ok(desk.messages.some((m: { from: string }) => m.from === 'you') && desk.messages.some((m: { from: string }) => m.from === 'clinic'));
            const seen = (await call('GET', `/v1/threads/${T.anaDesk}`, P.ana)).json.messages.length;
            assert.equal(desk.messages.length >= seen, true, 'every message she can read');
            const text = JSON.stringify(r.json);
            assert.ok(!text.includes('Test team note'), 'a team note leaked into her copy');
            assert.ok(!text.includes('Do you accept walk-ins'), 'another patient\'s message leaked');
            assert.ok(summaries[0].entries.some((e: { section: string }) => e.section === 'assessment'), 'she reads her assessments, so she gets them');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const takenBack = conversations.flatMap((c: any) => c.messages).filter((m: any) => m.takenBackAt);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(takenBack.length > 0 && takenBack.every((m: any) => typeof m.takenBackText === 'string' && m.text === null), 'her own taken-back words are in her copy');
            assert.ok(!text.includes(P.lopez) && !text.includes(P.desk), 'no clinic staff ids');
            assert.ok(consents.length >= 1 && alertContacts.length >= 0);
            assert.equal(await audited('patient.export', P.ana), 1);
        });
        await check('rights: the front desk\'s copy holds nothing of the clinic\'s patients', async () => {
            const r = (await call('GET', '/v1/me/export', P.desk)).json;
            assert.deepEqual([r.conversations, r.summaries], [[], []]);
        });
        await check('rights: asking for deletion schedules it in 7 days; asking again changes nothing; it can be cancelled', async () => {
            assert.deepEqual((await call('GET', '/v1/me/erasure', P.ana)).json, { erasure: null, delayDays: 7 });
            const asked = (await call('POST', '/v1/me/erasure', P.ana)).json;
            const days = (Date.parse(asked.erasure.dueAt) - Date.parse(asked.erasure.requestedAt)) / 86_400_000;
            assert.equal(Math.round(days), 7);
            assert.deepEqual((await call('POST', '/v1/me/erasure', P.ana)).json, asked, 'asking twice is the same request');
            assert.deepEqual((await call('GET', '/v1/me/erasure', P.luis)).json.erasure, null, 'Luis does not see hers');
            assert.deepEqual((await call('POST', '/v1/me/erasure/cancel', P.luis)).json.cancelled, false);
            const cancelled = (await call('POST', '/v1/me/erasure/cancel', P.ana)).json;
            assert.deepEqual([cancelled.cancelled, cancelled.erasure], [true, null]);
            assert.equal((await call('POST', '/v1/me/erasure')).status, 401);
            assert.deepEqual([await audited('patient.erasure_request', P.ana), await audited('patient.erasure_cancel', P.ana)], [1, 1]);
        });
        await check('rights: once due, her conversations and summary are deleted for everyone; Luis and the clinic\'s other patients stay', async () => {
            await call('POST', '/v1/me/erasure', P.ana);
            assert.equal(await eraseDue(db), 0, 'not before it is due');
            await admin.query(`update messaging.erasure_requests set requested_at = requested_at - interval '8 days', due_at = due_at - interval '8 days'
                                where cancelled_at is null and completed_at is null`);
            assert.equal(await eraseDue(db), 1);
            assert.deepEqual((await call('GET', '/v1/threads', P.ana)).json.threads, []);
            assert.equal((await call('GET', `/v1/threads/${T.anaDesk}`, P.desk)).status, 404, 'gone for the clinic too');
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}/summary`, P.desk)).status, 404);
            assert.equal((await call('GET', `/v1/threads/${T.luisDesk}`, P.desk)).status, 200, 'Luis\'s conversation stays');
            assert.equal((await call('GET', '/v1/consent', P.ana)).json.state, 'withdrawn', 'writing again asks her to agree again');
            const copy = (await call('GET', '/v1/me/export', P.ana)).json;
            assert.deepEqual([copy.conversations, copy.summaries], [[], []]);
            assert.equal(copy.deletionRequests.filter((d: { completedAt: string | null }) => d.completedAt).length, 1, 'the request itself is kept');
        });
    } finally {
        close();
        await admin.end();
    }
}
