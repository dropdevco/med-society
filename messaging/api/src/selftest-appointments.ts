// Self-test for appointments (ADR 0025). First the open times on their own, with no database;
// then the whole flow through the real API: what a clinic sets up, what a patient can pick, the
// answer, moving and cancelling, who is told, and what nobody else sees. The database's own
// rules are in db/test/exercise.sql.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { alertEmail, teamAlertEmail, type AlertSender, type AlertToSend } from './alert-sender.js';
import { BOOKED_LIMIT } from './appointments.js';
import type { Db } from './db.js';
import { unavailable } from './errors.js';
import { rateLimiter } from './limits.js';
import { demoListings, supabaseListings } from './listings.js';
import { demoResolver } from './context.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';
import { ANY_HOURS, addMonths, dayIn, dayPlan, isDay, isIn, momentIn, openTimes, parseHours, type Closure, type Hours, type Opening } from './slots.js';

const JZ = 'America/Denver';
const IMAGING = 'ca000000-0000-4000-8000-000000000001';
const LAB = 'ca000000-0000-4000-8000-000000000002';
const TYPE = { checkup: 'ce000000-0000-4000-8000-000000000001', cleaning: 'ce000000-0000-4000-8000-000000000002', xray: 'ce000000-0000-4000-8000-000000000004', lab: 'ce000000-0000-4000-8000-000000000005' };
const SEED = { luis: 'af000000-0000-4000-8000-000000000001', ana: 'af000000-0000-4000-8000-000000000002' };

