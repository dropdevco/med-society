// Self-test for alerts and "a colleague is typing": whom an alert is for (the front desk when
// a patient writes and asks for nobody, whoever she mentions, the patient when the clinic
// answers, a mentioned colleague, a doctor who is added), where it goes (the clinic's own
// list, the listing's phone and e-mail, the clinic when a doctor has nothing), one alert per
// recipient until they open the conversation, none to someone looking at it, who may keep
// which contacts, and that the patient never learns who types.
// Runs last, after the other files have changed the data, so it clears what it needs first.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { alertEmail, ghlSender, teamAlertEmail, type AlertSender, type AlertToSend } from './alert-sender.js';
import { testAlert } from './alert-test.js';
import { cleanContact, managesAlerts, queueAlert } from './alerts.js';
import { loadConfig, loadLocalEnv } from './config.js';
import type { Db } from './db.js';
import { HttpError } from './errors.js';
import { rateLimiter } from './limits.js';
import { createWatch } from './presence.js';
import { demoDoctors } from './doctors.js';
import { demoResolver } from './context.js';
import { demoListings } from './listings.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';

const T = {
    anaDesk: 'a0000000-0000-4000-8000-000000000001',
    luisDesk: 'a0000000-0000-4000-8000-000000000003',
    luisSoto: 'a0000000-0000-4000-8000-000000000005',
};

