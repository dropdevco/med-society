// Self-test for appointments (ADR 0025). First the open times on their own, with no database;
// then the whole flow through the real API: what a clinic sets up, what a patient can pick, the
// answer, moving and cancelling, who is told, and what nobody else sees. The database's own
// rules are in db/test/exercise.sql.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { alertEmail, ghlSender, teamAlertEmail, type AlertSender, type AlertToSend } from './alert-sender.js';
import { BOOKED_LIMIT, DAY_LIMIT } from './appointments.js';
import { confirmationEmail } from './confirmation.js';
import { loadConfig } from './config.js';
import { createDb, type Db } from './db.js';
import { unavailable } from './errors.js';
import { rateLimiter } from './limits.js';
import { demoListings, supabaseListings } from './listings.js';
import { demoResolver } from './context.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';
import { ANY_HOURS, addDays, addMonths, dayIn, dayPlan, isDay, isFull, isIn, momentIn, openTimes, parseHours, typeWeek, type Closure, type Hours, type Opening, wallTime } from './slots.js';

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
    await check('open times: what counts is how many are there at the same moment, not how many come and go meanwhile', () => {
        const [cal, one] = [{ ref: 'a', capacity: 2 }, (time: string, minutes = 30, ref = 'a') => ({ ref, at: at(time), minutes })];
        const row = [one('09:00'), one('09:30'), one('10:00')];
        assert.equal(isFull(cal, at('09:00'), 90, row), false);
        assert.equal(isFull({ ...cal, capacity: 1 }, at('09:00'), 90, row), true);
        assert.equal(isFull(cal, at('09:00'), 90, [...row, one('09:15')]), true);
        assert.equal(isFull(cal, at('09:00'), 90, [...row, one('09:15', 30, 'b')]), false, 'another one\'s');
        assert.equal(isFull(cal, at('09:45'), 30, [one('09:00', 60), one('09:15', 45)]), true, 'both began before it');
        assert.equal(isFull(cal, at('10:00'), 30, [one('09:00', 60), one('09:15', 45)]), false, 'both are over as it starts');
        assert.deepEqual(openTimes({ ...base, day: '2027-01-11', minutes: 60, calendars: [{ ...cal, hours: { mon: [['09:00', '10:00']] } }], taken: row }).map((t) => clockOf(t)), ['09:00']);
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
    await check('hours of one kind of appointment: only ever inside the usual week, and any time of it when it has none', () => {
        const own: Hours = { mon: [['08:00', '10:00'], ['10:30', '16:30']], tue: [['09:00', '12:00']] };
        assert.deepEqual(typeWeek(hours, own)!.mon, [['09:00', '10:00'], ['10:30', '11:00'], ['16:00', '16:30']]);
        assert.deepEqual(typeWeek(hours, own)!.tue, [], 'a day they aren\'t in');
        assert.equal(typeWeek(hours, undefined), hours);
        assert.deepEqual([typeWeek(null, own), typeWeek(null, undefined)], [own, null], 'nobody has said when they are in');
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
        const isInAt = (time: string, minutes = 30, day = '2027-01-11', closures: Closure[] = [], openings: Opening[] = []) => isIn(cal, wallTime(at(time, day), JZ), minutes, closures, openings);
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
        const tj = dir({ region: 'sandiego-tijuana', country: 'MX', hours: { mon: [['09:00', '10:00']] } });
        assert.deepEqual(await tj.place(L.tijuana), { timeZone: 'America/Tijuana', hours: { mon: [['09:00', '10:00']] }, mexican: true });
        await tj.place(L.tijuana);
        assert.equal(asked.length, 1);
        assert.ok(!/phone|email|\*/.test(asked[0]!), 'no contact details');
        assert.deepEqual(await dir({ region: null, lng: -117, hours: 'junk' }).place(L.tijuana), { timeZone: 'America/Tijuana', hours: null, mexican: false }, 'nothing says it is in Mexico');
        assert.equal((await dir({ region: 'elpaso-juarez', country: 'US' }).place(L.juarez)).mexican, false);
        assert.equal((await dir({ region: 'elpaso-juarez' }).place(L.juarez)).timeZone, 'America/Denver');
        // Written the older way, as some live listings are: read as their page shows them, never as "no hours stated".
        const older = await dir({ region: 'elpaso-juarez', hours: { mon: '9:00-17:00', fri: '9:00-14:00, 16:00-19:00', sat: 'by appointment' } }).place(L.juarez);
        assert.deepEqual(older.hours, { mon: [['09:00', '17:00']], fri: [['09:00', '14:00'], ['16:00', '19:00']] });
        const open = (day: string) => openTimes({ day, calendars: [{ ref: 'a', hours: older.hours!, capacity: 1 }], closures: [], taken: [], minutes: 60, zone: JZ, after: 0 }).map((t) => clockOf(t));
        assert.deepEqual([open('2027-01-11').at(0), open('2027-01-11').at(-1), open('2027-01-16'), open('2027-01-17')], ['09:00', '16:00', [], []], 'Monday 9 to 5; not Saturday or Sunday');
        assert.equal((await dir({ region: null, lng: -106.4 }).place(L.juarez)).guessed, undefined);
        for (const row of [{ region: null }, { region: 'other', lng: null }]) assert.equal((await dir(row).place(L.juarez)).guessed, true, 'nothing says where it is');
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
    await check('a listing\'s name and address for a confirmation come from its public row; none, or no answer, is never made up', async () => {
        const asked: string[] = [];
        const dir = (status: number, body: unknown) => supabaseListings({ url: 'https://supabase.invalid', anonKey: 'anon', fetch: (async (u: string | URL) => {
            asked.push(String(u));
            return new Response(JSON.stringify(body), { status });
        }) as typeof fetch });
        assert.deepEqual(await dir(200, [{ name: 'Clínica Demo', address: null, city: 'Ciudad Juárez' }]).about(L.juarez), { name: 'Clínica Demo', address: '', city: 'Ciudad Juárez' });
        assert.ok(!/phone|email|\*/.test(asked[0]!), 'no contact details');
        assert.equal(await dir(200, []).about(L.juarez), null);
        await assert.rejects(dir(401, {}).about(L.juarez), (e: { status?: number }) => e.status === 503);
    });
    await check('the confirmation e-mail: when on the clinic\'s clock, where, with whom and the number, in the patient\'s language', () => {
        const c = { language: 'en' as const, number: 'K7M4-Q2XR', startsAt: '2027-01-14T17:30:00.000Z', timeZone: JZ, clinic: { name: 'Clínica Demo', address: 'Av. Ejemplo 100', city: 'Ciudad Juárez' }, doctor: 'Dr. Demo López', moved: false, note: false };
        const maps = (where: string) => `https://www.google.com/maps/search/?api=1&#38;query=${encodeURIComponent(where)}`;
        const { subject, html } = confirmationEmail(c, 'https://x.example/appointments');
        assert.equal(subject, 'Your appointment is confirmed · K7M4-Q2XR');
        for (const words of ['K7M4-Q2XR', 'Thursday, January 14, 2027, 10:30', '(Juárez time)', 'Clínica Demo', 'Av. Ejemplo 100, Ciudad Juárez', 'Dr. Demo López', maps('Av. Ejemplo 100, Ciudad Juárez'), 'href="https://x.example/appointments"']) assert.ok(html.includes(words), words);
        assert.ok(!/takes the place|left you a note/.test(html));
        const es = confirmationEmail({ ...c, language: 'es', timeZone: 'America/Tijuana', moved: true, note: true, doctor: null }, 'https://x.example/appointments');
        assert.equal(es.subject, 'Tu cita está confirmada · K7M4-Q2XR');
        for (const words of ['Jueves, 14 de enero de 2027, 9:30', '(hora de Tijuana)', 'Reemplaza al que tenías', 'te dejó una nota']) assert.ok(es.html.includes(words), words);
        assert.ok(!es.html.includes('>Con<'), 'nobody named: no empty line');
        // A clinic types its own name and address: never markup in somebody's inbox.
        const odd = confirmationEmail({ ...c, clinic: { name: '<img src=x>', address: '"><script>', city: '' }, doctor: '<b>x</b>' }, 'https://x.example/a').html;
        assert.ok(!/<img|<script|<b>/.test(odd));
        // Only a city, or nothing: found by its name. The city is not said twice.
        const where = (address: string, city: string) => confirmationEmail({ ...c, clinic: { name: 'Clínica Demo', address, city } }, 'https://x.example/a').html;
        assert.ok(where('Tijuana', 'Tijuana').includes(maps('Clínica Demo, Tijuana')) && where('', 'Tijuana').includes(maps('Clínica Demo, Tijuana')));
        assert.ok(where('Av. Uno 1, Tijuana, B.C.', 'Tijuana').includes('<br>Av. Uno 1, Tijuana, B.C.<br>'));
    });
    await check('an appointment\'s alert says only that there is news, in both languages, with one link', () => {
        for (const mail of [alertEmail('appointment_patient', 'https://x.example/a'), alertEmail('appointment_clinic', 'https://x.example/a'), alertEmail('appointment_doctor', 'https://x.example/a'),
            teamAlertEmail('appointment_patient', 'https://x.example/a'), teamAlertEmail('appointment_doctor', 'https://x.example/a')]) {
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
    /** What is booked, and one request as it is opened. */
    const booked = async (who = P.desk) => (await call('GET', `/v1/listings/${L.juarez}/appointments/booked`, who)).json.booked;
    const opened = async (id: string, who = P.desk) => (await call('GET', `/v1/listings/${L.juarez}/appointments/request?id=${id}`, who)).json.request;
    const mine = async (who: string) => (await call('GET', '/v1/me/appointments', who)).json.appointments;
    const settings = async (who = P.desk, listing = L.juarez) => (await call('GET', `/v1/listings/${listing}/booking/settings`, who)).json;
    const save = (who: string | undefined, body: unknown, listing = L.juarez) => call('POST', `/v1/listings/${listing}/booking/settings`, who, body);
    const clockAt = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: JZ });
    const was = { lopez: (await settings()).calendars.find((c: { ref: string }) => c.ref === L.lopez).hours };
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
                const button = (at: typeof lost) => at.call('GET', `/v1/booking/open?ids=${L.juarez}`);
                assert.deepEqual([(await call('GET', `/v1/booking/open?ids=${L.juarez}`)).json.open, (await button(lost)).json.open, (await button(unknown)).status], [[L.juarez], [], 503], 'nor a button for it');
            } finally { lost.close(); unknown.close(); }
        });
        await check('appointments: a listing outside Mexico takes none, and can\'t set them up', async () => {
            const demo = demoListings();
            const us = await startApp(db, { listings: { ...demo, place: async (id) => ({ ...(await demo.place(id)), mexican: false }) } });
            try {
                const s = await settings(P.desk);
                for (const [m, path, who, body] of [
                    ['GET', '/booking', P.ana], ['GET', `/booking/times?type=${TYPE.checkup}&month=${month}`, P.ana],
                    ['POST', '/appointments', P.ana, { displayName: 'Ana Prueba', clientId: randomUUID(), typeId: TYPE.checkup, times: [`${month}-15T17:00:00Z`] }],
                    ['GET', '/booking/settings', P.desk], ['POST', '/booking/settings', P.desk, s],
                ] as [string, string, string, unknown?][]) {
                    const r = await us.call(m, `/v1/listings/${L.juarez}${path}`, who, body);
                    assert.deepEqual([r.status, r.json.error], [400, 'not_messageable'], `${m} ${path}`);
                }
                assert.deepEqual((await us.call('GET', `/v1/booking/open?ids=${L.juarez}`)).json.open, []);
                assert.equal((await us.call('GET', `/v1/listings/${L.juarez}/appointments`, P.desk)).status, 200, 'what was booked before can still be seen');
            } finally { us.close(); }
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
            const full = await opened(id);
            assert.deepEqual([full.patient.name, full.choices.map((c: { ref: string }) => c.ref), full.free], ['Ana Prueba', [L.lopez], { [first]: [L.lopez], [second]: [L.lopez] }]);
            assert.deepEqual([list.canSet, (await clinic(P.ruiz)).canSet, (await clinic(P.ruiz)).requests.length], [true, false, 2]);
            const today0 = dayIn(Date.now(), JZ);
            for (const part of ['', '/booked', `/request?id=${id}`, `/month?month=${month}&day=${today0}`, '/find?q=ana', `?patient=${P.ana}`]) {
                const status = async (who: string | undefined) => (await call('GET', `/v1/listings/${L.juarez}/appointments${part}`, who)).status;
                assert.deepEqual(await Promise.all([P.tijuana, P.luis, P.ana, P.soto, undefined, P.ruiz].map(status)), [403, 403, 403, 403, 401, 200], part);
            }
            assert.equal((await call('GET', `/v1/listings/${L.tijuana}/appointments/request?id=${id}`, P.tijuana)).json.request, null, 'another clinic\'s isn\'t there');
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
            assert.deepEqual(sent.map((a) => [a.reason, a.to]), [['appointment_clinic', 'ana.prueba@pacientes-demo.example'], ['appointment_doctor', 'dr.lopez@clinica-demo.example']]);
            assert.equal((await act(P.desk, id, 'decline')).json.error, 'appointment_changed');
            const list = await booked();
            assert.ok(list.some((v: { id: string }) => v.id === id) && list[0].startsAt <= list[1].startsAt);
            assert.equal(await opened(id), null, 'nothing left to answer');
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
            assert.deepEqual((await opened(r.id)).choices.map((c: { ref: string }) => c.ref), [L.lopez, L.ruiz]);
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
            const request = (who: string, id: string) => opened(id, who);
            const r = (await ask(P.luis, { times: [alone.times[0], shared.times[0], ends] })).json.appointment;
            assert.deepEqual((await request(P.desk, r.id)).free, { [alone.times[0]!]: [L.ruiz], [shared.times[0]!]: [L.lopez, L.ruiz], [ends]: [L.ruiz] }, 'Dr. López is off that day, and gone by the evening');
            assert.deepEqual((await act(P.desk, r.id, 'confirm', { time: alone.times[0], calendar: L.lopez })).json, { error: 'time_taken' });
            // Someone else takes Dr. López at the time they share.
            const other = (await ask(P.ana, { calendar: L.lopez, times: [shared.times[0]] })).json.appointment;
            await act(P.desk, other.id, 'confirm', { time: shared.times[0] });
            const now = await request(P.ruiz, r.id);
            assert.deepEqual(now.free[shared.times[0]!], [L.ruiz], 'a doctor there reads the same');
            assert.deepEqual([now.dayHas[shared.times[0]!], now.dayHas[alone.times[0]!]], [{ [L.lopez]: 1 }, {}], 'and how many each has that day');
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
        const hoursPath = (doctor: string, at = L.juarez) => `/v1/doctors/${doctor}/hours?clinic=${at}`;
        const IMPLANT = 'ce000000-0000-4000-8000-000000000003';
        const hoursOf = async (who = P.lopez, doctor = L.lopez) => (await call('GET', hoursPath(doctor), who)).json;
        const saveHours = (who: string | undefined, body: unknown, doctor = L.lopez, at = L.juarez) => call('POST', hoursPath(doctor, at), who, body);
        await check('my hours: a doctor changes their own; patients are offered them at once, and the clinic sees what changed and that it was the doctor', async () => {
            const far = addMonths(today, 5).slice(0, 7);
            const logged = async () => (await admin.query(`select 1 from messaging.audit_log where action = 'booking.settings' and actor_user_id = $1 and provider_id = $2`, [P.lopez, L.juarez])).rows.length;
            const loggedBefore = await logged();
            const [was, before] = [await hoursOf(), await settings()];
            assert.deepEqual([was.ready, was.does.length > 0, was.timeZone, was.ref, was.clinicId], [true, true, JZ, L.lopez, L.juarez]);
            assert.deepEqual(was.hours, before.calendars.find((c: { ref: string }) => c.ref === L.lopez).hours);
            assert.ok(was.closures.every((c: { ref: string | null }) => c.ref === null || c.ref === L.lopez) && was.closures.some((c: { ref: string | null }) => c.ref === null), 'the clinic\'s days off are there, to read');
            // Wednesdays only, ten days off, and one Saturday.
            const saturday = Array.from({ length: 7 }, (_, i) => `${far}-${String(i + 1).padStart(2, '0')}`).find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 6)!;
            const body = { ...was, hours: { wed: [['10:00', '12:00']] }, closures: [...was.closures, { ref: L.lopez, from: `${far}-10`, to: `${far}-19` }], openings: [{ ref: L.lopez, day: saturday, spans: [['09:00', '10:00']] }] };
            const r = await saveHours(P.lopez, body);
            assert.equal(r.status, 200, JSON.stringify(r.json));
            assert.deepEqual(r.json.hours, { wed: [['10:00', '12:00']] });
            const open = (await times(P.ana, TYPE.checkup, `&calendar=${L.lopez}`, far)).days;
            assert.ok(open.length >= 3 && open.every((d) => d.day === saturday || new Date(`${d.day}T00:00:00Z`).getUTCDay() === 3), JSON.stringify(open.map((d) => d.day)));
            assert.deepEqual(open.find((d) => d.day === saturday)!.times.map(clockAt), ['09:00', '09:30']);
            assert.ok(open.every((d) => d.day < `${far}-10` || d.day > `${far}-19`));
            const now = await settings();
            assert.deepEqual([now.changes[0].ref, now.changes[0].byDoctor, now.changes[0].what], [L.lopez, true, ['hours', 'off', 'extra']]);
            assert.deepEqual(Object.keys(now.changes[0]).sort(), ['at', 'byDoctor', 'ref', 'what'], 'not which account it was');
            assert.equal((await save(P.desk, before)).json.error, 'settings_changed', 'a settings screen opened before doesn\'t undo it');
            const rest = (s: typeof now) => ({ types: s.types, others: s.calendars.filter((c: { ref: string }) => c.ref !== L.lopez), everyone: s.closures.filter((c: { ref: string | null }) => c.ref !== L.lopez), accepting: s.accepting, notice: s.noticeDays });
            assert.deepEqual(rest(now), rest(before), 'nothing else at the clinic changed');
            assert.equal(await logged(), loggedBefore + 1, 'recorded, once');
            assert.equal((await saveHours(P.lopez, r.json)).status, 200);
            assert.equal((await settings()).version, now.version, 'saving the same again changes nothing');
        });
        await check('my hours: only that doctor, only there, and only their own days, whatever is sent', async () => {
            const mine = await hoursOf();
            for (const who of [P.ruiz, P.desk, P.owner, P.ana, P.tijuana]) {
                assert.deepEqual([(await call('GET', hoursPath(L.lopez), who)).json.error, (await saveHours(who, mine)).json.error], ['not_yours', 'not_yours'], who);
            }
            assert.equal((await saveHours(undefined, mine)).status, 401);
            assert.equal((await saveHours(P.lopez, mine, L.lopez, L.tijuana)).json.error, 'not_yours', 'a clinic they don\'t work at');
            assert.equal((await saveHours(P.soto, mine, L.soto, L.soto)).json.error, 'not_yours', 'their own listing has its settings page');
            assert.equal((await call('GET', `/v1/doctors/${L.lopez}/hours`, P.lopez)).json.field, 'clinic');
            const before = await settings();
            const day = `${month}-20`;
            const r = await saveHours(P.lopez, { ...mine, closures: [{ ref: null, from: day, to: day }, ...mine.closures.filter((c: { ref: string | null }) => c.ref)], openings: [...mine.openings, { ref: null, day, spans: [['01:00', '02:00']] }] });
            assert.equal(r.status, 200);
            const everyone = (s: { closures: { ref: string | null }[]; openings: { ref: string | null }[] }) => [s.closures.filter((c) => !c.ref), s.openings.filter((o) => !o.ref)];
            assert.deepEqual(everyone(await settings()), everyone(before), 'the whole clinic\'s days are not theirs to change');
            for (const [change, field] of [[{ stamp: '' }, 'stamp'], [{ hours: { mon: [['10:00', '09:00']] } }, 'hours'], [{ hours: 'x' }, 'hours'], [{ closures: [{ ref: L.ruiz, from: day, to: day }] }, 'closures'],
                [{ closures: [{ ref: L.lopez, from: day, to: `${month}-19` }] }, 'closures'], [{ openings: [{ ref: L.ruiz, day, spans: [['09:00', '10:00']] }] }, 'openings'], [{ openings: [{ ref: L.lopez, day, spans: [] }] }, 'openings'],
                [{ openings: [1, 2].map(() => ({ ref: L.lopez, day, spans: [['09:00', '10:00']] })) }, 'openings']] as [object, string][]) {
                const bad = await saveHours(P.lopez, { ...mine, ...change });
                assert.deepEqual([bad.status, bad.json.field], [400, field], JSON.stringify(change));
            }
        });
        await check('my hours: the clinic still changes them, the doctor sees that it did, and an older screen on either side saves nothing', async () => {
            const [mine, s] = [await hoursOf(), await settings()];
            assert.equal((await save(P.desk, { ...s, noticeDays: s.noticeDays + 1 })).status, 200);
            assert.equal((await saveHours(P.lopez, { ...mine, hours: { thu: [['09:00', '12:00']] } })).status, 200, 'something else at the clinic changed meanwhile: no matter');
            const [stale, next] = [await hoursOf(), await settings()];
            const r = await save(P.desk, { ...next, calendars: next.calendars.map((c: { ref: string }) => (c.ref === L.lopez ? { ...c, hours: { fri: [['09:00', '12:00']] } } : c)) });
            assert.deepEqual([r.status, r.json.changes[0].byDoctor, r.json.changes[0].what], [200, false, ['hours']]);
            const refused = await saveHours(P.lopez, { ...stale, hours: {} });
            assert.deepEqual([refused.status, refused.json.error], [409, 'settings_changed']);
            const now = await hoursOf();
            assert.deepEqual([now.hours, now.changes[0].byDoctor], [{ fri: [['09:00', '12:00']] }, false]);
            assert.ok(now.changes.length <= 3);
            assert.ok((await hoursOf(P.ruiz, L.ruiz)).changes.every((c: { ref: string }) => c.ref === L.ruiz), 'another doctor\'s changes aren\'t shown to her');
        });
        await check('my hours: a doctor adds themself to a service and patients can book it with them; taking themself out keeps what is booked, and never leaves it with nobody', async () => {
            const mine = await hoursOf();
            const of = (h: typeof mine, id: string) => h.types.find((t: { id: string }) => t.id === id);
            const who = async (id: string) => (await call('GET', `/v1/listings/${L.juarez}/booking`, P.ana)).json.types.find((t: { id: string }) => t.id === id).calendars.sort();
            const far = addMonths(today, 4).slice(0, 7);
            const offered = async () => (await call('GET', `/v1/listings/${L.juarez}/booking/times?type=${TYPE.cleaning}&calendar=${L.lopez}&month=${far}`, P.ana)).json;
            assert.deepEqual([mine.does.includes(TYPE.cleaning), of(mine, TYPE.cleaning).onlyTheirs, of(mine, IMPLANT).onlyTheirs, of(mine, TYPE.checkup).onlyTheirs], [false, false, true, false]);
            assert.ok(!('calendars' in of(mine, TYPE.cleaning)), 'who else does it isn\'t told');
            assert.deepEqual(await who(TYPE.cleaning), [L.ruiz]);
            const r = await saveHours(P.lopez, { ...mine, hours: { mon: [['09:00', '14:00']] }, does: [...mine.does, TYPE.cleaning], typeHours: { [TYPE.cleaning]: { mon: [['10:00', '11:00']] } } });
            try {
                assert.deepEqual([r.status, r.json.does.includes(TYPE.cleaning), of(r.json, TYPE.cleaning).hours, r.json.changes[0].what[0], r.json.changes[0].byDoctor], [200, true, { mon: [['10:00', '11:00']] }, 'does', true], JSON.stringify(r.json));
                assert.deepEqual(await who(TYPE.cleaning), [L.lopez, L.ruiz].sort());
                const days = (await offered()).days as { day: string; times: string[] }[];
                assert.ok(days.length > 0 && days.every((d) => d.times.length === 1), 'at the hours they set for it');
                assert.ok((await settings()).types.find((t: { id: string }) => t.id === TYPE.cleaning).calendars.includes(L.lopez), 'and the clinic sees it');
                // One booked for it stays, and the doctor is told once they stop.
                const asked = await ask(P.ana, { typeId: TYPE.cleaning, calendar: L.lopez, times: [days[0]!.times[0]!] });
                assert.equal(asked.status, 201, JSON.stringify(asked.json));
                assert.equal((await act(P.desk, asked.json.appointment.id, 'confirm', { time: days[0]!.times[0]!, calendar: L.lopez })).status, 200);
                const before = await hoursOf();
                const out = await saveHours(P.lopez, { ...before, does: before.does.filter((id: string) => id !== TYPE.cleaning), typeHours: {} });
                assert.deepEqual([out.status, out.json.bookedOutside - before.bookedOutside], [200, 1], JSON.stringify(out.json));
                assert.deepEqual([await who(TYPE.cleaning), (await offered()).days ?? []], [[L.ruiz], []]);
                assert.equal((await admin.query('select status from messaging.appointments where id = $1', [asked.json.appointment.id])).rows[0].status, 'confirmed');
                assert.equal((await act(P.ana, asked.json.appointment.id, 'cancel')).status, 200);
                assert.equal((await saveHours(P.lopez, { ...out.json, does: out.json.does.filter((id: string) => id !== IMPLANT) })).json.error, 'settings_changed', 'nobody else does it');
                assert.equal((await saveHours(P.lopez, { ...out.json, does: [...out.json.does, randomUUID()] })).json.error, 'settings_changed', 'not something the clinic offers');
                // Somebody who has left the clinic still stands in the service there: that isn't somebody to leave it to.
                await admin.query('update messaging.booking_types set calendars = calendars || $2::uuid where id = $1', [IMPLANT, randomUUID()]);
                try {
                    const left = await hoursOf();
                    assert.equal(of(left, IMPLANT).onlyTheirs, true);
                    assert.equal((await saveHours(P.lopez, { ...left, does: left.does.filter((id: string) => id !== IMPLANT) })).json.error, 'settings_changed', 'who else did it has left');
                    assert.equal((await saveHours(P.lopez, left)).status, 200, 'the rest can still be saved');
                } finally {
                    await admin.query('update messaging.booking_types set calendars = array[$2::uuid] where id = $1', [IMPLANT, L.lopez]);
                }
                for (const does of [undefined, null, 'x', ['x'], [null], Array.from({ length: 41 }, () => randomUUID())]) {
                    const bad = await saveHours(P.lopez, { ...out.json, does });
                    assert.deepEqual([bad.status, bad.json.field], [400, 'does'], JSON.stringify(does));
                }
            } finally {
                const now = await hoursOf();
                assert.equal((await saveHours(P.lopez, { ...now, hours: mine.hours, does: mine.does, typeHours: {} })).status, 200);
            }
        });
        await check('my hours: a day off that ends at midnight, with the page open, doesn\'t refuse what the doctor changed', async () => {
            const mine = await hoursOf();
            const now = dayIn(Date.now(), JZ);
            const over = addDays(now, -1);
            const others = mine.closures.filter((c: { ref: string | null }) => !c.ref);
            const open = (await saveHours(P.lopez, { ...mine, closures: [...others, { ref: L.lopez, from: now, to: now }] })).json;
            // The clock moves on by a day: what was today is yesterday.
            await admin.query('update messaging.booking_closures set from_day = $3, to_day = $3 where provider_id = $1 and ref = $2', [L.juarez, L.lopez, over]);
            await admin.query('update messaging.booking_hours_kept set closures = replace(closures::text, $3, $4)::jsonb where provider_id = $1 and ref = $2', [L.juarez, L.lopez, now, over]);
            const r = await saveHours(P.lopez, { ...open, hours: { tue: [['09:00', '12:00']] }, closures: [...others, { ref: L.lopez, from: over, to: over }] });
            assert.deepEqual([r.status, r.json.hours, r.json.changes?.[0].what], [200, { tue: [['09:00', '12:00']] }, ['hours']], JSON.stringify(r.json));
            assert.equal((await saveHours(P.lopez, { ...r.json, hours: mine.hours, closures: mine.closures })).status, 200);
        });
        await check('my hours: what is booked stays, and the doctor is told how many are outside the new hours', async () => {
            const mine = await hoursOf();
            const day = addMonths(today, 6).slice(0, 7);
            const open = await saveHours(P.lopez, { ...mine, hours: { mon: [['09:00', '14:00']] } });
            const slot = (await times(P.ana, TYPE.checkup, `&calendar=${L.lopez}`, day)).days[0]!.times[0]!;
            const a = (await ask(P.ana, { times: [slot], calendar: L.lopez })).json.appointment;
            assert.equal((await act(P.desk, a.id, 'confirm', { time: slot, calendar: L.lopez })).status, 200);
            const before = (await hoursOf()).bookedOutside;
            const off = dayIn(Date.parse(slot), JZ);
            const r = await saveHours(P.lopez, { ...open.json, closures: [...open.json.closures, { ref: L.lopez, from: off, to: off }] });
            assert.deepEqual([r.status, r.json.bookedOutside], [200, before + 1]);
            assert.equal((await booked()).find((v: { id: string }) => v.id === a.id)?.status, 'confirmed');
            assert.ok(!(await times(P.luis, TYPE.checkup, `&calendar=${L.lopez}`, day)).days.some((d) => d.day === off), 'but nobody else is offered that day');
            await act(P.ana, a.id, 'cancel');
            await saveHours(P.lopez, { ...r.json, hours: was.lopez, closures: r.json.closures.filter((c: { ref: string | null }) => !c.ref), openings: [] });
        });
        await check('hours for each kind: check-ups in the morning and implants all day, wherever a time is offered, asked for or confirmed', async () => {
            const far = addMonths(today, 7).slice(0, 7);
            const [mine, before] = [await hoursOf(), await settings()];
            assert.deepEqual([mine.does, mine.types.map((t: { id: string }) => t.id), mine.types[0]], [[TYPE.checkup, IMPLANT], before.types.map((t: { id: string }) => t.id), { id: TYPE.checkup, kind: 'checkup', name: null, minutes: 30, needsAppointment: true, onlyTheirs: false, hours: null }], 'what they do, of all the clinic offers');
            try {
                const saturday = Array.from({ length: 7 }, (_, i) => `${far}-${String(i + 1).padStart(2, '0')}`).find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 6)!;
                const r = await saveHours(P.lopez, { ...mine, hours: { mon: [['09:00', '18:00']] }, typeHours: { [TYPE.checkup]: { mon: [['08:00', '12:00']], tue: [['09:00', '12:00']] } }, openings: [{ ref: L.lopez, day: saturday, spans: [['16:00', '17:00']] }] });
                assert.equal(r.status, 200, JSON.stringify(r.json));
                assert.deepEqual(r.json.types.filter((t: { hours: unknown }) => t.hours).map((t: { id: string; hours: unknown }) => [t.id, t.hours]), [[TYPE.checkup, { mon: [['08:00', '12:00']], tue: [['09:00', '12:00']] }]]);
                const offered = async (type: string) => (await times(P.ana, type, `&calendar=${L.lopez}`, far)).days;
                const [checkups, implants] = [await offered(TYPE.checkup), await offered(IMPLANT)];
                const usual = (all: typeof checkups) => all.find((d) => d.day !== saturday)!;
                assert.deepEqual(usual(checkups).times.map(clockAt), ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30'], 'from when they are in to when check-ups end');
                assert.equal(clockAt(usual(implants).times.at(-1)!), '17:00');
                assert.ok(checkups.every((d) => d.day === saturday || new Date(`${d.day}T00:00:00Z`).getUTCDay() === 1), 'never on the Tuesday they aren\'t in');
                assert.deepEqual(checkups.find((d) => d.day === saturday)!.times.map(clockAt), ['16:00', '16:30'], 'an extra day is for everything they do');

                const shown = (await call('GET', `/v1/listings/${L.juarez}/booking`, P.ana)).json;
                assert.deepEqual(shown.types.flatMap((t: { id: string; hours: object }) => Object.keys(t.hours).map((ref) => [t.id, ref])), [[TYPE.checkup, L.lopez]]);
                assert.deepEqual(shown.types[0].hours[L.lopez].mon, [['09:00', '12:00']], 'as it is offered, not as it was written');

                // Three in the afternoon: an implant, not a check-up.
                const three = usual(implants).times.find((t) => clockAt(t) === '15:00')!;
                assert.equal((await ask(P.ana, { times: [three], calendar: L.lopez })).json.error, 'time_not_open');
                const anyone = (await ask(P.ana, { times: [three] })).json.appointment;
                const four = (await times(P.luis, TYPE.checkup, '', far)).days.find((d) => d.day === usual(implants).day)!.times.find((t) => clockAt(t) === '16:00')!;
                assert.deepEqual([anyone, four].map(Boolean), [false, true], 'Dr. Ruiz keeps the clinic\'s hours, which stop from 2 to 4');
                const open = (await ask(P.luis, { times: [four] })).json.appointment;
                assert.deepEqual((await opened(open.id)).free[four], [L.ruiz], 'the front desk is offered only who does check-ups then');
                assert.equal((await act(P.desk, open.id, 'confirm', { time: four, calendar: L.lopez })).json.error, 'time_taken');
                await act(P.luis, open.id, 'cancel');
                const implant = (await ask(P.ana, { times: [three], calendar: L.lopez, typeId: IMPLANT })).json.appointment;
                assert.equal((await act(P.desk, implant.id, 'confirm', { time: three, calendar: L.lopez })).status, 200);
                assert.equal((await hoursOf()).bookedOutside, mine.bookedOutside, 'each booked one is judged by its own kind');
                const now = await hoursOf();
                const moved = await saveHours(P.lopez, { ...now, typeHours: { [TYPE.checkup]: now.types[0].hours, [IMPLANT]: { mon: [['09:00', '12:00']] } } });
                assert.deepEqual([moved.json.bookedOutside, moved.json.changes[0].what, moved.json.changes[0].byDoctor], [mine.bookedOutside + 1, ['types'], true]);
                await act(P.ana, implant.id, 'cancel');

                // The clinic: the same hours in its settings, kept by a screen that doesn't know of them, and changed by one that does.
                const s = await settings();
                const lopez = (x: typeof s) => x.calendars.find((c: { ref: string }) => c.ref === L.lopez);
                assert.deepEqual(Object.keys(lopez(s).typeHours).sort(), [TYPE.checkup, IMPLANT]);
                const old = await save(P.desk, { ...s, calendars: s.calendars.map((c: object) => ({ ...c, typeHours: undefined })) });
                assert.deepEqual([old.status, lopez(old.json).typeHours], [200, lopez(s).typeHours]);
                const cleared = await save(P.desk, { ...old.json, calendars: old.json.calendars.map((c: { ref: string }) => (c.ref === L.lopez ? { ...c, typeHours: {} } : c)) });
                assert.deepEqual([lopez(cleared.json).typeHours, cleared.json.changes[0].what, cleared.json.changes[0].byDoctor], [{}, ['types'], false]);
                // What needs no appointment has its own hours too.
                const lab = await save(P.desk, { ...cleared.json, calendars: cleared.json.calendars.map((c: { ref: string }) => (c.ref === LAB ? { ...c, typeHours: { [TYPE.lab]: { mon: [['08:00', '09:00']] } } } : c)) });
                assert.equal(lab.status, 200);
                assert.deepEqual((await call('GET', `/v1/listings/${L.juarez}/booking`, P.ana)).json.types.find((t: { id: string }) => t.id === TYPE.lab).hours[LAB].mon, [['08:00', '09:00']]);

                // What can't be right, and what the clinic changed meanwhile.
                const last = await hoursOf();
                for (const typeHours of ['x', [], { nope: { mon: [['09:00', '10:00']] } }, { [TYPE.checkup]: null }, { [TYPE.checkup]: { mon: [['10:00', '09:00']] } }]) {
                    const bad = await saveHours(P.lopez, { ...last, typeHours });
                    assert.deepEqual([bad.status, bad.json.field === 'typeHours' || bad.json.field === 'hours'], [400, true], JSON.stringify(typeHours));
                }
                assert.equal((await saveHours(P.lopez, { ...last, typeHours: { [randomUUID()]: { mon: [['09:00', '10:00']] } } })).json.error, 'settings_changed', 'not something the clinic offers');
                const unknown = await save(P.desk, { ...lab.json, calendars: lab.json.calendars.map((c: object) => ({ ...c, typeHours: { [randomUUID()]: { mon: [['09:00', '10:00']] } } })) });
                assert.deepEqual([unknown.status, unknown.json.field], [400, 'typeHours']);
            } finally {
                await save(P.desk, { ...(await settings()), calendars: before.calendars, closures: before.closures, openings: before.openings });
            }
            assert.deepEqual((await settings()).calendars, before.calendars);
        });
        await check('my hours: at a clinic that hasn\'t set its appointments up there is nothing to save; one that doesn\'t take them with this doctor keeps them ready', async () => {
            const links = (list: string[]) => ({ async resolve() { return { userId: P.lopez, providerIds: [], doctorLinks: list, source: 'demo' as const, name: null, email: null }; } });
            const fresh = await startApp(db, { resolver: links([`${L.tijuana}:${L.lopez}`]) });
            // As it was before anyone set it up, and back after.
            const [set] = (await admin.query('select version, accepting from messaging.booking_settings where provider_id = $1', [L.tijuana])).rows;
            await admin.query('update messaging.booking_settings set version = 0, accepting = false where provider_id = $1', [L.tijuana]);
            try {
                const h = (await fresh.call('GET', hoursPath(L.lopez, L.tijuana), P.lopez)).json;
                assert.deepEqual([h.ready, h.does], [false, []]);
                assert.equal((await fresh.call('POST', hoursPath(L.lopez, L.tijuana), P.lopez, h)).json.error, 'settings_changed');
            } finally {
                fresh.close();
                if (set) await admin.query('update messaging.booking_settings set version = $2, accepting = $3 where provider_id = $1', [L.tijuana, set.version, set.accepting]);
            }
            const extra = await startApp(db, { resolver: links([`${L.juarez}:${L.soto}`]), doctors: { async list() { return [L.lopez, L.ruiz, L.soto].map((doctorId) => ({ doctorId, name: null })); } } });
            try {
                const h = (await extra.call('GET', hoursPath(L.soto), P.lopez)).json;
                assert.deepEqual([h.ready, h.does, h.hours], [true, [], null]);
                const r = await extra.call('POST', hoursPath(L.soto), P.lopez, { ...h, hours: { tue: [['09:00', '11:00']] } });
                assert.deepEqual([r.status, r.json.does, r.json.hours], [200, [], { tue: [['09:00', '11:00']] }]);
            } finally { extra.close(); }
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
        await check('appointments: the clinic is told the clock, and how many are booked', async () => {
            const list = await clinic();
            assert.deepEqual([list.timeZone, list.booked], ['America/Denver', (await booked()).length]);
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

/** What a busy clinic runs into, at Tijuana with departments of its own: room, moving, days off, the clock, and two people answering at once. */
export async function busyClinicChecks(db: Db, check: Check): Promise<void> {
    const many = () => rateLimiter(10_000, 60_000);
    const { call, close } = await startApp(db, { writeLimiter: many(), askLimiter: many() });
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 2 });
    const path = `/v1/listings/${L.tijuana}/booking/settings`;
    const settings = async (on = { call }) => (await on.call('GET', path, P.tijuana)).json;
    const month = addMonths(dayIn(Date.now(), JZ), 4).slice(0, 7);
    const hours: Hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['09:00', '17:00']]]));
    const dept = (n: number, capacity = 1) => ({ ref: `cb000000-0000-4000-8000-${String(n).padStart(12, '0')}`, kind: 'department', name: `Unit ${n}`, hours: null, capacity });
    const type = (calendars: { ref: string }[], minutes: number) => ({ id: randomUUID(), kind: 'other', name: `Visit ${minutes}`, minutes, gapMinutes: 0, needsAppointment: true, note: null, calendars: calendars.map((c) => c.ref) });
    /** The clinic as these departments and types only, open every day. */
    const setUp = async (departments: ReturnType<typeof dept>[], types: ReturnType<typeof type>[]) => {
        const s = await settings();
        const own = { ...s.calendars.find((c: { ref: string }) => c.ref === L.tijuana), hours };
        const r = await call('POST', path, P.tijuana, { ...s, accepting: true, noticeDays: 0, monthsAhead: 12, calendars: [own, ...departments], types, closures: [], openings: [] });
        assert.equal(r.status, 200, JSON.stringify(r.json));
    };
    const at = (day: number, time: string) => new Date(momentIn(`${month}-${String(day).padStart(2, '0')}`, time, 'America/Tijuana')!).toISOString();
    const ask = async (who: string, typeId: string, times: string[], extra: object = {}): Promise<string> => {
        const r = await call('POST', `/v1/listings/${L.tijuana}/appointments`, who, { displayName: 'Ana Prueba', clientId: randomUUID(), typeId, times, ...extra });
        assert.equal(r.status, 201, JSON.stringify(r.json));
        return r.json.appointment.id;
    };
    const confirm = (id: string, time: string, calendar: string | null = null) => call('POST', `/v1/appointments/${id}/confirm`, P.tijuana, { time, calendar });
    const booked = async (who: string, typeId: string, time: string, calendar: string) => {
        const id = await ask(who, typeId, [time], { calendar });
        assert.equal((await confirm(id, time, calendar)).status, 200);
        return id;
    };
    const offered = async (typeId: string, day: number) => ((await call('GET', `/v1/listings/${L.tijuana}/booking/times?type=${typeId}&month=${month}`, P.ana)).json.days as { day: string; times: string[] }[]).find((d) => d.day === `${month}-${String(day).padStart(2, '0')}`)?.times ?? [];
    /** What the clinic is answered under /appointments/. */
    const read = async (what: string) => { const r = await call('GET', `/v1/listings/${L.tijuana}/appointments/${what}`, P.tijuana); assert.equal(r.status, 200, `${what} ${JSON.stringify(r.json)}`); return r.json; };
    const statusOf = async (id: string) => (await admin.query<{ status: string }>('select status from messaging.appointments where id = $1', [id])).rows[0]!.status;
    /** Both calls while the clinic's bookings are held, so each has started before either can finish. */
    const together = async (first: () => Promise<unknown>, second: () => Promise<unknown>) => {
        const holder = await admin.connect();
        const waiting = async (n: number) => {
            for (let i = 0; i < 100; i += 1) {
                if (Number((await admin.query<{ n: string }>(`select count(*) n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows[0]!.n) >= n) return;
                await new Promise((ok) => setTimeout(ok, 20));
            }
            assert.fail(`${n} calls never waited`);
        };
        try {
            await holder.query('begin');
            await holder.query(`select pg_advisory_xact_lock(hashtextextended('messaging.booking:' || $1, 0))`, [L.tijuana]);
            const a = first();
            await waiting(1);
            const b = second();
            await waiting(2);
            await holder.query('commit');
            return await Promise.all([a, b]) as { status: number; json: Record<string, unknown> }[];
        } finally { await holder.query('rollback'); holder.release(); }
    };
    try {
        await check('appointments: moving one frees that patient\'s own time, not another doctor\'s at the same hour', async () => {
            const [a, b] = [dept(1), dept(2)];
            const visit = type([a, b], 120);
            await setUp([a, b], [visit]);
            await booked(P.luis, visit.id, at(5, '10:00'), a.ref);
            const hers = await booked(P.ana, visit.id, at(5, '10:00'), b.ref);
            const move = await ask(P.ana, visit.id, [at(5, '11:00')], { movesId: hers });
            assert.deepEqual((await read(`request?id=${move}`)).request.free, { [at(5, '11:00')]: [b.ref] });
            assert.equal((await confirm(move, at(5, '11:00'), b.ref)).status, 200);
            assert.equal(await statusOf(hers), 'replaced');
        });
        await check('appointments: with room for two, a long one fits beside two short ones in a row, and not beside two at once', async () => {
            const room = dept(3, 2);
            const [short, long] = [type([room], 30), type([room], 60)];
            await setUp([room], [short, long]);
            await booked(P.luis, short.id, at(6, '09:00'), room.ref);
            const asked = await ask(P.ana, long.id, [at(6, '09:00')]);
            const late = await ask(P.luis, short.id, [at(6, '09:30')]);
            await booked(P.luis, short.id, at(6, '09:30'), room.ref);
            assert.ok((await offered(long.id, 6)).includes(at(6, '09:00')), 'one there at any moment');
            assert.equal((await confirm(asked, at(6, '09:00'))).status, 200);
            assert.ok(!(await offered(long.id, 6)).includes(at(6, '09:00')), 'now two');
            assert.ok(!(await offered(short.id, 6)).includes(at(6, '09:30')));
            const third = await confirm(late, at(6, '09:30'));
            assert.deepEqual([third.status, third.json.error], [409, 'time_taken']);
            await call('POST', `/v1/appointments/${late}/cancel`, P.luis, {});
        });
        await check('appointments: a clinic with a hundred doctors can close days as it declines, and still save its settings', async () => {
            const all = Array.from({ length: 100 }, (_, i) => dept(100 + i));
            const other = dept(4);
            const visit = type(all, 30);
            const days = [10, 12, 14];
            const decline = async () => {
                const id = await ask(P.ana, visit.id, days.map((d) => at(d, '09:00')));
                assert.equal((await call('POST', `/v1/appointments/${id}/decline`, P.tijuana, { closeDays: days.map((d) => `${month}-${d}`) })).status, 200);
                const s = await settings();
                const again = await call('POST', path, P.tijuana, s);
                assert.deepEqual([again.status, again.json.field], [200, undefined]);
                assert.deepEqual(again.json.closures.length, s.closures.length);
                for (const d of days) assert.deepEqual(await offered(visit.id, d), []);
                return s.closures as { ref: string | null }[];
            };
            await setUp(all, [visit]);
            assert.deepEqual((await decline()).map((c) => c.ref), [null, null, null], 'everyone: the clinic is closed those days');
            await setUp([...all, other], [visit, type([other], 30)]);
            assert.equal((await decline()).length, 300, 'one that still takes patients stays open');
        });
        /** Straight into the database: `n` at this clinic, the i-th (from 0) at `at`, with `calendar` or nobody yet. */
        const fill = (n: number, at: string, calendar: string, typeId: string, status: 'confirmed' | 'requested', minutes = 30, name = 'Relleno') => admin.query(
            `insert into messaging.appointments (provider_id, patient_user_id, patient_name, type_id, kind, minutes, calendar, times, starts_at, time_zone, status, client_id, created_at, updated_at, updated_by)
             select $1, $2, 'Relleno ' || case when $7 = 'Relleno' then i::text else $7 end, $3, 'other', $4, x.ref, array[x.at], case when $5 = 'confirmed' then x.at end, 'America/Tijuana', $5, gen_random_uuid(), least(x.at, now()), least(x.at, now()), $2
               from generate_series(0, $6::int - 1) i cross join lateral (select (${at})::timestamptz as at, (${calendar})::uuid as ref) x`, [L.tijuana, P.luis, typeId, minutes, status, n, name]);
        /** What earlier checks left at this clinic (invented, and reset after) goes, so the numbers below are only their own. */
        const calm = () => admin.query('delete from messaging.appointments where provider_id = $1', [L.tijuana]);
        const emptied = async () => { await admin.query(`delete from messaging.appointments where patient_name like 'Relleno %'`); await admin.query('analyze messaging.appointments'); };
        await check('appointments: a clinic with years behind it opens each part of its page and confirms without reading them all', async () => {
            const [room, other] = [dept(5), dept(6)];
            const visit = type([room], 30);
            await setUp([room, other], [visit, type([other], 45)]);
            await calm();
            const id = await ask(P.ana, visit.id, [at(20, '09:00')]);
            const HISTORY = 4_000;
            /** How many appointments the database read for this: on connections of its own, which report it as they close. */
            const rowsRead = async (work: (on: typeof call) => Promise<{ status: number }>) => {
                const count = async () => Number((await admin.query<{ n: string }>(`select idx_tup_fetch + seq_tup_read as n from pg_stat_user_tables where relid = 'messaging.appointments'::regclass`)).rows[0]!.n);
                // What filling the clinic read is reported now, not in the middle of this.
                for (const c of await Promise.all([admin.connect(), admin.connect()])) { await c.query('select pg_stat_force_next_flush()'); c.release(); }
                const own = createDb(loadConfig({ MESSAGING_DEMO: '1' }).databaseUrl);
                const app = await startApp(own, { writeLimiter: many() });
                const before = await count();
                try { assert.equal((await work(app.call)).status, 200); } finally { app.close(); await own.end(); }
                // It may have read none, so what tells is that the number stands still.
                let last = before;
                for (let still = 0; still < 8;) {
                    await new Promise((ok) => setTimeout(ok, 50));
                    const now = await count();
                    still = now === last ? still + 1 : 0;
                    last = now;
                }
                return last - before;
            };
            try {
                await fill(HISTORY, `now() - interval '1 day' - i * interval '1 hour'`, `'${room.ref}'`, visit.id, 'confirmed');
                await fill(1, `now() - interval '9 hours 50 minutes'`, `'${room.ref}'`, visit.id, 'confirmed', 600);
                await admin.query('analyze messaging.appointments');
                const get = async (what: string) => {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    let json: any;
                    const n = await rowsRead(async (on) => { const r = await on('GET', `/v1/listings/${L.tijuana}/appointments${what}`, P.tijuana); json = r.json; return r; });
                    assert.ok(n < HISTORY / 4, `${what || 'the page'} read ${n}`);
                    return json;
                };
                const list = await get('');
                assert.equal(list.booked, 1, 'a ten-hour one still under way counts');
                const over = list.over.map((a: { startsAt: string }) => a.startsAt);
                assert.equal(over.length, 50);
                assert.deepEqual(over, [...over].sort().reverse(), 'the latest first');
                assert.deepEqual((await get('/booked')).booked.map((a: { minutes: number }) => a.minutes), [600]);
                assert.equal((await get(`/month?month=${month}&day=${month}-20`)).booked.length, 0);
                assert.equal((await get(`/request?id=${id}`)).request.id, id);
                // As many again still ahead, all with one person: another's page has nothing to go through.
                await fill(HISTORY, `now() + interval '1 day' + i * interval '1 hour'`, `'${room.ref}'`, visit.id, 'confirmed');
                await admin.query('analyze messaging.appointments');
                assert.deepEqual(await get(`/booked?calendar=${other.ref}`), { booked: [], later: false });
                assert.equal((await get(`/month?calendar=${other.ref}&month=${month}&day=${month}-20`)).next, null);
                await admin.query(`delete from messaging.appointments where patient_name like 'Relleno %' and starts_at > now()`);
                await admin.query('analyze messaging.appointments');
                const forAnswer = await rowsRead((on) => on('POST', `/v1/appointments/${id}/confirm`, P.tijuana, { time: at(20, '09:00'), calendar: room.ref }));
                assert.ok(forAnswer < HISTORY / 4, `confirming read ${forAnswer}`);
            } finally { await emptied(); }
        });
        await check('appointments: what is booked is listed in whole days, and "show later" always brings more, up to the most there is', async () => {
            const [a, b] = [dept(7), dept(8)];
            const visit = type([a, b], 30);
            await setUp([a, b], [visit]);
            await calm();
            const first = `'${at(2, '09:00')}'::timestamptz`;
            const daysOf = (list: { startsAt: string }[]) => list.map((v) => dayIn(Date.parse(v.startsAt), 'America/Tijuana')).reduce<Record<string, number>>((n, d) => ({ ...n, [d.slice(8)]: (n[d.slice(8)] ?? 0) + 1 }), {});
            try {
                // 20 a day for four days, then a day of 450, then one more. Every other one with each.
                await fill(80, `${first} + (i / 20) * interval '1 day' + (i % 20) * interval '20 minutes'`, `case when i % 2 = 0 then '${a.ref}' else '${b.ref}' end`, visit.id, 'confirmed');
                await fill(450, `${first} + interval '4 days' + i * interval '1 minute'`, `'${a.ref}'`, visit.id, 'confirmed');
                await fill(1, `${first} + interval '5 days'`, `'${b.ref}'`, visit.id, 'confirmed');
                const page = await read('booked');
                assert.deepEqual([daysOf(page.booked), page.later], [{ '02': 20, '03': 20 }, true], 'thirty at least, and the rest of that day');
                assert.deepEqual([page.booked[0].patient.name, (await read('booked?count=1')).booked.length, (await read('booked?count=40')).booked.length], ['Relleno 0', 20, 40]);
                const sizes = [page.booked.length];
                for (let r = page; r.later && r.booked.length < BOOKED_LIMIT;) {
                    r = await read(`booked?count=${Math.min(BOOKED_LIMIT, r.booked.length + 30)}`);
                    assert.ok(r.booked.length > sizes.at(-1)!, `stuck at ${r.booked.length}`);
                    sizes.push(r.booked.length);
                }
                assert.deepEqual([sizes[1], sizes[2], sizes.at(-1)], [80, DAY_LIMIT, BOOKED_LIMIT], 'only a very full day is cut');
                const hers = await read(`booked?calendar=${b.ref}`);
                assert.deepEqual([daysOf(hers.booked), hers.later], [{ '02': 10, '03': 10, '04': 10 }, true]);
                const all = await read(`booked?calendar=${b.ref}&count=41`);
                assert.deepEqual([all.booked.length, all.later], [41, false]);
                assert.equal((await call('GET', `/v1/listings/${L.tijuana}/appointments`, P.tijuana)).json.booked, 50, 'counted no further');
                for (const bad of ['count=0', 'count=501', 'count=x', 'calendar=x']) assert.equal((await call('GET', `/v1/listings/${L.tijuana}/appointments/booked?${bad}`, P.tijuana)).status, 400, bad);
                // The month: how many each day, that day's own, and the next that has any.
                const of = (day: string, extra = '') => read(`month?month=${month}&day=${month}-${day}${extra}`);
                const m = await of('03');
                assert.deepEqual([m.days.map((d: { day: string; n: number }) => [d.day.slice(8), d.n]), m.booked.length, m.more, m.next], [[['02', 20], ['03', 20], ['04', 20], ['05', 20], ['06', 450], ['07', 1]], 20, false, `${month}-04`]);
                const full = await of('06');
                assert.deepEqual([full.booked.length, full.more], [DAY_LIMIT, true]);
                const his = await of('05', `&calendar=${b.ref}`);
                assert.deepEqual([his.days.length, his.booked.length, his.next, his.calendar], [5, 10, `${month}-07`, b.ref], 'nothing with that one on the full day');
                assert.deepEqual([(await of('07')).next, (await of('20')).booked], [null, []]);
                for (const bad of ['month=2027-13&day=2027-01-01', 'month=2027-01', 'day=2027-01-01', `month=2027-01&day=2027-02-30`]) assert.equal((await call('GET', `/v1/listings/${L.tijuana}/appointments/month?${bad}`, P.tijuana)).status, 400, bad);
            } finally { await emptied(); }
        });
        await check('appointments: a day is the clinic\'s own, at either end of it and of the month', async () => {
            const room = dept(9);
            const visit = type([room], 30);
            await setUp([room], [visit]);
            await calm();
            const last = addDays(addMonths(`${month}-01`, 1), -1);
            try {
                // 23:30 in Tijuana is the next day in UTC; 00:00 is the same one.
                for (const [d, time] of [[`${month}-01`, '00:00'], [`${month}-15`, '23:30'], [`${month}-16`, '00:00'], [last, '23:30'], [addDays(last, 1), '00:00']] as const) {
                    await fill(1, `'${new Date(momentIn(d, time, 'America/Tijuana')!).toISOString()}'`, `'${room.ref}'`, visit.id, 'confirmed');
                }
                const m = await read(`month?month=${month}&day=${month}-15`);
                assert.deepEqual([m.days.map((d: { day: string; n: number }) => [d.day, d.n]), m.booked.length, m.next], [[[`${month}-01`, 1], [`${month}-15`, 1], [`${month}-16`, 1], [last, 1]], 1, `${month}-16`]);
                assert.deepEqual([(await read(`month?month=${month}&day=${last}`)).next, (await read('booked?count=2')).booked.length], [addDays(last, 1), 2]);
                const id = await ask(P.ana, visit.id, [at(15, '16:00')]);
                assert.deepEqual((await read(`request?id=${id}`)).request.dayHas, { [at(15, '16:00')]: { [room.ref]: 1 } });
                await call('POST', `/v1/appointments/${id}/cancel`, P.ana, {});
            } finally { await emptied(); }
        });
        await check('appointments: a search by name goes through every one there is, however old or far off, and each one shown is recorded', async () => {
            const room = dept(10);
            const visit = type([room], 30);
            await setUp([room], [visit]);
            const find = async (name: string, who = P.tijuana) => (await call('GET', `/v1/listings/${L.tijuana}/appointments/find`, who, undefined, { 'x-search': encodeURIComponent(name) }));
            const seen = async () => Number((await admin.query<{ n: string }>(`select count(*) n from messaging.audit_log l where l.action = 'appointment.list' and l.actor_user_id = $1 and exists (select 1 from messaging.appointments v where v.id = l.appointment_id and v.patient_name like 'Relleno %')`, [P.tijuana])).rows[0]!.n);
            try {
                // Far beyond what the page itself lists, on both sides.
                await fill(300, `now() - interval '1 day' - i * interval '1 day'`, `'${room.ref}'`, visit.id, 'confirmed');
                await fill(520, `now() + interval '1 day' + i * interval '1 hour'`, `'${room.ref}'`, visit.id, 'confirmed');
                await fill(1, `now() - interval '900 days'`, `'${room.ref}'`, visit.id, 'confirmed', 30, 'María Ñúñez 100%');
                await fill(1, `now() + interval '300 days'`, `'${room.ref}'`, visit.id, 'confirmed', 30, 'María Ñúñez 100%');
                await fill(1, `now() + interval '200 days'`, 'null', visit.id, 'requested', 30, 'María Ñúñez 100%');
                const before = await seen();
                for (const name of ['maria nunez', 'NÚÑEZ mar', '100%']) {
                    const r = (await find(name)).json;
                    assert.deepEqual([r.requests.length, r.booked.length, r.over.length, r.more], [1, 1, 1, false], name);
                }
                assert.equal(await seen() - before, 3, 'once each');
                await read(`month?month=${month}&day=${addDays(addMonths(`${month}-01`, 12), 3)}`);
                assert.equal(await seen() - before, 3, 'a month\'s numbers name nobody');
                for (const name of ['maria lopez', '1%0', '_']) assert.deepEqual((await find(name)).json, { more: false, requests: [], booked: [], over: [] }, name);
                const many = (await find('relleno')).json;
                assert.deepEqual([many.requests.length + many.booked.length + many.over.length, many.more], [DAY_LIMIT, true]);
                assert.deepEqual([(await find('  ')).status, (await find('x'.repeat(101))).status, (await find('maria', P.desk)).status], [400, 400, 403]);
            } finally { await emptied(); }
        });
        await check('appointments: with a hundred doctors, who could take each request is worked out from each one\'s own appointments', async () => {
            const all = Array.from({ length: 100 }, (_, i) => dept(300 + i));
            const visit = type(all, 30);
            await setUp(all, [visit]);
            const nine = at(21, '09:00');
            const ref = (i: string) => `('cb000000-0000-4000-8000-' || lpad((300 + ${i})::text, 12, '0'))`;
            const [BOOKED, REQUESTS] = [400, 20];
            const real = Array.prototype.filter;
            let looked = 0;
            try {
                // Half of them have four that day, the first at 9:00.
                await fill(BOOKED / 2, `'${nine}'::timestamptz + (i / 50) * interval '30 minutes'`, ref('i % 50'), visit.id, 'confirmed');
                await fill(BOOKED / 2, `'${nine}'::timestamptz + interval '3 hours' + (i / 50) * interval '30 minutes'`, ref('50 + i % 50'), visit.id, 'confirmed');
                await fill(REQUESTS, `'${nine}'::timestamptz`, 'null', visit.id, 'requested');
                Array.prototype.filter = function (this: unknown[], ...a: Parameters<typeof real>) { looked += this.length; return real.apply(this, a); } as typeof real;
                const r = await call('GET', `/v1/listings/${L.tijuana}/appointments?patient=${P.luis}`, P.tijuana);
                Array.prototype.filter = real;
                const mine = r.json.requests.filter((q: { times: string[] }) => q.times[0] === nine);
                assert.equal(mine.length, REQUESTS);
                for (const q of mine) assert.deepEqual([...q.free[nine]].sort(), all.slice(50).map((c) => c.ref));
                // Going through everybody's for each doctor and request would be 800,000.
                assert.ok(looked < REQUESTS * all.length * BOOKED / 10, `looked at ${looked}`);
            } finally { Array.prototype.filter = real; await emptied(); }
        });
        await check('appointments: when a listing\'s place is corrected its hours are read on the new clock; what is booked keeps its moment, and a guess changes nothing', async () => {
            const room = dept(5);
            const visit = type([room], 60);
            await setUp([room], [visit]);
            const kept = await booked(P.ana, visit.id, at(18, '10:00'), room.ref);
            const demo = demoListings();
            const as = (place: object) => startApp(db, { writeLimiter: many(), listings: { ...demo, place: async (id) => ({ ...(await demo.place(id)), ...place }) } });
            const [guess, moved] = [await as({ timeZone: 'America/Denver', guessed: true }), await as({ timeZone: 'America/Denver' })];
            const first = async (on: { call: typeof call }) => (await on.call('GET', `/v1/listings/${L.tijuana}/booking/times?type=${visit.id}&month=${month}`, P.ana)).json.days[0].times[0] as string;
            const mine = async () => (({ startsAt, timeZone }) => [startsAt, timeZone])((await call('GET', '/v1/me/appointments', P.ana)).json.appointments.find((a: { id: string }) => a.id === kept));
            const nineIn = (zone: 'America/Denver' | 'America/Tijuana') => new Date(momentIn(`${month}-01`, '09:00', zone)!).toISOString();
            try {
                assert.equal(await first(guess), nineIn('America/Tijuana'));
                assert.equal((await settings(guess)).timeZone, 'America/Tijuana');
                assert.equal(await first(moved), nineIn('America/Denver'));
                const s = await settings(moved);
                assert.equal(s.timeZone, 'America/Denver');
                assert.equal((await moved.call('GET', `/v1/listings/${L.tijuana}/appointments`, P.tijuana)).json.timeZone, 'America/Denver');
                assert.deepEqual(await mine(), [at(18, '10:00'), 'America/Tijuana']);
                assert.equal(await first({ call }), nineIn('America/Tijuana'), 'and back again');
                assert.equal((await call('POST', path, P.tijuana, s)).status, 200, 'a settings screen left open can still be saved');
            } finally { guess.close(); moved.close(); }
        });
        await check('appointments: the clinic confirms a move as the patient cancels, or asks for deletion: both get an answer', async () => {
            const room = dept(6);
            const visit = type([room], 60);
            await setUp([room], [visit]);
            const old = await booked(P.luis, visit.id, at(20, '10:00'), room.ref);
            const move = await ask(P.luis, visit.id, [at(21, '10:00')], { movesId: old });
            const [yes, no] = await together(() => confirm(move, at(21, '10:00')), () => call('POST', `/v1/appointments/${old}/cancel`, P.luis, {}));
            assert.deepEqual([yes!.status, no!.status, no!.json.error], [200, 409, 'appointment_changed']);
            assert.deepEqual([await statusOf(old), await statusOf(move)], ['replaced', 'confirmed']);
            const next = await ask(P.luis, visit.id, [at(22, '10:00')], { movesId: move });
            const [ok, erasing] = await together(() => confirm(next, at(22, '10:00')), () => call('POST', '/v1/me/erasure', P.luis));
            assert.deepEqual([ok!.status, erasing!.status], [200, 200]);
            assert.deepEqual([await statusOf(move), await statusOf(next)], ['replaced', 'cancelled']);
            await call('POST', '/v1/me/erasure/cancel', P.luis);
        });
    } finally {
        close();
        await admin.end();
    }
}

/** The alert to the doctor an appointment is with, through the routes that book, move and cancel. */
export async function doctorAlertChecks(db: Db, check: Check): Promise<void> {
    const sent: AlertToSend[] = [];
    let works = true;
    const sender: AlertSender = { test: false, team: null, async deliver(a) { sent.push(a); return works ? { ok: true, test: false } : { ok: false, error: 'ghl_send_500' }; } };
    const many = () => rateLimiter(10_000, 60_000);
    const start = (opts: Parameters<typeof startApp>[1] = {}) => startApp(db, { sender, writeLimiter: many(), askLimiter: many(), ...opts });
    const app = await start();
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const LOPEZ = 'dr.lopez@clinica-demo.example';
    const RUIZ = 'dra.ruiz@consultorio-demo.example';
    /** The doctors' alerts since the last look, by address. */
    const told = () => sent.splice(0).filter((a) => a.reason === 'appointment_doctor').map((a) => a.to).sort();
    const opens = async (who: string) => { await app.call('GET', `/v1/listings/${L.juarez}/appointments`, who); };
    // A month no other check books in.
    const month = addMonths(dayIn(Date.now(), JZ), 9).slice(0, 7);
    const pool: Record<string, string[]> = {};
    for (const [ref, type] of [[L.lopez, TYPE.checkup], [L.ruiz, TYPE.checkup], [IMAGING, TYPE.xray]] as const) {
        const { days } = (await app.call('GET', `/v1/listings/${L.juarez}/booking/times?type=${type}&month=${month}&calendar=${ref}`, P.ana)).json as { days: { times: string[] }[] };
        pool[ref] = days.flatMap((d) => [d.times[0]!, d.times[4]!]).filter(Boolean);
    }
    /** Ana asks for the next open time with them; answered by `by`, unless nobody. */
    const book = async (ref: string, by: string | null = P.desk, on = app, movesId: string | null = null) => {
        const time = pool[ref]!.shift()!;
        const r = await on.call('POST', `/v1/listings/${L.juarez}/appointments`, P.ana,
            { displayName: 'Ana Prueba', clientId: randomUUID(), typeId: ref === IMAGING ? TYPE.xray : TYPE.checkup, calendar: ref, times: [time], ...(movesId ? { movesId } : {}) });
        assert.equal(r.status, 201, JSON.stringify(r.json));
        const id = r.json.appointment.id as string;
        if (by) assert.equal((await on.call('POST', `/v1/appointments/${id}/confirm`, by, { time })).status, 200);
        return id;
    };
    const cancel = (id: string, by: string, on = app) => on.call('POST', `/v1/appointments/${id}/cancel`, by, {});
    try {
        await app.call('POST', `/v1/listings/${L.ruiz}/alert-contacts`, P.ruiz, { channel: 'email', value: RUIZ });
        await opens(P.lopez);
        await opens(P.ruiz);
        await check('doctor alert: told when the front desk books them, not of the request; one stands until they look', async () => {
            const waiting = await book(L.lopez, null);
            assert.deepEqual(told(), [], 'a request is the clinic\'s to answer');
            await app.call('POST', `/v1/appointments/${waiting}/decline`, P.desk, {});
            assert.deepEqual(told(), [], 'nor is turning it down news to the doctor');
            await book(L.lopez);
            assert.deepEqual(told(), [LOPEZ]);
            await book(L.lopez);
            assert.deepEqual(told(), [], 'the one before still says it');
            await opens(P.desk);
            await opens(P.ruiz);
            await book(L.lopez);
            assert.deepEqual(told(), [], 'a colleague looking isn\'t the doctor looking');
            await opens(P.lopez);
            await book(L.lopez);
            assert.deepEqual(told(), [LOPEZ]);
            await admin.query(`update messaging.alerts set created_at = created_at - interval '61 minutes' where reason = 'appointment_doctor'`);
            await book(L.lopez);
            assert.deepEqual(told(), [LOPEZ], 'an hour later it is said again, looked or not');
        });
        await check('doctor alert: not about their own steps, nor for a department; a cancellation is told, whoever makes it', async () => {
            await opens(P.lopez);
            const own = await book(L.lopez, P.lopez);
            await book(IMAGING);
            assert.deepEqual(told(), []);
            assert.equal((await cancel(own, P.ana)).status, 200);
            assert.deepEqual(told(), [LOPEZ]);
            await opens(P.lopez);
            const other = await book(L.lopez, P.lopez);
            await cancel(other, P.desk);
            assert.deepEqual(told(), [LOPEZ]);
        });
        await check('doctor alert: moved from one doctor to another, both are told', async () => {
            await opens(P.lopez);
            const old = await book(L.lopez, P.lopez);
            told();
            await book(L.ruiz, P.desk, app, old);
            assert.deepEqual(told(), [LOPEZ, RUIZ]);
        });
        await check('doctor alert: one that couldn\'t be sent doesn\'t silence the next', async () => {
            await opens(P.ruiz);
            works = false;
            await book(L.ruiz);
            works = true;
            assert.deepEqual(told(), [RUIZ]);
            await book(L.ruiz);
            assert.deepEqual(told(), [RUIZ]);
        });
        await check('doctor alert: nobody who has no account to look with, or has left the clinic', async () => {
            await opens(P.lopez);
            for (const opts of [{ listings: { ...demoListings(), claimed: async (id: string) => id !== L.lopez } }, { doctors: { list: async () => [{ doctorId: L.ruiz, name: null }] } }]) {
                const id = await book(L.lopez, P.lopez);
                const site = await start(opts);
                try { assert.equal((await cancel(id, P.desk, site)).status, 200); } finally { site.close(); }
                assert.deepEqual(told(), []);
            }
        });
        await check('doctor alert: while our team is told instead, it goes there, once per step, without the doctor\'s or patient\'s name', async () => {
            const site = await start({ sender: { ...sender, team: 'equipo@medsociety-demo.example' } });
            try {
                await opens(P.lopez);
                sent.length = 0;
                const id = await book(L.lopez, P.desk, site);
                assert.deepEqual(sent.splice(0).map((a) => [a.reason, a.to, a.teamAbout ?? null]), [
                    ['appointment_patient', 'equipo@medsociety-demo.example', L.juarez], ['appointment_clinic', 'ana.prueba@pacientes-demo.example', null],
                    ['appointment_doctor', 'equipo@medsociety-demo.example', L.juarez]]);
                await opens(P.lopez);
                await cancel(id, P.ana, site);
                assert.deepEqual(sent.splice(0).map((a) => a.reason), ['appointment_patient'], 'one e-mail about one step');
            } finally { site.close(); }
        });
        await check('doctor alert: asking for deletion tells each doctor once', async () => {
            await opens(P.lopez);
            await opens(P.ruiz);
            for (const ref of [L.lopez, L.ruiz]) for (let i = 0; i < 2; i++) await book(ref);
            await opens(P.lopez);
            await opens(P.ruiz);
            told();
            await app.call('POST', '/v1/me/erasure', P.ana);
            assert.deepEqual(told(), [LOPEZ, RUIZ]);
            await app.call('POST', '/v1/me/erasure/cancel', P.ana);
            // Another check counts hers.
            await admin.query(`delete from messaging.erasure_requests where user_id = $1`, [P.ana]);
            await admin.query(`delete from messaging.audit_log where actor_user_id = $1 and action like 'patient.erasure%'`, [P.ana]);
        });
        await check('doctor alert: it is on the doctor\'s own alert list, and nowhere on another doctor\'s', async () => {
            // No address: one that went to our team in their place.
            const reasons = async (who: string, id: string) => ((await app.call('GET', `/v1/listings/${id}/alerts`, who)).json.recent as { reason: string; to: string | null }[]).filter((a) => a.reason === 'appointment_doctor' && a.to !== null).map((a) => a.to);
            assert.deepEqual([...new Set(await reasons(P.lopez, L.lopez))], [LOPEZ]);
            assert.deepEqual([...new Set(await reasons(P.ruiz, L.ruiz))], [RUIZ]);
            assert.deepEqual(await reasons(P.desk, L.juarez), [], 'nor on the front desk\'s, with a doctor\'s address');
        });
    } finally {
        app.close();
        await admin.end();
    }
}

/** What GHL is handed when a clinic confirms, through the real route and the real sender; and the number, on every side. */
export async function confirmationChecks(db: Db, check: Check): Promise<void> {
    const mails: { subject: string; html: string }[] = [];
    const sender = ghlSender({
        token: 't', locationId: 'l', siteUrl: 'https://medsociety.one', demo: false, testEmail: null, testPhone: null, whatsappTemplate: null, teamEmail: 'team@medsociety-demo.example',
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
            if (String(url).endsWith('/contacts/upsert')) return new Response(JSON.stringify({ contact: { id: JSON.parse(String(init!.body)).email } }), { status: 200 });
            const body = JSON.parse(String(init!.body));
            if (body.contactId === ANA) mails.push(body);
            return new Response('{}', { status: 201 });
        }) as typeof fetch,
    });
    const many = () => rateLimiter(10_000, 60_000);
    let about: ReturnType<typeof demoListings>['about'] = demoListings().about;
    const { call, close } = await startApp(db, { sender, writeLimiter: many(), askLimiter: many(), listings: { ...demoListings(), about: (id) => about(id) } });
    const admin = new pg.Pool({ connectionString: 'postgres://postgres:localdev@127.0.0.1:54340/messaging', max: 1 });
    const ANA = (await admin.query<{ value: string }>(`select value from messaging.alert_contacts where owner_kind = 'patient' and owner_id = $1`, [P.ana])).rows[0]!.value;
    const agree = (version: string, language: string, kind = 'given') => admin.query('insert into messaging.consents (user_id, kind, notice_version, language) values ($1, $2, $3, $4)', [P.ana, kind, version, language]);
    const month = addMonths(dayIn(Date.now(), JZ), 10).slice(0, 7);
    const pool: Record<string, string[]> = {};
    for (const [ref, type] of [[L.lopez, TYPE.checkup], [IMAGING, TYPE.xray]] as const) {
        const { days } = (await call('GET', `/v1/listings/${L.juarez}/booking/times?type=${type}&month=${month}&calendar=${ref}`, P.ana)).json as { days: { times: string[] }[] };
        pool[ref] = days.flatMap((d) => d.times.slice(0, 1));
    }
    const NUMBER = /^[2-9B-DF-HJKMNP-TV-Z]{4}-[2-9B-DF-HJKMNP-TV-Z]{4}$/;
    const ask = async (ref: string, movesId: string | null = null) => {
        const time = pool[ref]!.shift()!;
        const r = await call('POST', `/v1/listings/${L.juarez}/appointments`, P.ana,
            { displayName: 'Ana Prueba', clientId: randomUUID(), typeId: ref === IMAGING ? TYPE.xray : TYPE.checkup, calendar: ref, times: [time], ...(movesId ? { movesId } : {}) });
        assert.equal(r.status, 201, JSON.stringify(r.json));
        assert.equal(r.json.appointment.number, null, 'a request has none yet');
        return { id: r.json.appointment.id as string, time };
    };
    const book = async (ref: string, movesId: string | null = null) => {
        const { id, time } = await ask(ref, movesId);
        mails.length = 0;
        const r = await call('POST', `/v1/appointments/${id}/confirm`, P.desk, { time });
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.match(r.json.appointment.number, NUMBER);
        assert.equal(mails.length, 1, 'one e-mail to the patient');
        return { id, time, number: r.json.appointment.number as string, mail: mails[0]! };
    };
    /** The e-mail that says only that there is news. */
    const short = alertEmail('appointment_clinic', 'https://medsociety.one/appointments');
    try {
        await check('confirmation: the e-mail has the number, the time, the place and the doctor, never what it is for nor whose it is', async () => {
            await agree('2026-12-31', 'en');
            const { mail, number, time } = await book(L.lopez);
            const day = new Date(time).toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: JZ });
            for (const words of [number, day, '(Juárez time)', 'Clínica Demo Juárez', 'Av. Ejemplo 100, Ciudad Juárez', 'López', 'href="https://medsociety.one/appointments"']) assert.ok(mail.html.includes(words), words);
            assert.ok(mail.subject.endsWith(number));
            assert.ok(!/check-?up|consult|Ana|Prueba/i.test(mail.subject + mail.html));
        });
        await check('confirmation: a department isn\'t named, and it comes in the language she agreed in', async () => {
            await agree('2026-12-31', 'es');
            const { mail } = await book(IMAGING);
            assert.ok(mail.subject.startsWith('Tu cita está confirmada'));
            assert.ok(!/imagen|imaging|x-ray|rayos|radiograf/i.test(mail.html), 'its name says what it is for');
        });
        await check('confirmation: moved to another time, the same number and it says so; the clinic and the patient find it by that number', async () => {
            const first = await book(L.lopez);
            const next = await book(L.lopez, first.id);
            assert.equal(next.number, first.number);
            assert.ok(next.mail.html.includes('Reemplaza al que tenías') && !first.mail.html.includes('Reemplaza'));
            const find = async (q: string, who = P.desk) => (await call('GET', `/v1/listings/${L.juarez}/appointments/find`, who, undefined, { 'x-search': encodeURIComponent(q) }));
            for (const typed of [first.number, first.number.toLowerCase().replace('-', ''), ` ${first.number.replace('-', ' ')}`]) {
                assert.deepEqual((await find(typed)).json.booked.map((a: { id: string }) => a.id), [next.id], typed);
            }
            for (const typed of [first.number.slice(0, 3), '2222-2222', '____-____', '%']) assert.deepEqual((await find(typed)).json.booked, [], typed);
            assert.equal((await find(first.number, P.tijuana)).status, 403, 'a number opens nothing');
            const mine = (await call('GET', '/v1/me/appointments', P.ana)).json.appointments as { id: string; number: string }[];
            assert.equal(mine.find((a) => a.id === next.id)!.number, first.number);
            // Cancelled: only that there is news.
            mails.length = 0;
            await call('POST', `/v1/appointments/${next.id}/cancel`, P.desk, {});
            assert.deepEqual(mails.map((m) => m.html), [short.html]);
        });
        await check('confirmation: whoever agreed only to the notice before, or took it back, gets the e-mail that says only there is news', async () => {
            // The week the site goes out: the notice before still counts for asking.
            await admin.query(`update messaging.privacy_notices set only_from = now() + interval '1 day' where version = '2026-12-31'`);
            await agree('2026-12-30', 'en');
            assert.equal((await book(L.lopez)).mail.html, short.html);
            const { id, time } = await ask(L.lopez);
            await agree('2026-12-31', 'en', 'withdrawn');
            mails.length = 0;
            assert.equal((await call('POST', `/v1/appointments/${id}/confirm`, P.desk, { time })).status, 200);
            assert.deepEqual(mails.map((m) => m.html), [short.html]);
        });
        await check('confirmation: when the clinic\'s address can\'t be read, she is still told', async () => {
            await agree('2026-12-31', 'en');
            for (const broken of [async () => { throw unavailable('Supabase', 'down'); }, async () => null]) {
                about = broken;
                assert.equal((await book(L.lopez)).mail.html, short.html);
            }
        });
    } finally {
        close();
        await admin.query(`update messaging.privacy_notices set only_from = '-infinity' where version = '2026-12-31'`);
        await admin.query(`delete from messaging.consents where user_id = $1 and id > (select min(id) from messaging.consents where user_id = $1)`, [P.ana]);
        await admin.end();
    }
}