export async function slotChecks(check: Check): Promise<void> {
    const clockOf = (at: number, zone = JZ) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone });
    const base = { closures: [], taken: [], zone: JZ, after: 0 };
    const hours: Hours = { mon: [['09:00', '11:00'], ['16:00', '17:00']] };
    // 11 January 2027 is a Monday.
    const at = (time: string, day = '2027-01-11') => momentIn(day, time, JZ)!;
    await check('open times: stepped by the length, inside each span, closed days empty', () => {
        const one = (minutes: number, day = '2027-01-11') => openTimes({ ...base, day, minutes, calendars: [{ ref: 'a', hours, capacity: 1 }] }).map((t) => clockOf(t));
        assert.deepEqual(one(30), ['09:00', '09:30', '10:00', '10:30', '16:00', '16:30']);
        assert.deepEqual(one(45), ['09:00', '09:45', '16:00'], 'none that would run past closing');
        assert.deepEqual(one(90), ['09:00'], 'a long one is offered on the hour, and only where it fits');
        assert.deepEqual(one(10)[1], '09:15', 'never closer than a quarter of an hour');
        assert.deepEqual(one(30, '2027-01-12'), [], 'a day nobody stated is closed');
    });
    await check('open times: a day off, a full calendar and what has passed are left out; with no preference, any free one counts', () => {
        const cals = [{ ref: 'a', hours, capacity: 1 }, { ref: 'b', hours: { mon: [['09:00', '10:00']] } as Hours, capacity: 2 }];
        const q = { ...base, day: '2027-01-11', minutes: 30, calendars: cals };
        const list = (extra: object) => openTimes({ ...q, ...extra }).map((t) => clockOf(t));
        assert.equal(list({}).length, 6, 'each time once');
        assert.deepEqual(list({ closures: [{ ref: null, from: '2027-01-10', to: '2027-01-11' }] }), []);
        assert.deepEqual(list({ closures: [{ ref: 'a', from: '2027-01-11', to: '2027-01-11' }] }), ['09:00', '09:30']);
        const nine = { ref: 'a', at: at('09:00'), minutes: 45 };
        assert.deepEqual(openTimes({ ...q, calendars: [cals[0]!], taken: [nine] }).map((t) => clockOf(t)), ['10:00', '10:30', '16:00', '16:30'], 'a longer one blocks what it runs into');
        assert.ok(list({ taken: [nine] }).includes('09:00'), 'b is still free');
        assert.ok(!list({ taken: [nine, { ...nine, ref: 'b' }, { ...nine, ref: 'b' }] }).includes('09:00'), 'until it is full too');
        assert.deepEqual(list({ after: at('16:00') }), ['16:30']);
    });
    await check('open times: with time left free after each one, the next starts after it; closing time is about the patient, not the gap', () => {
        const q = { ...base, day: '2027-01-11', minutes: 30, gap: 15, calendars: [{ ref: 'a', hours, capacity: 1 }] };
        const list = (extra: object = {}) => openTimes({ ...q, ...extra }).map((t) => clockOf(t));
        assert.deepEqual(list(), ['09:00', '09:45', '10:30', '16:00'], 'the last one ends at 11:00 sharp');
        // One booked at 9:45 keeps the calendar busy until 10:30 (30 minutes and its 15).
        assert.deepEqual(list({ taken: [{ ref: 'a', at: at('09:45'), minutes: 45 }] }), ['09:00', '10:30', '16:00']);
        assert.deepEqual(list({ gap: 30, taken: [{ ref: 'a', at: at('09:45'), minutes: 45 }] }), ['16:00'], 'nor one that would leave too little before it');
    });
    await check('open times: an extra day opens what is usually closed, one person\'s before everyone\'s; a day off still wins', () => {
        const [saturday, monday] = ['2027-01-09', '2027-01-11'];
        const q = { ...base, minutes: 60, calendars: [{ ref: 'a', hours, capacity: 1 }, { ref: 'b', hours: {}, capacity: 1 }] };
        const list = (day: string, extra: object = {}) => openTimes({ ...q, day, ...extra }).map((t) => clockOf(t));
        const openings: Opening[] = [{ ref: null, day: saturday, spans: [['09:00', '11:00']] }, { ref: 'b', day: saturday, spans: [['12:00', '13:00']] }];
        assert.deepEqual(list(saturday), []);
        assert.deepEqual(list(saturday, { openings }), ['09:00', '10:00', '12:00']);
        assert.deepEqual(list(monday, { openings }), ['09:00', '10:00', '16:00'], 'other days are as usual');
        assert.deepEqual(list(monday, { openings: [{ ref: 'a', day: monday, spans: [['12:00', '13:00']] }] }), ['12:00'], 'in place of the usual hours');
        assert.deepEqual(list(saturday, { openings, closures: [{ ref: 'a', from: saturday, to: saturday }] }), ['12:00']);
        assert.deepEqual(list(saturday, { openings, closures: [{ ref: null, from: saturday, to: saturday }] }), []);
    });
    await check('one person\'s day: free time between what is booked and what Google says, only inside their hours, never twice', () => {
        const day = (extra: object = {}) => {
            const p = dayPlan({ cal: { ref: 'a', hours }, day: '2027-01-11', closures: [], openings: [], booked: [], google: [], zone: JZ, now: 0, ...extra });
            const say = (all: readonly (readonly [number, number])[]) => all.map(([a, b]) => `${clockOf(a)}-${clockOf(b)}`);
            return { hours: say(p.hours), busy: say(p.busy), free: say(p.free) };
        };
        const t = (time: string, minutes: number, ref = 'a') => ({ ref, at: at(time), minutes });
        assert.deepEqual(day(), { hours: ['09:00-11:00', '16:00-17:00'], busy: [], free: ['09:00-11:00', '16:00-17:00'] });
        assert.deepEqual(day({ booked: [t('09:30', 30)] }).free, ['09:00-09:30', '10:00-11:00', '16:00-17:00']);
        assert.deepEqual(day({ booked: [t('09:10', 100), t('16:00', 60, 'b')] }).free, ['16:00-17:00'], 'ten minutes aren\'t called free; someone else\'s aren\'t theirs');
        // Google: lunch into the afternoon and an evening of their own. Only what falls in their hours is said.
        assert.deepEqual(day({ google: [t('10:30', 360), t('19:00', 120)] }), { hours: ['09:00-11:00', '16:00-17:00'], busy: ['10:30-11:00', '16:00-16:30'], free: ['09:00-10:30', '16:30-17:00'] });
        const both = day({ booked: [t('09:30', 30)], google: [t('09:30', 32), t('10:10', 20)] });
        assert.deepEqual([both.busy, both.free], [['10:10-10:30'], ['09:00-09:30', '10:30-11:00', '16:00-17:00']], 'the same visit written in both is said once');
        const now = day({ now: at('09:52'), google: [t('09:00', 30), t('10:30', 30)] });
        assert.deepEqual([now.busy, now.free], [['10:30-11:00'], ['09:55-10:30', '16:00-17:00']], 'what is over is left out');
        assert.deepEqual(day({ closures: [{ ref: null, from: '2027-01-11', to: '2027-01-11' }], google: [t('09:00', 30)] }), { hours: [], busy: [], free: [] });
        assert.deepEqual(day({ openings: [{ ref: 'a', day: '2027-01-11', spans: [['22:00', '24:00']] }] }).free, ['22:00-00:00']);
    });
    await check('who is in: inside their hours to the end of the appointment, not on a day off, extra days included', () => {
        const cal = { ref: 'a', hours };
        const isInAt = (time: string, minutes = 30, day = '2027-01-11', closures: Closure[] = [], openings: Opening[] = []) => isIn(cal, at(time, day), minutes, JZ, closures, openings);
        assert.deepEqual([isInAt('09:00'), isInAt('10:30'), isInAt('10:45'), isInAt('08:45'), isInAt('16:00', 60), isInAt('16:00', 75)], [true, true, false, false, true, false]);
        assert.equal(isInAt('09:00', 30, '2027-01-12'), false);
        assert.equal(isInAt('09:00', 30, '2027-01-11', [{ ref: null, from: '2027-01-11', to: '2027-01-11' }]), false);
        assert.equal(isInAt('09:00', 30, '2027-01-11', [{ ref: 'b', from: '2027-01-11', to: '2027-01-11' }]), true, 'someone else\'s day off');
        assert.equal(isInAt('09:00', 30, '2027-01-12', [], [{ ref: 'a', day: '2027-01-12', spans: [['09:00', '09:30']] }]), true);
    });
    await check('open times: the clinic\'s clock, through both clock changes and in both cities', () => {
        // In 2027 US border clocks go forward on 14 March and back on 7 November.
        assert.equal(new Date(at('09:00', '2027-03-13')).toISOString(), '2027-03-13T16:00:00.000Z');
        assert.equal(new Date(at('09:00', '2027-03-15')).toISOString(), '2027-03-15T15:00:00.000Z');
        assert.equal(momentIn('2027-03-14', '02:30', JZ), null, 'an hour that never happens');
        const sunday = openTimes({ ...base, day: '2027-03-14', minutes: 60, calendars: [{ ref: 'a', hours: { sun: [['01:00', '05:00']] }, capacity: 1 }] });
        assert.deepEqual(sunday.map((t) => clockOf(t)), ['01:00', '03:00', '04:00']);
        assert.equal(new Date(momentIn('2027-01-11', '09:00', 'America/Tijuana')!).toISOString(), '2027-01-11T17:00:00.000Z');
        assert.equal(dayIn(Date.parse('2027-01-12T05:30:00Z'), JZ), '2027-01-11');
    });
    await check('hours: only real ones are read', () => {
        assert.deepEqual(parseHours({ mon: [['09:00', '24:00']], sun: [] }), { mon: [['09:00', '24:00']], sun: [] });
        for (const bad of [null, [], 'x', {}, { mon: [] }, { mon: [['9:00', '10:00']] }, { mon: [['10:00', '09:00']] }, { mon: [['09:00', '12:00'], ['11:00', '13:00']] },
            { mon: [['24:00', '24:00']] }, { mon: [['08:00', '09:00'], ['10:00', '11:00'], ['12:00', '13:00']] }]) assert.equal(parseHours(bad), null, JSON.stringify(bad));
        assert.deepEqual([parseHours({}, true), parseHours({ mon: [] }, true), parseHours(null, true), parseHours({ mon: 'x' }, true)], [{}, { mon: [] }, null, null], 'in a clinic\'s settings: only on its extra days');
        assert.equal(addMonths('2027-08-31', 6), '2028-02-29');
        assert.deepEqual([isDay('2027-02-29'), isDay('2028-02-29'), isDay('2027-1-1')], [false, true, false]);
        assert.equal(Object.keys(ANY_HOURS).length, 7);
    });
    await check('a listing\'s clock and hours come from its public row, asked once', async () => {
        const asked: string[] = [];
        const dir = (row: object) => supabaseListings({ url: 'https://supabase.invalid', anonKey: 'anon', fetch: (async (u: string | URL) => {
            asked.push(String(u));
            return new Response(JSON.stringify([row]), { status: 200 });
        }) as typeof fetch });
        const tj = dir({ region: 'sandiego-tijuana', hours: { mon: [['09:00', '10:00']] } });
        assert.deepEqual(await tj.place(L.tijuana), { timeZone: 'America/Tijuana', hours: { mon: [['09:00', '10:00']] } });
        await tj.place(L.tijuana);
        assert.equal(asked.length, 1);
        assert.ok(!/phone|email|\*/.test(asked[0]!), 'no contact details');
        assert.deepEqual(await dir({ region: null, lng: -117, hours: 'junk' }).place(L.tijuana), { timeZone: 'America/Tijuana', hours: null });
        assert.equal((await dir({ region: 'elpaso-juarez' }).place(L.juarez)).timeZone, 'America/Denver');
    });
    await check('whether a listing is claimed: asked of Supabase, yes or no only, and never guessed', async () => {
        const asked: string[] = [];
        const dir = (status: number, body: unknown) => supabaseListings({ url: 'https://supabase.invalid', anonKey: 'anon', fetch: (async (u: string | URL) => {
            asked.push(String(u));
            return new Response(JSON.stringify(body), { status });
        }) as typeof fetch });
        const yes = dir(200, true);
        assert.deepEqual([await yes.claimed(L.juarez), await yes.claimed(L.juarez), asked.length], [true, true, 1], 'remembered for a moment');
        assert.equal(asked[0], `https://supabase.invalid/rest/v1/rpc/listing_has_team?p_id=${L.juarez}`);
        assert.equal(await dir(200, false).claimed(L.juarez), false);
        for (const [status, body] of [[404, {}], [200, null], [200, 'true'], [500, {}]] as const) {
            await assert.rejects(dir(status, body).claimed(L.juarez), (e: { status?: number }) => e.status === 503, `${status} ${JSON.stringify(body)}`);
        }
    });
    await check('an appointment\'s alert says only that there is news, in both languages, with one link', () => {
        for (const mail of [alertEmail('appointment_patient', 'https://x.example/a'), alertEmail('appointment_clinic', 'https://x.example/a'), teamAlertEmail('appointment_patient', 'https://x.example/a')]) {
            assert.equal((mail.html.match(/href=/g) ?? []).length, 1);
            assert.ok(/appointment/.test(mail.html) && /cita/.test(mail.html));
            assert.ok(!/\d{4}-\d|X-ray|message is waiting/i.test(mail.subject + mail.html));
        }
    });
}