/** No database: the tidy-up of numbers and addresses, who keeps what, and presence on a clock we move. */
export async function alertUnitChecks(check: Check): Promise<void> {
    await check('alerts: a number is kept as digits, an e-mail in lower case; anything else is refused', () => {
        assert.equal(cleanContact('phone', '+1 (202) 555-0199'), '+12025550199');
        assert.equal(cleanContact('phone', '202.555.0199'), '2025550199');
        assert.equal(cleanContact('email', ' Recepcion@Clinica-Demo.Example '), 'recepcion@clinica-demo.example');
        for (const [channel, bad] of [['phone', '12345'], ['phone', 'call me'], ['phone', '+1 202 555 0199 ext 4'], ['email', 'no-at-sign'], ['email', 'a@b']] as const) {
            assert.throws(() => cleanContact(channel, bad), (e) => e instanceof HttpError && e.code === 'invalid_request', `accepted ${bad}`);
        }
    });
    await check('alerts: a listing\'s contacts are kept by its team, or by the doctor whose listing it is', () => {
        const base = { userId: P.desk, source: 'demo' as const, name: null, email: null };
        assert.equal(managesAlerts({ ...base, providerIds: [L.juarez], doctorLinks: [] }, L.juarez), true);
        assert.equal(managesAlerts({ ...base, providerIds: [L.juarez], doctorLinks: [] }, L.lopez), false, 'the front desk doesn\'t keep a doctor\'s');
        assert.equal(managesAlerts({ ...base, providerIds: [], doctorLinks: [`${L.juarez}:${L.lopez}`] }, L.lopez), true);
        assert.equal(managesAlerts({ ...base, providerIds: [], doctorLinks: [`${L.juarez}:${L.lopez}`] }, L.juarez), false, 'a doctor doesn\'t keep the clinic\'s');
        assert.equal(managesAlerts({ ...base, providerIds: [], doctorLinks: [] }, L.juarez), false);
    });

    // ------------------------------------------------ sending through GHL (a stand-in answers for it)
    const alert = (over: Partial<AlertToSend> = {}): AlertToSend =>
        ({ id: 'a1', channel: 'email', to: 'recepcion@clinica-demo.example', reason: 'patient_wrote', threadId: T.luisDesk, ...over });
    /** A stand-in for GHL that notes each request and answers as told. */
    const ghl = (answers: { contact?: number; send?: number; down?: boolean } = {}) => {
        const calls: { path: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
        const fake = (async (url: string | URL | Request, init?: RequestInit) => {
            if (answers.down) throw new Error('offline');
            const path = String(url).replace('https://services.leadconnectorhq.com', '');
            calls.push({ path, headers: init!.headers as Record<string, string>, body: JSON.parse(String(init!.body)) });
            const status = path === '/contacts/upsert' ? answers.contact ?? 200 : answers.send ?? 201;
            const ok = status >= 200 && status < 300;
            return new Response(JSON.stringify(!ok ? { message: 'Template is not approved' } : path === '/contacts/upsert' ? { contact: { id: 'c-123' } } : {}), { status });
        }) as typeof fetch;
        return { calls, fake };
    };
    const base = { token: 'test-token', locationId: 'loc-1', siteUrl: 'https://medsociety.one', demo: true, testEmail: null, testPhone: null, whatsappTemplate: null };

    await check('send: an e-mail alert goes to the test address through GHL, saying only that something is waiting', async () => {
        const { calls, fake } = ghl();
        const sender = ghlSender({ ...base, testEmail: 'tester@test-inbox.example', fetch: fake });
        assert.equal(sender.test, true);
        assert.deepEqual(await sender.deliver(alert()), { ok: true, test: true });
        assert.deepEqual(calls.map((c) => c.path), ['/contacts/upsert', '/conversations/messages']);
        assert.deepEqual(calls[0]!.body, { locationId: 'loc-1', email: 'tester@test-inbox.example', source: 'MedSociety' }, 'only the address: nothing saying what it is for');
        assert.equal(calls[0]!.headers.Authorization, 'Bearer test-token');
        const mail = calls[1]!.body;
        assert.deepEqual([mail.type, mail.contactId], ['Email', 'c-123']);
        assert.ok(String(mail.html).includes('href="https://medsociety.one/messages"'), 'the link leads to the inbox');
        assert.ok(!JSON.stringify(calls).includes(T.luisDesk), 'a conversation id went to GHL');
        assert.ok(!JSON.stringify(calls).includes('recepcion@clinica-demo.example'), 'the real address went to GHL');
    });
    await check('send: the words of an alert are fixed, in both languages, with nothing from the conversation', () => {
        for (const reason of ['patient_wrote', 'clinic_wrote', 'mentioned', 'connected', 'urgent'] as const) {
            const mail = alertEmail(reason, 'https://medsociety.one/messages/x');
            assert.ok(mail.subject.startsWith('MedSociety: ') && mail.html.includes('MedSociety') && mail.html.includes('Abrir MedSociety'));
            assert.equal((mail.html.match(/href=/g) ?? []).length, 1, 'one link: the conversation');
        }
    });
    await check('send: phone alerts wait for a WhatsApp template; with one they go to the test number as that template', async () => {
        const none = ghl();
        assert.deepEqual(await ghlSender({ ...base, testPhone: '+15550100', fetch: none.fake }).deliver(alert({ channel: 'phone', to: '+12025550101' })),
            { ok: false, error: 'no_whatsapp_template' });
        assert.equal(none.calls.length, 0, 'nothing was asked of GHL');
        const { calls, fake } = ghl();
        const sender = ghlSender({ ...base, testPhone: '+15550100', whatsappTemplate: 'tpl-9', fetch: fake });
        assert.deepEqual(await sender.deliver(alert({ channel: 'phone', to: '+12025550101' })), { ok: true, test: true });
        assert.deepEqual(calls[0]!.body, { locationId: 'loc-1', phone: '+15550100', source: 'MedSociety' });
        assert.deepEqual(calls[1]!.body, { type: 'WhatsApp', contactId: 'c-123', templateId: 'tpl-9', toNumber: '+15550100' });
    });
    await check('send: in the demo nothing is sent without a test recipient; outside it, alerts go where they were meant', async () => {
        const demo = ghl();
        assert.deepEqual(await ghlSender({ ...base, fetch: demo.fake }).deliver(alert()), { ok: false, error: 'no_test_recipient' });
        assert.equal(demo.calls.length, 0);
        const real = ghl();
        const sender = ghlSender({ ...base, demo: false, fetch: real.fake });
        assert.equal(sender.test, false);
        assert.deepEqual(await sender.deliver(alert()), { ok: true, test: false });
        assert.equal(real.calls[0]!.body.email, 'recepcion@clinica-demo.example');
        // Test mode is all or nothing: with a test address only, a phone alert is not sent to a real number.
        const half = ghl();
        const mixed = ghlSender({ ...base, demo: false, testEmail: 'tester@test-inbox.example', whatsappTemplate: 'tpl-9', fetch: half.fake });
        assert.deepEqual(await mixed.deliver(alert({ channel: 'phone', to: '+12025550101' })), { ok: false, error: 'no_test_recipient' });
        assert.equal(half.calls.length, 0);
    });
    await check('send: to the team, the e-mail names the clinic by its public page and nothing about the patient; a test recipient still comes first', async () => {
        const team = 'team@medsociety.example';
        const about = alert({ to: team, teamAbout: L.juarez });
        const live = ghl();
        const sender = ghlSender({ ...base, demo: false, teamEmail: team, fetch: live.fake });
        assert.equal(sender.team, team);
        assert.deepEqual(await sender.deliver(about), { ok: true, test: false });
        assert.equal(live.calls[0]!.body.email, team);
        const html = String(live.calls[1]!.body.html);
        assert.ok(html.includes(`href="https://medsociety.one/providers/${L.juarez}"`), 'no link to the clinic');
        assert.ok(!JSON.stringify(live.calls).includes(T.luisDesk), 'a conversation id went to GHL');
        // The patient's own alert is worded for the patient, team or not.
        const patient = ghl();
        await ghlSender({ ...base, demo: false, teamEmail: team, fetch: patient.fake }).deliver(alert({ to: 'ana@patient.example', reason: 'clinic_wrote' }));
        assert.equal(patient.calls[0]!.body.email, 'ana@patient.example');
        assert.ok(String(patient.calls[1]!.body.html).includes('href="https://medsociety.one/messages"'));
        const trying = ghl();
        assert.deepEqual(await ghlSender({ ...base, demo: false, teamEmail: team, testEmail: 'tester@test-inbox.example', fetch: trying.fake }).deliver(about), { ok: true, test: true });
        assert.equal(trying.calls[0]!.body.email, 'tester@test-inbox.example');
        for (const reason of ['patient_wrote', 'mentioned', 'connected', 'urgent', 'appointment_patient'] as const) assert.equal((teamAlertEmail(reason, 'https://x.example').html.match(/href=/g) ?? []).length, 1);
    });
    await check('settings: live alerts need a choice of team or clinic; the team needs a real address; a typo never means the clinic', () => {
        const live = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k', MESSAGING_ALERTS_SEND: 'on', GHL_PIT_MEDSOCIETY: 't' };
        assert.throws(() => loadConfig(live), /MESSAGING_ALERTS_TO is required/);
        for (const bad of ['Team', 'clinics', 'both', 'info@x.example']) assert.throws(() => loadConfig({ ...live, MESSAGING_ALERTS_TO: bad }), /must be team or clinic/, bad);
        for (const bad of [undefined, '', 'none', 'a@b']) assert.throws(() => loadConfig({ ...live, MESSAGING_ALERTS_TO: 'team', MESSAGING_ALERTS_TEAM_EMAIL: bad }), /MESSAGING_ALERTS_TEAM_EMAIL/, String(bad));
        assert.equal(loadConfig({ ...live, MESSAGING_ALERTS_TO: 'team', MESSAGING_ALERTS_TEAM_EMAIL: ' Team@MedSociety.example ' }).alerts!.teamEmail, 'team@medsociety.example');
        assert.equal(loadConfig({ ...live, MESSAGING_ALERTS_TO: 'clinic', MESSAGING_ALERTS_TEAM_EMAIL: 'team@medsociety.example' }).alerts!.teamEmail, null, 'an address left behind does not redirect');
        assert.doesNotThrow(() => loadConfig({ ...live, MESSAGING_ALERTS_TEST_EMAIL: 'tester@test-inbox.example' }), 'trying it out needs no choice yet');
    });
    await check('send: when GHL refuses or can\'t be reached, the alert says why in a few words and nothing breaks', async () => {
        const opts = { ...base, testEmail: 'tester@test-inbox.example' };
        // `detail` is GHL's own words, for whoever is setting it up: shown by the test command, never stored.
        assert.deepEqual(await ghlSender({ ...opts, fetch: ghl({ contact: 401 }).fake }).deliver(alert()), { ok: false, error: 'ghl_contact_401', detail: 'Template is not approved' });
        assert.deepEqual(await ghlSender({ ...opts, fetch: ghl({ send: 422 }).fake }).deliver(alert()), { ok: false, error: 'ghl_send_422', detail: 'Template is not approved' });
        assert.deepEqual(await ghlSender({ ...opts, fetch: ghl({ down: true }).fake }).deliver(alert()), { ok: false, error: 'ghl_unreachable' });
    });
    await check('test command: sends only to the test recipient, and says what is missing instead of guessing', async () => {
        const on = { ghlToken: 'tok', ghlLocation: 'loc-1', testEmail: 'tester@test-inbox.example', testPhone: null, teamEmail: null, whatsappTemplate: null, siteUrl: 'https://medsociety.one' };
        let asked = 0;
        const make = (result: Awaited<ReturnType<AlertSender['deliver']>>) => (): AlertSender => ({ test: true, async deliver() { asked += 1; return result; } });
        assert.match((await testAlert(null, 'email', make({ ok: true, test: true }))).lines[0]!, /Sending is off/);
        assert.match((await testAlert({ ...on, testEmail: null }, 'email', make({ ok: true, test: true }))).lines[0]!, /No test recipient/);
        assert.match((await testAlert(on, 'phone', make({ ok: true, test: true }))).lines[0]!, /No test recipient/);
        assert.match((await testAlert({ ...on, testPhone: '+15550100' }, 'phone', make({ ok: true, test: true }))).lines[0]!, /No WhatsApp template/);
        assert.equal(asked, 0, 'GHL was asked although something was missing');
        const sent = await testAlert(on, 'email', make({ ok: true, test: true }));
        assert.deepEqual([sent.sent, asked], [true, 1]);
        assert.ok(!sent.lines.join(' ').includes('tester@'), 'it printed the recipient');
        const refused = await testAlert({ ...on, testPhone: '+15550100', whatsappTemplate: 'tpl-9' }, 'phone', make({ ok: false, error: 'ghl_send_422', detail: 'Template is not approved' }));
        assert.deepEqual([refused.sent, refused.lines], [false, ['Not sent: ghl_send_422.', 'GHL said: Template is not approved']]);
    });
    await check('settings: sending is off unless switched on, needs the GHL token, and tidies the test number', () => {
        const env = { MESSAGING_DEMO: '1' };
        assert.equal(loadConfig(env).alerts, null);
        assert.equal(loadConfig({ ...env, GHL_PIT_MEDSOCIETY: 'tok' }).alerts, null, 'a token alone does not switch it on');
        assert.throws(() => loadConfig({ ...env, MESSAGING_ALERTS_SEND: 'on' }), /GHL_PIT_MEDSOCIETY/);
        const on = loadConfig({ ...env, MESSAGING_ALERTS_SEND: 'on', GHL_PIT_MEDSOCIETY: 'tok', MESSAGING_ALERTS_TEST_EMAIL: ' Tester@Test-Inbox.Example ', MESSAGING_ALERTS_TEST_PHONE: '+1 (555) 010-0199' }).alerts!;
        assert.deepEqual([on.testEmail, on.testPhone, on.whatsappTemplate, on.siteUrl], ['tester@test-inbox.example', '+15550100199', null, 'https://medsociety.one']);
    });
    await check('settings: a local file fills in what is not set, takes only the keys asked for, and is ignored in production', () => {
        const dir = mkdtempSync(join(tmpdir(), 'ms-messaging-env-'));
        const file = join(dir, '.env.local');
        writeFileSync(file, '# a comment\nGHL_PIT_MEDSOCIETY="tok-from-file"\nSUPABASE_SERVICE_ROLE_KEY=never\nMESSAGING_ALERTS_SEND=on\n');
        try {
            const some: NodeJS.ProcessEnv = {};
            loadLocalEnv(file, ['GHL_PIT_MEDSOCIETY'], some);
            assert.deepEqual(some, { GHL_PIT_MEDSOCIETY: 'tok-from-file' }, 'only the key asked for');
            const set: NodeJS.ProcessEnv = { MESSAGING_ALERTS_SEND: 'off' };
            loadLocalEnv(file, undefined, set);
            assert.equal(set.MESSAGING_ALERTS_SEND, 'off', 'what is already set wins');
            const prod: NodeJS.ProcessEnv = { NODE_ENV: 'production' };
            loadLocalEnv(file, undefined, prod);
            assert.deepEqual(prod, { NODE_ENV: 'production' });
            loadLocalEnv(join(dir, 'missing'), undefined, some);
        } finally { rmSync(dir, { recursive: true }); }
    });
    await check('settings: an empty test e-mail or phone in the local file stays set, so live alerts refuse to start instead of going out', () => {
        const dir = mkdtempSync(join(tmpdir(), 'ms-messaging-env-'));
        const file = join(dir, '.env.local');
        writeFileSync(file, 'MESSAGING_ALERTS_TEST_EMAIL=\nMESSAGING_ALERTS_TEST_PHONE=""\nOTHER_KEY=\n');
        try {
            const env: NodeJS.ProcessEnv = {};
            loadLocalEnv(file, undefined, env);
            assert.deepEqual(env, { MESSAGING_ALERTS_TEST_EMAIL: '', MESSAGING_ALERTS_TEST_PHONE: '' }, 'both test keys set to empty, the other key absent');
            assert.throws(() => loadConfig({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k', MESSAGING_ALERTS_SEND: 'on', GHL_PIT_MEDSOCIETY: 't', ...env }), /MESSAGING_ALERTS_TEST_EMAIL/);
        } finally { rmSync(dir, { recursive: true }); }
    });
}

export async function alertChecks(db: Db, check: Check): Promise<void> {
    // A stand-in for the sender: e-mails "go" to the test address, phone alerts wait for a template.
    const handed: AlertToSend[] = [];
    const sender: AlertSender = {
        test: true,
        async deliver(a) { handed.push(a); return a.channel === 'email' ? { ok: true, test: true } : { ok: false, error: 'no_whatsapp_template' }; },
    };
    // maxInFlight raised: one check sends 14 requests at once to test the database's own limit.
    const { call, close } = await startApp(db, { holdMs: 400, sender, maxInFlight: 50 });
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });

    const settings = (listing: string, who?: string) => call('GET', `/v1/listings/${listing}/alerts`, who);
    const say = (who: string, thread: string, body: string, extra: Record<string, unknown> = {}) =>
        call('POST', `/v1/threads/${thread}/messages`, who, { body, clientId: randomUUID(), ...extra });
    const read = (who: string, thread: string) => call('POST', `/v1/threads/${thread}/read`, who);
    const poll = (who: string, thread: string) => call('GET', `/v1/threads/${thread}/messages?after=0`, who);
    /** The same while `watcher` has the conversation in view: their screen asks for its news, as the site's does. */
    const sayTo = async (watcher: string, who: string, thread: string, body: string, extra: Record<string, unknown> = {}) => {
        assert.equal((await poll(watcher, thread)).status, 200);
        let sent = false;
        const saying = say(who, thread, body, extra).finally(() => { sent = true; });
        while (!sent) { await new Promise((ok) => setTimeout(ok, 50)); await poll(watcher, thread); }
        return saying;
    };
    /** A listing's own alerts for one conversation that nobody has opened yet, as [reason, channel, to, source] (not those told to the clinic on a doctor's behalf). */
    const waiting = async (listing: string, who: string, thread: string) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ((await settings(listing, who)).json.recent as any[]).filter((a) => a.threadId === thread && a.clearedAt === null && a.forDoctorId === null)
            .map((a) => [a.reason, a.channel, a.to, a.source]).sort();
    const patientAlerts = async (user: string, thread: string) => (await admin.query<{ reason: string; channel: string; destination: string; source: string; cleared: boolean }>(
        `select reason, channel, destination, source, cleared_at is not null as cleared from messaging.alerts
          where recipient_kind = 'patient' and recipient_id = $1 and conversation_id = $2 order by created_at`, [user, thread],
    )).rows;
    /** Seconds go by for whoever is looking or typing. */
    const later = (seconds: number) => admin.query(`update messaging.presence
        set seen_at = seen_at - $1 * interval '1 second', open_until = open_until - $1 * interval '1 second', typing_until = typing_until - $1 * interval '1 second'`, [seconds]);

    try {
        // ------------------------------------------------ where alerts go: settings
        await check('settings: the front desk sees the clinic\'s alert contacts and the listing\'s own phone and e-mail', async () => {
            const r = await settings(L.juarez, P.desk);
            assert.equal(r.status, 200);
            assert.deepEqual([r.json.sending, r.json.testing], [true, true], 'this run sends to the test recipient');
            // Without a sender, alerts are only recorded.
            const quiet = await startApp(db);
            try {
                const off = (await quiet.call('GET', `/v1/listings/${L.juarez}/alerts`, P.desk)).json;
                assert.deepEqual([off.sending, off.testing], [false, false]);
            } finally { quiet.close(); }
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.deepEqual(r.json.contacts.map((c: any) => [c.channel, c.value, c.label]), [
                ['phone', '+12025550101', 'Front desk'], ['email', 'recepcion@clinica-demo.example', null]]);
            assert.deepEqual(r.json.onListing, [{ channel: 'phone', value: '+12025550100' }, { channel: 'email', value: 'contacto@clinica-demo.example' }]);
        });
        await check('settings: a doctor keeps their own; a patient, another clinic and the wrong colleague get 403', async () => {
            const own = await settings(L.lopez, P.lopez);
            assert.deepEqual([own.status, own.json.contacts, own.json.onListing], [200, [], [{ channel: 'email', value: 'dr.lopez@clinica-demo.example' }]]);
            assert.deepEqual((await settings(L.juarez, P.lopez)).json, { error: 'not_yours' }, 'a doctor read the clinic\'s list');
            assert.deepEqual((await settings(L.lopez, P.desk)).json, { error: 'not_yours' }, 'the front desk read a doctor\'s');
            assert.equal((await settings(L.juarez, P.ana)).status, 403);
            assert.equal((await settings(L.juarez, P.tijuana)).status, 403);
            assert.equal((await settings(L.juarez)).status, 401);
        });
        let sofia = '';
        await check('settings: the front desk adds a number (tidied) and can\'t add it twice or add nonsense', async () => {
            const r = await call('POST', `/v1/listings/${L.juarez}/alert-contacts`, P.desk, { channel: 'phone', value: '+1 (202) 555-0199', label: 'Sofía' });
            assert.deepEqual([r.status, r.json.contact.value, r.json.contact.label], [201, '+12025550199', 'Sofía']);
            sofia = r.json.contact.id;
            assert.deepEqual((await call('POST', `/v1/listings/${L.juarez}/alert-contacts`, P.desk, { channel: 'phone', value: '+12025550199' })).json, { error: 'already_added' });
            assert.deepEqual((await call('POST', `/v1/listings/${L.juarez}/alert-contacts`, P.desk, { channel: 'phone', value: 'call me' })).json, { error: 'invalid_request', field: 'value' });
            assert.deepEqual((await call('POST', `/v1/listings/${L.juarez}/alert-contacts`, P.desk, { channel: 'fax', value: '+12025550199' })).json, { error: 'invalid_request', field: 'channel' });
            assert.equal((await call('POST', `/v1/listings/${L.juarez}/alert-contacts`, P.ana, { channel: 'email', value: 'x@y.example' })).status, 403);
            assert.equal((await call('POST', `/v1/listings/${L.juarez}/alert-contacts`, P.lopez, { channel: 'email', value: 'x@y.example' })).status, 403);
            assert.equal((await settings(L.juarez, P.owner)).json.contacts.length, 3, 'the owner sees the same list');
        });
        await check('settings: only whoever keeps a contact can remove it; to anyone else it doesn\'t exist', async () => {
            assert.equal((await call('POST', `/v1/alert-contacts/${sofia}/remove`, P.lopez)).status, 404);
            assert.equal((await call('POST', `/v1/alert-contacts/${sofia}/remove`, P.ana)).status, 404);
            assert.equal((await call('POST', `/v1/alert-contacts/${sofia}/remove`, P.owner)).status, 200);
            assert.equal((await call('POST', `/v1/alert-contacts/${sofia}/remove`, P.owner)).status, 404, 'already gone');
            assert.equal((await settings(L.juarez, P.desk)).json.contacts.length, 2);
        });

        // ------------------------------------------------ a patient writes -> the front desk, or whoever she asks for
        /** Everyone has opened Luis's conversation at Juárez, so what comes next is news. */
        const settle = async () => {
            await read(P.desk, T.luisDesk);
            await read(P.ruiz, T.luisDesk);
            await read(P.luis, T.luisDesk);
            await later(60);
        };
        const ruizVia = [['patient_wrote', 'email', null, 'clinic'], ['patient_wrote', 'phone', null, 'clinic']];   // Dra. Ruiz has no contacts: the clinic's list, unseen by her
        const deskVia = (reason: string) => [
            [reason, 'email', 'recepcion@clinica-demo.example', 'settings'],
            [reason, 'phone', '+12025550101', 'settings']];
        await check('alert: a patient writes and asks for nobody; every number and address on the clinic\'s list is told, once, and no doctor', async () => {
            await settle();
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), []);
            assert.equal((await say(P.luis, T.luisDesk, 'Is parking free? (selftest alert)')).status, 201);
            const first = await waiting(L.juarez, P.desk, T.luisDesk);
            assert.deepEqual(first, deskVia('patient_wrote'));
            assert.deepEqual(await waiting(L.ruiz, P.ruiz, T.luisDesk), [], 'a doctor on the care team is not told unless she is asked for');
            await say(P.luis, T.luisDesk, 'Hello? (selftest alert)');
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), first, 'told again about the same wait');
        });
        await check('alert: it says only that something is waiting: never the words, the patient\'s name or who wrote', async () => {
            const text = JSON.stringify((await settings(L.juarez, P.desk)).json.recent);
            assert.ok(!text.includes('parking') && !text.includes('Luis') && !text.includes(P.luis), text);
            // The same holds for what the sender is handed.
            const forThread = handed.filter((a) => a.threadId === T.luisDesk);
            assert.ok(forThread.length >= 2 && forThread.every((a) => Object.keys(a).sort().join() === 'channel,id,reason,threadId,to'));
            assert.ok(!JSON.stringify(handed).includes('parking') && !JSON.stringify(handed).includes('Luis'));
        });
        await check('alert: what became of each is recorded: the e-mail sent (to the test address), the phone one waiting for a template', async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const mine = ((await settings(L.juarez, P.desk)).json.recent as any[]).filter((a) => a.threadId === T.luisDesk && a.clearedAt === null);
            const email = mine.find((a) => a.channel === 'email');
            const phone = mine.find((a) => a.channel === 'phone');
            assert.ok(email.sentAt && email.sentTest === true && email.sendError === null);
            assert.deepEqual([phone.sentAt, phone.sentTest, phone.sendError], [null, false, 'no_whatsapp_template']);
        });
        await check('alert: the log tracks each one by id: sent, skipped or refused, never an address, a person or the words', async () => {
            const lines: string[] = [];
            const real = { log: console.log, error: console.error };
            console.log = console.error = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
            const refusing = await startApp(db, {
                sender: { test: false, async deliver(a) { return a.channel === 'email' ? { ok: false, error: 'ghl_send_422', detail: 'recepcion@clinica-demo.example refused' } : { ok: true, test: false }; } },
            });
            let testRun: string[]; let liveRun: string[];
            try {
                await settle();
                await say(P.luis, T.luisDesk, 'Is there an elevator? (selftest alert)');
                testRun = lines.splice(0).filter((l) => / alert (sent|skipped|not sent)/.test(l));
                await settle();
                await refusing.call('POST', `/v1/threads/${T.luisDesk}/messages`, P.luis, { body: 'And a ramp? (selftest alert)', clientId: randomUUID() });
                liveRun = lines.splice(0).filter((l) => / alert (sent|skipped|not sent)/.test(l));
            } finally { Object.assign(console, real); refusing.close(); }
            const shape = (run: string[]) => run.map((l) => l.replace(/^\[messaging\] \S+ /, '').replace(/alert=[0-9a-f-]{36}/, 'alert=ID')).sort();
            const about = `to=clinic clinic=${L.juarez}`;
            assert.deepEqual(shape(testRun), [
                `alert sent: alert=ID reason=patient_wrote channel=email ${about} test=yes`,
                `alert skipped: no_whatsapp_template alert=ID reason=patient_wrote channel=phone ${about}`]);
            assert.deepEqual(shape(liveRun), [
                `alert not sent: ghl_send_422 alert=ID reason=patient_wrote channel=email ${about}`,
                `alert sent: alert=ID reason=patient_wrote channel=phone ${about}`]);
            const all = [...testRun, ...liveRun].join('\n');
            for (const secret of ['@', '+1202', 'elevator', 'ramp', P.luis, T.luisDesk]) assert.ok(!all.includes(secret), `the log holds ${secret}`);
            await settle();
            await say(P.luis, T.luisDesk, 'Thank you (selftest alert)');
        });
        await check('admin alert list: an admin sees each alert and its result; no patient, conversation or address; nobody else sees it', async () => {
            const demo = demoResolver();
            let admin = P.marta;   // Someone with no clinic at all: being an admin is all it takes, and all it gives.
            const team = await startApp(db, { sender, resolver: { resolve: (a) => demo.resolve(a), isAdmin: async (a) => a === `Bearer demo:${admin}` } });
            try {
                const all = await team.call('GET', '/v1/team/alerts', P.marta);
                assert.equal(all.status, 200);
                assert.deepEqual([all.json.sending, all.json.testing, all.json.toTeam, all.json.more], [true, true, false, false]);
                const latest = all.json.alerts.slice(0, 2).map((a: Record<string, unknown>) => [a.channel, a.clinicId, a.to, a.reason, a.result, a.error, a.openedAt]).sort();
                assert.deepEqual(latest, [
                    ['email', L.juarez, 'clinic', 'patient_wrote', 'test', null, null],
                    ['phone', L.juarez, 'clinic', 'patient_wrote', 'skipped', 'no_whatsapp_template', null]]);
                assert.deepEqual(Object.keys(all.json.alerts[0]).sort(), ['at', 'channel', 'clinicId', 'error', 'id', 'openedAt', 'reason', 'result', 'to']);
                const text = JSON.stringify(all.json);
                for (const secret of ['@', '+1202', 'Luis', P.luis, P.ana, T.luisDesk, L.ruiz]) assert.ok(!text.includes(secret), `the list holds ${secret}`);
                // The refused one from the check above is the only problem; paging goes on from a row.
                const problems = (await team.call('GET', '/v1/team/alerts?show=problems', P.marta)).json.alerts;
                assert.deepEqual(problems.map((a: Record<string, unknown>) => [a.result, a.error]), [['failed', 'ghl_send_422']]);
                assert.equal(all.json.counts.failed, 1);
                const waitingNow = (await team.call('GET', '/v1/team/alerts?show=unopened', P.marta)).json;
                assert.ok(waitingNow.alerts.length === waitingNow.counts.unopened && waitingNow.alerts.every((a: { openedAt: unknown }) => a.openedAt === null));
                const next = (await team.call('GET', `/v1/team/alerts?before=${all.json.alerts[1].id}`, P.marta)).json.alerts;
                assert.deepEqual(next.map((a: { id: string }) => a.id), all.json.alerts.slice(2).map((a: { id: string }) => a.id));
                assert.equal((await team.call('GET', '/v1/team/alerts?show=everything', P.marta)).status, 400);
                // Being an admin opens no conversation and no clinic's settings.
                assert.equal((await team.call('GET', `/v1/threads/${T.luisDesk}`, P.marta)).status, 404);
                assert.equal((await team.call('GET', `/v1/listings/${L.juarez}/alerts`, P.marta)).status, 403);
                assert.deepEqual((await team.call('GET', '/v1/threads', P.marta)).json.threads, []);
                // A clinic's own team is not MedSociety's; neither is an admin once removed, at the next request.
                for (const who of [P.owner, P.desk, P.luis]) assert.deepEqual((await team.call('GET', '/v1/team/alerts', who)).json, { error: 'not_admin' });
                assert.equal((await team.call('GET', '/v1/team/alerts')).status, 401);
                admin = '';
                assert.equal((await team.call('GET', '/v1/team/alerts', P.marta)).status, 403);
                assert.equal((await call('GET', '/v1/team/alerts', P.owner)).status, 403, 'the demo has no admins');
            } finally { team.close(); }
        });
        await check('alert: opening the conversation clears it; the next message is a new alert', async () => {
            assert.equal((await read(P.owner, T.luisDesk)).status, 200);
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), [], 'a colleague opening it clears it for the clinic');
            await later(60);
            await say(P.luis, T.luisDesk, 'One more thing (selftest alert)');
            assert.equal((await waiting(L.juarez, P.desk, T.luisDesk)).length, 2);
        });
        await check('alert: nobody is told while someone on the clinic side has the conversation open', async () => {
            await read(P.desk, T.luisDesk);
            await sayTo(P.desk, P.luis, T.luisDesk, 'Are you there? (selftest alert)');
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), [], 'the front desk was looking at it');
            await later(60);
            await say(P.luis, T.luisDesk, 'Still me (selftest alert)');
            assert.equal((await waiting(L.juarez, P.desk, T.luisDesk)).length, 2, 'they had closed it by then');
        });
        await check('alert: she asks for Dra. Ruiz: only Ruiz is told (through the clinic\'s list, as she has none), not the front desk', async () => {
            await settle();
            assert.equal((await say(P.luis, T.luisDesk, 'Dra. Ruiz, a question for you. (selftest alert)', { mentions: [L.ruiz] })).status, 201);
            assert.deepEqual(await waiting(L.ruiz, P.ruiz, T.luisDesk), ruizVia);
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), [], 'the front desk was not asked');
            // The clinic sees it was told on her behalf, and for which doctor.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const seen = ((await settings(L.juarez, P.desk)).json.recent as any[]).filter((a) => a.threadId === T.luisDesk && a.clearedAt === null);
            assert.ok(seen.length === 2 && seen.every((a) => a.forDoctorId === L.ruiz && a.source === 'clinic'));
            assert.deepEqual(seen.map((a) => a.to).sort(), ['+12025550101', 'recepcion@clinica-demo.example']);
        });
        await check('alert: a doctor who has left the clinic (still on the care team) is not told; the front desk is, and the message waits on it', async () => {
            await settle();
            const left = { list: async (clinic: string) => (await demoDoctors().list(clinic)).filter((d) => d.doctorId !== L.ruiz) };
            const gone = await startApp(db, { sender, doctors: left });
            const count = async () => (await admin.query<{ n: number }>('select count(*)::int as n from messaging.alerts where recipient_id = $1', [L.ruiz])).rows[0]!.n;
            try {
                const before = await count();
                const r = await gone.call('POST', `/v1/threads/${T.luisDesk}/messages`, P.luis, { body: 'Dra. Ruiz? (selftest alert)', clientId: randomUUID(), mentions: [L.ruiz] });
                assert.equal(r.status, 201);
                assert.equal(await count(), before, 'a doctor who left was alerted');
                assert.deepEqual(r.json.message.mentions, [], 'the message still names her, so it would wait on her');
                assert.ok((await waiting(L.juarez, P.desk, T.luisDesk)).length > 0, 'nobody who can answer was told');
            } finally {
                gone.close();
            }
        });
        await check('alert: she asks for the front desk and the doctor: each is told, once', async () => {
            await settle();
            await say(P.luis, T.luisDesk, 'Both of you, please. (selftest alert)', { mentions: [L.juarez, L.ruiz] });
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), deskVia('patient_wrote'));
            assert.deepEqual(await waiting(L.ruiz, P.ruiz, T.luisDesk), ruizVia);
        });
        await check('alert: opening it clears only your own: the patient\'s, a colleague\'s and the other listing\'s stay', async () => {
            await read(P.luis, T.luisDesk);
            assert.equal((await waiting(L.ruiz, P.ruiz, T.luisDesk)).length, 2);
            assert.equal((await waiting(L.juarez, P.desk, T.luisDesk)).length, 2);
            await read(P.ruiz, T.luisDesk);
            assert.deepEqual(await waiting(L.ruiz, P.ruiz, T.luisDesk), []);
            assert.equal((await waiting(L.juarez, P.desk, T.luisDesk)).length, 2, 'Dra. Ruiz opening it does not clear the front desk\'s');
            await read(P.desk, T.luisDesk);
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), []);
        });
        await check('alert: answering clears your own alert, so the patient\'s next message to you is a new one', async () => {
            await settle();
            await say(P.luis, T.luisDesk, 'Dra. Ruiz? (selftest alert)', { mentions: [L.ruiz] });
            assert.equal((await waiting(L.ruiz, P.ruiz, T.luisDesk)).length, 2);
            assert.equal((await say(P.ruiz, T.luisDesk, 'Yes, I am here. (selftest alert)')).status, 201);
            assert.deepEqual(await waiting(L.ruiz, P.ruiz, T.luisDesk), [], 'her own reply shows she has opened it');
            await read(P.luis, T.luisDesk);
            await later(3600);
            await say(P.luis, T.luisDesk, 'Thank you, doctor. (selftest alert)', { mentions: [L.ruiz] });
            assert.equal((await waiting(L.ruiz, P.ruiz, T.luisDesk)).length, 2, 'his reply went unannounced');
        });
        await check('alert: a screen that only seems open (a closed laptop, a lost connection) is told after all, once it hasn\'t asked for the news', async () => {
            await settle();
            assert.equal((await poll(P.desk, T.luisDesk)).status, 200, 'the last thing it asked');
            const from = Date.now();
            await say(P.luis, T.luisDesk, 'Is anyone there? (selftest alert)');
            assert.ok(Date.now() - from >= 400, 'it was given no time to ask');
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), deskVia('patient_wrote'));
        });
        await check('alert: the writer isn\'t kept waiting for that, and a server that stops settles it at once', async () => {
            await settle();
            await poll(P.desk, T.luisDesk);
            const watch = createWatch(db, 60_000);
            const ctx = await demoResolver().resolve(`Bearer demo:${P.luis}`);
            await say(P.luis, T.luisDesk, 'Still waiting (selftest alert)');
            await admin.query('delete from messaging.alerts where conversation_id = $1', [T.luisDesk]);
            await poll(P.desk, T.luisDesk);
            assert.equal(await queueAlert({ db, watch, listings: demoListings() }, ctx, 'req-held', T.luisDesk, 'patient_wrote', L.juarez), 'held');
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), []);
            await watch.settle();
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), deskVia('patient_wrote'));
        });
        await check('alert: whoever looked as it came isn\'t told, however long it takes to find out where the others\' alerts go', async () => {
            await settle();
            // Dra. Ruiz keeps no contacts of her own, so hers are looked up first; that is slow here.
            const listings = { ...demoListings(), contacts: async (id: string) => { await new Promise((ok) => setTimeout(ok, 700)); return demoListings().contacts(id); } };
            const slow = await startApp(db, { holdMs: 300, sender, listings });
            try {
                const body = 'Dra. Ruiz or the front desk? (selftest alert)';
                await poll(P.desk, T.luisDesk);
                const saying = slow.call('POST', `/v1/threads/${T.luisDesk}/messages`, P.luis, { body, clientId: randomUUID(), mentions: [L.ruiz, L.juarez] });
                // The front desk's screen shows it at once, and has nothing more to ask.
                for (let seen = false; !seen; seen = JSON.stringify((await poll(P.desk, T.luisDesk)).json.messages).includes(body)) await new Promise((ok) => setTimeout(ok, 20));
                assert.equal((await saying).status, 201);
                assert.deepEqual(await waiting(L.ruiz, P.ruiz, T.luisDesk), ruizVia);
                assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), [], 'the front desk had it in view');
            } finally { slow.close(); }
        });
        await check('alert: a listing watching does not stop another\'s: the front desk has it open, Dra. Ruiz is still told', async () => {
            await settle();
            await sayTo(P.desk, P.luis, T.luisDesk, 'Front desk, are you there? (selftest alert)', { mentions: [L.juarez] });
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), [], 'the front desk was watching');
            await say(P.luis, T.luisDesk, 'Dra. Ruiz, are you? (selftest alert)', { mentions: [L.ruiz] });
            assert.deepEqual(await waiting(L.ruiz, P.ruiz, T.luisDesk), ruizVia, 'the front desk watching is no reason to skip a doctor');
            await read(P.ruiz, T.luisDesk);
            await sayTo(P.ruiz, P.luis, T.luisDesk, 'Dra. Ruiz, again. (selftest alert)', { mentions: [L.ruiz] });
            assert.deepEqual(await waiting(L.ruiz, P.ruiz, T.luisDesk), [], 'she was watching too');
            await later(60);
        });

        // ------------------------------------------------ the clinic answers -> the patient's e-mail
        await check('alert: the clinic answers; the patient is told at their account\'s e-mail, once, until they open it', async () => {
            await read(P.luis, T.luisDesk);
            await later(60);
            const before = (await patientAlerts(P.luis, T.luisDesk)).length;
            await say(P.desk, T.luisDesk, 'Yes, parking is free. (selftest alert)');
            await say(P.owner, T.luisDesk, 'And it is behind the building. (selftest alert)');
            const mine = (await patientAlerts(P.luis, T.luisDesk)).slice(before);
            assert.deepEqual(mine, [{ reason: 'clinic_wrote', channel: 'email', destination: 'luis.ejemplo@pacientes-demo.example', source: 'account', cleared: false }]);
            await read(P.luis, T.luisDesk);
            assert.equal((await patientAlerts(P.luis, T.luisDesk)).at(-1)!.cleared, true);
        });
        await check('alert: a doctor answering tells the patient too; not while she has the conversation open', async () => {
            const before = (await patientAlerts(P.luis, T.luisDesk)).length;
            await later(60);
            await say(P.ruiz, T.luisDesk, 'This is Dra. Ruiz. (selftest alert)');
            assert.equal((await patientAlerts(P.luis, T.luisDesk)).length, before + 1);
            await read(P.luis, T.luisDesk);
            await sayTo(P.luis, P.desk, T.luisDesk, 'Anything else? (selftest alert)');
            assert.equal((await patientAlerts(P.luis, T.luisDesk)).length, before + 1, 'she was looking at it');
            await later(60);
        });

        // ------------------------------------------------ team notes and mentions among colleagues
        await check('alert: a team note never tells the patient; it tells only the colleague it mentions', async () => {
            await settle();
            const before = (await patientAlerts(P.luis, T.luisDesk)).length;
            assert.equal((await say(P.ruiz, T.luisDesk, 'Note: no mention. (selftest alert)', { teamOnly: true })).status, 201);
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), [], 'nobody was named');
            const asked = await say(P.ruiz, T.luisDesk, 'Front desk: please call him. (selftest alert)', { teamOnly: true, mentions: [L.juarez] });
            assert.equal(asked.status, 201);
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), deskVia('mentioned'));
            assert.equal((await patientAlerts(P.luis, T.luisDesk)).length, before, 'the patient was told of a note');
            assert.ok(!JSON.stringify(handed.filter((a) => a.reason === 'mentioned')).includes('call him'));
        });
        await check('alert: mentioning yourself tells nobody', async () => {
            await settle();
            await say(P.desk, T.luisDesk, 'Note to self. (selftest alert)', { teamOnly: true, mentions: [L.juarez] });
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), [], 'the front desk mentioned itself');
            await say(P.ruiz, T.luisDesk, 'Note to myself. (selftest alert)', { teamOnly: true, mentions: [L.ruiz] });
            assert.deepEqual(await waiting(L.ruiz, P.ruiz, T.luisDesk), []);
        });
        await check('alert: a reply that asks a colleague in tells both: the patient has an answer, the colleague is asked', async () => {
            await settle();
            const before = (await patientAlerts(P.luis, T.luisDesk)).length;
            await say(P.desk, T.luisDesk, 'Dra. Ruiz will confirm the price. (selftest alert)', { mentions: [L.ruiz] });
            assert.equal((await patientAlerts(P.luis, T.luisDesk)).length, before + 1);
            assert.deepEqual(await waiting(L.ruiz, P.ruiz, T.luisDesk), [['mentioned', 'email', null, 'clinic'], ['mentioned', 'phone', null, 'clinic']]);
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), [], 'not the writer');
            // The patient reads the answer, never whom it asked: that is the team's business.
            type M = { body: string | null; mentions: string[] };
            const asked = (ms: M[]) => ms.find((m) => m.body?.includes('will confirm the price'))?.mentions;
            assert.deepEqual(asked((await call('GET', `/v1/threads/${T.luisDesk}`, P.luis)).json.messages), []);
            assert.deepEqual(asked((await call('GET', `/v1/threads/${T.luisDesk}`, P.desk)).json.messages), [L.ruiz]);
        });

        // ------------------------------------------------ a doctor's own alerts
        await check('alert: adding a doctor tells that doctor, once, on their listing\'s e-mail while they have set nothing up', async () => {
            const added = await call('POST', `/v1/threads/${T.luisDesk}/care-team`, P.desk, { doctorId: L.lopez });
            assert.deepEqual([added.status, added.json.result], [200, 'added']);
            assert.deepEqual(await waiting(L.lopez, P.lopez, T.luisDesk), [['connected', 'email', 'dr.lopez@clinica-demo.example', 'listing']]);
            // The front desk is not told, and can't see the doctor's alerts.
            assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), []);
            assert.ok(!JSON.stringify((await settings(L.juarez, P.desk)).json.recent).includes('dr.lopez@'));
        });
        await check('alert: adding a doctor who is already on the care team tells nobody again', async () => {
            await read(P.lopez, T.luisDesk);
            await later(60);
            const again = await call('POST', `/v1/threads/${T.luisDesk}/care-team`, P.desk, { doctorId: L.lopez });
            assert.deepEqual([again.status, again.json.result], [200, 'already']);
            assert.deepEqual(await waiting(L.lopez, P.lopez, T.luisDesk), []);
        });
        await check('alert: bringing a doctor back tells them again', async () => {
            assert.equal((await call('POST', `/v1/threads/${T.luisDesk}/care-team/remove`, P.desk, { doctorId: L.lopez })).status, 200);
            assert.deepEqual(await waiting(L.lopez, P.lopez, T.luisDesk), [], 'taking someone off tells no one');
            await later(60);
            const back = await call('POST', `/v1/threads/${T.luisDesk}/care-team`, P.desk, { doctorId: L.lopez });
            assert.equal(back.json.result, 'readded');
            assert.deepEqual(await waiting(L.lopez, P.lopez, T.luisDesk), [['connected', 'email', 'dr.lopez@clinica-demo.example', 'listing']]);
        });
        await check('alert: a doctor she asks for is told on their listing\'s e-mail; adding their own number sends alerts there instead', async () => {
            await read(P.lopez, T.luisDesk);
            await later(60);
            await say(P.luis, T.luisDesk, 'Dr. López, can I eat before the X-ray? (selftest alert)', { mentions: [L.lopez] });
            assert.deepEqual(await waiting(L.lopez, P.lopez, T.luisDesk), [['patient_wrote', 'email', 'dr.lopez@clinica-demo.example', 'listing']]);
            const added = await call('POST', `/v1/listings/${L.lopez}/alert-contacts`, P.lopez, { channel: 'phone', value: '202 555 0142' });
            assert.equal(added.status, 201);
            assert.equal((await call('POST', `/v1/alert-contacts/${added.json.contact.id}/remove`, P.desk)).status, 404, 'the front desk removed a doctor\'s number');
            await read(P.lopez, T.luisDesk);
            await later(60);
            await say(P.luis, T.luisDesk, 'And should I bring the old X-rays? (selftest alert)', { mentions: [L.lopez] });
            assert.deepEqual(await waiting(L.lopez, P.lopez, T.luisDesk), [['patient_wrote', 'phone', '2025550142', 'settings']]);
            await call('POST', `/v1/alert-contacts/${added.json.contact.id}/remove`, P.lopez);
        });
        await check('alert: a doctor on their own listing is its front desk: a patient writing there tells the listing\'s own phone and e-mail', async () => {
            await read(P.soto, T.luisSoto);
            await later(60);
            await say(P.luis, T.luisSoto, 'Do you see knee pain on Fridays? (selftest alert)');
            assert.deepEqual(await waiting(L.soto, P.soto, T.luisSoto), [
                ['patient_wrote', 'email', 'dra.soto@consultorio-demo.example', 'listing'],
                ['patient_wrote', 'phone', '+12135550177', 'listing']]);
        });
        await check('alert: a listing that set nothing up is told on its listing\'s phone (Tijuana has no e-mail)', async () => {
            const owner = await call('GET', `/v1/threads?listing=${L.tijuana}&view=all`, P.tijuana);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const thread = owner.json.threads.find((t: any) => t.patient.userId === P.luis).id as string;
            await read(P.tijuana, thread);
            await later(60);
            await say(P.luis, thread, 'Do you take cards? (selftest alert)');
            assert.deepEqual(await waiting(L.tijuana, P.tijuana, thread), [['patient_wrote', 'phone', '+12135550100', 'listing']]);
        });
        await check('alerts: reading the settings and changing the list are audited', async () => {
            const n = async (action: string) => Number((await admin.query<{ n: string }>('select count(*) n from messaging.audit_log where action = $1', [action])).rows[0]?.n);
            assert.ok((await n('alerts.open')) >= 5 && (await n('alerts.contact_add')) >= 2 && (await n('alerts.contact_remove')) >= 2);
        });

        // ------------------------------------------------ what the record shows, and limits
        await check('audit: a refused request leaves a record of who asked for what; reads name the patient', async () => {
            const n = async (where: string) => Number((await admin.query<{ n: string }>(`select count(*) n from messaging.audit_log where ${where}`)).rows[0]?.n);
            const before = await n(`action = 'access.refused'`);
            assert.equal((await call('GET', `/v1/threads/${T.luisDesk}/messages?after=0`, P.soto)).status, 404, 'a doctor with no part in the conversation asked for its messages');
            assert.equal((await call('GET', `/v1/threads/${T.anaDesk}`, P.tijuana)).status, 404, 'another clinic guessed a thread id');
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.tijuana)).status, 404);
            assert.equal(await n(`action = 'access.refused'`), before + 3);
            const rows = (await admin.query<{ actor_user_id: string; conversation_id: string | null; patient_user_id: string | null; detail: string }>(
                `select actor_user_id, conversation_id, patient_user_id, detail from messaging.audit_log where action = 'access.refused' order by id desc limit 3`)).rows;
            assert.deepEqual([rows[0]!.actor_user_id, rows[0]!.patient_user_id, rows[0]!.detail], [P.tijuana, P.ana, 'GET /v1/listings/:id/patients/:id 404']);
            assert.deepEqual([rows[1]!.conversation_id, rows[1]!.patient_user_id, rows[1]!.detail], [T.anaDesk, P.ana, 'GET /v1/threads/:id 404']);
            assert.deepEqual([rows[2]!.actor_user_id, rows[2]!.detail], [P.soto, 'GET /v1/threads/:id/messages 404']);
            // A path that isn't a route, or nobody signed in: nothing to record.
            await call('GET', '/v1/nope', P.desk);
            await call('GET', `/v1/threads/${T.anaDesk}`);
            assert.equal(await n(`action = 'access.refused'`), before + 3);
            // Reads and writes of a patient's information say whose it was.
            await call('GET', `/v1/listings/${L.juarez}/patients/${P.ana}`, P.desk);
            assert.ok((await n(`action = 'conversation.overview' and patient_user_id = '${P.ana}'`)) >= 1);
            assert.equal(await n(`action in ('conversation.open', 'conversation.overview', 'message.create', 'summary.open', 'summary.history', 'summary.add_entry', 'summary.check_entry') and patient_user_id is null`), 0);
        });
        await check('limit: an account can newly write to only so many listings a day; ones it already writes to stay open', async () => {
            const tight = await startApp(db, { newThreadLimiter: rateLimiter(1, 24 * 3_600_000) });
            try {
                const write = (listingId: string) => tight.call('POST', '/v1/threads', P.ana, { listingId, displayName: 'Ana Prueba', body: 'Hola (selftest limit)', clientId: randomUUID() });
                assert.equal((await write(L.juarez)).status, 200, 'a clinic she already writes to');
                assert.equal((await write(L.soto)).status, 201, 'the one new listing allowed');
                const refused = await write(L.lopez);
                assert.deepEqual([refused.status, refused.json.error], [429, 'rate_limited']);
                assert.equal((await write(L.juarez)).status, 200, 'still open after the limit');
            } finally { tight.close(); }
        });
        await check('to check: a doctor who runs her own listing sees everyone there and gets the count too', async () => {
            const soto = (await call('GET', `/v1/listings/${L.soto}/patients`, P.soto)).json;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            assert.ok(soto.patients.length >= 1 && soto.patients.every((p: any) => typeof p.toCheck === 'number'));
            assert.equal(typeof soto.counts.to_check, 'number');
        });

        // ------------------------------------------------ a colleague is typing
        await check('typing: colleagues on the same thread see who is typing; you don\'t see yourself', async () => {
            assert.deepEqual((await call('POST', `/v1/threads/${T.luisDesk}/typing`, P.desk)).json, { ok: true });
            assert.deepEqual((await poll(P.owner, T.luisDesk)).json.typing, [{ name: 'Sofía Demo' }]);
            assert.deepEqual((await poll(P.desk, T.luisDesk)).json.typing, []);
        });
        await check('typing: the patient is never told, and can\'t say they are typing', async () => {
            const luis = await poll(P.luis, T.luisDesk);
            assert.deepEqual(luis.json.typing, []);
            assert.ok(!JSON.stringify(luis.json).includes('Sofía'));
            assert.deepEqual((await call('POST', `/v1/threads/${T.luisDesk}/typing`, P.luis)).json, { error: 'clinic_only' });
        });
        await check('typing: it fades after 8 seconds, and stops at once when the message is sent', async () => {
            await later(9);
            assert.deepEqual((await poll(P.owner, T.luisDesk)).json.typing, []);
            await call('POST', `/v1/threads/${T.luisDesk}/typing`, P.desk);
            assert.equal((await poll(P.owner, T.luisDesk)).json.typing.length, 1);
            await say(P.desk, T.luisDesk, 'One moment, please. (selftest alert)');
            assert.deepEqual((await poll(P.owner, T.luisDesk)).json.typing, []);
        });
        await check('typing: only who answers a conversation: any doctor at the clinic (ADR 0022), not another clinic, not the patient', async () => {
            assert.equal((await call('POST', `/v1/threads/${T.luisDesk}/typing`, P.ruiz)).status, 200);
            assert.equal((await call('POST', `/v1/threads/${T.luisDesk}/typing`, P.tijuana)).status, 404);
            assert.equal((await call('POST', `/v1/threads/${T.luisDesk}/typing`, P.soto)).status, 404);
            assert.equal((await call('POST', `/v1/threads/${T.anaDesk}/typing`, P.lopez)).status, 200, 'López is off Ana\'s care team, still a doctor at the clinic');
            assert.deepEqual((await call('POST', `/v1/threads/${T.anaDesk}/typing`, P.ana)).json, { error: 'clinic_only' });
        });

        // ------------------------------------------------ urgent flags: the clinic's urgent contacts, at once
        const flag = (who: string, message: string, urgent: boolean) => call('POST', `/v1/messages/${message}/flag`, who, { urgent });
        /** The urgent alerts nobody has opened yet for a listing's conversation, as [channel, to, source]. */
        const urgentWaiting = async (listing: string, who: string, thread: string) =>
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            ((await settings(listing, who)).json.recent as any[]).filter((a) => a.reason === 'urgent' && a.threadId === thread && a.clearedAt === null)
                .map((a) => [a.channel, a.to, a.source]).sort();
        /** Urgent alerts are told once per conversation in 10 minutes: let 10 minutes pass. */
        const tenMinutesPass = () => admin.query(`update messaging.alerts set created_at = created_at - interval '11 minutes' where reason = 'urgent'`);
        const patientMessage = async (text: string, thread = T.luisDesk, who = P.luis) => (await say(who, thread, `${text} (selftest urgent)`)).json.message.id as string;
        let phoneContact = '';
        let emailContact = '';
        await check('urgent contacts: each contact carries an urgent mark, off at first; only whoever keeps the listing can change it', async () => {
            const contacts = (await settings(L.juarez, P.desk)).json.contacts as { id: string; channel: string; urgent: boolean }[];
            assert.deepEqual(contacts.map((c) => [c.channel, c.urgent]), [['phone', false], ['email', false]]);
            phoneContact = contacts.find((c) => c.channel === 'phone')!.id;
            emailContact = contacts.find((c) => c.channel === 'email')!.id;
            const mark = (who: string | undefined, id: string, urgent: unknown) => call('POST', `/v1/alert-contacts/${id}/urgent`, who, { urgent });
            assert.equal((await mark(P.lopez, phoneContact, true)).status, 404, 'a doctor marked the clinic\'s contact');
            assert.equal((await mark(P.ana, phoneContact, true)).status, 404);
            assert.equal((await mark(P.tijuana, phoneContact, true)).status, 404);
            assert.equal((await mark(undefined, phoneContact, true)).status, 401);
            assert.equal((await mark(P.desk, randomUUID(), true)).status, 404);
            for (const bad of ['yes', 1, null]) assert.deepEqual((await mark(P.desk, phoneContact, bad)).json, { error: 'invalid_request', field: 'urgent' });
            assert.equal((await settings(L.juarez, P.desk)).json.contacts.some((c: { urgent: boolean }) => c.urgent), false, 'nothing changed');
            const r = await mark(P.owner, phoneContact, true);
            assert.deepEqual([r.status, r.json.contact.id, r.json.contact.urgent, r.json.contact.channel], [200, phoneContact, true, 'phone']);
            assert.deepEqual((await settings(L.juarez, P.desk)).json.contacts.map((c: { channel: string; urgent: boolean }) => [c.channel, c.urgent]), [['phone', true], ['email', false]]);
            assert.equal((await mark(P.desk, phoneContact, true)).json.contact.urgent, true, 'marking twice is harmless');
        });
        await check('urgent alert: a flag tells only the contacts marked urgent, at once, though the front desk is looking and an alert is already waiting; never Dra. Ruiz', async () => {
            await settle();
            const m = await patientMessage('Bleeding');
            assert.equal((await waiting(L.juarez, P.desk, T.luisDesk)).length, 2, 'the ordinary alert is waiting');
            assert.equal((await poll(P.desk, T.luisDesk)).status, 200, 'and the front desk has it open');
            const sentBefore = handed.length;
            // A doctor flags: the clinic's list is told, not the doctor.
            assert.equal((await flag(P.ruiz, m, true)).status, 200);
            assert.deepEqual(await urgentWaiting(L.juarez, P.desk, T.luisDesk), [['phone', '+12025550101', 'settings']]);
            assert.deepEqual(await urgentWaiting(L.ruiz, P.ruiz, T.luisDesk), []);
            assert.equal((await waiting(L.juarez, P.desk, T.luisDesk)).filter((a) => a[0] === 'patient_wrote').length, 2, 'the earlier alert stands');
            const out = handed.slice(sentBefore);
            assert.deepEqual(out.map((a) => [a.reason, a.channel, a.to, a.threadId]), [['urgent', 'phone', '+12025550101', T.luisDesk]]);
            assert.ok(out.every((a) => Object.keys(a).sort().join() === 'channel,id,reason,threadId,to'));
            // The patient and others never see it.
            assert.deepEqual(await patientAlerts(P.luis, T.luisDesk).then((rows) => rows.filter((r) => r.reason === 'urgent')), []);
            assert.ok(!JSON.stringify((await settings(L.lopez, P.lopez)).json).includes('urgent'));
        });
        await check('urgent alert: flagging again, or clearing the flag, tells nobody; a new flag tells again after 10 minutes, though the first is still waiting', async () => {
            const m = ((await call('GET', `/v1/threads/${T.luisDesk}`, P.desk)).json.messages as { id: string; flaggedAt: string | null }[]).find((x) => x.flaggedAt)!.id;
            const before = handed.length;
            assert.equal((await flag(P.desk, m, true)).status, 200);
            assert.equal(handed.length, before, 'a repeat');
            assert.equal((await urgentWaiting(L.juarez, P.desk, T.luisDesk)).length, 1);
            assert.equal((await flag(P.desk, m, false)).status, 200);
            assert.equal(handed.length, before, 'clearing a flag tells nobody');
            assert.equal((await flag(P.desk, m, true)).status, 200);
            assert.equal(handed.length, before, 'a new flag within 10 minutes: once is enough');
            assert.equal((await flag(P.desk, m, false)).status, 200);
            await tenMinutesPass();
            assert.equal((await flag(P.desk, m, true)).status, 200);
            assert.equal(handed.length, before + 1, 'a new flag 10 minutes later');
            // Both wait (the page lists the latest 30, which the first, moved back in time, has left).
            const both = await admin.query(`select 1 from messaging.alerts where conversation_id = $1 and reason = 'urgent' and cleared_at is null`, [T.luisDesk]);
            assert.equal(both.rowCount, 2);
        });
        await check('urgent alert: opening the conversation clears it, like any other', async () => {
            await read(P.desk, T.luisDesk);
            assert.deepEqual(await urgentWaiting(L.juarez, P.desk, T.luisDesk), []);
        });
        await check('urgent alert: with no contact marked urgent, all of them are told', async () => {
            assert.equal((await call('POST', `/v1/alert-contacts/${phoneContact}/urgent`, P.desk, { urgent: false })).json.contact.urgent, false);
            await tenMinutesPass();
            const m = await patientMessage('Still bleeding');
            assert.equal((await flag(P.desk, m, true)).status, 200);
            assert.deepEqual(await urgentWaiting(L.juarez, P.desk, T.luisDesk), [['email', 'recepcion@clinica-demo.example', 'settings'], ['phone', '+12025550101', 'settings']]);
            const mine = handed.filter((a) => a.reason === 'urgent').slice(-2);
            assert.deepEqual(mine.map((a) => a.channel).sort(), ['email', 'phone']);
            // The e-mail was sent (to the test address); the phone one waits for a template.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const sent = ((await settings(L.juarez, P.desk)).json.recent as any[]).filter((a) => a.reason === 'urgent' && a.clearedAt === null);
            assert.ok(sent.find((a) => a.channel === 'email').sentAt && sent.find((a) => a.channel === 'phone').sendError === 'no_whatsapp_template');
            await flag(P.desk, m, false);
            await read(P.desk, T.luisDesk);
        });
        await check('urgent alert: the e-mail one marked urgent alone is the only one told; marking both is the same as none', async () => {
            await call('POST', `/v1/alert-contacts/${emailContact}/urgent`, P.desk, { urgent: true });
            await tenMinutesPass();
            const m = await patientMessage('Bleeding again');
            await flag(P.owner, m, true);
            assert.deepEqual(await urgentWaiting(L.juarez, P.desk, T.luisDesk), [['email', 'recepcion@clinica-demo.example', 'settings']]);
            await read(P.desk, T.luisDesk);
            await call('POST', `/v1/alert-contacts/${phoneContact}/urgent`, P.desk, { urgent: true });
            await tenMinutesPass();
            const n = await patientMessage('Worse');
            await flag(P.owner, n, true);
            assert.equal((await urgentWaiting(L.juarez, P.desk, T.luisDesk)).length, 2, 'both marked: both told');
            await read(P.desk, T.luisDesk);
            for (const id of [phoneContact, emailContact]) await call('POST', `/v1/alert-contacts/${id}/urgent`, P.desk, { urgent: false });
            await flag(P.owner, m, false);
            await flag(P.owner, n, false);
        });
        await check('urgent alert: a refused flag tells nobody (a patient\'s, a clinic message, another clinic\'s)', async () => {
            const m = await patientMessage('A question');
            const before = handed.length;
            assert.equal((await flag(P.luis, m, true)).status, 403);
            assert.equal((await flag(P.tijuana, m, true)).status, 404);
            assert.equal((await flag(P.soto, m, true)).status, 404);
            assert.equal(handed.length, before);
            assert.deepEqual(await urgentWaiting(L.juarez, P.desk, T.luisDesk), []);
        });
        await check('urgent alert: a listing that set nothing up is told on its public phone: the Tijuana owner flags, and the Soto listing gets its phone and e-mail', async () => {
            const owner = await call('GET', `/v1/threads?listing=${L.tijuana}&view=all`, P.tijuana);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const thread = owner.json.threads.find((t: any) => t.patient.userId === P.luis).id as string;
            const m = await patientMessage('Please help', thread);
            assert.equal((await flag(P.tijuana, m, true)).status, 200);
            assert.deepEqual(await urgentWaiting(L.tijuana, P.tijuana, thread), [['phone', '+12135550100', 'listing']]);
            const s = await patientMessage('My knee', T.luisSoto);
            assert.equal((await flag(P.soto, s, true)).status, 200);
            assert.deepEqual(await urgentWaiting(L.soto, P.soto, T.luisSoto), [
                ['email', 'dra.soto@consultorio-demo.example', 'listing'], ['phone', '+12135550177', 'listing']]);
            // Other clinics do not see each other's alerts.
            assert.ok(!JSON.stringify((await settings(L.juarez, P.desk)).json.recent).includes('+12135550100'));
        });
        await check('urgent: clearing every flag the checks above left leaves no conversation urgent', async () => {
            for (const [who, thread] of [[P.desk, T.luisDesk], [P.soto, T.luisSoto], [P.tijuana, ''], [P.tijuana, T.anaDesk]] as const) {
                const id = thread || ((await call('GET', `/v1/threads?listing=${L.tijuana}&view=all`, P.tijuana)).json.threads.find((t: { patient: { userId: string } }) => t.patient.userId === P.luis).id as string);
                if (id === T.anaDesk) continue;
                for (const m of (await call('GET', `/v1/threads/${id}`, who)).json.messages as { id: string; flaggedAt: string | null }[]) {
                    if (m.flaggedAt) assert.equal((await flag(who, m.id, false)).json.thread.urgent === false, true);
                }
                assert.equal((await call('GET', `/v1/threads/${id}`, who)).json.thread.urgent, false);
            }
        });
        await check('ceiling: 60 alerts an hour to a listing, each counted once however many contacts it went to; then held back', async () => {
            // Earlier alerts this hour to the Juárez front desk, topped up to 59 (each to its 2 contacts, as one alert).
            const count = async () => Number((await admin.query<{ n: string }>(
                `select count(distinct (conversation_id, created_at)) as n from messaging.alerts
                  where recipient_kind = 'listing' and recipient_id = $1 and created_at > now() - interval '1 hour'
                    and reason <> 'urgent'`, [L.juarez])).rows[0]!.n); // urgent alerts have a ceiling of their own
            await admin.query(
                `insert into messaging.alerts (conversation_id, provider_id, recipient_kind, recipient_id, reason, channel, destination, source, created_at, cleared_at)
                 select $1, $2, 'listing', $2, 'patient_wrote', ch, 'ceiling-test@clinica-demo.example', 'settings', now() - make_interval(secs => i), now()
                   from generate_series(1, $3::int) i cross join (values ('email'), ('phone')) v(ch)`,
                [T.anaDesk, L.juarez, 59 - await count()]);
            try {
                assert.equal(await count(), 59);
                await settle();
                await say(P.luis, T.luisDesk, 'Alert sixty (selftest ceiling)');
                assert.equal((await waiting(L.juarez, P.desk, T.luisDesk)).length, 2, 'the 60th is told, to both contacts');
                await settle();
                await say(P.luis, T.luisDesk, 'Alert sixty-one (selftest ceiling)');
                assert.deepEqual(await waiting(L.juarez, P.desk, T.luisDesk), [], 'the 61st is held back');
            } finally {
                await admin.query(`delete from messaging.alerts where destination = 'ceiling-test@clinica-demo.example'`);
            }
        });
        await check('team: one e-mail for the clinic however many contacts it keeps, or none (its listing is never asked); the patient is still told themselves', async () => {
            const got: AlertToSend[] = [];
            const team = 'team@medsociety.example';
            const app = {
                db, watch: createWatch(db, 50), sendInline: true,
                listings: { ...demoListings(), contacts: async () => { throw new Error('the listing was asked'); } },
                sender: { test: false, team, async deliver(a: AlertToSend) { got.push(a); return { ok: true as const, test: false }; } },
            };
            const as = (who: string) => demoResolver().resolve(`Bearer demo:${who}`);
            assert.equal((await say(P.ana, T.anaDesk, 'One more question (selftest team)')).status, 201);
            assert.equal((await say(P.luis, T.luisSoto, 'One more question (selftest team)')).status, 201);
            await admin.query('delete from messaging.alerts');
            const kept = (await admin.query<{ owner_id: string; n: number }>(`select owner_id, count(*)::int as n from messaging.alert_contacts where owner_id = any ($1) group by 1`, [[L.juarez, L.soto]])).rows;
            assert.ok(kept.find((k) => k.owner_id === L.juarez)!.n > 1 && !kept.some((k) => k.owner_id === L.soto), 'one with several contacts, one with none');
            assert.equal(await queueAlert(app, await as(P.ana), 'req-team', T.anaDesk, 'patient_wrote', L.juarez), 'queued');
            assert.equal(await queueAlert(app, await as(P.ana), 'req-team', T.anaDesk, 'patient_wrote', L.juarez), 'waiting');
            assert.equal(await queueAlert(app, await as(P.luis), 'req-team', T.luisSoto, 'patient_wrote', L.soto), 'queued');
            assert.deepEqual(got.map((a) => [a.channel, a.to, a.teamAbout]), [['email', team, L.juarez], ['email', team, L.soto]]);
            const seen = (await settings(L.juarez, P.desk)).json.recent[0];
            assert.deepEqual([seen.source, seen.to, Boolean(seen.sentAt)], ['team', null, true], 'the clinic is not shown the team\'s address');
            assert.equal((await say(P.desk, T.anaDesk, 'An answer (selftest team)')).status, 201);
            await admin.query(`delete from messaging.alerts where recipient_kind = 'patient'`);
            got.length = 0;
            assert.equal(await queueAlert(app, await as(P.desk), 'req-team', T.anaDesk, 'clinic_wrote', null), 'queued');
            assert.ok(got.length === 1 && got[0]!.to !== team && got[0]!.teamAbout === undefined, 'the patient\'s alert went to the team');
        });
        await check('settings: at most 10 contacts, even when several are added at the same moment', async () => {
            const add = (n: number) => call('POST', `/v1/listings/${L.tijuana}/alert-contacts`, P.tijuana, { channel: 'email', value: `duty${n}@dental-demo.example` });
            const answers = await Promise.all(Array.from({ length: 14 }, (_, n) => add(n)));
            assert.deepEqual([answers.filter((r) => r.status === 201).length, answers.filter((r) => r.json.error === 'too_many_contacts').length], [10, 4]);
            const kept = (await settings(L.tijuana, P.tijuana)).json.contacts as { id: string }[];
            assert.equal(kept.length, 10);
            for (const c of kept) await call('POST', `/v1/alert-contacts/${c.id}/remove`, P.tijuana);
            assert.equal((await settings(L.tijuana, P.tijuana)).json.contacts.length, 0, 'tidied up');
        });
    } finally {
        close();
        await admin.end();
    }
}
