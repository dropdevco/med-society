// Self-test for the third security review: someone at a clinic who is also its patient sees
// nothing of the clinic's side about themself (the Patients list, their patient page, alerts);
// names refuse invisible characters; odd dates are refused; a copy of one's data is limited per
// hour; and one sign-in can't hold every database connection.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { demoResolver } from './context.js';
import type { Db } from './db.js';
import { nameField } from './http.js';
import { rateLimiter } from './limits.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';

const ANA_DESK = 'a0000000-0000-4000-8000-000000000001';
const ANA_ASKS_LOPEZ = '9e000000-0000-4000-8000-000000000005';

export async function hardeningChecks(db: Db, check: Check): Promise<void> {
    // Ana was the clinic's patient first, then joined its front desk.
    const demo = demoResolver();
    const resolver = {
        async resolve(authorization: string | undefined) {
            const ctx = await demo.resolve(authorization);
            return ctx.userId === P.ana ? { ...ctx, providerIds: [L.juarez] } : ctx;
        },
    };
    const app = await startApp(db, { resolver });
    try {
        await check('dual role: Ana at the front desk is not in the clinic\'s Patients list', async () => {
            const r = await app.call('GET', `/v1/listings/${L.juarez}/patients`, P.ana);
            assert.equal(r.status, 200);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(!(r.json.patients as any[]).some((p) => p.patient.userId === P.ana), 'she sees her own row, with its flags and standing');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok((r.json.patients as any[]).some((p) => p.patient.userId === P.luis), 'she still sees the other patients');
        });
        await check('dual role: nor can she open her own patient page (404)', async () => {
            assert.equal((await app.call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.ana)).status, 404);
        });
        await check('dual role: an urgent flag on her message is in the clinic\'s alerts, not in hers', async () => {
            assert.equal((await app.call('POST', `/v1/messages/${ANA_ASKS_LOPEZ}/flag`, P.desk, { urgent: true })).status, 200);
            const desk = (await app.call('GET', `/v1/listings/${L.juarez}/alerts`, P.desk)).json;
            const hers = (await app.call('GET', `/v1/listings/${L.juarez}/alerts`, P.ana)).json;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const about = (a: any[]) => a.filter((x) => x.threadId === ANA_DESK && x.reason === 'urgent').length;
            assert.ok(about(desk.recent) > 0, 'the front desk was told');
            assert.equal(about(hers.recent), 0, 'she sees the clinic\'s alert about her own message');
            assert.equal((await app.call('POST', `/v1/messages/${ANA_ASKS_LOPEZ}/flag`, P.desk, { urgent: false })).status, 200);
        });
        await check('names: invisible and reordering characters are removed; line breaks and controls refused; checked as stored', async () => {
            for (const name of ['Ana\nMedSociety', 'Ana\tPrueba', 'Ana\u0085X', 'Ana\u0000']) {
                const r = await app.call('POST', '/v1/threads', P.luis, { listingId: L.tijuana, displayName: name, body: 'Hola (selftest)', clientId: randomUUID() });
                assert.deepEqual([r.status, r.json], [400, { error: 'invalid_request', field: 'displayName' }], JSON.stringify(name));
            }
            // Grows under NFC (1 to 2 code points each): measured after, so a 400, not a 500.
            const grows = await app.call('POST', '/v1/threads', P.luis, { listingId: L.tijuana, displayName: '\u0958'.repeat(120), body: 'Hola (selftest)', clientId: randomUUID() });
            assert.equal(grows.status, 400);
            // What is stored is the name without them, measured after.
            assert.equal(nameField({ n: ' A\u00ADna\u202E Prue\u200Bba ' }, 'n', 1, 120), 'Ana Prueba');
            assert.equal(nameField({ n: 'Jose\u0301' }, 'n', 1, 120), 'Jos\u00E9', 'NFC');
            assert.throws(() => nameField({ n: '\u200B\u202E' }, 'n', 1, 120), 'nothing left is too short');
        });
        await check('dates: a year outside 2000-9999 is refused, not a 500', async () => {
            for (const before of ['+275760-09-13T00:00:00Z', '-000001-01-01T00:00:00Z', '1999-12-31T23:59:59Z']) {
                assert.equal((await app.call('GET', `/v1/threads?before=${encodeURIComponent(before)}`, P.luis)).status, 400, before);
            }
        });
    } finally {
        app.close();
    }

    const tight = await startApp(db, { exportLimiter: rateLimiter(1, 3_600_000), maxInFlight: 1 });
    try {
        await check('limits: a copy of one\'s data can be downloaded only so often', async () => {
            assert.equal((await tight.call('GET', '/v1/me/export', P.luis)).status, 200);
            assert.equal((await tight.call('GET', '/v1/me/export', P.luis)).status, 429);
        });
        await check('limits: one sign-in can\'t have more requests in progress than its share', async () => {
            const answers = await Promise.all(Array.from({ length: 12 }, () => tight.call('GET', '/v1/threads', P.marta)));
            assert.ok(answers.some((r) => r.status === 429), 'twelve at once all went through');
            assert.ok(answers.some((r) => r.status === 200));
            assert.equal((await tight.call('GET', '/v1/threads', P.marta)).status, 200, 'the count goes back down');
        });
    } finally {
        tight.close();
    }
}
