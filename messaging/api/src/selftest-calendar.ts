// Self-test for the clinic's calendar, second version: through the endpoints its screens use (visit-routes.ts).
// The rules one person at a time are in messaging/db/test/exercise.sql ("calendar: ...").
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { withContext, type Db } from './db.js';
import { seal, sealedFor, type CalendarSource, type Span } from './google-calendar.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';
import { addDays, momentIn, wallTime } from './slots.js';

const ADMIN = 'postgres://postgres:localdev@127.0.0.1:54340/messaging';
const ZONE = 'America/Denver';
const KEY = Buffer.alloc(32, 5);

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function calendarChecks(db: Db, check: Check): Promise<void> {
    const admin = new pg.Pool({ connectionString: ADMIN, max: 2 });
    const rows = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await admin.query<T>(sql, params)).rows;
    /** What "Google" says Dr. López is busy with. */
    let busy: Span[] = [];
    let down = false;
    const source: CalendarSource = {
        invented: false, connectUrl: () => '', connect: async () => '', calendars: async () => [], forget: async () => undefined,
        busy: async (_t, ids) => { if (down) throw new Error('down'); return new Map(ids.map((id) => [id, busy])); },
    };
    /** Who works at the clinic, as Supabase has it. */
    let works = [L.lopez, L.ruiz];
    /** Another source forgets what the last one answered. */
    const start = () => startApp(db, { doctors: { list: async (id) => (id === L.juarez ? works.map((doctorId) => ({ doctorId, name: null })) : []) }, calendars: { source: { ...source }, key: KEY } });
    let app = await start();
    const base = `/v1/listings/${L.juarez}`;
    const ask = (who: string | undefined, method: string, path: string, body?: unknown, search?: string) => app.call(method, `${base}${path}`, who, body, search ? { 'x-search': encodeURIComponent(search) } : {});
    async function get(who: string, path: string, search?: string): Promise<any> {
        const r = await ask(who, 'GET', path, undefined, search);
        assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.json)}`);
        return r.json;
    }
    const [checkup, xray] = [randomUUID(), randomUUID()];
    const today = wallTime(Date.now(), ZONE).day;
    const day = (n: number) => addDays(today, n);
    const patient = (name: string, over: Record<string, unknown> = {}) => ({ name, phone: '656 555 0101', email: null, born: null, ...over });
    const booking = (n: number, minute: number, who: unknown, over: Record<string, unknown> = {}) => ({ client: randomUUID(), service: checkup, calendar: L.lopez, day: day(n), minute, patient: who, ...over });
    const book = (who: string, body: unknown) => ask(who, 'POST', '/visits', body);
    async function booked(n: number, minute: number, who: unknown, over: Record<string, unknown> = {}): Promise<any> {
        const r = await book(P.desk, booking(n, minute, who, over));
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.ok(r.json.visit, JSON.stringify(r.json));
        return r.json.visit;
    }
    /** As if it had been that many days ago. */
    const past = async (id: string, days: number) => {
        await rows('delete from messaging.held_time where visit_id = $1', [id]);
        await rows(`update messaging.visits set starts_at = now() - make_interval(days => $2) where id = $1`, [id, days]);
        await rows('select messaging.build_openings(provider_id, calendar_id, current_date - 1, built_to) from messaging.calendars join messaging.schedules using (provider_id) where provider_id = $1', [L.juarez]);
    };
    /** A patient's own request, as their page will make it. */
    const request = (user: string, choices: { n: number; minute: number; calendar?: string }[], moves: string | null = null) =>
        withContext(db, { userId: user, providerIds: [], doctorLinks: [], source: 'demo', name: null, email: null }, async (tx) => (await tx.query<{ r: { id: string } }>('select messaging.ask_visit($1, $2, $3, $4, $5, $6) as r', [L.juarez, checkup,
            JSON.stringify(choices.map((c) => ({ at: new Date(momentIn(day(c.n), `${String(Math.floor(c.minute / 60)).padStart(2, '0')}:${String(c.minute % 60).padStart(2, '0')}`, ZONE)!), calendar: c.calendar ?? null }))), moves, 'Ana Prueba', randomUUID()])).rows[0]!.r.id);
    const openOn = async (who: string, n: number, calendar: string): Promise<number[]> => (await get(who, `/calendar?from=${day(n)}&days=1`)).open.filter((o: any[]) => o[0] === calendar && o[1] === checkup).flatMap((o: any[]) => o[3]);

    try {
        await rows(`insert into messaging.schedules (provider_id, time_zone, taking, built_to) values ($1, $2, true, current_date + 365)`, [L.juarez, ZONE]);
        await rows(`insert into messaging.calendars (provider_id, calendar_id, kind) select $1, d, 'doctor' from unnest($2::uuid[]) d`, [L.juarez, [L.lopez, L.ruiz]]);
        await rows(`insert into messaging.services (id, provider_id, kind, minutes, position) values ($1, $3, 'checkup', 30, 0), ($2, $3, 'xray', 60, 1)`, [checkup, xray, L.juarez]);
        await rows(`insert into messaging.service_calendars (provider_id, service_id, calendar_id) values ($1, $2, $4), ($1, $2, $5), ($1, $3, $5)`, [L.juarez, checkup, xray, L.lopez, L.ruiz]);
        await rows(`insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute)
                    select d.provider_id, d.service_id, d.calendar_id, w, 540, case when d.calendar_id = $2 then 720 else 660 end from messaging.service_calendars d, generate_series(1, 7) w where d.provider_id = $1`, [L.juarez, L.lopez]);
        await rows('select messaging.build_openings(provider_id, calendar_id, current_date - 1, built_to) from messaging.calendars join messaging.schedules using (provider_id) where provider_id = $1', [L.juarez]);
        await rows(`insert into messaging.consents (user_id, kind, notice_version, language) values ($1, 'given', '2026-12-31', 'en') on conflict do nothing`, [P.ana]);

        await check('calendar: only the clinic\'s own people; nobody signed in, a patient or another clinic reads or changes nothing', async () => {
            const some = randomUUID();
            const paths = ['/calendar?from=2027-01-04', '/calendar/week?from=2027-01-04', '/calendar/month?month=2027-01', `/calendar/times?month=2027-01&service=${checkup}`, `/calendar/next?service=${checkup}`, '/visits/requests', '/visits/history', `/visits/${some}`, `/visits/${some}/free`];
            const posts = ['', `/${some}/confirm`, `/${some}/decline`, `/${some}/move`, `/${some}/cancel`, `/${some}/no-show`, `/${some}/let-go`];
            for (const [who, status] of [[undefined, 401], [P.ana, 403], [P.tijuana, 403]] as const) {
                for (const p of paths) assert.equal((await ask(who, 'GET', p)).status, status, p);
                for (const p of ['/visits/find', '/visits/patients']) assert.equal((await ask(who, 'GET', p, undefined, 'ana')).status, status, p);
                for (const p of posts) assert.equal((await ask(who, 'POST', `/visits${p}`, {})).status, status, p);
            }
        });

        let first: any;
        await check('calendar: booked from a slot, it is on the calendar with its number, and its time is gone', async () => {
            assert.deepEqual(await openOn(P.desk, 7, L.lopez), [540, 570, 600, 630, 660, 690]);
            first = await booked(7, 600, patient('Rosa Inventada', { born: '1980-02-01', email: 'Rosa@Mail.example' }));
            assert.match(first.number, /^[2-9B-Z]{4}-[2-9B-Z]{4}$/);
            assert.deepEqual([first.gapMinutes, first.day, first.minute, first.calendar, first.status, first.patient, first.phone, first.born, first.begun, first.connected, first.offered], [0, day(7), 600, L.lopez, 'confirmed', 'Rosa Inventada', '656 555 0101', '1980-02-01', false, false, true]);
            assert.deepEqual(await openOn(P.desk, 7, L.lopez), [540, 570, 630, 660, 690]);
            const c = await get(P.desk, `/calendar?from=${day(7)}&days=2`);
            assert.deepEqual(c.visits.map((v: any) => [v.id, v.day, v.minute, v.patient]), [[first.id, day(7), 600, 'Rosa Inventada']]);
            assert.deepEqual(c.hours.filter((h: any[]) => h[0] === L.lopez), [[L.lopez, checkup, day(7), 540, 720], [L.lopez, checkup, day(8), 540, 720]]);
            assert.equal((await book(P.desk, booking(7, 600, { id: first.patientId }))).json.error, 'time_taken');
            assert.equal((await book(P.desk, booking(7, 605, { id: first.patientId }))).json.error, 'time_taken', 'nor one that overlaps');
            assert.equal((await book(P.desk, booking(7, 1000, { id: first.patientId }))).json.error, 'time_taken', 'nor outside their hours');
        });
        await check('calendar: sent twice, one is booked and the same one answered', async () => {
            const body = booking(7, 540, patient('Dos Veces'));
            const [a, b] = [await book(P.desk, body), await book(P.desk, body)];
            assert.deepEqual([a.status, b.status, a.json.visit.id === b.json.visit.id, (await rows(`select 1 from messaging.patients where name = 'Dos Veces'`)).length], [200, 200, true, 1]);
            // Its answer was lost, and something else was chosen before sending it again: the first one stands, and that is said.
            assert.equal(b.json.already, undefined);
            for (const over of [{ minute: 570 }, { calendar: L.ruiz }, { day: day(8) }, { patient: patient('Otro Nombre') }, { patient: patient('Dos Veces', { phone: '656 555 0999' }) }, { patient: { id: first.patientId } }]) {
                const r = await book(P.desk, { ...body, ...over });
                assert.deepEqual([r.status, r.json.already, r.json.visit?.id, r.json.visit?.minute], [200, true, a.json.visit.id, 540], JSON.stringify(over));
            }
            assert.deepEqual([(await rows(`select 1 from messaging.patients where name = 'Otro Nombre'`)).length, (await openOn(P.desk, 7, L.lopez)).includes(570)], [0, true]);
            await ask(P.desk, 'POST', `/visits/${a.json.visit.id}/cancel`, {});
            const late = await book(P.desk, body);
            assert.deepEqual([late.status, late.json.already, late.json.visit.status], [200, true, 'cancelled'], 'called off since');
        });
        await check('calendar: sent twice at once with another time, one is booked and the other is told which', async () => {
            const body = booking(7, 540, { id: first.patientId });
            // Both are past looking for an earlier one, and wait here.
            const held = await admin.connect();
            let both;
            try {
                await held.query('begin');
                await held.query(`select pg_advisory_xact_lock(hashtextextended('messaging.booking_sent:' || $1::text || ':' || $2::text, 0))`, [P.desk, body.client]);
                both = Promise.all([book(P.desk, body), book(P.desk, { ...body, minute: 570 })]);
                for (let i = 0; i < 100; i += 1) {
                    if ((await rows<{ n: number }>(`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`))[0]!.n >= 2) break;
                    await new Promise((ok) => setTimeout(ok, 50));
                }
            } finally { await held.query('commit'); held.release(); }
            const [a, b] = await both;
            assert.deepEqual([a.status, b.status, a.json.visit.id === b.json.visit.id, [a, b].filter((r) => r.json.already).length], [200, 200, true, 1]);
            assert.equal(a.json.visit.minute, a.json.already ? 570 : 540);
            await ask(P.desk, 'POST', `/visits/${a.json.visit.id}/cancel`, {});
        });
        await check('calendar: someone new with a name already here: who that is, and nothing booked until sure; another date of birth is somebody else', async () => {
            const body = booking(7, 630, patient('ROSA inventada'));
            const r = await book(P.desk, body);
            assert.deepEqual([r.status, r.json.visit, r.json.same.length, r.json.same[0].id, r.json.same[0].next], [200, undefined, 1, first.patientId, day(7)]);
            assert.ok((await openOn(P.desk, 7, L.lopez)).includes(630));
            const ana = (await book(P.desk, booking(7, 630, patient('Ana Prueba')))).json.same;
            assert.deepEqual([ana.length, ana[0].id, ana[0].account], [1, null, P.ana], 'someone who only writes to them counts');
            const other = (await book(P.desk, booking(7, 630, patient('Rosa Inventada', { born: '1991-01-01' })))).json.visit;
            const sure = (await book(P.desk, { ...body, minute: 660, sure: true })).json.visit;
            assert.ok(other && sure && other.patientId !== first.patientId && sure.patientId !== first.patientId);
            assert.equal((await get(P.desk, '/visits/patients', 'rosa inv')).patients.filter((p: any) => p.alike).length, 3);
            for (const v of [other, sure]) await ask(P.desk, 'POST', `/visits/${v.id}/cancel`, {});
        });
        await check('calendar: what somebody new needs: a name, and a phone or an e-mail', async () => {
            for (const [over, field] of [[{ name: ' ' }, 'name'], [{ phone: null }, 'phone'], [{ phone: '12' }, 'phone'], [{ phone: 'call me maybe' }, 'phone'], [{ email: 'no' }, 'email'], [{ born: '2999-01-01' }, 'born'], [{ born: '1990-02-31' }, 'born']] as const) {
                const r = await book(P.desk, booking(7, 690, { ...patient('Nueva'), ...over }));
                assert.deepEqual([r.status, r.json.field], [400, field], JSON.stringify(over));
            }
        });
        await check('calendar: a patient is found by part of a name, accents or not, a phone or an e-mail, a page at a time; never by a domain, and nobody else\'s', async () => {
            await rows(`insert into messaging.patients (provider_id, name, phone, email, created_by) select $1, 'José Núñez ' || n, '+52 656 777 ' || lpad(n::text, 4, '0'), 'jn' || n || '@mail.example', $2 from generate_series(1, 9) n`, [L.juarez, P.desk]);
            await rows(`insert into messaging.schedules (provider_id, time_zone, taking, built_to) values ($1, 'America/Tijuana', true, current_date)`, [L.tijuana]);
            await rows(`insert into messaging.patients (provider_id, name, phone, created_by) values ($1, 'José Núñez Tijuana', '6641112222', $2)`, [L.tijuana, P.tijuana]);
            const one = await get(P.desk, '/visits/patients', 'nunez');
            const two = await get(P.desk, '/visits/patients?page=1', 'NÚÑEZ');
            assert.deepEqual([one.patients.length, one.more, two.patients.length, two.more], [6, true, 3, false]);
            assert.equal(new Set([...one.patients, ...two.patients].map((p: any) => p.id)).size, 9);
            assert.deepEqual((await get(P.desk, '/visits/patients', '(656) 777-0004')).patients.map((p: any) => p.name), ['José Núñez 4']);
            assert.deepEqual((await get(P.desk, '/visits/patients', 'jn7@mail.example')).patients.map((p: any) => p.name), ['José Núñez 7']);
            assert.deepEqual((await get(P.desk, '/visits/patients', 'jn7')).patients.map((p: any) => p.name), ['José Núñez 7'], 'the part before the @');
            assert.deepEqual((await get(P.desk, '/visits/patients', 'mail.example')).patients, [], 'a domain is nobody\'s name');
            assert.deepEqual((await get(P.desk, '/visits/patients', '6641112222')).patients, [], 'another clinic\'s');
            for (const short of ['', 'a', '12', '%%']) assert.equal((await ask(P.desk, 'GET', '/visits/patients', undefined, short)).json.patients?.length ?? 400, short === '%%' ? 0 : 400, short);
            const ana = (await get(P.desk, '/visits/patients', 'ana prueba')).patients;
            assert.deepEqual([ana.length, ana[0].id, ana[0].account], [1, null, P.ana], 'who writes to the clinic');
        });
        await check('calendar: someone who writes to the clinic is booked as themselves, once, and their conversation is there; not one who never wrote', async () => {
            const v = await booked(8, 540, { account: P.ana });
            assert.deepEqual([v.patient, v.connected, typeof v.thread], ['Ana Prueba', true, 'string']);
            const again = await booked(8, 570, { account: P.ana });
            assert.equal(again.patientId, v.patientId);
            assert.equal((await get(P.desk, '/visits/patients', 'ana prueba')).patients[0].id, v.patientId);
            assert.equal((await book(P.desk, booking(8, 600, { account: P.marta }))).status, 404);
            for (const x of [v, again]) await ask(P.desk, 'POST', `/visits/${x.id}/cancel`, {});
        });

        await check('calendar: a request waits for the clinic, late or not, with who is free then; yes books it, and the menu counts it', async () => {
            const before = (await app.call('GET', '/v1/unread', P.desk)).json.appointments.toAnswer;
            const id = await request(P.ana, [{ n: 9, minute: 540 }, { n: 9, minute: 570, calendar: L.lopez }]);
            assert.equal((await app.call('GET', '/v1/unread', P.desk)).json.appointments.toAnswer, before + 1);
            const { requests } = await get(P.desk, '/visits/requests');
            assert.deepEqual([requests.length, requests[0].id, requests[0].patient, requests[0].choices.map((c: any) => [c.position, c.calendar, c.day, c.minute, c.passed])], [1, id, 'Ana Prueba', [[1, null, day(9), 540, false], [2, L.lopez, day(9), 570, false]]]);
            await booked(9, 540, patient('Ocupa Hora'));
            assert.deepEqual((await get(P.desk, `/visits/${id}/free`)).choices.map((c: any) => c.free), [[L.ruiz], [L.lopez]]);
            assert.equal((await ask(P.desk, 'POST', `/visits/${id}/confirm`, { choice: 1, calendar: L.lopez })).json.error, 'time_taken');
            const r = await ask(P.desk, 'POST', `/visits/${id}/confirm`, { choice: 1, calendar: L.ruiz });
            assert.deepEqual([r.status, r.json.visit.calendar, r.json.visit.minute, r.json.visit.status], [200, L.ruiz, 540, 'confirmed']);
            assert.deepEqual([(await get(P.desk, '/visits/requests')).requests, (await app.call('GET', '/v1/unread', P.desk)).json.appointments.toAnswer], [[], before]);
            // To change it: the one it replaces stands until then.
            const next = await request(P.ana, [{ n: 10, minute: 540 }], id);
            assert.deepEqual((await get(P.desk, '/visits/requests')).requests[0].moves, { id, day: day(9), minute: 540 });
            assert.equal((await ask(P.desk, 'POST', `/visits/${next}/decline`, {})).status, 200);
            assert.equal((await get(P.desk, `/visits/${id}`)).visit.status, 'confirmed');
            assert.equal((await ask(P.desk, 'POST', `/visits/${next}/confirm`, { choice: 1, calendar: null })).json.error, 'appointment_changed');
            await ask(P.desk, 'POST', `/visits/${id}/cancel`, {});
        });
        await check('calendar: moved to another time or doctor, it keeps its number; never onto somebody else', async () => {
            const v = await booked(11, 540, { id: first.patientId });
            const r = await ask(P.desk, 'POST', `/visits/${v.id}/move`, { calendar: L.ruiz, day: day(12), minute: 570 });
            assert.deepEqual([r.status, r.json.visit.calendar, r.json.visit.day, r.json.visit.minute, r.json.visit.number], [200, L.ruiz, day(12), 570, v.number]);
            assert.ok((await openOn(P.desk, 11, L.lopez)).includes(540));
            const w = await booked(12, 600, patient('Otra Persona'), { calendar: L.ruiz });
            assert.equal((await ask(P.desk, 'POST', `/visits/${w.id}/move`, { calendar: L.ruiz, day: day(12), minute: 570 })).json.error, 'time_taken');
            for (const x of [v, w]) await ask(P.desk, 'POST', `/visits/${x.id}/cancel`, {});
        });

        await check('calendar: a doctor not on the team sees and changes their own, and finds their own patients', async () => {
            const hers = await booked(13, 540, patient('Paciente Deruiz'), { calendar: L.ruiz });
            const c = await get(P.lopez, `/calendar?from=${day(7)}&days=7`);
            assert.ok(c.visits.length > 0 && c.visits.every((v: any) => v.calendar === L.lopez) && c.open.every((o: any[]) => o[0] === L.lopez) && c.hours.every((h: any[]) => h[0] === L.lopez));
            assert.ok((await get(P.lopez, `/calendar/week?from=${day(7)}`)).left.every((x: any[]) => x[0] === L.lopez));
            assert.ok(!(await get(P.lopez, `/calendar/month?month=${day(13).slice(0, 7)}`)).calendars.includes(L.ruiz));
            assert.equal((await ask(P.lopez, 'GET', `/calendar?from=${day(13)}&calendar=${L.ruiz}`)).status, 403);
            assert.equal((await ask(P.lopez, 'GET', `/visits/${hers.id}`)).status, 409);
            for (const what of ['cancel', 'decline']) assert.equal((await ask(P.lopez, 'POST', `/visits/${hers.id}/${what}`, {})).status, 404);
            assert.equal((await book(P.lopez, booking(13, 570, { id: first.patientId }, { calendar: L.ruiz }))).status, 404);
            assert.deepEqual((await get(P.lopez, '/visits/patients', 'deruiz')).patients, []);
            assert.deepEqual((await get(P.lopez, '/visits/find', 'deruiz')).visits, []);
            assert.equal((await get(P.ruiz, '/visits/patients', 'deruiz')).patients.length, 1);
            assert.equal((await book(P.lopez, booking(13, 600, patient('De Lopez')))).status, 200);
            // A request with anyone is for both; with Dra. Ruiz, hers.
            const both = await request(P.ana, [{ n: 13, minute: 630 }]);
            assert.deepEqual([(await get(P.lopez, '/visits/requests')).requests.length, (await get(P.lopez, `/visits/${both}/free`)).choices[0].free], [1, [L.lopez]]);
            await ask(P.desk, 'POST', `/visits/${both}/decline`, {});
            const ruiz = await request(P.ana, [{ n: 13, minute: 630, calendar: L.ruiz }]);
            assert.deepEqual([(await get(P.lopez, '/visits/requests')).requests.length, (await get(P.ruiz, '/visits/requests')).requests.length], [0, 1]);
            await ask(P.desk, 'POST', `/visits/${ruiz}/decline`, {});
            await ask(P.desk, 'POST', `/visits/${hers.id}/cancel`, {});
        });
        await check('calendar: a doctor turns down only what is theirs alone, and is told when a colleague was quicker', async () => {
            const both = await request(P.ana, [{ n: 13, minute: 630 }, { n: 13, minute: 660, calendar: L.lopez }]);
            const may = async (who: string) => (await get(who, '/visits/requests')).requests.map((r: any) => r.mayDecline);
            assert.deepEqual([await may(P.desk), await may(P.lopez)], [[true], [false]]);
            assert.equal((await ask(P.lopez, 'POST', `/visits/${both}/decline`, {})).status, 404);
            assert.equal((await ask(P.ruiz, 'POST', `/visits/${both}/confirm`, { choice: 1, calendar: L.ruiz })).status, 200);
            for (const [what, body] of [['confirm', { choice: 1, calendar: L.lopez }], ['decline', {}]] as const) {
                const r = await ask(P.lopez, 'POST', `/visits/${both}/${what}`, body);
                assert.deepEqual([r.status, r.json.error], [409, 'appointment_changed'], what);
            }
            await ask(P.desk, 'POST', `/visits/${both}/cancel`, {});
            const his = await request(P.ana, [{ n: 13, minute: 630, calendar: L.lopez }]);
            assert.deepEqual(await may(P.lopez), [true]);
            assert.equal((await ask(P.lopez, 'POST', `/visits/${his}/decline`, {})).status, 200);
        });
        await check('calendar: a doctor who leaves: their patients still show, and can go to somebody else', async () => {
            const v = await booked(14, 540, patient('Paciente Huerfano'), { calendar: L.ruiz });
            works = [L.lopez];
            app.close(); app = await start();
            const c = await get(P.desk, `/calendar?from=${day(14)}&days=1`);
            assert.deepEqual([c.visits.map((x: any) => [x.id, x.calendar]), c.open.some((o: any[]) => o[0] === L.ruiz), (await get(P.desk, '/setup')).people.map((p: any) => p.id)], [[[v.id, L.ruiz]], false, [L.lopez]]);
            assert.equal((await get(P.desk, `/visits/${v.id}`)).visit.offered, true, 'somebody else does it');
            const r = await ask(P.desk, 'POST', `/visits/${v.id}/move`, { calendar: L.lopez, day: day(14), minute: 570 });
            assert.deepEqual([r.status, r.json.visit?.calendar], [200, L.lopez]);
            const x = await booked(14, 600, { id: v.patientId });
            await rows('update messaging.visits set service_id = $2, calendar_id = $3 where id = $1', [x.id, xray, L.ruiz]);
            assert.equal((await get(P.desk, `/visits/${x.id}`)).visit.offered, false, 'nobody else does X-rays');
            works = [L.lopez, L.ruiz];
            app.close(); app = await start();
            await get(P.desk, '/setup');
            for (const id of [v.id, x.id]) await ask(P.desk, 'POST', `/visits/${id}/cancel`, {});
        });
        await check('calendar: the day the clocks change, an appointment is at the time it says', async () => {
            const offset = (n: number) => (momentIn(day(n), '12:00', ZONE)! - Date.parse(`${day(n)}T12:00:00Z`)) / 60_000;
            const changes = Array.from({ length: 364 }, (_, i) => i + 1).filter((n) => offset(n) !== offset(n - 1)).slice(0, 2);
            assert.equal(changes.length, 2);
            for (const n of changes) {
                assert.deepEqual(await openOn(P.desk, n, L.lopez), [540, 570, 600, 630, 660, 690], day(n));
                const v = await booked(n, 600, { id: first.patientId });
                assert.deepEqual([v.day, v.minute, (await get(P.desk, `/calendar?from=${day(n)}&days=1`)).visits.map((x: any) => x.minute), await openOn(P.desk, n, L.lopez)], [day(n), 600, [600], [540, 570, 630, 660, 690]]);
                assert.equal(Date.parse((await rows<{ at: string }>('select starts_at::text as at from messaging.visits where id = $1', [v.id]))[0]!.at.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')), momentIn(day(n), '10:00', ZONE));
                await ask(P.desk, 'POST', `/visits/${v.id}/cancel`, {});
            }
        });
        await check('calendar: an appointment of one clinic isn\'t there through another\'s address', async () => {
            for (const what of ['cancel', 'no-show', 'let-go']) assert.equal((await app.call('POST', `/v1/listings/${L.tijuana}/visits/${first.id}/${what}`, P.tijuana, { came: false, back: false })).status, 404);
            assert.equal((await app.call('GET', `/v1/listings/${L.tijuana}/visits/${first.id}`, P.tijuana)).status, 409);
        });

        await check('calendar: the week counts the times left, the month what is booked, and a month of times says who', async () => {
            const week = await get(P.desk, `/calendar/week?from=${day(14)}`);
            assert.deepEqual(week.left.find((x: any[]) => x[0] === L.lopez && x[1] === day(14)), [L.lopez, day(14), 6]);
            assert.equal((await get(P.desk, `/calendar/week?from=${day(14)}&service=${xray}`)).left.filter((x: any[]) => x[0] === L.lopez).length, 0);
            const month = await get(P.desk, `/calendar/month?month=${day(7).slice(0, 7)}`);
            const on7 = month.booked.filter((b: number[]) => b[0] === Number(day(7).slice(8)));
            assert.deepEqual(on7.map((b: number[]) => [month.calendars[b[1]!], month.services[b[2]!], b[3]]), [[L.lopez, checkup, 1]]);
            const any = (await get(P.desk, `/calendar/times?month=${day(14).slice(0, 7)}&service=${checkup}`)).days[day(14)];
            assert.deepEqual(any, [540, 570, 600, 630, 660, 690].map((m) => [m, L.lopez]), 'whoever has the most room that day');
            const ruiz = (await get(P.desk, `/calendar/times?month=${day(14).slice(0, 7)}&service=${checkup}&calendar=${L.ruiz}`)).days[day(14)];
            assert.deepEqual(ruiz.map((x: any[]) => x[0]), [540, 570, 600, 630]);
            const { next } = await get(P.desk, `/calendar/next?service=${checkup}`);
            assert.ok(next[L.lopez] >= today && next[L.lopez] <= day(1) && next[L.ruiz]);
            assert.deepEqual(Object.keys((await get(P.desk, `/calendar/next?service=${xray}`)).next), [L.ruiz]);
        });

        await check('calendar: busy in Google, a time isn\'t offered, counted, booked or moved to; a request is still told of and can be confirmed', async () => {
            await rows(`insert into messaging.doctor_calendars (doctor_id, token, connected_by, google_ids) values ($1, $2, $3, '{main}')`, [L.lopez, seal(KEY, 'refresh-token-of-the-test', sealedFor({ own: true, id: L.lopez })), P.lopez]);
            busy = [[momentIn(day(15), '09:45', ZONE)!, momentIn(day(15), '10:30', ZONE)!]];
            const c = await get(P.desk, `/calendar?from=${day(15)}&days=1`);
            assert.deepEqual([c.busy, c.unread], [[[L.lopez, day(15), 585, 630]], []]);
            assert.deepEqual(await openOn(P.desk, 15, L.lopez), [540, 630, 660, 690]);
            assert.equal((await get(P.desk, `/calendar/week?from=${day(15)}`)).left.find((x: any[]) => x[0] === L.lopez)[2], 4);
            assert.equal((await book(P.desk, booking(15, 600, { id: first.patientId }))).json.error, 'time_taken');
            const v = await booked(15, 540, { id: first.patientId });
            assert.equal((await ask(P.desk, 'POST', `/visits/${v.id}/move`, { calendar: L.lopez, day: day(15), minute: 570 })).json.error, 'time_taken');
            const id = await request(P.ana, [{ n: 15, minute: 600, calendar: L.lopez }]);
            assert.deepEqual((await get(P.desk, `/visits/${id}/free`)).choices, [{ position: 1, free: [L.lopez], busy: [L.lopez] }]);
            assert.equal((await ask(P.desk, 'POST', `/visits/${id}/confirm`, { choice: 1, calendar: null })).status, 200);
            for (const x of [v.id, id]) await ask(P.desk, 'POST', `/visits/${x}/cancel`, {});
            app.close(); down = true; app = await start();
            assert.deepEqual([(await get(P.desk, `/calendar?from=${day(15)}&days=1`)).unread, (await openOn(P.desk, 15, L.lopez)).length], [[L.lopez], 6], 'when Google can\'t be asked, it says so');
            await rows('delete from messaging.doctor_calendars where doctor_id = $1', [L.lopez]);
            app.close(); down = false; busy = []; app = await start();
        });

        await check('history: who cancelled or didn\'t come is to book again until they have a new date; done comes on its own', async () => {
            await rows(`delete from messaging.visits where provider_id = $1`, [L.juarez]);
            const again = async (who = P.desk) => (await get(who, '/visits/history?tab=again')).visits.map((v: any) => v.patient);
            const a = await booked(20, 540, patient('Cancela Una', { phone: '656 999 0001' }));
            const b = await booked(20, 570, patient('No Vino', { phone: '656 999 0002' }));
            const c = await booked(20, 600, patient('Si Vino', { phone: '656 999 0003' }));
            await ask(P.desk, 'POST', `/visits/${a.id}/cancel`, {});
            await past(b.id, 3); await past(c.id, 2);
            assert.equal((await ask(P.desk, 'POST', `/visits/${b.id}/no-show`, { came: false })).json.visit.status, 'no_show');
            assert.deepEqual(await again(), ['Cancela Una', 'No Vino']);
            const tab = async (t: string) => (await get(P.desk, `/visits/history?tab=${t}`)).visits.map((v: any) => v.patient);
            assert.deepEqual([await tab('cancelled'), await tab('no_show'), await tab('done'), (await get(P.desk, '/visits/history?tab=done')).again], [['Cancela Una'], ['No Vino'], ['Si Vino'], 2]);
            // They did come, and back.
            await ask(P.desk, 'POST', `/visits/${b.id}/no-show`, { came: true });
            assert.deepEqual([await again(), await tab('done')], [['Cancela Una'], ['Si Vino', 'No Vino']]);
            await ask(P.desk, 'POST', `/visits/${b.id}/no-show`, { came: false });
            // They don't want a new date, and back.
            assert.equal((await ask(P.desk, 'POST', `/visits/${b.id}/let-go`, { back: false })).json.visit.letGo, true);
            assert.deepEqual([await again(), await tab('no_show')], [['Cancela Una'], ['No Vino']]);
            await ask(P.desk, 'POST', `/visits/${b.id}/let-go`, { back: true });
            assert.deepEqual(await again(), ['Cancela Una', 'No Vino']);
            const d = await booked(21, 540, { id: a.patientId });
            assert.deepEqual(await again(), ['No Vino'], 'with a new date they leave it');
            const was = (await get(P.desk, '/visits/history?tab=cancelled')).visits[0];
            assert.deepEqual([was.next.day, was.next.minute, was.cancelledBy, was.sortedDay], [day(21), 540, 'clinic', today]);
            assert.equal((await get(P.desk, `/visits/${a.id}`)).visit.next.id, d.id);
            await ask(P.desk, 'POST', `/visits/${d.id}/cancel`, {});
            assert.deepEqual(await again(), ['Cancela Una', 'No Vino'], 'once each, however often they cancelled');
            assert.deepEqual(await again(P.ruiz), [], 'a doctor: their own');
            assert.equal((await ask(P.desk, 'POST', `/visits/${c.id}/let-go`, { back: false })).json.error, 'appointment_changed');
            // A new date before the one they cancelled, once it has passed; and one of something else that stood all along.
            const e = await booked(30, 540, patient('Vino Antes'));
            await ask(P.desk, 'POST', `/visits/${e.id}/cancel`, {});
            const f = await booked(25, 540, { id: e.patientId });
            const g = await booked(30, 570, patient('Otra Cosa'));
            const h = await booked(25, 540, { id: g.patientId }, { service: xray, calendar: L.ruiz });
            await ask(P.desk, 'POST', `/visits/${g.id}/cancel`, {});
            assert.deepEqual((await again()).filter((n: string) => /Antes|Cosa/.test(n)), []);
            // Cancelled twelve days ago; they came two days ago. The second had been booked before that.
            const ago = (id: string, set: string) => rows(`update messaging.visits set ${set} where id = $1`, [id]);
            for (const x of [e, g]) await ago(x.id, `updated_at = now() - interval '12 days', created_at = now() - interval '20 days'`);
            await past(f.id, 2); await past(h.id, 2);
            await ago(f.id, `created_at = now() - interval '11 days'`); await ago(h.id, `created_at = now() - interval '19 days'`);
            assert.deepEqual((await again()).filter((n: string) => /Antes|Cosa/.test(n)), ['Otra Cosa']);
            assert.deepEqual((await get(P.desk, '/visits/history?tab=cancelled', 'vino antes')).visits.map((v: any) => v.next?.day), [day(-2)]);
            await rows(`delete from messaging.visits where id = any ($1)`, [[e, f, g, h].map((x) => x.id)]);
            const ahead = await booked(22, 540, { id: c.patientId });
            assert.equal((await ask(P.desk, 'POST', `/visits/${ahead.id}/no-show`, { came: false })).json.error, 'appointment_passed');
        });
        await check('history: found by name, phone or number, for one doctor or service, a page at a time', async () => {
            const find = async (text: string, tab = 'cancelled', more = '') => (await get(P.desk, `/visits/history?tab=${tab}${more}`, text)).visits.map((v: any) => v.patient);
            assert.deepEqual([await find('cancela'), await find('999 0001'), await find('nobody at all'), await find('vino', 'no_show')], [['Cancela Una', 'Cancela Una'], ['Cancela Una', 'Cancela Una'], [], ['No Vino']]);
            const [{ number }] = await rows<{ number: string }>(`select number from messaging.visits where status = 'no_show'`) as [{ number: string }];
            for (const typed of ['+52 656 999 0001', '0052 1 656 999 0001', '(656) 999-0001']) assert.deepEqual([(await find(typed)).length, (await get(P.desk, '/visits/patients', typed)).patients.map((p: any) => p.name)], [2, ['Cancela Una']], typed);
            assert.deepEqual([await find(number.toLowerCase().replace('-', ' '), 'no_show'), await find(number, 'again')], [['No Vino'], ['No Vino']]);
            assert.deepEqual((await get(P.desk, '/visits/find', number)).visits.map((v: any) => v.number ?? v.patient), ['No Vino']);
            assert.deepEqual([await find('', 'cancelled', `&calendar=${L.ruiz}`), await find('', 'cancelled', `&service=${xray}`), (await find('', 'cancelled', `&calendar=${L.lopez}&service=${checkup}`)).length], [[], [], 2]);
            await rows(`insert into messaging.visits (provider_id, patient_id, service_id, calendar_id, kind, minutes, gap_minutes, starts_at, time_zone, status, number, created_by, client_id, updated_by)
                        select $1, (select id from messaging.patients where name = 'Si Vino'), $2, $3, 'checkup', 30, 0, now() - make_interval(days => 30 + n / 2), $4, 'confirmed', messaging.visit_number(), $5, gen_random_uuid(), $5 from generate_series(1, 50) n`, [L.juarez, checkup, L.lopez, ZONE, P.desk]);
            const all: string[] = [];
            let before: string | null = '';
            let pages = 0;
            while (before !== null) {
                const page: any = await get(P.desk, `/visits/history?tab=done${before ? `&before=${before}` : ''}`);
                all.push(...page.visits.map((v: any) => v.id));
                before = page.before; pages += 1;
            }
            assert.deepEqual([pages, all.length, new Set(all).size], [3, 51, 51]);
            for (const bad of ['x', Buffer.from('2027-13-45 99:00:00+00|x').toString('base64url')]) assert.equal((await ask(P.desk, 'GET', `/visits/history?before=${bad}`)).status, 400);
        });
        await check('calendar: who looked at which appointments is recorded, once an hour; not for reading by the API', async () => {
            await rows('delete from messaging.visit_views');
            await get(P.desk, '/visits/history?tab=no_show');
            await get(P.desk, '/visits/history?tab=no_show');
            const seen = await rows<{ actor: string; n: number }>('select actor, cardinality(visits) as n from messaging.visit_views');
            assert.deepEqual(seen, [{ actor: P.desk, n: 1 }]);
            await assert.rejects(withContext(db, { userId: P.desk, providerIds: [L.juarez], doctorLinks: [], source: 'demo', name: null, email: null }, (tx) => tx.query('select * from messaging.visit_views')), /permission denied/);
        });
        await check('calendar: a clinic of 100 doctors, 20,000 patients and 60,000 appointments: each screen is quick', async () => {
            await rows(`insert into messaging.calendars (provider_id, calendar_id, kind) select $1, gen_random_uuid(), 'doctor' from generate_series(1, 98)`, [L.juarez]);
            await rows(`insert into messaging.service_calendars (provider_id, service_id, calendar_id) select $1, $2, calendar_id from messaging.calendars where provider_id = $1 on conflict do nothing`, [L.juarez, checkup]);
            await rows(`insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute) select d.provider_id, d.service_id, d.calendar_id, w, 480, 1080 from messaging.service_calendars d, generate_series(1, 7) w
                         where d.provider_id = $1 and not exists (select 1 from messaging.calendar_hours h where h.provider_id = $1 and h.calendar_id = d.calendar_id)`, [L.juarez]);
            const people = (await rows<{ id: string }>('select calendar_id as id from messaging.calendars where provider_id = $1', [L.juarez])).map((x) => x.id);
            await rows(`insert into messaging.patients (provider_id, name, phone, email, created_by) select $1, (array['María','José','Ana','Luis'])[1 + n % 4] || ' Apellido ' || n, '656' || lpad(n::text, 7, '0'), 'p' || n || '@mail.example', $2 from generate_series(1, 20000) n`, [L.juarez, P.desk]);
            // Some at a time: each takes a lock of its own.
            for (let n = 1; n < 20_000; n += 2_000) await rows(`insert into messaging.conversations (provider_id, patient_user_id, patient_display_name, opened_by) select $1, u, (array['María','José','Ana','Luis'])[1 + n % 4] || ' Apellido ' || n, u from (select n, gen_random_uuid() as u from generate_series($2::int, $2::int + 1999) n) x`, [L.juarez, n]);
            // Or the join below may go through every patient for every appointment.
            await rows('analyze messaging.patients');
            await rows(`with p as materialized (select id, row_number() over () - 1 as k from messaging.patients where provider_id = $1 and name like '% Apellido %')
                insert into messaging.visits (provider_id, patient_id, service_id, calendar_id, kind, minutes, gap_minutes, starts_at, time_zone, status, cancelled_by, number, created_by, client_id, updated_at, updated_by)
                select $1, p.id, $2, ($3::uuid[])[1 + n % 100], 'checkup', 30, 0, now() + make_interval(days => 40 - n / 100), $4, x.status, case when x.status = 'cancelled' then 'clinic' end, messaging.visit_number(), $5, gen_random_uuid(), now() - make_interval(mins => n), $5
                  from generate_series(1, 60000) n join p on p.k = n % 20000 cross join lateral (select case when n % 7 = 0 then 'cancelled' when n % 11 = 0 and n > 5000 then 'no_show' else 'confirmed' end as status) x`, [L.juarez, checkup, people, ZONE, P.desk]);
            await rows('select messaging.build_openings(provider_id, calendar_id, current_date - 1, built_to) from messaging.calendars join messaging.schedules using (provider_id) where provider_id = $1', [L.juarez]);
            await rows('analyze messaging.patients, messaging.visits, messaging.openings, messaging.conversations');
            // Everyone by a name thousands have, not only the first of them.
            const sql = (cond: string, order: string, n: number) => rows<{ id: string }>(`select v.id from messaging.visits v join messaging.patients p on p.id = v.patient_id where v.provider_id = $1 and p.name like 'María%' and ${cond} order by ${order} limit ${n}`, [L.juarez]);
            assert.deepEqual((await get(P.desk, '/visits/history?tab=cancelled', 'maria')).visits.map((v: any) => v.id), (await sql(`v.status = 'cancelled'`, 'v.updated_at desc, v.id desc', 20)).map((v) => v.id));
            assert.deepEqual((await get(P.desk, '/visits/find', 'maria')).visits.map((v: any) => v.id), (await sql(`v.status in ('confirmed', 'no_show', 'cancelled') and v.starts_at > now()`, 'v.starts_at, v.id', 8)).map((v) => v.id));
            const took: Record<string, number> = {};
            for (const [what, path, search] of [
                ['a day', `/calendar?from=${day(5)}&days=1`], ['one doctor\'s week', `/calendar?from=${day(5)}&days=7&calendar=${L.lopez}`], ['everyone\'s week', `/calendar/week?from=${day(5)}`], ['a month', `/calendar/month?month=${today.slice(0, 7)}`],
                ['times with anyone', `/calendar/times?month=${day(20).slice(0, 7)}&service=${checkup}`], ['next open', `/calendar/next?service=${checkup}`], ['requests', '/visits/requests'],
                ['a patient by name', '/visits/patients', 'maria'], ['by phone', '/visits/patients', '0019999'], ['find', '/visits/find', 'apellido 777'], ['to book again', '/visits/history?tab=again'], ['done', '/visits/history?tab=done'], ['done, by name', '/visits/history?tab=done', 'maria'], ['to book again, by name', '/visits/history?tab=again', 'maria'], ['find a common name', '/visits/find', 'maria'],
                ['a doctor\'s patient by name', '/visits/patients', 'maria', P.lopez], ['a doctor\'s to book again', '/visits/history?tab=again', undefined, P.lopez],
            ] as [string, string, string?, string?][]) {
                const t = Date.now();
                await get(what.startsWith('a doctor') ? P.lopez : P.desk, path, search);
                took[what] = Date.now() - t;
            }
            if (process.env.TIMES) console.log(took);
            assert.ok(Object.values(took).every((ms) => ms < 2_000), JSON.stringify(took));
        });
    } finally {
        app.close();
        // Nothing of it stays for the checks after.
        await rows('delete from messaging.doctor_calendars where doctor_id = $1', [L.lopez]);
        await rows('delete from messaging.patients where provider_id = any ($1)', [[L.juarez, L.tijuana]]);
        await rows(`delete from messaging.conversations where provider_id = $1 and patient_display_name like '% Apellido %'`, [L.juarez]);
        await rows('delete from messaging.schedules where provider_id = any ($1)', [[L.juarez, L.tijuana]]);
        await rows('delete from messaging.visit_steps');
        await rows('delete from messaging.visit_views');
        await admin.end();
    }
}
