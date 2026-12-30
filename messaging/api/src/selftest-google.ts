// Self-test for a clinic's Google Calendar (ADR 0026). The real client talks to a stand-in for
// Google that keeps every request, so these check what is sent as well as what is done with the
// answer; then the whole flow through the real API: who may connect, what a patient is offered,
// what the clinic is told, and what happens when Google is away or says no. No network.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { loadConfig } from './config.js';
import type { Db } from './db.js';
import { GOOGLE_SCOPES, demoCalendar, googleCalendar, readState, seal, startState, unseal } from './google-calendar.js';
import { rateLimiter } from './limits.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';
import { addMonths, dayIn, momentIn, openTimes, type Taken } from './slots.js';

const JZ = 'America/Denver';
const CHECKUP = 'ce000000-0000-4000-8000-000000000001';
const IMAGING = 'ca000000-0000-4000-8000-000000000001';
const RETURN = 'http://localhost:5177/appointments/google';
const KEY = Buffer.alloc(32, 7);
const [LOPEZ_CAL, RUIZ_CAL] = ['lopez.private@mail.example', 'ruiz.private@mail.example'];

/** A stand-in for Google: `asked` holds every request; the rest is what it answers. */
function fakeGoogle() {
    const g = {
        asked: [] as { url: string; body: string; auth: string | null }[],
        busy: {} as Record<string, [string, string][]>,
        unreadable: new Set<string>(),
        scope: GOOGLE_SCOPES.join(' '),
        /** `down`: no connection. `refused`: the connection was taken back. */
        mode: 'ok' as 'ok' | 'down' | 'refused' | 'expired-pass',
        names: [{ id: LOPEZ_CAL, summary: 'Consulta López' }, { id: RUIZ_CAL, summary: 'Agenda', summaryOverride: 'Dra. Ruiz' }] as Record<string, string>[],
        tokens: 0,
        fetch: (async (input: string | URL, init: RequestInit = {}) => {
            const url = String(input);
            const body = String(init.body ?? '');
            g.asked.push({ url, body, auth: new Headers(init.headers).get('authorization') });
            const reply = (status: number, json: unknown) => new Response(JSON.stringify(json), { status });
            if (g.mode === 'down') throw new TypeError('fetch failed');
            if (url.endsWith('/token')) {
                const q = new URLSearchParams(body);
                if (q.get('grant_type') === 'authorization_code') {
                    return q.get('code') === 'good' ? reply(200, { access_token: 'a0', refresh_token: `refresh-${g.tokens += 1}`, scope: g.scope, expires_in: 3600 }) : reply(400, { error: 'invalid_grant' });
                }
                return g.mode === 'refused' ? reply(400, { error: 'invalid_grant' }) : reply(200, { access_token: `pass-${g.asked.length}`, expires_in: 3600 });
            }
            if (url.endsWith('/revoke')) return reply(200, {});
            if (g.mode === 'expired-pass') { g.mode = 'ok'; return reply(401, {}); }
            if (url.includes('/calendarList')) return reply(200, { items: g.names });
            const { items, timeMin, timeMax } = JSON.parse(body) as { items: { id: string }[]; timeMin: string; timeMax: string };
            return reply(200, {
                calendars: Object.fromEntries(items.map(({ id }) => [id, g.unreadable.has(id) ? { errors: [{ reason: 'notFound' }], busy: [] }
                    : { busy: (g.busy[id] ?? []).filter(([a, b]) => b > timeMin && a < timeMax).map(([start, end]) => ({ start, end })) }])),
            });
        }) as typeof fetch,
    };
    return g;
}
const client = (g: ReturnType<typeof fakeGoogle>) => googleCalendar({ clientId: 'client', clientSecret: 'secret', returnUrl: RETURN, fetch: g.fetch });