export async function appointmentChecks(db: Db, check: Check): Promise<void> {
    const sent: AlertToSend[] = [];
    const sender: AlertSender = { test: false, team: null, async deliver(a) { sent.push(a); return { ok: true, test: false }; } };
    const many = () => rateLimiter(10_000, 60_000);
    const { call, close } = await startApp(db, { sender, writeLimiter: many(), askLimiter: many() });
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const today = dayIn(Date.now(), JZ);
    const month = addMonths(today, 2).slice(0, 7);
    const times = async (who: string, type: string, extra = '', m = month, listing = L.juarez) =>
        (await call('GET', `/v1/listings/${listing}/booking/times?type=${type}&month=${m}${extra}`, who)).json as { days: { day: string; times: string[] }[]; hoursKnown: boolean; error?: string };
    const ask = (who: string | undefined, body: Record<string, unknown>, listing = L.juarez) =>
        call('POST', `/v1/listings/${listing}/appointments`, who, { displayName: 'Ana Prueba', clientId: randomUUID(), typeId: TYPE.checkup, ...body });
    const act = (who: string | undefined, id: string, what: string, body: unknown = {}) => call('POST', `/v1/appointments/${id}/${what}`, who, body);
    const clinic = async (who = P.desk, listing = L.juarez) => (await call('GET', `/v1/listings/${listing}/appointments`, who)).json;
    const mine = async (who: string) => (await call('GET', '/v1/me/appointments', who)).json.appointments;
    const settings = async (who = P.desk, listing = L.juarez) => (await call('GET', `/v1/listings/${listing}/booking/settings`, who)).json;
    const save = (who: string | undefined, body: unknown, listing = L.juarez) => call('POST', `/v1/listings/${listing}/booking/settings`, who, body);
    const clockAt = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: JZ });
    try {
        await check('appointments: a patient sees what a clinic offers, with whom, and what needs none', async () => {
            const r = await call('GET', `/v1/listings/${L.juarez}/booking`, P.marta);
            assert.equal(r.status, 200);
            assert.deepEqual(r.json.types.map((t: { kind: string }) => t.kind), ['checkup', 'cleaning', 'other', 'xray', 'lab']);
            assert.equal(r.json.types.at(-1).needsAppointment, false);
            assert.deepEqual(r.json.types[0].calendars, [L.lopez, L.ruiz]);
            const by = Object.fromEntries(r.json.calendars.map((c: { ref: string }) => [c.ref, c]));
            assert.deepEqual([by[IMAGING].kind, by[IMAGING].name, by[LAB].hours.sat[0][0]], ['department', 'Imaging', '07:00']);
            assert.deepEqual(by[L.ruiz].hours.sat, [['09:00', '13:00']], 'a doctor with no hours of their own keeps the clinic\'s');
            assert.deepEqual([r.json.own, r.json.accepting, r.json.to], [false, true, addMonths(today, 12)]);
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/booking`, P.desk)).json.own, true);
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/booking`)).status, 401);
            assert.equal((await call('GET', `/v1/listings/${randomUUID()}/booking`, P.ana)).status, 404);
        });
        await check('appointments: a listing nobody has claimed takes none; if a clinic loses its team, what is booked stays and can be cancelled', async () => {
            const nobody = 'c1000000-0000-4000-8000-000000000003';
            const paths = (id: string) => [['GET', `/v1/listings/${id}/booking`], ['GET', `/v1/listings/${id}/booking/times?type=${TYPE.checkup}&month=${month}`]] as const;
            for (const [m, path] of paths(nobody)) {
                const r = await call(m, path, P.ana);
                assert.deepEqual([r.status, r.json.error], [409, 'not_claimed'], path);
            }
            const body = { times: [`${month}-15T17:00:00Z`] };
            assert.equal((await ask(P.ana, body, nobody)).json.error, 'not_claimed');
            assert.equal((await admin.query('select 1 from messaging.booking_settings where provider_id = $1', [nobody])).rows.length, 0, 'and nothing is set up for it');
            const lost = await startApp(db, { listings: { ...demoListings(), claimed: async () => false } });
            const unknown = await startApp(db, { listings: { ...demoListings(), claimed: async () => { throw unavailable('Supabase'); } } });
            try {
                assert.equal((await lost.call('GET', `/v1/listings/${L.juarez}/booking`, P.ana)).json.error, 'not_claimed');
                assert.ok((await lost.call('GET', '/v1/me/appointments', P.ana)).json.appointments.some((a: { id: string }) => a.id === SEED.ana));
                const waiting = (await ask(P.ana, { times: [(await times(P.ana, TYPE.checkup)).days[9]!.times[0]] })).json.appointment;
                const off = await lost.call('POST', `/v1/appointments/${waiting.id}/cancel`, P.ana, {});
                assert.deepEqual([off.status, off.json.appointment.status], [200, 'cancelled']);
                assert.equal((await lost.call('GET', `/v1/listings/${L.juarez}/booking/settings`, P.desk)).status, 200, 'whoever runs it still sees its settings');
                assert.equal((await unknown.call('GET', `/v1/listings/${L.juarez}/booking`, P.ana)).status, 503, 'not known: not offered');
            } finally { lost.close(); unknown.close(); }
        });
        await check('appointments: open times follow each doctor\'s and department\'s own hours, up to a year ahead', async () => {
            const lopez = await times(P.ana, TYPE.checkup, `&calendar=${L.lopez}`);
            const weekdays = new Set(lopez.days.map((d) => new Date(`${d.day}T00:00:00Z`).getUTCDay()));
            assert.deepEqual([...weekdays].sort(), [1, 2, 4], 'Dr. López is in on Monday, Tuesday and Thursday');
            assert.ok(lopez.days.every((d) => d.times.every((t) => clockAt(t) >= '09:00' && clockAt(t) <= '13:30')));
            const either = await times(P.ana, TYPE.checkup);
            assert.ok(either.days.length > lopez.days.length && either.days.some((d) => new Date(`${d.day}T00:00:00Z`).getUTCDay() === 6), 'either doctor: Saturdays too');
            assert.equal((await times(P.ana, TYPE.xray)).days.find((d) => d.times.length)!.times.map(clockAt)[0], '08:00');
            assert.ok((await times(P.ana, TYPE.checkup, '', addMonths(today, 11).slice(0, 7))).days.length > 5, 'eleven months ahead');
            assert.equal((await times(P.ana, TYPE.checkup, '', addMonths(today, 14).slice(0, 7))).days.length, 0);
            assert.ok((await times(P.ana, TYPE.checkup, '', today.slice(0, 7))).days.every((d) => d.day > today), 'not today: it asks for a day\'s notice');
            assert.equal((await times(P.ana, TYPE.lab)).error, 'appointment_changed', 'nothing to book for a walk-in');
            assert.equal((await call('GET', `/v1/listings/${L.juarez}/booking/times?type=${TYPE.checkup}&month=2027-13`, P.ana)).json.field, 'month');
        });
        await check('appointment settings: a clinic that set nothing up starts with its doctors there, even one who just joined', async () => {
            const joined = await startApp(db, { doctors: { async list() { return [{ doctorId: L.lopez, name: 'Dr. Demo López' }]; } } });
            try {
                const r = (await joined.call('GET', `/v1/listings/${L.tijuana}/booking/settings`, P.tijuana)).json;
                assert.deepEqual(r.types[0].calendars, [L.tijuana, L.lopez]);
            } finally { joined.close(); }
        });
        const openAt = async (...ids: string[]) => (await call('GET', `/v1/booking/open?ids=${ids.join(',')}`)).json.open as string[];
        await check('appointments: a claimed clinic takes none until it sets its appointments up; its own save opens it, and closing it is seen at once', async () => {
            assert.deepEqual(await openAt(L.tijuana, L.juarez, L.soto), [L.juarez], 'no sign-in needed, and only the one that set its own up');
            const tj = (await call('GET', `/v1/listings/${L.tijuana}/booking`, P.ana)).json;
            assert.deepEqual([tj.accepting, tj.types.length], [false, 1], 'looking at it doesn\'t open it');
            const type = tj.types[0].id;
            assert.equal((await times(P.ana, type, '', month, L.tijuana)).days.length, 0);
            const body = { typeId: type, times: [`${month}-15T18:00:00Z`] };
            assert.equal((await ask(P.ana, body, L.tijuana)).json.error, 'appointment_changed');
            assert.deepEqual([(await clinic(P.tijuana, L.tijuana)).accepting, (await clinic()).accepting], [false, true]);
            assert.deepEqual(await openAt(L.tijuana), [], 'nor does its team looking');
            const s = await settings(P.tijuana, L.tijuana);
            assert.deepEqual([s.version, s.accepting], [0, false]);
            assert.equal((await save(P.ana, { ...s, accepting: true }, L.tijuana)).json.error, 'not_yours');
            const saved = await save(P.tijuana, { ...s, accepting: true }, L.tijuana);
            assert.deepEqual([saved.status, saved.json.version, saved.json.accepting], [200, 1, true]);
            assert.deepEqual([await openAt(L.tijuana), (await clinic(P.tijuana, L.tijuana)).accepting], [[L.tijuana], true]);
            const open = await times(P.ana, type, '', month, L.tijuana);
            assert.ok(open.hoursKnown && open.days.length > 0 && open.days.every((d) => ![0, 6].includes(new Date(`${d.day}T00:00:00Z`).getUTCDay())), 'on its own opening hours');
            assert.equal((await ask(P.ana, { typeId: type, times: [open.days[0]!.times[0]] }, L.tijuana)).status, 201);
            await save(P.tijuana, { ...saved.json, accepting: false }, L.tijuana);
            assert.deepEqual(await openAt(L.tijuana), []);
            for (const ids of ['', 'x', Array.from({ length: 21 }, () => randomUUID()).join(',')]) assert.equal((await call('GET', `/v1/booking/open?ids=${ids}`)).json.field, 'ids', ids.slice(0, 5));
        });
        await check('appointments: set up with no hours anywhere, any day can be asked for', async () => {
            await save(P.soto, { ...(await settings(P.soto, L.soto)), accepting: true }, L.soto);
            const soto = (await call('GET', `/v1/listings/${L.soto}/booking`, P.ana)).json;
            const any = await times(P.ana, soto.types[0].id, '', month, L.soto);
            assert.equal(any.hoursKnown, false);
            assert.equal(any.days.length, new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate(), 'every day of the month');
        });
        const free = (await times(P.ana, TYPE.checkup, `&calendar=${L.lopez}`)).days;
        const [first, second, third] = [free[0]!.times[0]!, free[1]!.times[0]!, free[2]!.times[0]!];
        let id = '';
        await check('appointments: a patient asks, with a second choice; no conversation is made; the clinic is told once', async () => {
            const threads = async () => Number((await admin.query<{ n: string }>('select count(*) n from messaging.conversations')).rows[0]!.n);
            const before = await threads();
            sent.length = 0;
            const clientId = randomUUID();
            const r = await ask(P.ana, { calendar: L.lopez, times: [first, second], clientId });
            assert.equal(r.status, 201);
            id = r.json.appointment.id;
            assert.deepEqual([r.json.appointment.status, r.json.appointment.times, r.json.appointment.startsAt, r.json.appointment.with.ref], ['requested', [first, second], null, L.lopez]);
            const again = await ask(P.ana, { calendar: L.lopez, times: [first, second], clientId });
            assert.deepEqual([again.status, again.json.appointment.id], [200, id], 'a retry is stored once');
            assert.equal(await threads(), before);
            assert.deepEqual(sent.map((a) => a.reason), ['appointment_patient', 'appointment_patient'], 'its phone and its e-mail, once');
            assert.ok(sent.every((a) => a.threadId === undefined));
        });
        await check('appointments: what a request must hold', async () => {
            for (const [body, status, error] of [
                [{ times: [] }, 400, 'invalid_request'], [{ times: ['2027-01-05T09:00'] }, 400, 'invalid_request'], [{ times: [first, first] }, 400, 'invalid_request'],
                [{ times: [first, second, third, free[3]!.times[0]] }, 400, 'invalid_request'], [{ times: [first], typeId: 'x' }, 400, 'invalid_request'],
                [{ times: [new Date(Date.parse(first) + 5 * 60_000).toISOString()] }, 409, 'time_not_open'], [{ times: [new Date(Date.parse(first) - 12 * 3_600_000).toISOString()] }, 409, 'time_not_open'],
                [{ times: [first], calendar: IMAGING }, 409, 'appointment_changed'], [{ times: [first], typeId: TYPE.lab }, 409, 'appointment_changed'],
                [{ times: [first], movesId: SEED.luis }, 409, 'appointment_changed'],
            ] as const) {
                const r = await ask(P.ana, body);
                assert.deepEqual([r.status, r.json.error], [status, error], JSON.stringify(body));
            }
            assert.deepEqual((await ask(P.ana, { times: [first, new Date(Date.parse(first) + 5 * 60_000).toISOString()] })).json.times.length, 1, 'it says which one');
            // Marta agreed in an earlier test: she takes it back first.
            await call('POST', '/v1/consent/withdraw', P.marta, {});
            assert.equal((await ask(P.marta, { times: [first] })).json.error, 'consent_needed');
            assert.equal((await ask(P.desk, { times: [first] })).json.error, 'own_listing');
            assert.equal((await ask(P.ruiz, { times: [first] })).json.error, 'own_listing');
            assert.equal((await ask(undefined, { times: [first] })).status, 401);
        });
        await check('appointments: the clinic\'s team and its doctors see the request, nobody else', async () => {
            const list = await clinic();
            assert.deepEqual(list.requests.map((v: { id: string }) => v.id), [SEED.luis, id], 'oldest first');
            assert.equal(list.requests[1].patient.name, 'Ana Prueba');
            assert.deepEqual([list.requests[1].choices.map((c: { ref: string }) => c.ref), list.requests[1].free], [[L.lopez], { [first]: [L.lopez], [second]: [L.lopez] }]);
            assert.deepEqual([list.canSet, (await clinic(P.ruiz)).canSet, (await clinic(P.ruiz)).requests.length], [true, false, 2]);
            for (const who of [P.tijuana, P.luis, P.soto]) assert.equal((await call('GET', `/v1/listings/${L.juarez}/appointments`, who)).status, 403);
            assert.deepEqual((await mine(P.marta)), []);
            assert.ok(!(await mine(P.luis)).some((v: { id: string }) => v.id === id));
            assert.deepEqual((await call('GET', '/v1/unread', P.desk)).json.appointments, { clinic: true, mine: false, toAnswer: 2 });
            assert.deepEqual((await call('GET', '/v1/unread', P.ana)).json.appointments, { clinic: false, mine: true, toAnswer: 0 });
            const logged = await admin.query(`select 1 from messaging.audit_log where action = 'appointment.list' and actor_user_id = $1 and patient_user_id = $2 and appointment_id = $3`, [P.desk, P.ana, id]);
            assert.equal(logged.rows.length, 1);
        });
        await check('appointments: beside a conversation, the clinic gets that patient\'s only, and the inbox marks who waits for an answer', async () => {
            const of = (patient: string, who = P.desk) => call('GET', `/v1/listings/${L.juarez}/appointments?patient=${patient}`, who);
            const ana = (await of(P.ana)).json;
            assert.deepEqual([ana.requests.map((v: { id: string }) => v.id), ana.requests[0].choices.length, ana.booked.map((v: { id: string }) => v.id)], [[id], 1, [SEED.ana]]);
            assert.ok([...ana.requests, ...ana.booked, ...ana.over].every((v: { patient: { userId: string } }) => v.patient.userId === P.ana));
            assert.deepEqual((await of(P.marta)).json.requests, []);
            assert.equal((await of('x')).json.field, 'patient');
            for (const who of [P.tijuana, P.luis, P.ana]) assert.equal((await of(P.ana, who)).status, 403);
            const marks = async (who: string) => (await call('GET', '/v1/threads', who)).json.threads.map((h: { listingId: string; patient: { userId: string }; appointmentToAnswer: boolean }) => [h.listingId, h.patient.userId, h.appointmentToAnswer]);
            assert.deepEqual((await marks(P.desk)).filter((m: unknown[]) => m[0] === L.juarez && [P.ana, P.luis].includes(m[1] as typeof P.ana)).map((m: unknown[]) => m[2]), [true, true]);
            assert.ok((await marks(P.tijuana)).every((m: unknown[]) => m[2] === false), 'another clinic isn\'t told');
            assert.ok((await marks(P.ana)).every((m: unknown[]) => m[2] === false), 'nor is the patient: it isn\'t theirs to answer');
        });
        await check('appointments: only the clinic answers, only with a time asked for; the patient is told', async () => {
            assert.equal((await act(P.ana, id, 'confirm', { time: first })).status, 404);
            assert.equal((await act(P.tijuana, id, 'confirm', { time: first })).status, 404);
            assert.equal((await act(P.desk, id, 'confirm', { time: third })).status, 400);
            sent.length = 0;
            const r = await act(P.desk, id, 'confirm', { time: second });
            assert.deepEqual([r.status, r.json.appointment.status, r.json.appointment.startsAt], [200, 'confirmed', second]);
            assert.equal((await act(P.owner, id, 'confirm', { time: second })).status, 200, 'the same answer twice is fine');
            assert.deepEqual(sent.map((a) => [a.reason, a.to]), [['appointment_clinic', 'ana.prueba@pacientes-demo.example']]);
            assert.equal((await act(P.desk, id, 'decline')).json.error, 'appointment_changed');
            assert.equal((await clinic()).booked[0].startsAt <= (await clinic()).booked[1].startsAt, true);
        });
        await check('appointments: a confirmed time is no longer offered, and isn\'t given twice', async () => {
            const lopez = async (who: string, extra = '') => (await times(who, TYPE.checkup, `&calendar=${L.lopez}${extra}`)).days.flatMap((d) => d.times);
            assert.ok(!(await lopez(P.luis)).includes(second));
            assert.ok((await lopez(P.ana, `&moves=${id}`)).includes(second), 'free for her while she picks another time');
            assert.ok(!(await lopez(P.luis, `&moves=${id}`)).includes(second), 'not for anyone else');
            assert.deepEqual((await ask(P.luis, { calendar: L.lopez, times: [second] })).json, { error: 'time_not_open', times: [second] });
        });
        await check('appointments: asking for another time keeps the old one until the clinic confirms the new one', async () => {
            const asked = (await ask(P.ana, { calendar: L.lopez, times: [third], movesId: id })).json.appointment;
            assert.deepEqual([asked.moves.id, asked.moves.status], [id, 'confirmed']);
            const old = (await mine(P.ana)).find((v: { id: string }) => v.id === id);
            assert.deepEqual([old.status, old.moveAsked], ['confirmed', true]);
            await act(P.desk, asked.id, 'decline');
            assert.deepEqual((({ status, moveAsked }) => [status, moveAsked])((await mine(P.ana)).find((v: { id: string }) => v.id === id)), ['confirmed', false], 'no other time: it stays');
            const next = (await ask(P.ana, { calendar: L.lopez, times: [third], movesId: id })).json.appointment;
            assert.equal((await act(P.desk, next.id, 'confirm', { time: third })).json.appointment.status, 'confirmed');
            assert.equal((await mine(P.ana)).find((v: { id: string }) => v.id === id).status, 'replaced');
            id = next.id;
        });
        await check('appointments: "that day is full" closes it for that doctor, and it is no longer offered', async () => {
            const day = free[4]!;
            const r = (await ask(P.luis, { calendar: L.lopez, times: [day.times[0]] })).json.appointment;
            assert.equal((await act(P.desk, r.id, 'decline', { closeDays: ['2027-13-01'] })).json.field, 'closeDays');
            assert.equal((await act(P.desk, r.id, 'decline', { closeDays: [day.day] })).json.appointment.status, 'declined');
            assert.ok(!(await times(P.ana, TYPE.checkup, `&calendar=${L.lopez}`)).days.some((d) => d.day === day.day));
            assert.ok((await times(P.ana, TYPE.checkup, `&calendar=${L.ruiz}`)).days.some((d) => d.day === day.day), 'Dra. Ruiz still has it');
        });
        await check('appointments: with no preference the clinic says with whom, or the first one free takes it', async () => {
            const time = (await times(P.luis, TYPE.checkup, `&calendar=${L.ruiz}`)).days[0]!.times[0]!;
            const r = (await ask(P.luis, { times: [time] })).json.appointment;
            assert.equal(r.with, null);
            assert.deepEqual((await clinic()).requests.find((v: { id: string }) => v.id === r.id).choices.map((c: { ref: string }) => c.ref), [L.lopez, L.ruiz]);
            assert.equal((await act(P.desk, r.id, 'confirm', { time, calendar: IMAGING })).status, 400);
            assert.equal((await act(P.desk, r.id, 'confirm', { time, calendar: L.ruiz })).json.appointment.with.ref, L.ruiz);
        });
        await check('appointments: with no preference, only who is in and free at each time can take it, whatever the screen last showed', async () => {
            const month3 = addMonths(today, 3).slice(0, 7);
            const of = async (ref: string) => (await times(P.luis, TYPE.checkup, `&calendar=${ref}`, month3)).days;
            const [lopez, ruiz] = [await of(L.lopez), await of(L.ruiz)];
            const lopezDays = new Set(lopez.map((d) => d.day));
            const alone = ruiz.find((d) => !lopezDays.has(d.day))!;
            const shared = lopez[0]!;
            const ends = ruiz.find((d) => d.day === shared.day)!.times.at(-1)!;
            const request = async (who: string, id: string) => (await clinic(who)).requests.find((v: { id: string }) => v.id === id);
            const r = (await ask(P.luis, { times: [alone.times[0], shared.times[0], ends] })).json.appointment;
            assert.deepEqual((await request(P.desk, r.id)).free, { [alone.times[0]!]: [L.ruiz], [shared.times[0]!]: [L.lopez, L.ruiz], [ends]: [L.ruiz] }, 'Dr. López is off that day, and gone by the evening');
            assert.deepEqual((await act(P.desk, r.id, 'confirm', { time: alone.times[0], calendar: L.lopez })).json, { error: 'time_taken' });
            // Someone else takes Dr. López at the time they share.
            const other = (await ask(P.ana, { calendar: L.lopez, times: [shared.times[0]] })).json.appointment;
            await act(P.desk, other.id, 'confirm', { time: shared.times[0] });
            assert.deepEqual((await request(P.ruiz, r.id)).free[shared.times[0]!], [L.ruiz], 'a doctor there reads the same');
            assert.equal((await act(P.desk, r.id, 'confirm', { time: shared.times[0], calendar: L.lopez })).json.error, 'time_taken');
            // Dra. Ruiz takes that day off: nobody is left, and nobody is given it.
            const s = await settings();
            await save(P.desk, { ...s, closures: [...s.closures, { ref: L.ruiz, from: alone.day, to: alone.day }] });
            assert.deepEqual((await request(P.desk, r.id)).free[alone.times[0]!], []);
            for (const calendar of [L.ruiz, undefined]) assert.equal((await act(P.desk, r.id, 'confirm', { time: alone.times[0], calendar })).json.error, 'time_taken');
            await save(P.desk, { ...(await settings()), closures: s.closures });
            assert.equal((await act(P.desk, r.id, 'confirm', { time: alone.times[0] })).json.appointment.with.ref, L.ruiz, 'nobody named: the first who is in, not the first on the list');
            await act(P.luis, r.id, 'cancel');
            await act(P.ana, other.id, 'cancel');
        });
        await check('appointments: either side cancels; the other is told, except about a request nobody had answered', async () => {
            sent.length = 0;
            assert.equal((await act(P.luis, id, 'cancel')).status, 404);
            assert.deepEqual((({ status, cancelledBy }) => [status, cancelledBy])((await act(P.ana, id, 'cancel')).json.appointment), ['cancelled', 'patient']);
            assert.deepEqual([...new Set(sent.map((a) => a.reason))], ['appointment_patient']);
            sent.length = 0;
            const r = (await ask(P.ana, { calendar: L.ruiz, times: [(await times(P.ana, TYPE.checkup, `&calendar=${L.ruiz}`)).days[3]!.times[1]!] })).json.appointment;
            sent.length = 0;
            assert.equal((await act(P.desk, r.id, 'cancel')).json.error, 'appointment_changed', 'the clinic declines a request');
            await act(P.ana, r.id, 'cancel');
            assert.equal(sent.length, 0);
            assert.equal((await act(P.desk, SEED.ana, 'cancel')).json.appointment.cancelledBy, 'clinic');
            assert.deepEqual(sent.map((a) => a.reason), ['appointment_clinic']);
            const refused = await admin.query(`select 1 from messaging.audit_log where action = 'access.refused' and actor_user_id = $1 and appointment_id = $2`, [P.luis, id]);
            assert.equal(refused.rows.length, 1, 'a try at someone else\'s is on record');
        });
        await check('appointment settings: the clinic\'s team changes them, a doctor there and a patient don\'t', async () => {
            const s = await settings();
            assert.deepEqual(s.doctors.map((d: { ref: string }) => d.ref), [L.lopez, L.ruiz]);
            assert.ok(s.listingHours.mon);
            for (const who of [P.lopez, P.ana, P.tijuana]) {
                assert.equal((await call('GET', `/v1/listings/${L.juarez}/booking/settings`, who)).json.error, 'not_yours');
                assert.equal((await save(who, s)).json.error, 'not_yours');
            }
            const added = { id: randomUUID(), kind: 'ultrasound', name: null, minutes: 40, needsAppointment: true, note: 'Drink water. (Test data.)', calendars: [IMAGING] };
            const next = { ...s, noticeDays: 10, types: [...s.types, added], closures: [...s.closures, { ref: null, from: `${month}-01`, to: `${month}-05` }] };
            const r = await save(P.owner, next);
            assert.deepEqual([r.status, r.json.version, r.json.types.at(-1).kind, r.json.noticeDays], [200, s.version + 1, 'ultrasound', 10]);
            assert.equal((await save(P.desk, next)).json.error, 'settings_changed', 'the other screen was out of date');
            assert.ok((await times(P.ana, added.id)).days.every((d) => d.day > `${month}-05`), 'the days off are closed at once');
            const soto = await settings(P.soto, L.soto);
            assert.equal((await save(P.soto, { ...soto, noticeDays: 2 }, L.soto)).status, 200, 'a doctor sets up her own listing');
        });
        await check('appointment settings: time left free after each one, and extra days for someone who is only in then', async () => {
            const s = await settings();
            const day = `${addMonths(today, 4).slice(0, 7)}-13`;
            const special = { ref: randomUUID(), kind: 'department', name: 'Visiting specialist', hours: {}, capacity: 1 };
            const type = { id: randomUUID(), kind: 'consultation', name: null, minutes: 30, gapMinutes: 15, needsAppointment: true, note: null, calendars: [special.ref] };
            const r = await save(P.desk, { ...s, calendars: [...s.calendars, special], types: [...s.types, type], openings: [{ ref: special.ref, day, spans: [['10:00', '11:30']] }] });
            assert.equal(r.status, 200, JSON.stringify(r.json));
            assert.deepEqual([r.json.openings, r.json.types.at(-1).gapMinutes, r.json.calendars.find((c: { ref: string }) => c.ref === special.ref).hours], [[{ ref: special.ref, day, spans: [['10:00', '11:30']] }], 15, {}]);
            assert.equal((await times(P.ana, type.id)).days.length, 0, 'not in any usual week');
            const open = await times(P.ana, type.id, '', day.slice(0, 7));
            assert.deepEqual([open.hoursKnown, open.days.map((d) => [d.day, d.times.map(clockAt)])], [true, [[day, ['10:00', '10:45']]]]);
            const seen = (await call('GET', `/v1/listings/${L.juarez}/booking`, P.ana)).json;
            assert.deepEqual([seen.openings.length, 'gapMinutes' in seen.types[0]], [1, false], 'patients see the day, not the clinic\'s gap');
            const a = (await ask(P.ana, { typeId: type.id, times: [open.days[0]!.times[0]] })).json.appointment;
            assert.equal((await act(P.desk, a.id, 'confirm', { time: a.times[0] })).status, 200);
            assert.deepEqual((await times(P.luis, type.id, '', day.slice(0, 7))).days[0]!.times.map(clockAt), ['10:45']);
            await act(P.ana, a.id, 'cancel');
            const now = await settings();
            await save(P.desk, { ...now, types: now.types.filter((t: { id: string }) => t.id !== type.id), calendars: now.calendars.filter((c: { ref: string }) => c.ref !== special.ref), openings: [] });
        });
        await check('appointment settings: what they must hold', async () => {
            const s = await settings();
            const type = s.types[0];
            for (const [change, field] of [
                [{ version: 'x' }, 'version'], [{ noticeDays: 61 }, 'noticeDays'], [{ monthsAhead: 0 }, 'monthsAhead'], [{ accepting: 'yes' }, 'accepting'],
                [{ calendars: s.calendars.filter((c: { kind: string }) => c.kind !== 'clinic') }, 'calendars'], [{ calendars: [...s.calendars, { ref: L.soto, kind: 'doctor', hours: null, capacity: 1 }] }, 'calendars'],
                [{ calendars: s.calendars.map((c: object) => ({ ...c, capacity: 0 })) }, 'capacity'], [{ calendars: s.calendars.map((c: object) => ({ ...c, hours: { mon: [['10:00', '09:00']] } })) }, 'hours'],
                [{ types: [{ ...type, kind: 'other', name: null }] }, 'name'], [{ types: [{ ...type, minutes: 4 }] }, 'minutes'], [{ types: [{ ...type, calendars: [] }] }, 'typeCalendars'],
                [{ types: [{ ...type, kind: 'massage' }] }, 'kind'], [{ types: [type, type] }, 'types'], [{ closures: [{ ref: null, from: '2027-02-02', to: '2027-02-01' }] }, 'closures'],
                [{ types: [{ ...type, gapMinutes: 121 }] }, 'gapMinutes'], [{ openings: [{ ref: null, day: '2027-02-30', spans: [['09:00', '10:00']] }] }, 'openings'],
                [{ openings: [{ ref: null, day: '2027-02-02', spans: [] }] }, 'openings'], [{ openings: [1, 2].map(() => ({ ref: null, day: '2027-02-02', spans: [['09:00', '10:00']] })) }, 'openings'],
                [{ openings: [{ ref: randomUUID(), day: '2027-02-02', spans: [['09:00', '10:00']] }] }, 'openings'],
            ] as [object, string][]) {
                const r = await save(P.desk, { ...s, ...change });
                assert.deepEqual([r.status, r.json.field], [400, field], JSON.stringify(change).slice(0, 90));
            }
        });
        await check('appointments: closing requests stops new ones; a doctor who left is no longer offered', async () => {
            const s = await settings();
            await save(P.desk, { ...s, accepting: false });
            assert.equal((await times(P.ana, TYPE.checkup)).days.length, 0);
            assert.equal((await ask(P.ana, { times: [first] })).json.error, 'appointment_changed');
            await save(P.desk, { ...(await settings()), accepting: true });
            const left = await startApp(db, { doctors: { async list() { return [{ doctorId: L.ruiz, name: 'Dra. Demo Ruiz' }]; } } });
            try {
                const r = (await left.call('GET', `/v1/listings/${L.juarez}/booking`, P.ana)).json;
                assert.ok(!r.calendars.some((c: { ref: string }) => c.ref === L.lopez));
                assert.ok(!r.types.some((t: { name: string | null }) => t.name === 'Implant evaluation'), 'nor what only he did');
            } finally { left.close(); }
        });
        await check('appointments: a person can ask for so many a day', async () => {
            const few = await startApp(db, { askLimiter: rateLimiter(1, 60_000) });
            try {
                const day = (await times(P.luis, TYPE.xray)).days.at(-1)!;
                const body = () => ({ displayName: 'Luis Ejemplo', clientId: randomUUID(), typeId: TYPE.xray, times: [day.times[0]] });
                assert.equal((await few.call('POST', `/v1/listings/${L.juarez}/appointments`, P.luis, body())).status, 201);
                assert.equal((await few.call('POST', `/v1/listings/${L.juarez}/appointments`, P.luis, body())).status, 429);
            } finally { few.close(); }
        });
        await check('appointments: the clinic is told the clock, and when more is booked than is listed', async () => {
            assert.deepEqual([(await clinic()).timeZone, (await clinic()).bookedTo], ['America/Denver', null]);
            await admin.query(`insert into messaging.appointments (provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, starts_at, time_zone, status, client_id, updated_by)
                select $1, $2, 'Relleno ' || n, $3, 'checkup', 30, $4, array[x.at], x.at, 'America/Denver', 'confirmed', gen_random_uuid(), $2
                  from generate_series(1, $5::int) n cross join lateral (select date_trunc('day', now()) + interval '2 years' + n * interval '1 hour' as at) x`, [L.juarez, P.luis, TYPE.checkup, L.lopez, BOOKED_LIMIT]);
            try {
                const list = await clinic();
                assert.equal(list.booked.length, BOOKED_LIMIT);
                assert.equal(list.bookedTo, list.booked.at(-1).startsAt);
            } finally { await admin.query(`delete from messaging.appointments where patient_name like 'Relleno %'`); }
        });
        await check('appointments: they are in the patient\'s copy of their data; the clinic\'s alert list says why', async () => {
            const copy = (await call('GET', '/v1/me/export', P.luis)).json;
            assert.ok(copy.appointments.length >= 3 && copy.appointments.some((a: { id: string; yourName: string }) => a.id === SEED.luis && a.yourName === 'Luis Ejemplo'));
            assert.ok(!copy.appointments.some((a: { id: string }) => a.id === SEED.ana), 'only his own');
            assert.ok(!JSON.stringify(copy.appointments).includes(P.desk));
            const alerts = (await call('GET', `/v1/listings/${L.juarez}/alerts`, P.desk)).json;
            const mineToo = alerts.recent.filter((a: { reason: string }) => a.reason === 'appointment_patient');
            assert.ok(mineToo.length > 0 && mineToo.every((a: { threadId: null }) => a.threadId === null));
        });
        await check('appointments: the log and the admins\' list say whom each alert was for (patient, clinic or our team), never who the patient is', async () => {
            const lines: string[] = [];
            const real = console.log;
            const demo = demoResolver();
            const resolver = { resolve: (a: string | undefined) => demo.resolve(a), isAdmin: async (a: string | undefined) => a === `Bearer demo:${P.marta}` };
            const days = (await times(P.luis, TYPE.checkup)).days;
            for (const [n, team] of [[1, null], [2, 'equipo@medsociety-demo.example']] as const) {
                const site = await startApp(db, { sender: { ...sender, team }, resolver, writeLimiter: many(), askLimiter: many() });
                try {
                    const at = days[n]!.times.at(-1)!;
                    let v: string;
                    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
                    try {
                        v = (await site.call('POST', `/v1/listings/${L.juarez}/appointments`, P.luis, { displayName: 'Luis Ejemplo', clientId: randomUUID(), typeId: TYPE.checkup, times: [at] })).json.appointment.id;
                        assert.equal((await site.call('POST', `/v1/appointments/${v}/decline`, P.desk, {})).status, 200);
                    } finally { console.log = real; }
                    const told = lines.splice(0).filter((l) => l.includes(' alert sent: '));
                    const clinicSide = team ? 'team' : 'clinic';
                    assert.deepEqual([...new Set(told.map((l) => l.replace(/^.*(reason=\S+) channel=\S+ /, '$1 ')))],
                        [`reason=appointment_patient to=${clinicSide} clinic=${L.juarez}`, `reason=appointment_clinic to=patient clinic=${L.juarez}`]);
                    const list = await site.call('GET', '/v1/team/alerts', P.marta);
                    assert.equal(list.status, 200);
                    const latest = list.json.alerts.slice(0, told.length) as { reason: string; to: string; result: string; clinicId: string }[];
                    assert.deepEqual([...new Set(latest.map((a) => `${a.reason} ${a.to} ${a.result} ${a.clinicId}`))].sort(),
                        [`appointment_clinic patient sent ${L.juarez}`, `appointment_patient ${clinicSide} sent ${L.juarez}`]);
                    for (const secret of ['@', 'Luis', P.luis, v]) assert.ok(!told.join().includes(secret) && !JSON.stringify(list.json).includes(secret), `it holds ${secret}`);
                } finally { site.close(); }
            }
        });
        await check('appointments: asking for deletion calls off what is ahead, tells each clinic once, and takes no new ones until it is taken back', async () => {
            const days = (await times(P.luis, TYPE.checkup)).days;
            const confirmed: string[] = [];
            for (const n of [4, 5]) {
                const at = days[n]!.times[0]!;
                const v = (await ask(P.luis, { displayName: 'Luis Ejemplo', times: [at] })).json.appointment;
                assert.equal((await act(P.desk, v.id, 'confirm', { time: at, calendar: null })).json.appointment.status, 'confirmed');
                confirmed.push(v.id);
            }
            const waiting = (await ask(P.luis, { displayName: 'Luis Ejemplo', times: [days[6]!.times[0]] })).json.appointment.id;
            // One that has already been keeps its place as it was.
            const past = (await admin.query<{ id: string }>(`insert into messaging.appointments (provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, starts_at, time_zone, status, client_id, updated_by)
                select $1, $2, 'Luis Ejemplo', $3, 'checkup', 30, $4, array[x.at], x.at, 'America/Denver', 'confirmed', gen_random_uuid(), $2 from (select now() - interval '3 days' as at) x returning id`,
                [L.juarez, P.luis, TYPE.checkup, L.lopez])).rows[0]!.id;
            const others = JSON.stringify(await mine(P.ana));
            const how = async (id: string) => (({ status, cancelledBy }) => [status, cancelledBy])((await mine(P.luis)).find((a: { id: string }) => a.id === id));
            sent.length = 0;
            const asked = await call('POST', '/v1/me/erasure', P.luis);
            assert.deepEqual([asked.status, Object.keys(asked.json).sort()], [200, ['delayDays', 'erasure']]);
            for (const id of [...confirmed, waiting]) assert.deepEqual(await how(id), ['cancelled', 'patient']);
            assert.deepEqual(await how(past), ['confirmed', null]);
            assert.equal(JSON.stringify(await mine(P.ana)), others, 'nobody else\'s');
            assert.ok(sent.length > 0 && sent.every((a) => a.reason === 'appointment_patient'));
            assert.equal(new Set(sent.map((a) => `${a.channel}:${a.to}`)).size, sent.length, 'two called off at one clinic: told once');
            const seen = (await clinic()).over.filter((a: { id: string; cancelledBy: string }) => confirmed.includes(a.id) && a.cancelledBy === 'patient');
            assert.equal(seen.length, 2, 'the clinic sees which ones, until the deletion');
            const recorded = await admin.query(`select distinct appointment_id from messaging.audit_log where action = 'appointment.cancel' and actor_user_id = $1 and appointment_id = any($2::uuid[])`, [P.luis, [...confirmed, waiting]]);
            assert.equal(recorded.rows.length, 3, 'each is on record');
            sent.length = 0;
            await call('POST', '/v1/me/erasure', P.luis);
            assert.equal(sent.length, 0, 'asking again tells nobody again');

            const booking = async () => (await call('GET', `/v1/listings/${L.juarez}/booking`, P.luis)).json.deleting;
            assert.equal(await booking(), true);
            const refused = await ask(P.luis, { displayName: 'Luis Ejemplo', times: [days[7]!.times[0]] });
            assert.deepEqual([refused.status, refused.json.error], [409, 'deletion_scheduled']);
            await call('POST', '/v1/me/erasure/cancel', P.luis);
            assert.equal(await booking(), false);
            assert.deepEqual(await how(confirmed[0]!), ['cancelled', 'patient'], 'taking the deletion back doesn\'t bring it back');
            assert.equal((await ask(P.luis, { displayName: 'Luis Ejemplo', times: [days[7]!.times[0]] })).status, 201);
        });
    } finally {
        close();
        await admin.end();
    }
}
