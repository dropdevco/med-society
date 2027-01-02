// Self-test for what a clinic sets up for appointments, second version: through the endpoints the screens use
// (setup-routes.ts). The rules one person at a time are in messaging/db/test/exercise.sql ("setup: ...").
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { withContext, type Db } from './db.js';
import type { ClinicDoctor } from './doctors.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';
import { addDays } from './slots.js';

const ADMIN = 'postgres://postgres:localdev@127.0.0.1:54340/messaging';
const daily = (from: number, to: number) => [1, 2, 3, 4, 5, 6, 7].map((w) => [w, from, to]);

export async function setupChecks(db: Db, check: Check): Promise<void> {
    const admin = new pg.Pool({ connectionString: ADMIN, max: 2 });
    const rows = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await admin.query<T>(sql, params)).rows;
    let doctors: ClinicDoctor[] = [{ doctorId: L.lopez, name: null }, { doctorId: L.ruiz, name: null }];
    const app = await startApp(db, { doctors: { list: async (id) => (id === L.juarez ? doctors : []) } });
    const base = `/v1/listings/${L.juarez}/setup`;
    const get = async (who: string, path = '') => (await app.call('GET', `${base}${path}`, who)).json;
    const person = (who: string, calendar: string) => get(who, `/people/${calendar}`);
    const service = (over: Record<string, unknown> = {}) => ({ id: randomUUID(), stamp: null, kind: 'checkup', name: null, minutes: 30, gapMinutes: 0, needsAppointment: true, note: null, people: [L.lopez], ...over });
    /** That person's hours for a service, over what is there now. */
    async function hours(who: string, calendar: string, id: string, value: unknown, stamp?: string) {
        const seen = stamp ?? (await person(who, calendar)).services.find((s: { id: string }) => s.id === id).stamp;
        return app.call('POST', `${base}/people/${calendar}/hours`, who, { service: id, stamp: seen, hours: value });
    }
    const openings = async (calendar: string) => (await rows<{ day: string; minutes: number[] }>('select day::text, minutes from messaging.openings where provider_id = $1 and calendar_id = $2 order by day', [L.juarez, calendar]));
    /** What is ready is what would be worked out again now. */
    async function sound() {
        const [r] = await rows<{ wrong: number }>(`with again as (select c.provider_id, f.service_id, c.calendar_id, f.day, f.minutes from messaging.calendars c join messaging.schedules s using (provider_id)
                cross join lateral messaging.free_starts(c.provider_id, c.calendar_id, (now() at time zone s.time_zone)::date, s.built_to) f)
            select count(*)::int as wrong from ((table again except table messaging.openings) union all (table messaging.openings except table again)) x`);
        assert.equal(r!.wrong, 0);
    }
    const checkup = service();

    try {
        await check('setup: only the clinic\'s own people; nobody signed in, a patient or another clinic reads or changes nothing', async () => {
            const body = service();
            for (const [who, status] of [[undefined, 401], [P.ana, 403], [P.tijuana, 403]] as const) {
                assert.equal((await app.call('GET', base, who)).status, status);
                assert.equal((await app.call('GET', `${base}/people/${L.lopez}`, who)).status, status);
                assert.equal((await app.call('POST', `${base}/services`, who, body)).status, status);
                assert.equal((await app.call('POST', `${base}/booked`, who, { calendar: null, services: null, from: '2027-01-01', to: '2027-01-01' })).status, status);
            }
            assert.equal((await rows('select 1 from messaging.schedules')).length, 0);
        });
        await check('setup: a clinic starts with its doctors, nothing offered and closed to patients; opens when it says so', async () => {
            const s = await get(P.desk);
            assert.deepEqual([s.taking, s.all, s.services, s.does, s.people.map((p: { id: string }) => p.id).sort()], [false, true, [], [], [L.lopez, L.ruiz].sort()]);
            const r = await app.call('POST', `${base}/online`, P.desk, { taking: true, noticeDays: 2, monthsAhead: 6 });
            assert.deepEqual([r.status, r.json.taking, r.json.noticeDays, r.json.monthsAhead], [200, true, 2, 6]);
            assert.equal((await app.call('POST', `${base}/online`, P.lopez, { taking: false, noticeDays: 2, monthsAhead: 6 })).status, 403);
            for (const bad of [{ noticeDays: 61 }, { monthsAhead: 0 }, { taking: 'yes' }]) assert.equal((await app.call('POST', `${base}/online`, P.desk, { taking: true, noticeDays: 2, monthsAhead: 6, ...bad })).status, 400);
        });
        await check('setup: a service, then a doctor\'s hours for it: a year of times at once, as typed, a gap included', async () => {
            const made = await app.call('POST', `${base}/services`, P.desk, checkup);
            assert.equal(made.status, 200, JSON.stringify(made.json));
            assert.deepEqual(made.json.does, [{ service: checkup.id, calendar: L.lopez, week: [] }]);
            const week = [1, 2, 3, 4, 5].flatMap((w) => [[w, 480, 720], [w, 780, 1020]]);
            const r = await hours(P.lopez, L.lopez, checkup.id, { week, dates: [], closed: [] });
            assert.deepEqual([r.status, r.json.outside], [200, 0]);
            const mine = r.json.person.services[0];
            assert.deepEqual([mine.does, mine.week, mine.dates], [true, week, []]);
            const ready = await openings(L.lopez);
            assert.ok(ready.length > 250 && ready.every((o) => o.minutes.includes(480) && !o.minutes.includes(720) && o.minutes.includes(780)));
            await sound();
        });
        await check('setup: one week only: a date with hours of its own, and one closed for that service', async () => {
            const { today } = await get(P.desk);
            let day = addDays(today, 7);
            while (new Date(`${day}T12:00:00Z`).getUTCDay() !== 1) day = addDays(day, 1);
            const before = (await person(P.desk, L.lopez)).services[0];
            const r = await hours(P.desk, L.lopez, checkup.id, { week: before.week, dates: [[day, 600, 660]], closed: [addDays(day, 1)] });
            assert.equal(r.status, 200, JSON.stringify(r.json));
            assert.deepEqual(r.json.person.services[0].dates, [[day, 600, 660]]);
            assert.deepEqual(r.json.person.daysOff.map((f: Record<string, unknown>) => [f.from, f.to, f.services, f.everyone]), [[addDays(day, 1), addDays(day, 1), [checkup.id], false]]);
            const ready = new Map((await openings(L.lopez)).map((o) => [o.day, o.minutes]));
            assert.deepEqual([ready.get(day), ready.get(addDays(day, 1)), ready.get(addDays(day, 7))![0]], [[600, 630], undefined, 480]);
            // Back to how it was, as Undo sends it.
            const back = await hours(P.desk, L.lopez, checkup.id, { week: before.week, dates: [], closed: [] });
            assert.deepEqual([back.json.person.services[0].stamp, back.json.person.daysOff], [before.stamp, []]);
            await sound();
        });
        await check('setup: a doctor sees and changes their own hours only, and adds a service for the clinic that starts with them', async () => {
            await app.call('POST', `${base}/services`, P.desk, { ...checkup, stamp: (await get(P.desk)).services[0].stamp, people: [L.lopez, L.ruiz] });
            const hers = await get(P.ruiz);
            assert.deepEqual([hers.all, hers.people.map((p: { id: string }) => p.id), hers.does.map((d: { calendar: string }) => d.calendar), hers.services[0].people], [false, [L.ruiz], [L.ruiz], 2]);
            assert.equal((await app.call('GET', `${base}/people/${L.lopez}`, P.ruiz)).status, 403);
            const his = (await person(P.desk, L.lopez)).services[0];
            assert.equal((await hours(P.ruiz, L.lopez, checkup.id, { week: [], dates: [], closed: [] }, his.stamp)).status, 403);
            const own = service({ kind: 'other', name: 'Crioterapia', minutes: 15, people: [L.ruiz] });
            assert.equal((await app.call('POST', `${base}/services`, P.ruiz, { ...own, people: [L.lopez] })).status, 403);
            const made = await app.call('POST', `${base}/services`, P.ruiz, own);
            assert.deepEqual([made.status, made.json.services.map((s: { name: string | null }) => s.name)], [200, [null, 'Crioterapia']]);
            assert.equal((await app.call('POST', `${base}/services`, P.ruiz, { ...own, stamp: made.json.services[1].stamp, minutes: 45 })).status, 403);
            assert.equal((await app.call('POST', `${base}/services/${own.id}/remove`, P.ruiz, { stamp: made.json.services[1].stamp })).status, 403);
            assert.equal((await app.call('POST', `${base}/services/${own.id}/remove`, P.desk, { stamp: made.json.services[1].stamp })).json.services.length, 1);
        });
        await check('setup: two people with the same hours open: the second save is refused and changes nothing', async () => {
            const { stamp } = (await person(P.desk, L.ruiz)).services[0];
            const both = await Promise.all([hours(P.desk, L.ruiz, checkup.id, { week: daily(540, 600), dates: [], closed: [] }, stamp), hours(P.ruiz, L.ruiz, checkup.id, { week: daily(600, 660), dates: [], closed: [] }, stamp)]);
            assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
            assert.equal(both.find((r) => r.status === 409)!.json.error, 'settings_changed');
            const kept = both.find((r) => r.status === 200)!.json.person.services[0].week;
            assert.deepEqual((await person(P.ruiz, L.ruiz)).services[0].week, kept);
        });
        await check('setup: days off: one person\'s by themself, everyone\'s by the team; how many are booked then is a number', async () => {
            const { today } = await get(P.desk);
            const [from, to] = [addDays(today, 10), addDays(today, 12)];
            await hours(P.desk, L.ruiz, checkup.id, { week: daily(540, 600), dates: [], closed: [] });
            const desk = { userId: P.desk, providerIds: [L.juarez], doctorLinks: [], source: 'demo' as const, name: null, email: null };
            await withContext(db, desk, async (tx) => {
                const patient = (await tx.query<{ id: string }>(`select messaging.add_patient($1, 'Inventada Prueba', null, null, null, $2) as id`, [L.juarez, randomUUID()])).rows[0]!.id;
                await tx.query(`select messaging.book_visit($1, $2, $3, $4, ($5::date + time '09:30') at time zone 'America/Denver', $6)`, [L.juarez, patient, checkup.id, L.ruiz, to, randomUUID()]);
            });
            const days = { calendar: L.ruiz, services: null, from, to };
            assert.deepEqual((await app.call('POST', `${base}/booked`, P.ruiz, days)).json, { booked: 1 });
            assert.deepEqual((await app.call('POST', `${base}/booked`, P.ruiz, { ...days, to: addDays(to, -1) })).json, { booked: 0 });
            assert.equal((await app.call('POST', `${base}/booked`, P.lopez, days)).status, 403);
            assert.equal((await app.call('POST', `${base}/people/${L.ruiz}/days-off`, P.ruiz, { ...days, calendar: null })).status, 403);
            const off = await app.call('POST', `${base}/people/${L.ruiz}/days-off`, P.ruiz, days);
            assert.equal(off.status, 200, JSON.stringify(off.json));
            assert.ok(!(await openings(L.ruiz)).some((o) => o.day >= from && o.day <= to));
            const all = await app.call('POST', `${base}/people/${L.ruiz}/days-off`, P.desk, { calendar: null, services: [checkup.id], from: addDays(to, 3), to: addDays(to, 3) });
            assert.deepEqual(all.json.person.daysOff.map((f: { everyone: boolean }) => f.everyone), [false, true]);
            assert.equal((await person(P.desk, L.lopez)).daysOff.length, 1, 'everyone\'s is Dr. López\'s too');
            assert.equal((await app.call('POST', `${base}/people/${L.ruiz}/days-off/remove`, P.ruiz, { id: all.json.id })).status, 403);
            for (const id of [off.json.id, all.json.id]) assert.equal((await app.call('POST', `${base}/people/${L.ruiz}/days-off/remove`, P.desk, { id })).status, 200);
            await sound();
        });
        await check('setup: shorter hours leave who is booked where they are, and say how many; what makes no sense is refused', async () => {
            assert.equal((await hours(P.ruiz, L.ruiz, checkup.id, { week: daily(540, 570), dates: [], closed: [] })).json.outside, 1);
            assert.equal((await rows(`select 1 from messaging.visits where status = 'confirmed'`)).length, 1);
            for (const bad of [{ week: [[1, 600, 540]] }, { week: [[0, 540, 600]] }, { week: [[1, 540, 600], [1, 570, 700]] }, { week: [[1, 540, 1441]] }, { week: [[1, 540.5, 600]] }, { dates: [['2027-02-30', 540, 600]] }, { closed: ['soon'] }, { week: 'always' }]) {
                assert.equal((await hours(P.ruiz, L.ruiz, checkup.id, { week: [], dates: [], closed: [], ...bad })).status, 400, JSON.stringify(bad));
            }
            for (const bad of [{ kind: 'magic' }, { kind: 'other' }, { minutes: 4 }, { gapMinutes: 121 }, { name: '' }, { people: 'all' }, { stamp: 'x' }, { name: 'a'.repeat(81) }]) {
                assert.equal((await app.call('POST', `${base}/services`, P.desk, service({ kind: 'xray', ...bad }))).status, 400, JSON.stringify(bad));
            }
            const twin = await app.call('POST', `${base}/services`, P.desk, service());
            assert.deepEqual([twin.status, twin.json.field], [400, 'same_name']);
        });
        await check('setup: a doctor who leaves the clinic is out at the next look, and can\'t be given hours', async () => {
            const { stamp } = (await person(P.desk, L.ruiz)).services[0];
            doctors = [{ doctorId: L.lopez, name: null }];
            assert.equal((await hours(P.desk, L.ruiz, checkup.id, { week: daily(540, 600), dates: [], closed: [] }, stamp)).status, 409);
            // Refused, so nothing of that step stayed; the next look takes her out.
            assert.deepEqual((await get(P.desk)).people.map((p: { id: string }) => p.id), [L.lopez]);
            assert.equal((await openings(L.ruiz)).length, 0);
            doctors = [{ doctorId: L.lopez, name: null }, { doctorId: L.ruiz, name: null }];
            assert.ok((await get(P.desk)).people.length === 2 && (await openings(L.ruiz)).length > 300);
        });
        await check('setup: hours, the service and days off change while ten people book: nobody is stuck, and what is free is right', async () => {
            const desk = { userId: P.desk, providerIds: [L.juarez], doctorLinks: [], source: 'demo' as const, name: null, email: null };
            await hours(P.desk, L.ruiz, checkup.id, { week: daily(480, 1080), dates: [], closed: [] });
            const patient = (await rows<{ id: string }>('select id from messaging.patients where provider_id = $1 limit 1', [L.juarez]))[0]!.id;
            const { today } = await get(P.desk);
            const odd: string[] = [];
            let on = true;
            let booked = 0;
            const people = Array.from({ length: 10 }, async () => {
                while (on) {
                    try {
                        await withContext(db, desk, (tx) => tx.query(`select messaging.book_visit($1, $2, $3, null, ($4::date + make_interval(mins => $5)) at time zone 'America/Denver', $6)`,
                            [L.juarez, patient, checkup.id, addDays(today, 20 + Math.floor(Math.random() * 5)), 480 + 5 * Math.floor(Math.random() * 120), randomUUID()]));
                        booked += 1;
                    } catch (err) {
                        const { code } = err as { code?: string };
                        if (!['23P01', '22023', '55000'].includes(code ?? '')) odd.push(code ?? String(err));
                    }
                }
            });
            try {
                for (let i = 0; i < 12; i += 1) {
                    const s = (await get(P.desk)).services[0];
                    const answers = await Promise.all([
                        hours(P.desk, L.ruiz, checkup.id, { week: daily(480 + 30 * (i % 3), 1080), dates: [], closed: [] }),
                        hours(P.lopez, L.lopez, checkup.id, { week: daily(540, 900 + 30 * (i % 3)), dates: [], closed: [] }),
                        app.call('POST', `${base}/services`, P.desk, { ...checkup, stamp: s.stamp, minutes: 20 + 10 * (i % 3), people: [L.lopez, L.ruiz] }),
                        app.call('POST', `${base}/people/${L.lopez}/days-off`, P.desk, { calendar: null, services: null, from: addDays(today, 21), to: addDays(today, 21) }),
                    ]);
                    odd.push(...answers.filter((a) => a.status !== 200).map((a) => `${a.status} ${JSON.stringify(a.json)}`));
                    const undone = await app.call('POST', `${base}/people/${L.lopez}/days-off/remove`, P.desk, { id: answers[3].json.id });
                    if (undone.status !== 200) odd.push(`remove ${undone.status}`);
                }
            } finally { on = false; await Promise.all(people); }
            assert.deepEqual(odd, []);
            assert.ok(booked > 50, `${booked} booked`);
            assert.equal((await rows('select 1 from messaging.held_time a join messaging.held_time b on a.calendar_id = b.calendar_id and a.visit_id < b.visit_id and a.during && b.during')).length, 0);
            await sound();
        });
        await check('setup: a clinic of 100 doctors: its first look, a service of all of them made longer, and closing for a week', async () => {
            await rows('delete from messaging.patients where provider_id = $1', [L.juarez]);
            await rows('delete from messaging.schedules where provider_id = $1', [L.juarez]);
            doctors = Array.from({ length: 100 }, () => ({ doctorId: randomUUID(), name: null }));
            const people = doctors.map((d) => d.doctorId);
            const took: Record<string, number> = {};
            const timed = async <T extends { status: number }>(what: string, ask: () => Promise<T>) => { const t = Date.now(); const r = await ask(); took[what] = Date.now() - t; assert.equal(r.status, 200, what); return r; };
            await timed('first look', () => app.call('GET', base, P.desk));
            const made = await timed('a service with all', () => app.call('POST', `${base}/services`, P.desk, { ...checkup, people }));
            await rows(`insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute) select $1, $2, d, w, 480, 1080 from unnest($3::uuid[]) d, generate_series(1, 5) w`, [L.juarez, checkup.id, people]);
            await timed('longer', () => app.call('POST', `${base}/services`, P.desk, { ...checkup, stamp: made.json.services[0].stamp, minutes: 45, people }));
            await timed('one doctor\'s hours', () => hours(P.desk, people[0]!, checkup.id, { week: daily(480, 1000), dates: [], closed: [] }));
            const { today } = (await timed('read', () => app.call('GET', base, P.desk))).json;
            const off = await timed('closed for a week', () => app.call('POST', `${base}/people/${people[0]}/days-off`, P.desk, { calendar: null, services: null, from: addDays(today, 30), to: addDays(today, 36) }));
            await timed('open again', () => app.call('POST', `${base}/people/${people[0]}/days-off/remove`, P.desk, { id: off.json.id }));
            if (process.env.TIMES) console.log(took);
            assert.ok(Object.values(took).every((ms) => ms < 8_000), JSON.stringify(took));
            await sound();
        });
    } finally {
        app.close();
        // Nothing of it stays for the checks after.
        await rows('delete from messaging.patients where provider_id = $1', [L.juarez]);
        await rows('delete from messaging.schedules where provider_id = $1', [L.juarez]);
        await rows('delete from messaging.visit_steps');
        await admin.end();
    }
}