export async function googleUnitChecks(check: Check): Promise<void> {
    await check('Google Calendar: a connection is sealed for one clinic, and opens only with the key, unchanged', () => {
        const sealed = seal(KEY, 'refresh-token', L.juarez);
        assert.ok(!sealed.includes('refresh') && !Buffer.from(sealed, 'base64url').includes('refresh'));
        assert.equal(unseal(KEY, sealed, L.juarez), 'refresh-token');
        assert.notEqual(seal(KEY, 'refresh-token', L.juarez), sealed);
        assert.deepEqual([unseal(KEY, sealed, L.tijuana), unseal(Buffer.alloc(32, 8), sealed, L.juarez), unseal(KEY, `A${sealed.slice(1)}` === sealed ? `B${sealed.slice(1)}` : `A${sealed.slice(1)}`, L.juarez), unseal(KEY, 'x', L.juarez)], [null, null, null, null]);
    });
    await check('Google Calendar: coming back counts only for who started, within fifteen minutes', () => {
        const { state } = startState(KEY, L.juarez, P.desk, 0);
        assert.equal(readState(KEY, state, P.desk, 14 * 60_000)?.listingId, L.juarez);
        assert.deepEqual([readState(KEY, state, P.owner, 0), readState(KEY, state, P.desk, 16 * 60_000), readState(KEY, 'made-up', P.desk, 0)], [null, null, null]);
    });
    await check('Google Calendar: asks for two permissions, neither of which can read an event or change anything', () => {
        const url = new URL(client(fakeGoogle()).connectUrl('the-state', 'the-challenge'));
        assert.equal(url.origin, 'https://accounts.google.com');
        assert.deepEqual(url.searchParams.get('scope')!.split(' '), ['https://www.googleapis.com/auth/calendar.events.freebusy', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly']);
        assert.deepEqual([url.searchParams.get('redirect_uri'), url.searchParams.get('code_challenge_method'), url.searchParams.get('access_type')], [RETURN, 'S256', 'offline']);
        assert.ok(!url.href.includes('secret'));
    });
    await check('Google Calendar: fifty calendars a question; one that can\'t be read is unknown, never free; a withdrawn pass is renewed once', async () => {
        const g = fakeGoogle();
        const ids = Array.from({ length: 120 }, (_, i) => `c${i}@mail.example`);
        g.busy['c3@mail.example'] = [['2027-01-11T16:00:00Z', '2027-01-11T17:00:00Z']];
        g.unreadable.add('c7@mail.example');
        const source = client(g);
        const read = await source.busy('t', ids, Date.parse('2027-01-01T00:00:00Z'), Date.parse('2027-02-03T00:00:00Z'));
        const questions = g.asked.filter((a) => a.url.endsWith('/freeBusy'));
        assert.deepEqual(questions.map((q) => JSON.parse(q.body).items.length), [50, 50, 20]);
        assert.deepEqual(Object.keys(JSON.parse(questions[0]!.body)).sort(), ['items', 'timeMax', 'timeMin'], 'which calendars and which dates, nothing else');
        assert.deepEqual([read.get('c3@mail.example'), read.get('c7@mail.example'), read.get('c8@mail.example')], [[[Date.parse('2027-01-11T16:00:00Z'), Date.parse('2027-01-11T17:00:00Z')]], null, []]);
        g.mode = 'expired-pass';
        assert.equal((await source.busy('t', ['c3@mail.example'], 0, Date.parse('2028-01-01T00:00:00Z'))).get('c3@mail.example')!.length, 1);
    });
    await check('Google Calendar: a hundred doctors with full calendars are worked out quickly', () => {
        const day = '2027-01-11';
        const calendars = Array.from({ length: 100 }, (_, i) => ({ ref: `d${i}`, capacity: 1, hours: { mon: [['09:00', '14:00'], ['16:00', '19:00']] as [string, string][] } }));
        const taken: Taken[] = calendars.flatMap((c) => Array.from({ length: 200 }, (_, i) => ({ ref: c.ref, at: momentIn('2027-01-01', '09:00', JZ)! + i * 4 * 3_600_000, minutes: 60 })));
        const started = performance.now();
        for (let i = 0; i < 31; i++) openTimes({ day, calendars, closures: [], taken, minutes: 30, zone: JZ, after: 0 });
        assert.ok(performance.now() - started < 3_000, `${Math.round(performance.now() - started)}ms for a month`);
    });
    await check('Google Calendar settings: all or none, the key required off this computer, the way back an https page', () => {
        const base = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k' };
        const google = { MESSAGING_GOOGLE_CLIENT_ID: 'id', MESSAGING_GOOGLE_CLIENT_SECRET: 's', MESSAGING_GOOGLE_RETURN_URL: 'https://medsociety.one/appointments/google' };
        const key = KEY.toString('base64');
        assert.equal(loadConfig(base).google, null, 'off unless set up');
        assert.equal(loadConfig({ ...base, ...google, MESSAGING_GOOGLE_KEY: key }).google!.key.length, 32);
        assert.throws(() => loadConfig({ ...base, ...google }), /MESSAGING_GOOGLE_KEY is required/);
        assert.throws(() => loadConfig({ ...base, ...google, MESSAGING_GOOGLE_KEY: 'short' }), /32 bytes/);
        assert.throws(() => loadConfig({ ...base, MESSAGING_GOOGLE_CLIENT_ID: 'id' }), /go together/);
        for (const bad of ['http://medsociety.one/appointments/google', 'https://medsociety.one/', 'https://medsociety.one/appointments/google?x=1', '']) {
            assert.throws(() => loadConfig({ ...base, ...google, MESSAGING_GOOGLE_KEY: key, MESSAGING_GOOGLE_RETURN_URL: bad }), /RETURN_URL/, bad);
        }
        const [demo, real, dev] = [loadConfig({ MESSAGING_DEMO: '1' }).google!, loadConfig({ MESSAGING_DEMO: '1', MESSAGING_GOOGLE_CLIENT_ID: 'id', MESSAGING_GOOGLE_CLIENT_SECRET: 's' }).google!,
            loadConfig({ ...base, MESSAGING_DEV: '1', MESSAGING_GOOGLE_CLIENT_ID: 'id', MESSAGING_GOOGLE_CLIENT_SECRET: 's' }).google!];
        assert.deepEqual([demo.client, demo.returnUrl, real.client?.clientId, real.key.length, dev.returnUrl], [null, RETURN, 'id', 32, 'http://localhost:5178/appointments/google']);
    });
}

export async function googleChecks(db: Db, check: Check): Promise<void> {
    const g = fakeGoogle();
    const many = () => rateLimiter(10_000, 60_000);
    const { call, close } = await startApp(db, { calendars: { source: client(g), key: KEY }, writeLimiter: many(), askLimiter: many() });
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const errors: string[] = [];
    const said = console.error;
    console.error = (...args: unknown[]) => { if (String(args[0]).startsWith('[messaging]')) errors.push(args.join(' ')); else said(...args); };
    const at = (rest = '', listing = L.juarez) => `/v1/listings/${listing}/google-calendar${rest}`;
    const connect = async (who = P.desk) => {
        const { json } = await call('POST', at('/connect'), who, {});
        return call('POST', '/v1/google-calendar/finish', who, { state: new URL(json.url).searchParams.get('state'), code: 'good' });
    };
    const month = addMonths(dayIn(Date.now(), JZ), 3).slice(0, 7);
    const times = async (m = month, calendar = L.lopez) => (await call('GET', `/v1/listings/${L.juarez}/booking/times?type=${CHECKUP}&month=${m}&calendar=${calendar}`, P.ana)).json as { days: { day: string; times: string[] }[] };
    const ask = (time: string, calendar: string | null = L.lopez) => call('POST', `/v1/listings/${L.juarez}/appointments`, P.ana, { displayName: 'Ana Prueba', clientId: randomUUID(), typeId: CHECKUP, calendar, times: [time] });
    const clinic = async () => (await call('GET', `/v1/listings/${L.juarez}/appointments`, P.desk)).json;
    const later = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();
    try {
        await check('Google Calendar: only who keeps the clinic\'s settings sees or connects it', async () => {
            for (const [who, status] of [[P.ana, 403], [P.ruiz, 403], [P.tijuana, 403], [undefined, 401]] as const) {
                assert.deepEqual([(await call('GET', at(), who)).status, (await call('POST', at('/connect'), who, {})).status, (await call('POST', at('/match'), who, { ref: L.lopez, googleId: null })).status, (await call('POST', at('/disconnect'), who, {})).status], [status, status, status, status], who);
            }
            assert.deepEqual([(await call('GET', at(), P.desk)).json.status, (await call('GET', at(), P.owner)).json.status], ['off', 'off']);
            assert.equal((await call('POST', at('/connect', L.soto), P.soto, {})).status, 200, 'a doctor with her own listing');
            assert.equal(g.asked.length, 0, 'and Google was asked nothing');
        });
        await check('Google Calendar: someone else can\'t finish what one person started, and a code that is no good connects nothing', async () => {
            const state = new URL((await call('POST', at('/connect'), P.desk, {})).json.url).searchParams.get('state')!;
            for (const [who, body] of [[P.owner, { state, code: 'good' }], [P.ana, { state, code: 'good' }], [P.desk, { state: `${state.slice(0, -4)}AAAA`, code: 'good' }], [P.desk, { state, code: 'spent' }]] as const) {
                const r = await call('POST', '/v1/google-calendar/finish', who, body);
                assert.deepEqual([r.status, r.json.error], [409, 'google_start_over'], who);
            }
            g.scope = GOOGLE_SCOPES[0];
            assert.equal((await connect()).json.error, 'google_permission');
            assert.ok(g.asked.at(-1)!.url.endsWith('/revoke'), 'what little was given is handed back');
            g.scope = GOOGLE_SCOPES.join(' ');
            assert.equal((await call('GET', at(), P.desk)).json.status, 'off');
        });
        await check('Google Calendar: connected, its calendars are named to the clinic, and the connection is kept sealed', async () => {
            assert.deepEqual((await connect()).json, { listingId: L.juarez });
            const r = (await call('GET', at(), P.desk)).json;
            assert.deepEqual([r.status, r.invented, r.calendars, r.matches], ['on', false, [{ id: LOPEZ_CAL, name: 'Consulta López' }, { id: RUIZ_CAL, name: 'Dra. Ruiz' }], {}]);
            assert.ok(!JSON.stringify(r).includes('refresh-'));
            const { token } = (await admin.query<{ token: string }>('select token from messaging.calendar_links')).rows[0]!;
            assert.match(unseal(KEY, token, L.juarez)!, /^refresh-\d+$/);
            assert.ok(!token.includes('refresh'));
        });
        await check('Google Calendar: matched one by one; only a calendar Google lists, only for one patient at a time', async () => {
            const before = await times();
            assert.ok(!g.asked.some((a) => a.url.endsWith('/freeBusy')), 'nothing matched: nothing asked');
            assert.ok(before.days.length > 5);
            const match = (ref: string, googleId: string | null) => call('POST', at('/match'), P.desk, { ref, googleId });
            assert.deepEqual((await match(L.lopez, LOPEZ_CAL)).json.matches, { [L.lopez]: LOPEZ_CAL });
            assert.deepEqual((await match(L.ruiz, RUIZ_CAL)).json.matches, { [L.lopez]: LOPEZ_CAL, [L.ruiz]: RUIZ_CAL }, 'the other stays');
            assert.equal((await match(L.ruiz, 'somebody.else@mail.example')).status, 400);
            assert.equal((await match(IMAGING, LOPEZ_CAL)).json.error, 'settings_changed', 'imaging sees two at once');
            assert.equal((await match(randomUUID(), LOPEZ_CAL)).json.error, 'settings_changed');
            assert.deepEqual((await match(L.ruiz, null)).json.matches, { [L.lopez]: LOPEZ_CAL });
        });

        let kept = '';
        await check('Google Calendar: a patient isn\'t offered a time when the doctor is busy, nor told why, and can\'t ask for it', async () => {
            // Another month than the one read above, so nothing remembered answers for it.
            const next = addMonths(`${month}-01`, 1).slice(0, 7);
            const quiet = (await startAndRead(db, next));
            const day = quiet[2]!;
            kept = day.times[0]!;
            g.busy[LOPEZ_CAL] = [[later(kept, 10), later(kept, 20)]];
            const open = (await times(next)).days.find((d) => d.day === day.day)!;
            assert.deepEqual(open.times, day.times.slice(1), 'ten busy minutes inside it are enough');
            const r = await ask(kept);
            assert.deepEqual([r.status, r.json.error, r.json.times], [409, 'time_not_open', [kept]]);
            assert.equal((await ask(day.times[1]!)).status, 201);
            const seen = JSON.stringify([open, r.json, (await call('GET', `/v1/listings/${L.juarez}/booking`, P.ana)).json, (await call('GET', '/v1/me/appointments', P.ana)).json]);
            assert.ok(!/google|mail\.example|Consulta López/i.test(seen), 'nothing about Google reaches the patient');
        });
        await check('Google Calendar: the clinic is told a request falls in a busy time, and can confirm it all the same', async () => {
            const mine = (await clinic()).requests.find((x: { patient: { userId: string } }) => x.patient.userId === P.ana);
            const time = mine.times[0] as string;
            assert.deepEqual([(await clinic()).googleCalendar, mine.googleBusy[time]], ['ok', []]);
            // The front desk keeps the time in Google for this patient. Connected again, so the last answer isn't used.
            g.busy[LOPEZ_CAL] = [[time, later(time, 30)]];
            await connect();
            const now = (await clinic()).requests.find((x: { id: string }) => x.id === mine.id);
            assert.deepEqual([now.googleBusy[time], now.free[time]], [[L.lopez], [L.lopez]]);
            assert.equal((await call('POST', `/v1/appointments/${mine.id}/confirm`, P.desk, { time, calendar: L.lopez })).json.appointment.status, 'confirmed');
        });
        const plan = async (who: string | undefined, q: { ref?: string; day: string; listing?: string }) => call('GET', `/v1/listings/${q.listing ?? L.juarez}/appointments/day?calendar=${q.ref ?? L.lopez}&day=${q.day}`, who);
        const dayOf = (t: string) => dayIn(Date.parse(t), JZ);
        await check('one doctor\'s day: what is booked, busy and free, for the clinic and its doctors only', async () => {
            const mine = (await clinic()).booked.find((x: { patient: { userId: string }; startsAt: string }) => x.patient.userId === P.ana && dayOf(x.startsAt) === dayOf(kept))!;
            const from = mine.startsAt as string;
            const end = later(from, mine.minutes);
            // Written in Google for that same visit, then forty minutes of something else.
            g.busy[LOPEZ_CAL] = [[from, end], [later(end, 30), later(end, 70)]];
            await connect();
            for (const who of [P.desk, P.owner, P.lopez, P.ruiz]) {
                const r = await plan(who, { day: dayOf(kept) });
                assert.equal(r.status, 200, who);
                assert.deepEqual(r.json.busy, [{ from: later(end, 30), to: later(end, 70) }], 'the visit itself isn\'t said twice');
                assert.ok(!r.json.free.some((f: { from: string; to: string }) => f.from < end && f.to > from), 'nor is its time free');
                assert.ok(r.json.free.some((f: { to: string }) => f.to === later(end, 30)) && r.json.free.some((f: { from: string }) => f.from === later(end, 70)));
                assert.deepEqual([r.json.googleUnread, r.json.hours.length > 0], [false, true]);
                assert.ok(!/mail\.example|Consulta López|Ana/.test(JSON.stringify(r.json)), 'nothing about what or who');
            }
            for (const [who, status] of [[P.ana, 403], [P.soto, 403], [P.tijuana, 403], [undefined, 401]] as const) assert.equal((await plan(who, { day: dayOf(kept) })).status, status, who);
            assert.equal((await plan(P.lopez, { day: dayOf(kept), listing: L.tijuana })).status, 403, 'a doctor of one clinic sees nothing at another');
        });
        await check('one doctor\'s day: free time isn\'t claimed for someone who sees several at once, nor asked for a day or person that isn\'t there', async () => {
            const imaging = (await plan(P.desk, { ref: IMAGING, day: dayOf(kept) })).json;
            assert.deepEqual([imaging.free, imaging.googleUnread], [null, false]);
            assert.equal((await plan(P.desk, { ref: randomUUID(), day: dayOf(kept) })).status, 409);
            for (const day of ['', '2027-02-30', '2020-01-06', '2099-01-05']) assert.equal((await plan(P.desk, { day })).status, 400, day);
            const { people } = await clinic();
            assert.ok([L.lopez, L.ruiz, IMAGING].every((ref) => people.some((c: { ref: string }) => c.ref === ref)), 'listed whether or not anything is booked');
        });
        await check('Google Calendar: with no preference and nobody named, whoever isn\'t busy there gets it', async () => {
            const both = (await call('GET', `/v1/listings/${L.juarez}/booking/times?type=${CHECKUP}&month=${addMonths(`${month}-01`, 2).slice(0, 7)}`, P.ana)).json.days;
            const lopez = new Set((await times(addMonths(`${month}-01`, 2).slice(0, 7))).days.flatMap((d) => d.times));
            const time = both.flatMap((d: { times: string[] }) => d.times).find((t: string) => lopez.has(t))!;
            const id = (await ask(time, null)).json.appointment.id;
            g.busy[LOPEZ_CAL] = [[time, later(time, 30)]];
            await connect();
            assert.equal((await call('POST', `/v1/appointments/${id}/confirm`, P.desk, { time })).json.appointment.with.ref, L.ruiz);
        });
        await check('Google Calendar: when Google is away patients can still ask, and the clinic is told it wasn\'t checked', async () => {
            await connect();
            g.mode = 'down';
            const free = (await times()).days[5]!.times[0]!;
            assert.equal((await ask(free)).status, 201);
            const c = await clinic();
            assert.equal(c.googleCalendar, 'unchecked');
            const page = (await call('GET', at(), P.desk)).json;
            assert.deepEqual([page.status, page.calendars, page.matches], ['away', null, { [L.lopez]: LOPEZ_CAL }]);
            assert.equal((await call('POST', at('/match'), P.desk, { ref: L.ruiz, googleId: RUIZ_CAL })).status, 503);
            g.mode = 'ok';
            assert.equal((await call('GET', at(), P.desk)).json.status, 'on', 'back on its own');
        });
        await check('Google Calendar: a calendar no longer shared is "not checked", not "free"', async () => {
            g.unreadable.add(LOPEZ_CAL);
            await connect();
            assert.equal((await clinic()).googleCalendar, 'unchecked');
            const day = (await plan(P.desk, { day: dayOf(kept) })).json;
            assert.deepEqual([day.googleUnread, day.free, day.busy], [true, null, []]);
            const ruiz = (await plan(P.desk, { ref: L.ruiz, day: dayOf(kept) })).json;
            assert.ok(!ruiz.googleUnread && ruiz.free.length > 0, 'one who has none matched is known all the same');
            g.unreadable.clear();
        });
        await check('Google Calendar: access taken back asks the clinic to connect again, keeping whose is whose', async () => {
            const stale = client(g);
            const app = await startApp(db, { calendars: { source: stale, key: KEY } });
            try {
                g.mode = 'refused';
                assert.equal((await app.call('GET', at(), P.desk)).json.status, 'broken');
                g.mode = 'ok';
                const asked = g.asked.length;
                assert.equal((await clinic()).googleCalendar, 'unchecked');
                assert.equal(g.asked.length, asked, 'and Google isn\'t asked in vain');
                await connect();
                const r = (await call('GET', at(), P.desk)).json;
                assert.deepEqual([r.status, r.matches], ['on', { [L.lopez]: LOPEZ_CAL }]);
            } finally { app.close(); }
        });
        await check('Google Calendar: with another key, a kept connection is asked for again, not guessed at', async () => {
            const app = await startApp(db, { calendars: { source: client(g), key: Buffer.alloc(32, 9) } });
            try { assert.equal((await app.call('GET', at(), P.desk)).json.status, 'broken'); } finally { app.close(); }
            await connect();
        });
        await check('Google Calendar: disconnecting removes everything kept and tells Google', async () => {
            const r = await call('POST', at('/disconnect'), P.owner, {});
            assert.deepEqual([r.json.status, r.json.matches], ['off', {}]);
            assert.ok(g.asked.at(-1)!.url.endsWith('/revoke'));
            assert.deepEqual([(await admin.query('select 1 from messaging.calendar_links')).rows.length, (await admin.query('select 1 from messaging.calendar_matches')).rows.length], [0, 0]);
            assert.equal((await clinic()).googleCalendar, 'none');
        });
        await check('Google Calendar: nothing of ours was ever sent, and no log line or audit row names a calendar', async () => {
            const sent = JSON.stringify(g.asked.map((a) => [a.url, a.body]));
            for (const ours of ['Ana', 'Prueba', P.ana, P.desk, L.juarez, L.lopez, CHECKUP, 'checkup', 'López', 'medsociety']) assert.ok(!sent.includes(ours), ours);
            assert.ok(g.asked.every((a) => /\/(token|revoke|freeBusy)$|\/calendarList\?/.test(a.url)), 'four kinds of question, none about events');
            assert.ok(errors.length > 0 && !errors.some((e) => /mail\.example|refresh-|pass-|Consulta/.test(e)), errors.join('\n'));
            const audit = (await admin.query<{ action: string; provider_id: string }>("select * from messaging.audit_log where action like 'booking.google%'")).rows;
            assert.deepEqual([...new Set(audit.map((a) => a.action))].sort(), ['booking.google_connect', 'booking.google_disconnect', 'booking.google_match']);
            assert.ok(audit.every((a) => a.provider_id === L.juarez) && !JSON.stringify(audit).includes('mail.example'));
        });
        await check('Google Calendar: the demo\'s invented calendars go the same way; without any set up there is nothing to connect', async () => {
            const demo = await startApp(db, { calendars: { source: demoCalendar(RETURN), key: KEY } });
            const none = await startApp(db);
            try {
                const back = new URL((await demo.call('POST', at('/connect'), P.desk, {})).json.url);
                assert.equal(`${back.origin}${back.pathname}`, RETURN);
                await demo.call('POST', '/v1/google-calendar/finish', P.desk, Object.fromEntries(back.searchParams));
                const r = (await demo.call('GET', at(), P.desk)).json;
                assert.deepEqual([r.status, r.invented, r.calendars.length], ['on', true, 3]);
                await demo.call('POST', at('/match'), P.desk, { ref: L.lopez, googleId: r.calendars[0].id });
                const open = (await demo.call('GET', `/v1/listings/${L.juarez}/booking/times?type=${CHECKUP}&month=${month}&calendar=${L.lopez}`, P.ana)).json.days as { day: string }[];
                assert.ok(open.length > 3 && !open.some((d) => new Date(`${d.day}T00:00:00Z`).getUTCDay() === 2), 'Tuesdays are gone');
                await demo.call('POST', at('/disconnect'), P.desk, {});
                assert.deepEqual([(await none.call('GET', at(), P.desk)).json.error, (await none.call('GET', `/v1/listings/${L.juarez}/appointments`, P.desk)).json.googleCalendar], ['google_off', 'none']);
            } finally { demo.close(); none.close(); }
        });
    } finally {
        console.error = said;
        close();
        await admin.end();
    }
}

/** Dr. López's open days that month as they are without any Google Calendar. */
async function startAndRead(db: Db, month: string): Promise<{ day: string; times: string[] }[]> {
    const plain = await startApp(db);
    try {
        return (await plain.call('GET', `/v1/listings/${L.juarez}/booking/times?type=${CHECKUP}&month=${month}&calendar=${L.lopez}`, P.ana)).json.days;
    } finally { plain.close(); }
}
