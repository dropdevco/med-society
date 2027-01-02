// Self-test for giving someone a time (0008_visits.sql, docs/appointments-architecture-plan.md section 6):
// many people at the same moment, over the connections the API uses. The rules one person at a time are in
// messaging/db/test/exercise.sql. No route calls these functions yet, so here they are called as one will:
// withContext() and the database's function.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import type { RequestContext } from './context.js';
import { withContext, type Db } from './db.js';
import { L, P, startApp, type Check } from './selftest-helpers.js';
import { extendOpenings } from './sweep.js';

const ADMIN = 'postgres://postgres:localdev@127.0.0.1:54340/messaging';
const ZONE = 'America/Denver';
/** Refusals a person is told about: taken, not in then, changed meanwhile, has passed. Anything else is a fault. */
const REFUSED = new Set(['23P01', '22023', '55000', '22008']);

/** Someone signed in, on the team of those clinics. */
const person = (userId: string, providerIds: string[] = []): RequestContext => ({ userId, providerIds, doctorLinks: [], source: 'demo', name: null, email: null });

type Answer = { id?: string; calendar?: string; code?: string };

export async function visitChecks(db: Db, check: Check): Promise<void> {
    const admin = new pg.Pool({ connectionString: ADMIN, max: 4 });
    const rows = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await admin.query<T>(sql, params)).rows;
    const made: string[] = [];

    /** A clinic with one service of `minutes`, 8 to 18 every day, by those doctors. */
    async function clinic(doctors: string[], minutes = 30, gap = 10, id: string = randomUUID()) {
        const service = randomUUID();
        made.push(id);
        await rows(`insert into messaging.schedules (provider_id, time_zone, taking) values ($1, $2, true)`, [id, ZONE]);
        await rows(`insert into messaging.calendars (provider_id, calendar_id, kind) select $1, d, 'doctor' from unnest($2::uuid[]) d`, [id, doctors]);
        await rows(`insert into messaging.services (id, provider_id, kind, minutes, gap_minutes) values ($1, $2, 'checkup', $3, $4)`, [service, id, minutes, gap]);
        await rows(`insert into messaging.service_calendars select $1, $2, d from unnest($3::uuid[]) d`, [id, service, doctors]);
        await rows(`insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute)
                    select $1, $2, d, w, 480, 1080 from unnest($3::uuid[]) d, generate_series(1, 7) w`, [id, service, doctors]);
        const desk = person(randomUUID(), [id]);
        const patient = await withContext(db, desk, async (tx) => (await tx.query<{ id: string }>(`select messaging.add_patient($1, 'Inventada Prueba', null, null, null, $2) as id`, [id, randomUUID()])).rows[0]!.id);
        return { id, service, desk, patient, doctors };
    }
    type Clinic = Awaited<ReturnType<typeof clinic>>;

    const call = async (who: RequestContext, sql: string, params: unknown[]): Promise<Answer> => {
        try {
            return await withContext(db, who, async (tx) => (await tx.query<{ r: Answer }>(`select ${sql} as r`, params)).rows[0]!.r);
        } catch (err) {
            return { code: (err as { code?: string }).code ?? String(err) };
        }
    };
    const book = (c: Clinic, at: Date, doctor: string | null, client: string = randomUUID()) =>
        call(c.desk, 'messaging.book_visit($1, $2, $3, $4, $5, $6)', [c.id, c.patient, c.service, doctor, at, client]);
    /** That many days from now at a minute of the day, on the clinic's clock. */
    const at = async (day: number, minute: number) => (await rows<{ t: Date }>(
        `select (((now() at time zone $1)::date + $2::int) + make_interval(mins => $3)) at time zone $1 as t`, [ZONE, day, minute]))[0]!.t;
    const count = (all: Answer[], code?: string) => all.filter((a) => a.code === code).length;

    /** What must hold whatever happened: nobody twice at once, each confirmed one holds its time, and what is ready is right. */
    async function sound(): Promise<void> {
        const [r] = await rows<{ twice: number; unheld: number; stray: number; wrong: number }>(`select
            (select count(*)::int from messaging.held_time a join messaging.held_time b on a.calendar_id = b.calendar_id and a.visit_id < b.visit_id and a.during && b.during) as twice,
            (select count(*)::int from messaging.visits v where v.status = 'confirmed' and not exists (select 1 from messaging.held_time h
                where h.visit_id = v.id and h.calendar_id = v.calendar_id and h.during = tstzrange(v.starts_at, v.starts_at + make_interval(mins => v.minutes + v.gap_minutes)))) as unheld,
            (select count(*)::int from messaging.held_time h join messaging.visits v on v.id = h.visit_id where v.status <> 'confirmed') as stray,
            (with again as (select c.provider_id, f.service_id, c.calendar_id, f.day, f.minutes from messaging.calendars c join messaging.schedules s using (provider_id)
                             cross join lateral messaging.free_starts(c.provider_id, c.calendar_id, (now() at time zone s.time_zone)::date, s.built_to) f)
             select count(*)::int from ((table again except table messaging.openings) union all (table messaging.openings except table again)) x) as wrong`);
        assert.deepEqual(r, { twice: 0, unheld: 0, stray: 0, wrong: 0 });
    }

    try {
        await check('visits: the hourly run makes a year of free times for every clinic, also with two servers at it', async () => {
            const all = await Promise.all(Array.from({ length: 6 }, () => clinic([randomUUID(), randomUUID()])));
            await Promise.all([extendOpenings(db), extendOpenings(db)]);
            assert.equal(await extendOpenings(db), 0, 'nothing left to do');
            const [r] = await rows<{ n: number; days: number }>('select count(*)::int as n, count(distinct day)::int as days from messaging.openings where provider_id = $1', [all[0]!.id]);
            assert.ok(r!.n === r!.days * 2 && r!.days >= 365, JSON.stringify(r));
            // A day later: the day that passed goes, and the new one comes.
            await rows(`update messaging.schedules set built_to = built_to - 1 where provider_id = $1`, [all[0]!.id]);
            await rows(`delete from messaging.openings o using messaging.schedules s where o.provider_id = s.provider_id and o.day > s.built_to`);
            await rows(`insert into messaging.openings select provider_id, service_id, calendar_id, day - 400, minutes from messaging.openings where provider_id = $1 limit 1`, [all[0]!.id]);
            assert.equal(await extendOpenings(db), 1);
            await sound();
        });
        await check('visits: every time on offer can be booked, also with an odd length (17 minutes) and hours that start at 9:02', async () => {
            const c = await clinic([randomUUID()], 17, 0);
            await rows(`update messaging.calendar_hours set from_minute = 542 where provider_id = $1`, [c.id]);
            await extendOpenings(db);
            const offered = (await rows<{ t: Date }>(`select (day + make_interval(mins => m)) at time zone $2 as t from messaging.openings, unnest(minutes) m
                where provider_id = $1 and day = (now() at time zone $2)::date + 10`, [c.id, ZONE])).map((r) => r.t);
            assert.ok(offered.length > 20, String(offered.length));
            const all = await Promise.all(offered.map((t) => book(c, t, c.doctors[0]!)));
            assert.equal(count(all), offered.length, JSON.stringify([...new Set(all.map((a) => a.code))]));
            await sound();
        });
        await check('visits: 200 people at the front desk give the same time of the same doctor at once: one gets it, the rest are told it was taken', async () => {
            const c = await clinic([randomUUID()]);
            await extendOpenings(db);
            const t = await at(10, 600);
            const all = await Promise.all(Array.from({ length: 200 }, () => book(c, t, c.doctors[0]!)));
            assert.deepEqual([count(all), count(all, '23P01')], [1, 199], JSON.stringify([...new Set(all.map((a) => a.code))]));
            await sound();
        });
        await check('visits: 200 overlapping times of one doctor at two clinics: never two at once, and nobody is refused because the database got stuck', async () => {
            const doctor = randomUUID();
            const two = [await clinic([doctor]), await clinic([doctor], 60, 0)];
            await extendOpenings(db);
            const t = (await at(11, 600)).getTime();
            const all = await Promise.all(Array.from({ length: 200 }, (_, i) => book(two[i % 2]!, new Date(t + (i % 5) * 5 * 60_000), doctor)));
            assert.deepEqual([count(all), count(all, '23P01')], [1, 199], JSON.stringify([...new Set(all.map((a) => a.code))]));
            await sound();
        });
        await check('visits: "any doctor" at once: as many get the time as there are doctors, one each', async () => {
            const c = await clinic([randomUUID(), randomUUID(), randomUUID()]);
            await extendOpenings(db);
            const t = await at(12, 600);
            const all = await Promise.all(Array.from({ length: 60 }, () => book(c, t, null)));
            assert.deepEqual([count(all), count(all, '23P01')], [3, 57]);
            assert.equal(new Set(all.flatMap((a) => a.calendar ?? [])).size, 3);
            await sound();
        });
        await check('visits: the same booking sent 20 times at once (a double click, a retry) is one', async () => {
            const c = await clinic([randomUUID()]);
            await extendOpenings(db);
            const [t, client] = [await at(13, 600), randomUUID()];
            const all = await Promise.all(Array.from({ length: 20 }, () => book(c, t, c.doctors[0]!, client)));
            assert.deepEqual([count(all), new Set(all.map((a) => a.id)).size], [20, 1], JSON.stringify(all.slice(0, 3)));
        });
        await check('visits: 800 bookings, moves and cancellations at once, by clinics that share their doctors: none stuck, and everything adds up after', async () => {
            const d = Array.from({ length: 4 }, () => randomUUID());
            const all = [await clinic([d[0]!, d[1]!, d[2]!]), await clinic([d[3]!, d[1]!, d[0]!], 20, 5), await clinic([d[2]!, d[3]!], 45, 15)];
            await extendOpenings(db);
            const t = (await at(14, 480)).getTime();
            const some = <T,>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)]!;
            /** In one of four days, so that about half find room. */
            const when = () => new Date(t + Math.floor(Math.random() * 4) * 86_400_000 + Math.floor(Math.random() * 60) * 10 * 60_000);
            const booked: { c: Clinic; id: string }[] = [];
            const odd = new Set<string>();
            let [done, moved, off] = [0, 0, 0];
            await Promise.all(Array.from({ length: 20 }, async () => {
                for (let i = 0; i < 40; i += 1) {
                    const roll = Math.random();
                    const had = booked.length ? some(booked) : null;
                    let a: Answer;
                    if (!had || roll < 0.5) {
                        const c = some(all);
                        a = await book(c, when(), Math.random() < 0.4 ? null : some(c.doctors));
                        if (a.id) { booked.push({ c, id: a.id }); done += 1; }
                    } else if (roll < 0.8) {
                        a = await call(had.c.desk, 'messaging.move_visit($1, $2, $3)', [had.id, some(had.c.doctors), when()]);
                        if (!a.code) moved += 1;
                    } else {
                        a = await call(had.c.desk, 'messaging.cancel_visit($1)', [had.id]);
                        if (!a.code) off += 1;
                    }
                    if (a.code && !REFUSED.has(a.code)) odd.add(a.code);
                }
            }));
            assert.deepEqual([...odd], []);
            assert.ok(done > 50 && moved > 20 && off > 20, `${done} booked, ${moved} moved, ${off} cancelled`);
            await sound();
        });
        await check('visits: one clinic takes its doctor off a service and back while another books them, and somebody is added during the hourly run: none stuck, no day missed', async () => {
            const doctor = randomUUID();
            const [a, b] = [await clinic([doctor]), await clinic([doctor])];
            await extendOpenings(db);
            const t = (await at(16, 480)).getTime();
            const odd = new Set<string>();
            // What saving the settings will do (step 3 of the plan): lock_setup() first, then the changes, then the times.
            const save = async (who: string, change: (tx: pg.PoolClient) => Promise<unknown>) => {
                const tx = await admin.connect();
                try {
                    await tx.query('begin');
                    await tx.query('select messaging.lock_setup($1, $2)', [b.id, [who]]);
                    const { end } = (await tx.query<{ end: string }>('select built_to::text as "end" from messaging.schedules where provider_id = $1', [b.id])).rows[0]!;
                    await change(tx);
                    await tx.query('select messaging.build_openings($1, $2, current_date - 1, $3)', [b.id, who, end]);
                    await tx.query('commit');
                } catch (err) { odd.add((err as { code: string }).code); await tx.query('rollback'); } finally { tx.release(); }
            };
            const does = async (tx: pg.PoolClient, who: string) => {
                await tx.query('insert into messaging.service_calendars values ($1, $2, $3)', [b.id, b.service, who]);
                await tx.query(`insert into messaging.calendar_hours (provider_id, service_id, calendar_id, weekday, from_minute, to_minute)
                    select $1, $2, $3, w, 480, 1080 from generate_series(1, 7) w`, [b.id, b.service, who]);
            };
            let on = true;
            const settings = (async () => {
                for (let i = 0; i < 25; i += 1) {
                    await save(doctor, (tx) => tx.query('delete from messaging.service_calendars where provider_id = $1', [b.id]));
                    await save(doctor, (tx) => does(tx, doctor));
                }
                on = false;
            })();
            const people = Array.from({ length: 10 }, async () => {
                while (on) {
                    const r = await book(a, new Date(t + Math.floor(Math.random() * 1000) * 10 * 60_000), doctor);
                    if (r.code && !REFUSED.has(r.code)) odd.add(r.code);
                }
            });
            await Promise.all([settings, ...people]);
            assert.deepEqual([...odd], []);
            // Somebody new, while the hourly run finds the next day to do.
            const added = randomUUID();
            await rows(`update messaging.schedules set built_to = built_to - 1 where provider_id = $1`, [b.id]);
            await rows(`delete from messaging.openings o using messaging.schedules s where o.provider_id = s.provider_id and o.day > s.built_to`);
            await save(added, async (tx) => {
                await tx.query(`insert into messaging.calendars (provider_id, calendar_id, kind) values ($1, $2, 'doctor')`, [b.id, added]);
                await does(tx, added);
                await extendOpenings(db);
            });
            await extendOpenings(db);
            await sound();
        });
        await check('visits: the clinic changes the service, or stops offering it, while a booking, a yes and a move wait: each is told to look again', async () => {
            const c = await clinic([randomUUID()]);
            const d = c.doctors[0]!;
            await extendOpenings(db);
            const patient = person(randomUUID());
            await rows(`insert into messaging.consents (user_id, kind, notice_version, language) values ($1, 'given', '2026-12-31', 'en')`, [patient.userId]);
            const asked = await call(patient, 'messaging.ask_visit($1, $2, $3, null, $4, $5)', [c.id, c.service, JSON.stringify([{ at: await at(18, 600) }]), 'Inventada Prueba', randomUUID()]);
            const booked = await book(c, await at(18, 660), d);
            assert.ok(asked.id && booked.id, `${asked.code} ${booked.code}`);
            for (const change of ['minutes = 90', 'archived_at = now()']) {
                const tx = await admin.connect();
                try {
                    await tx.query('begin');
                    await tx.query('select messaging.lock_setup($1, $2)', [c.id, [d]]);
                    await tx.query(`update messaging.services set ${change} where provider_id = $1`, [c.id]);
                    await tx.query('select messaging.build_openings(provider_id, $2, current_date - 1, built_to) from messaging.schedules where provider_id = $1', [c.id, d]);
                    const waiting: Promise<Answer>[] = [
                        book(c, await at(18, 840), d),
                        call(c.desk, 'messaging.confirm_visit($1)', [asked.id]),
                        call(c.desk, 'messaging.move_visit($1, $2, $3)', [booked.id, d, await at(18, 960)]),
                    ];
                    await new Promise((ok) => setTimeout(ok, 300));
                    await tx.query('commit');
                    assert.deepEqual((await Promise.all(waiting)).map((a) => a.code), ['55000', '55000', '55000'], change);
                } finally { tx.release(); }
            }
            await sound();
        });
        await check('visits: the migrations are applied again, as with every release, while people book: neither is refused, 5 times', async () => {
            const folder = new URL('../../db/', import.meta.url);
            const files = ['lock.sql', ...readdirSync(new URL('migrations/', folder)).filter((f) => f.endsWith('.sql')).sort().map((f) => `migrations/${f}`)];
            const release = files.map((f) => readFileSync(new URL(f, folder), 'utf8')).join('\n');
            const all = [await clinic([randomUUID(), randomUUID()]), await clinic([randomUUID()])];
            await extendOpenings(db);
            const t = (await at(20, 480)).getTime();
            const odd = new Set<string>();
            let on = true;
            let done = 0;
            const people = Array.from({ length: 10 }, async () => {
                while (on) {
                    const c = all[Math.floor(Math.random() * all.length)]!;
                    const a = await book(c, new Date(t + Math.floor(Math.random() * 1000) * 10 * 60_000), null);
                    const b = a.id ? await call(c.desk, 'messaging.cancel_visit($1)', [a.id]) : null;
                    for (const x of [a.code, b?.code]) if (x && !REFUSED.has(x)) odd.add(x);
                    done += b?.id ? 1 : 0;
                }
            });
            try {
                for (let i = 0; i < 5; i += 1) {
                    // In one go, in one transaction, as migrate.sh has psql do.
                    const tx = await admin.connect();
                    try { await tx.query(`begin;\n${release}\ncommit;`); } catch (err) { odd.add(`release ${(err as { code: string }).code}`); await tx.query('rollback'); } finally { tx.release(); }
                    await new Promise((ok) => setTimeout(ok, 100));
                }
            } finally { on = false; await Promise.all(people); }
            assert.deepEqual([...odd], []);
            assert.ok(done > 20, String(done));
            await sound();
        });
        await check('visits: a request that waited for the patient\'s deletion to finish is refused, and leaves nothing of them', async () => {
            const c = await clinic([randomUUID()]);
            await extendOpenings(db);
            const gone = person(randomUUID());
            await rows(`insert into messaging.consents (user_id, kind, notice_version, language) values ($1, 'given', '2026-12-31', 'en')`, [gone.userId]);
            const tx = await admin.connect();
            try {
                await tx.query('begin');
                await tx.query('select pg_advisory_xact_lock(messaging.erasure_lock($1))', [gone.userId]);
                const asking = call(gone, 'messaging.ask_visit($1, $2, $3, null, $4, $5)', [c.id, c.service, JSON.stringify([{ at: await at(17, 600) }]), 'Ya Borrada', randomUUID()]);
                await new Promise((ok) => setTimeout(ok, 300));
                // As the deletion leaves it: erase_one() in 0001.
                await tx.query(`insert into messaging.consents (user_id, kind, notice_version, language) values ($1, 'withdrawn', '2026-12-31', 'en')`, [gone.userId]);
                await tx.query('commit');
                assert.equal((await asking).code, '42501');
            } finally { tx.release(); }
            assert.equal((await rows('select 1 from messaging.patients where user_id = $1', [gone.userId])).length, 0);
        });
        await check('visits: the clinic confirms a patient\'s new time while the patient calls off the old one: one of the two happens, 30 times', async () => {
            const c = await clinic([randomUUID()]);
            await extendOpenings(db);
            const luis = person(P.luis);
            const ask = async (t: Date, moves: string | null) => {
                const a = await call(luis, 'messaging.ask_visit($1, $2, $3, $4, $5, $6)', [c.id, c.service, JSON.stringify([{ at: t }]), moves, 'Luis Ejemplo', randomUUID()]);
                assert.ok(a.id, a.code);
                return a.id;
            };
            for (let i = 0; i < 30; i += 1) {
                const first = await ask(await at(20 + i, 600), null);
                assert.equal((await call(c.desk, 'messaging.confirm_visit($1)', [first])).code, undefined);
                const next = await ask(await at(20 + i, 800), first);
                const [yes, no] = await Promise.all([call(c.desk, 'messaging.confirm_visit($1)', [next]), call(luis, 'messaging.cancel_visit($1)', [first])]);
                const now = (await rows<{ status: string }>('select status from messaging.visits where id = any ($1::uuid[]) order by created_at, id', [[first, next]])).map((r) => r.status).join(' ');
                assert.ok(now === (yes.code ? 'cancelled replaced' : 'replaced confirmed') && Boolean(yes.code) !== Boolean(no.code), `${now} ${yes.code} ${no.code}`);
                if (!yes.code) assert.equal((await call(luis, 'messaging.cancel_visit($1)', [next])).code, undefined);
            }
            await sound();
        });
        await check('visits: an open screen is told which appointment changed, at the clinic and the patient\'s, and nobody else\'s', async () => {
            const app = await startApp(db);
            const c = await clinic([P.lopez], 30, 10, L.juarez);
            await extendOpenings(db);
            const stop = new AbortController();
            const heard: Record<string, string> = {};
            const listen = async (who: string) => {
                heard[who] = '';
                const res = await fetch(`${app.base}/v1/live`, { headers: { authorization: `Bearer demo:${who}` }, signal: stop.signal });
                void (async () => { for await (const bytes of res.body!) heard[who] += new TextDecoder().decode(bytes as Uint8Array); })().catch(() => undefined);
            };
            try {
                await Promise.all([P.desk, P.luis, P.ana, P.tijuana].map(listen));
                const a = await call(person(P.luis), 'messaging.ask_visit($1, $2, $3, null, $4, $5)', [c.id, c.service, JSON.stringify([{ at: await at(15, 600) }]), 'Luis Ejemplo', randomUUID()]);
                assert.ok(a.id, a.code);
                const line = `data: ${JSON.stringify({ kind: 'visit', listing: L.juarez, visit: a.id })}\n`;
                for (let i = 0; i < 100 && !(heard[P.desk]!.includes(line) && heard[P.luis]!.includes(line)); i += 1) await new Promise((ok) => setTimeout(ok, 30));
                assert.ok(heard[P.desk]!.includes(line) && heard[P.luis]!.includes(line), JSON.stringify(heard));
                await new Promise((ok) => setTimeout(ok, 600));
                assert.ok(!heard[P.ana]!.includes('visit') && !heard[P.tijuana]!.includes('visit'));
            } finally {
                stop.abort();
                app.close();
            }
        });
    } finally {
        // Nothing of it stays for the checks after.
        await rows('delete from messaging.patients where provider_id = any ($1::uuid[])', [made]);
        await rows('delete from messaging.schedules where provider_id = any ($1::uuid[])', [made]);
        await rows('delete from messaging.visit_steps');
        await admin.end();
    }
}
