// Self-test for the privacy agreement: a patient agrees to the notice in force before
// their first message, can take it back, and is asked again when the wording changes.
// The clinic side needs none to answer. Uses Marta, the invented patient who has an
// account and has never written.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Db } from './db.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';

export async function consentChecks(db: Db, check: Check): Promise<void> {
    const { call, close } = await startApp(db);
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const rows = async (user: string) => (await admin.query<{ kind: string; notice_version: string; language: string | null }>(
        'select kind, notice_version, language from messaging.consents where user_id = $1 order by id', [user])).rows;
    const audits = async (action: string) => (await admin.query<{ actor_user_id: string; patient_user_id: string | null }>(
        'select actor_user_id, patient_user_id from messaging.audit_log where action = $1 order by id', [action])).rows;
    const first = (body: string) => ({ listingId: L.juarez, displayName: 'Marta Nueva', body, clientId: randomUUID() });
    let notice = '';
    let thread = '';

    try {
        await check('consent: where you stand is asked signed in, and names the notice in force', async () => {
            assert.equal((await call('GET', '/v1/consent')).status, 401);
            const ana = await call('GET', '/v1/consent', P.ana);
            assert.equal(ana.status, 200);
            assert.equal(ana.json.state, 'agreed');
            assert.match(ana.json.noticeVersion, /^\d{4}-\d{2}-\d{2}$/);
            assert.ok(Date.parse(ana.json.since) < Date.now());
            notice = ana.json.noticeVersion;
            assert.deepEqual((await call('GET', '/v1/consent', P.marta)).json, { noticeVersion: notice, state: 'none', since: null, agreedTo: null });
            assert.equal(ana.json.agreedTo, notice);
        });

        await check('consent: a first message without agreeing is refused, and nothing is kept', async () => {
            const res = await call('POST', '/v1/threads', P.marta, first('Hello, do you take new patients?'));
            assert.deepEqual([res.status, res.json.error], [403, 'consent_needed']);
            assert.equal((await call('GET', '/v1/threads?view=all', P.marta)).json.threads.length, 0);
            const kept = await admin.query('select 1 from messaging.conversations where patient_user_id = $1', [P.marta]);
            assert.equal(kept.rows.length, 0);
        });

        await check('consent: agreeing must name the notice in force and a language it is written in', async () => {
            const old = await call('POST', '/v1/consent', P.marta, { version: '2020-01-01', language: 'es' });
            assert.deepEqual([old.status, old.json.error, old.json.noticeVersion], [409, 'notice_outdated', notice]);
            assert.equal((await call('POST', '/v1/consent', P.marta, { version: notice, language: 'fr' })).status, 400);
            assert.equal((await call('POST', '/v1/consent', P.marta, { language: 'es' })).status, 400);
            assert.equal((await call('POST', '/v1/consent', undefined, { version: notice, language: 'es' })).status, 401);
            assert.deepEqual(await rows(P.marta), []);
        });

        await check('consent: agreeing is recorded once, with the notice and the language it was read in', async () => {
            const res = await call('POST', '/v1/consent', P.marta, { version: notice, language: 'es' });
            assert.deepEqual([res.status, res.json.state, res.json.noticeVersion], [200, 'agreed', notice]);
            assert.equal((await call('POST', '/v1/consent', P.marta, { version: notice, language: 'en' })).json.state, 'agreed');
            assert.deepEqual(await rows(P.marta), [{ kind: 'given', notice_version: notice, language: 'es' }]);
        });

        await check('consent: having agreed, she writes her first message', async () => {
            const res = await call('POST', '/v1/threads', P.marta, first('Hello, do you take new patients?'));
            assert.equal(res.status, 201);
            thread = res.json.thread.id;
        });

        await check('consent: taking it back stops her writing; she still reads, and the clinic may still answer', async () => {
            const res = await call('POST', '/v1/consent/withdraw', P.marta);
            assert.deepEqual([res.status, res.json.state, res.json.agreedTo], [200, 'withdrawn', notice], 'what they last agreed to is still told, so a later change can be shown');
            assert.ok(res.json.since);
            assert.equal((await call('POST', '/v1/consent/withdraw', P.marta)).json.state, 'withdrawn');
            const more = await call('POST', `/v1/threads/${thread}/messages`, P.marta, { body: 'One more thing', clientId: randomUUID() });
            assert.deepEqual([more.status, more.json.error], [403, 'consent_needed']);
            const again = await call('POST', '/v1/threads', P.marta, first('Hello again'));
            assert.deepEqual([again.status, again.json.error], [403, 'consent_needed']);
            const open = await call('GET', `/v1/threads/${thread}`, P.marta);
            assert.deepEqual([open.status, open.json.messages.length], [200, 1]);
            assert.equal((await call('POST', `/v1/threads/${thread}/messages`, P.desk, { body: 'Yes, we do.', clientId: randomUUID() })).status, 201);
            assert.equal((await call('GET', `/v1/threads/${thread}`, P.marta)).json.messages.length, 2);
        });

        await check('consent: agreeing again brings writing back, and every step stays on record', async () => {
            assert.equal((await call('POST', '/v1/consent', P.marta, { version: notice, language: 'en' })).json.state, 'agreed');
            assert.equal((await call('POST', `/v1/threads/${thread}/messages`, P.marta, { body: 'Thank you.', clientId: randomUUID() })).status, 201);
            assert.deepEqual((await rows(P.marta)).map((r) => [r.kind, r.language]), [['given', 'es'], ['withdrawn', null], ['given', 'en']]);
        });

        await check('consent: each step is in the audit log under the person it concerns', async () => {
            const gave = (await audits('consent.give')).filter((r) => r.actor_user_id === P.marta);
            const took = (await audits('consent.withdraw')).filter((r) => r.actor_user_id === P.marta);
            assert.deepEqual([gave.length, took.length], [2, 1]);
            assert.ok([...gave, ...took].every((r) => r.patient_user_id === P.marta));
        });

        await check('consent: the clinic side answers without one, and nobody reads another person\'s', async () => {
            assert.equal((await call('GET', '/v1/consent', P.desk)).json.state, 'none');
            assert.equal((await call('POST', `/v1/threads/${thread}/messages`, P.desk, { body: 'See you then.', clientId: randomUUID() })).status, 201);
            // Withdrawing with nothing on record changes nothing and records nothing.
            assert.equal((await call('POST', '/v1/consent/withdraw', P.desk)).json.state, 'none');
            assert.deepEqual(await rows(P.desk), []);
        });

        await check('consent: a new wording of the notice asks everyone again before their next message', async () => {
            await admin.query(`insert into messaging.privacy_notices (version) values ('2099-01-01')`);
            try {
                assert.deepEqual((await call('GET', '/v1/consent', P.ana)).json, { noticeVersion: '2099-01-01', state: 'outdated', since: null, agreedTo: notice });
                const hers = (await call('GET', '/v1/threads?view=all', P.ana)).json.threads[0].id;
                const res = await call('POST', `/v1/threads/${hers}/messages`, P.ana, { body: 'Still there?', clientId: randomUUID() });
                assert.deepEqual([res.status, res.json.error], [403, 'consent_needed']);
                // The page that still carries the old words cannot record agreement to them.
                assert.equal((await call('POST', '/v1/consent', P.ana, { version: notice, language: 'en' })).status, 409);
                assert.equal((await call('POST', '/v1/consent', P.ana, { version: '2099-01-01', language: 'en' })).json.state, 'agreed');
                assert.equal((await call('POST', `/v1/threads/${hers}/messages`, P.ana, { body: 'Still there?', clientId: randomUUID() })).status, 201);
            } finally {
                await admin.query(`delete from messaging.consents where notice_version = '2099-01-01'`);
                await admin.query(`delete from messaging.privacy_notices where version = '2099-01-01'`);
            }
            assert.equal((await call('GET', '/v1/consent', P.ana)).json.state, 'agreed');
        });

        // The database gets the new wording before the site that shows it is out. Nobody may be stopped from writing in between.
        await check('consent: while the wording changes, the old site keeps working for messages, the new one asks for the new wording, and appointments need it', async () => {
            const [older, newer] = ['2026-12-08', '2026-12-31'];
            await admin.query(`update messaging.privacy_notices set only_from = now() + interval '1 day' where version > $1`, [older]);
            const kept = (await admin.query('select id from messaging.consents where user_id = $1 order by id desc limit 1', [P.marta])).rows[0].id;
            const book = () => call('POST', `/v1/listings/${L.juarez}/appointments`, P.marta,
                { typeId: randomUUID(), calendar: null, times: [new Date(Date.now() + 7 * 86_400_000).toISOString()], movesId: null, displayName: 'Marta Nueva', clientId: randomUUID() });
            const write = () => call('POST', `/v1/threads/${thread}/messages`, P.marta, { body: 'During the change', clientId: randomUUID() });
            try {
                await call('POST', '/v1/consent/withdraw', P.marta);
                // The site before: it names no notice, and agrees to the one it carries.
                assert.deepEqual((await call('GET', '/v1/consent', P.marta)).json.noticeVersion, older);
                const old = await call('POST', '/v1/consent', P.marta, { version: older, language: 'es' });
                assert.deepEqual([old.status, old.json.state], [200, 'agreed']);
                assert.equal((await write()).status, 201, 'the old site stopped her from writing');
                assert.deepEqual([(await book()).json.error], ['consent_needed'], 'an appointment needs the notice that speaks of them');
                // The new site: it says which notice it carries, and asks her for that one.
                const seen = (await call('GET', `/v1/consent?notice=${newer}`, P.marta)).json;
                assert.deepEqual([seen.noticeVersion, seen.state, seen.agreedTo], [newer, 'outdated', older], 'and since which one she has to be told what changed');
                assert.equal((await call('POST', '/v1/consent', P.marta, { version: newer, language: 'es' })).json.state, 'agreed');
                assert.equal((await rows(P.marta)).at(-1)!.notice_version, newer);
                assert.notEqual((await book()).json.error, 'consent_needed');
                // An old page still open: she is already past it, so nothing is asked or changed.
                assert.equal((await call('GET', '/v1/consent', P.marta)).json.state, 'agreed');
                const count = (await rows(P.marta)).length;
                await call('POST', '/v1/consent', P.marta, { version: older, language: 'es' });
                assert.equal((await rows(P.marta)).length, count);
                // A notice nobody knows is answered with the one in force.
                assert.equal((await call('GET', '/v1/consent?notice=2099-01-01', P.marta)).json.noticeVersion, older);
                // The day is over: the old wording no longer counts.
                await admin.query(`delete from messaging.consents where user_id = $1 and notice_version = $2 and kind = 'given' and id > $3`, [P.marta, newer, kept]);
                assert.equal((await write()).status, 201);
                await admin.query(`update messaging.privacy_notices set only_from = now() where version = $1`, [newer]);
                assert.deepEqual([(await write()).json.error], ['consent_needed']);
                assert.equal((await call('POST', '/v1/consent', P.marta, { version: older, language: 'es' })).status, 409);
            } finally {
                await admin.query('delete from messaging.consents where user_id = $1 and id > $2', [P.marta, kept]);
                await admin.query(`update messaging.privacy_notices set only_from = '-infinity' where version = $1`, [newer]);
            }
            assert.equal((await call('GET', '/v1/consent', P.marta)).json.state, 'agreed');
        });
    } finally {
        await admin.end();
        close();
    }
}
