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
import { demoListings } from './listings.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';
import { demoResolver } from './context.js';
import { busyIn } from './busy.js';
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
        const { state } = startState(KEY, { own: false, id: L.juarez }, P.desk, 0);
        assert.deepEqual(readState(KEY, state, P.desk, 14 * 60_000)?.holder, { own: false, id: L.juarez });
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
        // What is slow is reading a clock. A hundred doctors in at the same times read it as often as one does.
        const real = Intl.DateTimeFormat.prototype.formatToParts;
        let read = 0;
        Intl.DateTimeFormat.prototype.formatToParts = function (...a) { read += 1; return real.apply(this, a); };
        try {
            const readFor = (cals: typeof calendars) => { read = 0; openTimes({ day, calendars: cals, closures: [], taken: [], minutes: 30, zone: JZ, after: 0 }); return read; };
            const one = readFor(calendars.slice(0, 1));
            assert.ok(one > 0);
            assert.equal(readFor(calendars), one);
        } finally { Intl.DateTimeFormat.prototype.formatToParts = real; }
    });
    await check('Google Calendar: several months asked about at once renew the connection once; a renewal that fails is tried again', async () => {
        const g = fakeGoogle();
        const source = client(g);
        const ask = () => source.busy('t', [LOPEZ_CAL], 0, 1);
        const renewals = () => g.asked.filter((a) => a.url.endsWith('/token')).length;
        g.mode = 'refused';
        await assert.rejects(ask());
        g.mode = 'ok';
        await Promise.all([ask(), ask(), ask()]);
        assert.equal(renewals(), 2);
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
    const opened = async (id: string) => (await call('GET', `/v1/listings/${L.juarez}/appointments/request?id=${id}`, P.desk)).json.request;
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
            assert.deepEqual((await connect()).json, { listingId: L.juarez, own: false });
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
            const mine = await opened((await clinic()).requests.find((x: { patient: { userId: string } }) => x.patient.userId === P.ana).id);
            const time = mine.times[0] as string;
            assert.deepEqual([(await clinic()).googleCalendar, mine.googleBusy[time]], ['ok', []]);
            // The front desk keeps the time in Google for this patient. Connected again, so the last answer isn't used.
            g.busy[LOPEZ_CAL] = [[time, later(time, 30)]];
            await connect();
            const now = await opened(mine.id);
            assert.deepEqual([now.googleBusy[time], now.free[time]], [[L.lopez], [L.lopez]]);
            const card = (await call('GET', `/v1/listings/${L.juarez}/appointments?patient=${P.ana}`, P.desk)).json.requests.find((x: { id: string }) => x.id === mine.id);
            assert.deepEqual(card.googleBusy[time], [L.lopez], 'beside their conversation too');
            assert.equal((await call('POST', `/v1/appointments/${mine.id}/confirm`, P.desk, { time, calendar: L.lopez })).json.appointment.status, 'confirmed');
        });
        const plan = async (who: string | undefined, q: { ref?: string; day: string; listing?: string }) => call('GET', `/v1/listings/${q.listing ?? L.juarez}/appointments/day?calendar=${q.ref ?? L.lopez}&day=${q.day}`, who);
        const dayOf = (t: string) => dayIn(Date.parse(t), JZ);
        await check('one doctor\'s day: what is booked, busy and free, for the clinic and its doctors only', async () => {
            const mine = (await call('GET', `/v1/listings/${L.juarez}/appointments/booked`, P.desk)).json.booked.find((x: { patient: { userId: string }; startsAt: string }) => x.patient.userId === P.ana && dayOf(x.startsAt) === dayOf(kept))!;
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
        await check('Google Calendar: only whoever connected it sees its calendars\' names and chooses; a colleague sees that it is connected', async () => {
            const r = (await call('GET', at(), P.owner)).json;
            assert.deepEqual([r.status, r.mine, r.calendars, r.matches, r.chosen, r.own], ['on', false, null, {}, [L.lopez], {}]);
            assert.ok(!/mail\.example|Consulta|Agenda/.test(JSON.stringify(r)));
            for (const googleId of [LOPEZ_CAL, null]) assert.equal((await call('POST', at('/match'), P.owner, { ref: L.lopez, googleId })).status, 403);
            assert.equal((await call('GET', at(), P.desk)).json.matches[L.lopez], LOPEZ_CAL, 'and nothing changed');
        });
        await check('Google Calendar: a colleague who connects theirs in its place keeps what they see too, and learns nothing of the rest', async () => {
            await call('POST', at('/match'), P.desk, { ref: L.ruiz, googleId: RUIZ_CAL });
            const all = g.names;
            g.names = [{ id: LOPEZ_CAL, summary: 'Consulta López' }, { id: 'owner@mail.example', summary: 'Marco' }];
            await connect(P.owner);
            const r = (await call('GET', at(), P.owner)).json;
            assert.deepEqual([r.mine, r.matches, r.chosen], [true, { [L.lopez]: LOPEZ_CAL }, [L.lopez]]);
            assert.ok(!JSON.stringify(r).includes(RUIZ_CAL));
            assert.deepEqual((({ mine, matches }) => [mine, matches])((await call('GET', at(), P.desk)).json), [false, {}]);
            g.names = all;
            await connect(P.desk);
            assert.deepEqual((await call('GET', at(), P.desk)).json.matches, { [L.lopez]: LOPEZ_CAL });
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

/** A doctor's own calendar: theirs alone, used at the clinics they are at now, before what a clinic chose for them. */
export async function doctorCalendarChecks(db: Db, check: Check): Promise<void> {
    const g = fakeGoogle();
    const [WORK, HOME] = ['ruiz.work@mail.example', 'ruiz.home@mail.example'];
    const hers = [{ id: WORK, summary: 'Consultorio', primary: true }, { id: HOME, summary: 'Familia' }] as unknown as typeof g.names;
    g.names = hers;
    const many = () => rateLimiter(10_000, 60_000);
    const calendars = { source: client(g), key: KEY };
    const start = (opts: Parameters<typeof startApp>[1] = {}) => startApp(db, { calendars, writeLimiter: many(), askLimiter: many(), ...opts });
    const app = await start();
    const { call } = app;
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const own = (rest = '', id = L.ruiz) => `/v1/doctors/${id}/google-calendar${rest}`;
    const shared = (rest = '', id = L.juarez) => `/v1/listings/${id}/google-calendar${rest}`;
    const finish = async (path: string, who: string) => {
        const { json } = await call('POST', path, who, {});
        return call('POST', '/v1/google-calendar/finish', who, { state: new URL(json.url).searchParams.get('state'), code: 'good' });
    };
    const month = addMonths(dayIn(Date.now(), JZ), 7).slice(0, 7);
    const open = async (ref: string = L.ruiz, on = app) => ((await on.call('GET', `/v1/listings/${L.juarez}/booking/times?type=${CHECKUP}&month=${month}&calendar=${ref}`, P.ana)).json.days as { times: string[] }[]).flatMap((d) => d.times);
    const half = (t: string): [string, string] => [t, new Date(Date.parse(t) + 30 * 60_000).toISOString()];
    const settings = async (who = P.desk) => (await call('GET', shared(), who)).json;
    const questions = () => g.asked.filter((a) => a.url.endsWith('/freeBusy'));
    const said = console.error;
    console.error = (...args: unknown[]) => { if (!String(args[0]).startsWith('[messaging]')) said(...args); };
    try {
        await check('a doctor\'s calendar: only that doctor sees, connects, chooses or ends it; not the clinic, nor one that manages the listing', async () => {
            const demo = demoResolver();
            const managing = await start({ resolver: { resolve: async (a) => { const c = await demo.resolve(a); return c.userId === P.desk ? { ...c, providerIds: [...c.providerIds, L.ruiz] } : c; } } });
            try {
                for (const [on, who, status] of [[app, P.desk, 403], [app, P.owner, 403], [app, P.lopez, 403], [app, P.ana, 403], [app, undefined, 401], [managing, P.desk, 403]] as const) {
                    assert.deepEqual([(await on.call('GET', own(), who)).status, (await on.call('POST', own('/connect'), who, {})).status, (await on.call('POST', own('/choose'), who, { googleId: WORK, on: true })).status, (await on.call('POST', own('/disconnect'), who, {})).status],
                        [status, status, status, status], String(who));
                }
            } finally { managing.close(); }
            const tried = (await admin.query<{ provider_id: string; detail: string }>("select provider_id, detail from messaging.audit_log where action = 'access.refused' and actor_user_id = $1 and detail like '%/v1/doctors/%/google-calendar%'", [P.owner])).rows;
            assert.deepEqual([tried.length, new Set(tried.map((r) => r.provider_id))], [4, new Set([L.ruiz])], 'each try is on record, with whose it was');
            assert.ok(tried.every((r) => !r.detail.includes(L.ruiz)));
            const state = new URL((await call('POST', own('/connect'), P.ruiz, {})).json.url).searchParams.get('state')!;
            assert.equal((await call('POST', '/v1/google-calendar/finish', P.desk, { state, code: 'good' })).json.error, 'google_start_over');
            assert.equal((await call('GET', own(), P.ruiz)).json.status, 'off');
        });
        const before = await open();
        const [work, home, clinicOnly] = [before[0]!, before[1]!, before[2]!];
        g.busy[WORK] = [half(work)];
        g.busy[HOME] = [half(home)];
        g.busy[RUIZ_CAL] = [half(clinicOnly)];
        await check('a doctor\'s calendar: her main one counts from the start; others when she ticks them; no other can be', async () => {
            assert.deepEqual((await finish(own('/connect'), P.ruiz)).json, { listingId: L.ruiz, own: true });
            const r = (await call('GET', own(), P.ruiz)).json;
            assert.deepEqual([r.status, r.mine, r.chosen, r.calendars.map((c: { name: string }) => c.name)], ['on', true, [WORK], ['Consultorio', 'Familia']]);
            assert.deepEqual((await open()).slice(0, 2), [home, clinicOnly], 'the clinic connected nothing');
            assert.deepEqual((await call('POST', own('/choose'), P.ruiz, { googleId: HOME, on: true })).json.chosen, [WORK, HOME]);
            assert.equal((await open())[0], clinicOnly);
            assert.equal((await call('POST', own('/choose'), P.ruiz, { googleId: 'someone@mail.example', on: true })).status, 400);
            assert.equal((await call('POST', own('/choose'), P.ruiz, { googleId: HOME })).status, 400);
            const { token } = (await admin.query<{ token: string }>('select token from messaging.doctor_calendars')).rows[0]!;
            assert.deepEqual([unseal(KEY, token, L.ruiz), /^refresh-/.test(unseal(KEY, token, `doctor:${L.ruiz}`)!)], [null, true], 'never openable as a clinic\'s');
        });
        await check('a doctor\'s calendar: the clinic learns that she connected hers and when she is busy, and nothing else; a patient, neither', async () => {
            const page = await settings();
            assert.deepEqual([page.status, page.own, page.chosen], ['off', { [L.ruiz]: 'on' }, []]);
            const day = (await call('GET', `/v1/listings/${L.juarez}/appointments/day?calendar=${L.ruiz}&day=${dayIn(Date.parse(work), JZ)}`, P.desk)).json;
            assert.ok(day.busy.some((b: { from: string }) => b.from === work));
            const seen = JSON.stringify([page, day, await open(), (await call('GET', `/v1/listings/${L.juarez}/booking`, P.ana)).json]);
            assert.ok(!/mail\.example|Consultorio|Familia/.test(seen));
        });
        await check('a doctor\'s calendar: hers is used in place of the clinic\'s choice, which is kept and counts again when she disconnects', async () => {
            g.names = [{ id: RUIZ_CAL, summary: 'Agenda' }];
            await finish(shared('/connect'), P.desk);
            await call('POST', shared('/match'), P.desk, { ref: L.ruiz, googleId: RUIZ_CAL });
            g.names = hers;
            const page = await settings();
            assert.deepEqual([page.own, page.chosen, page.matches], [{ [L.ruiz]: 'on' }, [L.ruiz], { [L.ruiz]: RUIZ_CAL }]);
            assert.equal((await open())[0], clinicOnly, 'the clinic\'s isn\'t asked');
            const r = (await call('POST', own('/disconnect'), P.ruiz, {})).json;
            assert.deepEqual([r.status, r.chosen], ['off', []]);
            assert.ok(g.asked.at(-1)!.url.endsWith('/revoke'));
            assert.deepEqual((await open()).slice(0, 2), [work, home]);
            assert.ok(!(await open()).includes(clinicOnly));
            await call('POST', shared('/disconnect'), P.desk, {});
            assert.deepEqual((await open()).slice(0, 3), [work, home, clinicOnly], 'and with neither, nothing is asked');
        });
        await check('a doctor\'s calendar: with none ticked the clinic\'s choice counts; connecting again keeps what she ticked', async () => {
            await finish(own('/connect'), P.ruiz);
            await call('POST', own('/choose'), P.ruiz, { googleId: HOME, on: true });
            await call('POST', own('/choose'), P.ruiz, { googleId: WORK, on: false });
            await finish(own('/connect'), P.ruiz);
            assert.deepEqual((await call('GET', own(), P.ruiz)).json.chosen, [HOME]);
            await call('POST', own('/choose'), P.ruiz, { googleId: HOME, on: false });
            assert.deepEqual([(await settings()).own, (await open())[1]], [{}, home]);
            await call('POST', own('/choose'), P.ruiz, { googleId: HOME, on: true });
        });
        await check('a doctor\'s calendar: a clinic she left no longer looks her up, though a request with her is still there', async () => {
            const asked = await call('POST', `/v1/listings/${L.juarez}/appointments`, P.ana, { displayName: 'Ana Prueba', clientId: randomUUID(), typeId: CHECKUP, calendar: L.ruiz, times: [work] });
            assert.equal(asked.status, 201);
            const left = await start({ doctors: { list: async () => [{ doctorId: L.lopez, name: null }] } });
            try {
                const n = questions().length;
                const list = (await left.call('GET', `/v1/listings/${L.juarez}/appointments`, P.desk)).json;
                assert.ok(list.requests.some((q: { id: string }) => q.id === asked.json.appointment.id));
                assert.deepEqual([list.googleCalendar, (await left.call('GET', shared(), P.desk)).json.own, questions().length], ['none', {}, n]);
            } finally { left.close(); }
            await call('POST', `/v1/appointments/${asked.json.appointment.id}/cancel`, P.ana, {});
        });
        await check('a doctor\'s calendar: a clinic that was taken down no longer learns when she is busy, and keeps its appointments', async () => {
            const url = `/v1/listings/${L.juarez}/appointments/day?calendar=${L.ruiz}&day=${dayIn(Date.parse(work), JZ)}`;
            assert.ok((await call('GET', url, P.desk)).json.busy.length > 0, 'while it is up');
            const down = await start({ listings: { ...demoListings(), check: async () => 'missing' } });
            try {
                const n = questions().length;
                const day = await down.call('GET', url, P.desk);
                assert.deepEqual([day.status, day.json.busy], [200, []]);
                const list = await down.call('GET', `/v1/listings/${L.juarez}/appointments`, P.desk);
                assert.deepEqual([list.status, list.json.googleCalendar], [200, 'none']);
                assert.deepEqual([(await down.call('GET', shared(), P.desk)).json.own, questions().length], [{}, n], 'and Google isn\'t asked');
            } finally { down.close(); }
        });
        await check('a doctor\'s calendar: connected once, it counts at her other clinic too', async () => {
            // Late morning: both clinics are open, an hour apart.
            const shared11 = before.find((t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: JZ }) === '11:00')!;
            g.busy[HOME] = [half(home), half(shared11)];
            const both = await start({ calendars: { source: client(g), key: KEY }, doctors: { list: async (id) => (id === L.tijuana || id === L.juarez ? [{ doctorId: L.ruiz, name: null }] : []) } });
            try {
                const path = `/v1/listings/${L.tijuana}/booking/settings`;
                const s = (await both.call('GET', path, P.tijuana)).json;
                const type = { ...s.types[0], calendars: [L.ruiz] };
                const saved = await both.call('POST', path, P.tijuana, { ...s, accepting: true, types: [type], calendars: [...s.calendars, { ref: L.ruiz, kind: 'doctor', name: null, hours: null, capacity: 1 }] });
                assert.equal(saved.status, 200, JSON.stringify(saved.json));
                const day = (await both.call('GET', `/v1/listings/${L.tijuana}/appointments/day?calendar=${L.ruiz}&day=${dayIn(Date.parse(shared11), 'America/Tijuana')}`, P.tijuana)).json;
                assert.deepEqual(day.busy, [{ from: shared11, to: half(shared11)[1] }]);
                assert.equal((await both.call('GET', shared('', L.tijuana), P.tijuana)).json.own[L.ruiz], 'on');
            } finally { both.close(); g.busy[HOME] = [half(home)]; }
        });
        await check('a doctor\'s calendar: access taken back asks her to connect again; the clinic sees "not checked", never "free"', async () => {
            const fresh = await start({ calendars: { source: client(g), key: KEY } });
            try {
                g.mode = 'refused';
                assert.equal((await fresh.call('GET', own(), P.ruiz)).json.status, 'broken');
                g.mode = 'ok';
                assert.equal((await settings()).own[L.ruiz], 'broken');
                const day = (await call('GET', `/v1/listings/${L.juarez}/appointments/day?calendar=${L.ruiz}&day=${dayIn(Date.parse(home), JZ)}`, P.desk)).json;
                assert.deepEqual([day.googleUnread, day.free], [true, null]);
                assert.ok((await open()).includes(home), 'patients can still ask');
            } finally { fresh.close(); }
        });
        await check('a doctor\'s calendar: if the listing changes hands, the new doctor sees no names and can end it', async () => {
            const demo = demoResolver();
            const now = await start({ resolver: { resolve: async (a) => { const c = await demo.resolve(a); return c.userId === P.soto ? { ...c, doctorLinks: [...c.doctorLinks, `${L.ruiz}:${L.ruiz}`] } : c; } } });
            try {
                await finish(own('/connect'), P.ruiz);
                const r = (await now.call('GET', own(), P.soto)).json;
                assert.deepEqual([r.status, r.mine, r.calendars, r.chosen], ['on', false, null, []]);
                assert.equal((await now.call('POST', own('/choose'), P.soto, { googleId: HOME, on: false })).status, 409);
                assert.equal((await now.call('POST', own('/disconnect'), P.soto, {})).json.status, 'off');
            } finally { now.close(); }
        });
        await check('Google is told to forget someone only when their last connection here goes', async () => {
            const forgot = () => g.asked.filter((a) => a.url.endsWith('/revoke')).length;
            await finish(own('/connect', L.soto), P.soto);
            await call('GET', `/v1/listings/${L.soto}/booking/settings`, P.soto);
            await finish(shared('/connect', L.soto), P.soto);
            const n = forgot();
            await call('POST', own('/disconnect', L.soto), P.soto, {});
            assert.equal(forgot(), n, 'the other one still needs it');
            await call('POST', shared('/disconnect', L.soto), P.soto, {});
            assert.equal(forgot(), n + 1);
        });
        await check('connecting another Google account in place of one: Google is told to forget the first, never the same one, nor one still used here', async () => {
            const forgot = (from: number) => g.asked.slice(from).filter((a) => a.url.endsWith('/revoke')).map((a) => new URLSearchParams(a.body).get('token'));
            const [one, other] = [[{ id: 'soto.one@mail.example', summary: 'A', primary: true }], [{ id: 'soto.other@mail.example', summary: 'B', primary: true }]] as unknown as (typeof g.names)[];
            /** Connects as that Google account; what Google was told to forget, and the token now kept. */
            const as = async (names: typeof g.names, to = own('/connect', L.soto)) => {
                g.names = names;
                const n = g.asked.length;
                assert.equal((await finish(to, P.soto)).status, 200);
                return { forgot: forgot(n), token: `refresh-${g.tokens}` };
            };
            const first = await as(one!);
            const again = await as(one!);
            assert.deepEqual([first.forgot, again.forgot], [[], []], 'the same account: it would end the new one too');
            const changed = await as(other!);
            assert.deepEqual(changed.forgot, [again.token]);
            const clinic = await as(other!, shared('/connect', L.soto));
            assert.deepEqual((await as(one!)).forgot, [], 'the clinic\'s connection still uses it');
            assert.deepEqual((await as(one!, shared('/connect', L.soto))).forgot, [clinic.token], 'until that one is replaced too');
            const nameless = await as([{ id: 'x@mail.example', summary: 'X' }]);
            assert.deepEqual([nameless.forgot, (await as(one!)).forgot], [[], []], 'not known which: left alone');
            const kept = JSON.stringify((await admin.query('select * from messaging.calendar_links union all select doctor_id, token, connected_by, connected_at, broken_at, account from messaging.doctor_calendars')).rows);
            assert.ok(/"account":"[0-9a-f]{64}"/.test(kept) && !kept.includes('soto.'), 'told apart without keeping an address');
            await call('POST', own('/disconnect', L.soto), P.soto, {});
            const n = g.asked.length;
            await call('POST', shared('/disconnect', L.soto), P.soto, {});
            assert.equal(forgot(n).length, 1);
            g.names = hers;
        });
        await check('a hundred doctors with their own: twenty asked about at once, only those it matters for, and nobody waits long for a slow Google', async () => {
            const ids = Array.from({ length: 100 }, (_, i) => `d9000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
            let [now, most, asked, slow] = [0, 0, 0, 5];
            const source = { ...demoCalendar(RETURN), busy: async (_t: string, cals: readonly string[]) => {
                asked += 1; now += 1; most = Math.max(most, now);
                await new Promise((ok) => setTimeout(ok, slow));
                now -= 1;
                return new Map(cals.map((c) => [c, []]));
            } };
            await admin.query(`insert into messaging.booking_calendars (provider_id, ref, kind) select $1, x, 'doctor' from unnest($2::uuid[]) x`, [L.juarez, ids]);
            try {
                for (const id of ids) await admin.query('insert into messaging.doctor_calendars (doctor_id, token, connected_by, google_ids) values ($1, $2, $1, $3)', [id, seal(KEY, 'refresh', `doctor:${id}`), ['a@mail.example']]);
                const ctx = await demoResolver().resolve(`Bearer demo:${P.ana}`);
                const look = (refs?: string[]) => busyIn({ db, calendars: { source: { ...source }, key: KEY } }, ctx, { id: L.juarez, zone: JZ, there: ids }, [Date.now()], { refs });
                assert.equal((await look()).state, 'ok');
                assert.deepEqual([asked, most], [100, 20]);
                asked = 0;
                await look(ids.slice(0, 3));
                assert.equal(asked, 3);
                slow = 1_500;
                const at = performance.now();
                const late = await look();
                assert.ok(performance.now() - at < 7_000, `${Math.round(performance.now() - at)}ms`);
                assert.ok(late.state === 'unchecked' && late.unread.length > 0 && late.unread.length < 100, 'those not reached are "not checked"');
            } finally {
                await admin.query('delete from messaging.doctor_calendars where doctor_id = any($1::uuid[])', [ids]);
                await admin.query('delete from messaging.booking_calendars where ref = any($1::uuid[])', [ids]);
            }
        });
        await check('a doctor\'s calendar: nothing of ours is sent, and the audit log says who and when, never which calendar', async () => {
            const sent = JSON.stringify(g.asked.map((a) => [a.url, a.body]));
            for (const ours of ['Ana', P.ana, P.ruiz, L.ruiz, L.juarez, CHECKUP]) assert.ok(!sent.includes(ours), ours);
            const audit = (await admin.query<{ action: string; actor_user_id: string }>("select * from messaging.audit_log where action like 'doctor.google%'")).rows;
            assert.deepEqual([...new Set(audit.map((a) => a.action))].sort(), ['doctor.google_choose', 'doctor.google_connect', 'doctor.google_disconnect']);
            assert.ok(!JSON.stringify(audit).includes('mail.example') && audit.every((a) => [P.ruiz, P.soto].includes(a.actor_user_id as typeof P.ruiz)));
        });
        await check('a doctor\'s calendar in the demo: invented ones of their own, the main one ticked', async () => {
            const demo = await start({ calendars: { source: demoCalendar(RETURN), key: KEY } });
            try {
                const back = new URL((await demo.call('POST', own('/connect'), P.ruiz, {})).json.url);
                assert.equal((await demo.call('POST', '/v1/google-calendar/finish', P.ruiz, Object.fromEntries(back.searchParams))).status, 200);
                const r = (await demo.call('GET', own(), P.ruiz)).json;
                assert.deepEqual([r.status, r.invented, r.calendars.length, r.chosen], ['on', true, 2, ['work@calendar-demo.example']]);
                await demo.call('POST', own('/disconnect'), P.ruiz, {});
            } finally { demo.close(); }
        });
    } finally {
        console.error = said;
        app.close();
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
