// The clinic's calendar, second version (docs/appointments-architecture-plan.md, step 4): what is booked and free,
// the requests waiting, booking for a patient, and the history. Who may do what, and whether a time can be given,
// are the database's (0008_visits.sql, 0010_calendar.sql).
//
// The clinic's team sees everyone's; a doctor who isn't on it, their own calendar and the requests that are or could
// be theirs. Days and minutes are on the clinic's clock. Lists of free times are in short rows, not objects: a large
// clinic's day has thousands.
import { refusal } from './appointments.js';
import { busyIn, type Busy } from './busy.js';
import { isUuid, type RequestContext } from './context.js';
import { withContext, type Tx } from './db.js';
import { HttpError, forbidden, invalid } from './errors.js';
import { choiceParam, intParam, nameField, uuidField, uuidParam } from './http.js';
import { fold } from './name-search.js';
import { searchParam, type App, type Request } from './routing.js';
import { ready, type SetupAt } from './setup.js';
import { addDays, addMonths, isDay, momentIn, wallTime } from './slots.js';

/** The listing, as the routes found it, and whose own Google Calendars may be asked. */
export interface VisitsAt extends SetupAt { there: readonly string[] }
/** One request: who asks, at which listing. */
export interface Asked { app: App; ctx: RequestContext; at: VisitsAt; r: Request }

/** Requests shown at once: the ones waiting longest. */
const MAX_REQUESTS = 200;
const PAGE = 20;
const PATIENTS = 6;
/** Beyond this, "99+" is enough. */
const MAX_COUNT = 100;

/** Whose calendars this person sees here: null for the team, everyone's. */
const own = (ctx: RequestContext, id: string): string[] | null =>
    ctx.providerIds.includes(id) ? null : ctx.doctorLinks.filter((l) => l.startsWith(`${id}:`)).map((l) => l.split(':')[1]!);
/** Of those, the one asked for. */
function whose({ ctx, at }: Asked, calendar: string | null): string[] | null {
    const mine = own(ctx, at.id);
    if (calendar === null) return mine;
    if (mine && !mine.includes(calendar)) throw forbidden('not_yours');
    return [calendar];
}

async function ask<T extends Record<string, unknown>>(tx: Tx, sql: string, params: unknown[]): Promise<T[]> {
    try { return (await tx.query<T>(sql, params)).rows; } catch (err) {
        // Not in their hours any more: for whoever is booking, the same as gone.
        if ((err as { code?: string; message?: string })?.code === '22023' && (err as Error).message === 'closed') throw new HttpError(409, 'time_taken');
        throw refusal(err);
    }
}
/** In one transaction as this person, with the clinic's people as they are now. */
const reading = <T>({ app, ctx, at }: Asked, work: (tx: Tx) => Promise<T>): Promise<T> =>
    withContext(app.db, ctx, async (tx) => { await ready(tx, at); return work(tx); });
/** Whoever was shown these is recorded. */
const seen = (tx: Tx, { at, r }: Asked, ids: readonly string[]) =>
    ids.length > 0 ? tx.query('select messaging.audit_visits($1, $2::uuid[], $3)', [at.id, [...new Set(ids)], r.requestId]) : null;

// ---------------------------------------------------------------- Google Calendar

/** Someone's busy time in Google on one day. */
type BusyDay = [calendar: string, day: string, from: number, to: number];

const google = ({ app, ctx, at }: Asked, days: readonly string[], refs: readonly string[] | null, deciding = false): Promise<Busy> =>
    busyIn(app, ctx, { id: at.id, zone: at.place.timeZone, there: at.there, second: true }, days.map((d) => Date.parse(`${d}T12:00:00Z`)), { refs, deciding });

/** A day at a time, on the clinic's clock. */
function byDay(busy: Busy, zone: string, first: string, last: string): BusyDay[] {
    return busy.taken.flatMap(({ ref, at, minutes }) => {
        const [a, b] = [wallTime(at, zone), wallTime(at + minutes * 60_000, zone)];
        const out: BusyDay[] = [];
        for (let day = a.day < first ? first : a.day; day <= b.day && day <= last; day = addDays(day, 1)) {
            const [from, to] = [day === a.day ? a.minute : 0, day === b.day ? b.minute : 1440];
            if (to > from) out.push([ref, day, from, to]);
        }
        return out;
    });
}
/** Whether somebody is busy there from a minute of the day, for that long. */
function busyThen(spans: readonly BusyDay[]) {
    const by = new Map<string, [number, number][]>();
    for (const [ref, day, from, to] of spans) { const k = `${ref} ${day}`; by.set(k, [...(by.get(k) ?? []), [from, to]]); }
    return (ref: string, day: string, minute: number, long: number) => (by.get(`${ref} ${day}`) ?? []).some(([from, to]) => from < minute + long && minute < to);
}

// ---------------------------------------------------------------- what is free

interface Opening extends Record<string, unknown> { calendar: string; service: string; day: string; minutes: number[]; long: number }
/** What is ready to be given, without what has passed today. */
const openings = (tx: Tx, at: VisitsAt, from: string, to: string, calendars: readonly string[] | null, service: string | null) => ask<Opening>(tx,
    `select o.calendar_id as calendar, o.service_id as service, o.day::text as day, m.left as minutes, v.minutes + v.gap_minutes as long
       from messaging.openings o join messaging.services v on v.id = o.service_id join messaging.schedules s on s.provider_id = o.provider_id
      cross join lateral (select (now() at time zone s.time_zone) as t) n
      cross join lateral (select case when o.day > n.t::date then o.minutes
                                      else array(select x from unnest(o.minutes) x where x > extract(hour from n.t) * 60 + extract(minute from n.t)) end as left) m
      where o.provider_id = $1 and o.day between greatest($2::date, n.t::date) and $3::date and ($4::uuid[] is null or o.calendar_id = any ($4)) and ($5::uuid is null or o.service_id = $5)
        and cardinality(m.left) > 0
      order by o.day, o.calendar_id, o.service_id`, [at.id, from, to, calendars, service]);
/** Without the times they are busy in Google. */
function without(all: readonly Opening[], busy: readonly BusyDay[]): Opening[] {
    if (busy.length === 0) return [...all];
    const then = busyThen(busy);
    return all.map((o) => ({ ...o, minutes: o.minutes.filter((m) => !then(o.calendar, o.day, m, o.long)) })).filter((o) => o.minutes.length > 0);
}

// ---------------------------------------------------------------- appointments

interface VisitRow extends Record<string, unknown> {
    id: string; calendar: string; service: string; kind: string; name: string | null; minutes: number; day: string; minute: number; status: string; patient: string | null;
}
const VISIT = `v.id, v.calendar_id as calendar, v.service_id as service, v.kind, v.service_name as name, v.minutes, (v.starts_at at time zone s.time_zone)::date::text as day,
    (extract(hour from v.starts_at at time zone s.time_zone) * 60 + extract(minute from v.starts_at at time zone s.time_zone))::int as minute, v.status, p.name as patient`;
const VISITS = 'from messaging.visits v join messaging.schedules s on s.provider_id = v.provider_id left join messaging.patients p on p.id = v.patient_id';
/** Of everything there, what is theirs to see: not their own as a patient, which is on their own page. */
const THEIRS = 'v.provider_id = $1 and v.patient_id <> all ((select messaging.my_patient_ids())::uuid[])';

function dayParam(r: Request, key: string): string {
    const day = r.url.searchParams.get(key) ?? '';
    if (!isDay(day) || day < '2020-01-01' || day > '2099-12-31') throw invalid(key);
    return day;
}

/** Up to a week of the calendar: of everyone, or of one person. */
export async function readCalendar(q: Asked) {
    const from = dayParam(q.r, 'from');
    const to = addDays(from, intParam(q.r.url, 'days', 1, 1, 7)! - 1);
    const only = whose(q, uuidParam(q.r.url, 'calendar'));
    const [busy, read] = await Promise.all([google(q, [from, to], only), reading(q, async (tx) => {
        const hours = await ask<{ calendar: string; service: string; day: string; from: number; to: number }>(tx,
            `select d.calendar_id as calendar, d.service_id as service, x.day::date::text as day, h.from_minute as "from", h.to_minute as "to"
               from messaging.service_calendars d
               join messaging.services v on v.id = d.service_id and v.archived_at is null and v.needs_appointment
               join messaging.calendars c on c.provider_id = d.provider_id and c.calendar_id = d.calendar_id and c.archived_at is null
              cross join generate_series($2::date, $3::date, interval '1 day') x (day)
               join messaging.calendar_hours h on h.provider_id = d.provider_id and h.service_id = d.service_id and h.calendar_id = d.calendar_id
                and (h.day = x.day::date or (h.weekday = extract(isodow from x.day) and not exists (
                     select 1 from messaging.calendar_hours o where o.provider_id = d.provider_id and o.service_id = d.service_id and o.calendar_id = d.calendar_id and o.day = x.day::date)))
              where d.provider_id = $1 and ($4::uuid[] is null or d.calendar_id = any ($4))
                and not exists (select 1 from messaging.days_off f where f.provider_id = d.provider_id and (f.calendar_id is null or f.calendar_id = d.calendar_id)
                                 and (f.service_ids is null or d.service_id = any (f.service_ids)) and x.day::date between f.from_day and f.to_day)
              order by 3, 1, 4`, [q.at.id, from, to, only]);
        const visits = await ask<VisitRow>(tx,
            `select ${VISIT} ${VISITS} where ${THEIRS} and v.status in ('confirmed', 'no_show') and ($4::uuid[] is null or v.calendar_id = any ($4))
                and v.starts_at >= $2::date::timestamp at time zone s.time_zone and v.starts_at < ($3::date + 1)::timestamp at time zone s.time_zone
              order by v.starts_at, v.id`, [q.at.id, from, to, only]);
        await seen(tx, q, visits.map((v) => v.id));
        return { hours, visits, open: await openings(tx, q.at, from, to, only, null) };
    })]);
    const zone = q.at.place.timeZone;
    const spans = byDay(busy, zone, from, to);
    const now = wallTime(Date.now(), zone);
    return {
        listingId: q.at.id, from, to, now, visits: read.visits,
        hours: read.hours.map((h) => [h.calendar, h.service, h.day, h.from, h.to]),
        open: without(read.open, spans).map((o) => [o.calendar, o.service, o.day, o.minutes]),
        busy: spans, /** Whose Google Calendar couldn't be read. */ unread: busy.unread,
    };
}

/** Everyone's week: how many times are left each day, for one service or any. */
export async function readWeek(q: Asked) {
    const from = dayParam(q.r, 'from');
    const to = addDays(from, 6);
    const service = uuidParam(q.r.url, 'service');
    const only = own(q.ctx, q.at.id);
    const [busy, open] = await Promise.all([google(q, [from, to], only), reading(q, (tx) => openings(tx, q.at, from, to, only, service))]);
    const by = new Map<string, Set<number>>();
    for (const o of without(open, byDay(busy, q.at.place.timeZone, from, to))) {
        const k = `${o.calendar} ${o.day}`;
        const set = by.get(k) ?? new Set<number>();
        for (const m of o.minutes) set.add(m);
        by.set(k, set);
    }
    return { listingId: q.at.id, from, left: [...by].map(([k, set]) => [...k.split(' '), set.size]) };
}

/** How many are booked each day of a month, by person and service: [day of the month, person, service, how many], by their place in the two lists. */
export async function readMonth(q: Asked) {
    const month = q.r.url.searchParams.get('month') ?? '';
    if (!isDay(`${month}-01`)) throw invalid('month');
    const only = own(q.ctx, q.at.id);
    const rows = await reading(q, (tx) => ask<{ day: number; calendar: string; service: string; n: number }>(tx,
        `select extract(day from v.starts_at at time zone s.time_zone)::int as day, v.calendar_id as calendar, v.service_id as service, count(*)::int as n
           from messaging.visits v join messaging.schedules s on s.provider_id = v.provider_id
          where ${THEIRS} and v.status in ('confirmed', 'no_show') and ($4::uuid[] is null or v.calendar_id = any ($4))
            and v.starts_at >= $2::date::timestamp at time zone s.time_zone and v.starts_at < $3::date::timestamp at time zone s.time_zone
          group by 1, 2, 3 order by 1, 2, 3`, [q.at.id, `${month}-01`, addMonths(`${month}-01`, 1), only]));
    const calendars = [...new Set(rows.map((x) => x.calendar))];
    const services = [...new Set(rows.map((x) => x.service))];
    return { listingId: q.at.id, month, calendars, services, booked: rows.map((x) => [x.day, calendars.indexOf(x.calendar), services.indexOf(x.service), x.n]) };
}

/** A month of free times for one service, with one person or anyone: with anyone, each time has who has the most room that day. */
export async function readTimes(q: Asked) {
    const month = q.r.url.searchParams.get('month') ?? '';
    const service = uuidParam(q.r.url, 'service');
    if (!isDay(`${month}-01`)) throw invalid('month');
    if (!service) throw invalid('service');
    const only = whose(q, uuidParam(q.r.url, 'calendar'));
    const last = addDays(addMonths(`${month}-01`, 1), -1);
    const [busy, open] = await Promise.all([google(q, [`${month}-01`], only), reading(q, (tx) => openings(tx, q.at, `${month}-01`, last, only, service))]);
    const days: Record<string, Map<number, { who: string; room: number }>> = {};
    for (const o of without(open, byDay(busy, q.at.place.timeZone, `${month}-01`, last))) {
        const day = (days[o.day] ??= new Map());
        for (const m of o.minutes) if ((day.get(m)?.room ?? 0) < o.minutes.length) day.set(m, { who: o.calendar, room: o.minutes.length });
    }
    return { month, service, days: Object.fromEntries(Object.entries(days).map(([day, all]) => [day, [...all].sort((a, b) => a[0] - b[0]).map(([m, { who }]) => [m, who])])) };
}

/** The first day each person who does a service has something free, of the next ten they are in. */
export async function readNext(q: Asked) {
    const service = uuidParam(q.r.url, 'service');
    if (!service) throw invalid('service');
    const only = own(q.ctx, q.at.id);
    const today = wallTime(Date.now(), q.at.place.timeZone).day;
    const open = await reading(q, (tx) => ask<Opening>(tx,
        `select d.calendar_id as calendar, d.service_id as service, o.day::text as day, o.minutes, v.minutes + v.gap_minutes as long
           from messaging.service_calendars d join messaging.services v on v.id = d.service_id
          cross join lateral (select x.day, x.minutes from messaging.openings x where x.provider_id = d.provider_id and x.service_id = d.service_id and x.calendar_id = d.calendar_id
                                 and x.day >= $3::date order by x.day limit 10) o
          where d.provider_id = $1 and d.service_id = $2 and ($4::uuid[] is null or d.calendar_id = any ($4)) order by o.day`, [q.at.id, service, today, only]));
    const busy = open.length > 0 ? await google(q, [...new Set(open.map((o) => `${o.day.slice(0, 7)}-15`))], [...new Set(open.map((o) => o.calendar))]) : null;
    const now = wallTime(Date.now(), q.at.place.timeZone);
    const next: Record<string, string> = {};
    for (const o of without(open, busy ? byDay(busy, q.at.place.timeZone, today, open[open.length - 1]!.day) : [])) {
        if (o.day > now.day || o.minutes.some((m) => m > now.minute)) next[o.calendar] ??= o.day;
    }
    return { service, next };
}

// ---------------------------------------------------------------- requests

/** The requests waiting for this person's answer, the oldest first. */
export const readRequests = (q: Asked) => reading(q, async (tx) => {
    const rows = await ask<Record<string, unknown> & { id: string; choices: { calendar: string | null }[] }>(tx,
        `select v.id, v.service_id as service, v.kind, v.service_name as name, v.minutes, v.created_at as "askedAt", v.time_zone as "timeZone", p.name as patient, p.phone,
                (select json_agg(json_build_object('position', c.position, 'calendar', c.calendar_id, 'day', (c.starts_at at time zone s.time_zone)::date,
                                                   'minute', extract(hour from c.starts_at at time zone s.time_zone) * 60 + extract(minute from c.starts_at at time zone s.time_zone), 'passed', c.starts_at <= now()) order by c.position)
                   from messaging.visit_choices c where c.visit_id = v.id) as choices,
                (select json_build_object('id', m.id, 'day', (m.starts_at at time zone s.time_zone)::date, 'minute', extract(hour from m.starts_at at time zone s.time_zone) * 60 + extract(minute from m.starts_at at time zone s.time_zone))
                   from messaging.visits m where m.id = v.moves_id and m.status = 'confirmed' and m.starts_at > now()) as moves
           ${VISITS} where v.id in (select messaging.waiting_visits($1)) order by v.created_at, v.id limit $2`, [q.at.id, MAX_REQUESTS + 1]);
    const requests = rows.slice(0, MAX_REQUESTS);
    await seen(tx, q, requests.map((v) => v.id));
    const only = own(q.ctx, q.at.id);
    /** A doctor turns down only what is theirs alone (decline_visit()): a colleague may still take the rest. */
    const mayDecline = (v: (typeof requests)[number]) => only === null || v.choices.every((c) => c.calendar !== null && only.includes(c.calendar));
    return { listingId: q.at.id, requests: requests.map((v) => ({ ...v, mayDecline: mayDecline(v) })), more: rows.length > MAX_REQUESTS };
});

/** Who is free at each of a request's times, of those this person books for. `busy`: of them, who has something in Google then: told, never decided on, since the clinic may have put this same patient there. */
export async function readWhoCan(q: Asked, id: string) {
    const { free, times } = await reading(q, async (tx) => ({
        free: await ask<{ position: number; calendar: string }>(tx, 'select w.position, w.calendar from messaging.who_can($1) w order by 1, 2', [id]),
        times: await ask<{ position: number; at: Date; minutes: number }>(tx, 'select c.position, c.starts_at as at, v.minutes from messaging.visit_choices c join messaging.visits v on v.id = c.visit_id where v.id = $1 and v.provider_id = $2', [id, q.at.id]),
    }));
    const zone = q.at.place.timeZone;
    const there = [...new Set(free.map((f) => f.calendar))];
    const busy = there.length > 0 ? await google(q, times.map((t) => wallTime(t.at.getTime(), zone).day), there) : null;
    const taken = (ref: string, t: { at: Date; minutes: number }) => (busy?.taken ?? []).some((b) => b.ref === ref && b.at < t.at.getTime() + t.minutes * 60_000 && b.at + b.minutes * 60_000 > t.at.getTime());
    return {
        id, choices: times.map((t) => {
            const who = free.filter((f) => f.position === t.position).map((f) => f.calendar);
            return { position: t.position, free: who, busy: who.filter((ref) => taken(ref, t)) };
        }),
    };
}

// ---------------------------------------------------------------- one appointment, and finding them

/** Everything the clinic sees of one: with the patient's next, what came before, and their conversation. */
async function oneVisit(tx: Tx, q: Asked, id: string) {
    const only = own(q.ctx, q.at.id);
    const [v] = await ask<VisitRow & { patientId: string }>(tx,
        `select ${VISIT}, v.patient_id as "patientId", v.number, v.note, v.cancelled_by as "cancelledBy", case when v.status = 'cancelled' then v.updated_at end as "cancelledAt", v.let_go_at is not null as "letGo", v.gap_minutes as "gapMinutes",
                v.starts_at <= now() as begun, p.phone, p.email, p.born::text as born, p.user_id is not null as connected,
                (select c.id from messaging.conversations c where c.provider_id = v.provider_id and c.patient_user_id = p.user_id) as thread,
                exists (select 1 from messaging.services x join messaging.service_calendars d on d.provider_id = x.provider_id and d.service_id = x.id join messaging.calendars k on k.provider_id = d.provider_id and k.calendar_id = d.calendar_id
                         where x.id = v.service_id and x.archived_at is null and x.needs_appointment and k.archived_at is null and ($3::uuid[] is null or d.calendar_id = any ($3))) as offered
           ${VISITS} where ${THEIRS} and v.id = $2 and v.status in ('confirmed', 'no_show', 'cancelled') and v.number is not null and ($3::uuid[] is null or v.calendar_id = any ($3))`, [q.at.id, id, only]);
    if (!v) throw new HttpError(409, 'appointment_changed');
    const others = await ask<VisitRow & { ahead: boolean }>(tx,
        `select ${VISIT}, v.starts_at > now() as ahead ${VISITS} where ${THEIRS} and v.patient_id = $2 and v.id <> $3 and v.status in ('confirmed', 'no_show', 'cancelled') and v.number is not null
          order by v.starts_at desc limit 30`, [q.at.id, v.patientId, id]);
    await seen(tx, q, [id, ...others.map((o) => o.id)]);
    const ahead = others.filter((o) => o.ahead && o.status === 'confirmed');
    return { ...v, next: ahead[ahead.length - 1] ?? null, others: others.filter((o) => !ahead.includes(o)).slice(0, 4) };
}
export const readVisit = (q: Asked, id: string) => reading(q, async (tx) => ({ visit: await oneVisit(tx, q, id) }));

/** What somebody typed to find a patient: a phone, an e-mail, or part of a name. Of a phone its last ten digits, which are the same with the country's code or without. */
function lookFor(text: string): { by: 'name' | 'phone' | 'email'; text: string } | null {
    const t = text.trim();
    if (t.includes('@')) return t.length > 2 ? { by: 'email', text: t.toLowerCase() } : null;
    if (/^[\d\s()+.-]+$/.test(t)) { const digits = t.replace(/\D/g, ''); return digits.length > 2 ? { by: 'phone', text: digits.slice(-10) } : null; }
    return [...t].length > 1 ? { by: 'name', text: fold(t) } : null;
}
/** "k7m4 q2xr" is K7M4-Q2XR; null for anything that isn't a whole confirmation number. */
function numberIn(text: string): string | null {
    const bare = text.replace(/[\s-]/g, '').toUpperCase();
    return /^[2-9B-DF-HJKMNP-TV-Z]{8}$/.test(bare) ? `${bare.slice(0, 4)}-${bare.slice(4)}` : null;
}
/** Whose appointments a search is about, as SQL and what it needs: everyone it fits, and whoever has that number. They can be thousands, so they stay in the database. Null: nothing was typed. */
function searched(q: Asked, first: number): { ids: string; params: unknown[] } | null {
    const text = searchParam(q.r);
    if (!text) return null;
    const look = lookFor(text);
    return {
        ids: `(messaging.patients_like($1, $${first}, $${first + 1}) || array(select x.patient_id from messaging.visits x where x.provider_id = $1 and x.number = $${first + 2}))`,
        params: [look?.by ?? 'name', look?.text ?? '', numberIn(text)],
    };
}

/** From the calendar's search: the next ones first, then those that were. */
export const findVisits = (q: Asked) => reading(q, async (tx) => {
    const look = searched(q, 3);
    if (!look) throw invalid('search');
    const visits = await ask<VisitRow>(tx,
        `select ${VISIT} ${VISITS} where ${THEIRS} and v.status in ('confirmed', 'no_show', 'cancelled') and v.number is not null and ($2::uuid[] is null or v.calendar_id = any ($2))
            and (v.number = $5 or v.patient_id in (select unnest(messaging.patients_like($1, $3, $4))))
          order by v.starts_at <= now(), case when v.starts_at > now() then v.starts_at end, v.starts_at desc, v.id limit 8`, [q.at.id, own(q.ctx, q.at.id), ...look.params]);
    await seen(tx, q, visits.map((v) => v.id));
    return { visits };
});

const TABS = ['again', 'cancelled', 'no_show', 'done'] as const;
/** Where a page ends, as the next one's start. */
const cursor = (v: { sortedAt: string; id: string }) => Buffer.from(`${v.sortedAt}|${v.id}`).toString('base64url');
function beforeParam(r: Request): [string | null, string | null] {
    const raw = r.url.searchParams.get('before');
    if (!raw) return [null, null];
    const [at, id] = Buffer.from(raw, 'base64url').toString().split('|');
    if (!at || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/.test(at) || Number.isNaN(Date.parse(at.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'))) || !isUuid(id)) throw invalid('before');
    return [at, id];
}
/** What was: a page of it, newest first. `again`: cancelled or didn't come, with no new date. */
export const readHistory = (q: Asked) => reading(q, async (tx) => {
    const tab = choiceParam(q.r.url, 'tab', TABS, 'again');
    const calendar = uuidParam(q.r.url, 'calendar');
    const service = uuidParam(q.r.url, 'service');
    const [at, id] = beforeParam(q.r);
    const only = whose(q, calendar);
    const look = searched(q, 8);
    const from = tab === 'again'
        ? `from messaging.book_again($1, $2, $3, ${look ? look.ids : 'null'}, $4::timestamptz, $5::uuid, $6) b join messaging.visits v on v.id = b.id`
        : 'from messaging.visits v';
    const rest = tab === 'again' ? 'where ($7::uuid[] is null or v.calendar_id = any ($7))' : `where ${THEIRS} and v.number is not null and ($2::uuid is null or v.calendar_id = $2) and ($3::uuid is null or v.service_id = $3)${look ? ` and v.patient_id in (select unnest(${look.ids}))` : ''}
            and ($4::timestamptz is null or (v.sorted_at, v.id) < ($4, $5::uuid)) and ($7::uuid[] is null or v.calendar_id = any ($7))
            and ${tab === 'done' ? "v.status = 'confirmed' and v.sorted_at <= now() and v.starts_at + make_interval(mins => v.minutes) <= now()" : `v.status = '${tab}'`}`;
    const rows = await ask<VisitRow & { sortedAt: string }>(tx,
        `with v as materialized (select v.* ${from} ${rest} order by v.sorted_at desc, v.id desc limit $6)
         select ${VISIT}, v.sorted_at::text as "sortedAt", v.cancelled_by as "cancelledBy", p.phone, v.let_go_at is not null as "letGo", (v.sorted_at at time zone s.time_zone)::date::text as "sortedDay",
                (select json_build_object('calendar', n.calendar_id, 'service', n.service_id, 'kind', n.kind, 'name', n.service_name, 'day', (n.starts_at at time zone s.time_zone)::date,
                                          'minute', extract(hour from n.starts_at at time zone s.time_zone) * 60 + extract(minute from n.starts_at at time zone s.time_zone))
                   from messaging.visits n where n.patient_id = v.patient_id and n.id <> v.id and case when v.status = 'confirmed' then n.status = 'confirmed' and n.starts_at > now() else messaging.is_new_date(n, w) end
                  order by n.starts_at <= now(), n.starts_at limit 1) as next
           from v join messaging.visits w on w.id = v.id join messaging.schedules s on s.provider_id = v.provider_id left join messaging.patients p on p.id = v.patient_id order by v.sorted_at desc, v.id desc`,
        [q.at.id, calendar, service, at, id, PAGE + 1, only, ...(look?.params ?? [])]);
    const visits = rows.slice(0, PAGE);
    await seen(tx, q, visits.map((v) => v.id));
    const [n] = await ask<{ n: number }>(tx, 'select count(*)::int as n from messaging.book_again($1, null, null, null, null, null, $2)', [q.at.id, MAX_COUNT]);
    return { tab, visits: visits.map((v) => ({ ...v, sortedAt: undefined })), before: rows.length > PAGE ? cursor(visits[PAGE - 1]!) : null, again: n!.n };
});

// ---------------------------------------------------------------- patients

interface PatientRow extends Record<string, unknown> { patient: string | null; account: string | null; name: string; phone: string | null; email: string | null; born: string | null; last: Date | null; next: Date | null; alike: boolean }
const patientRows = (tx: Tx, at: VisitsAt, by: string, text: string, born: string | null, limit: number, skip: number) => ask<PatientRow>(tx,
    'select patient, account, name, phone, email, born::text as born, last_visit as last, next_visit as next, alike from messaging.find_patients($1, $2, $3, $4, $5, $6)', [at.id, by, text, born, limit, skip]);
/** Their account's id only where it is what names them: they have no appointment here yet. */
const patientJson = (p: PatientRow, zone: string) => {
    const day = (t: Date | null) => t && wallTime(t.getTime(), zone).day;
    return { id: p.patient, account: p.patient ? null : p.account, name: p.name, phone: p.phone, email: p.email, born: p.born, connected: p.account !== null, last: day(p.last), next: day(p.next), alike: p.alike };
};
/** Who the clinic can book for, only when somebody searches, a page at a time. */
export const findPatients = (q: Asked) => reading(q, async (tx) => {
    const look = lookFor(searchParam(q.r) ?? '');
    if (!look) throw invalid('search');
    const page = intParam(q.r.url, 'page', 0, 0, 500)!;
    const rows = await patientRows(tx, q.at, look.by, look.text, null, PATIENTS + 1, page * PATIENTS);
    return { by: look.by, page, patients: rows.slice(0, PATIENTS).map((p) => patientJson(p, q.at.place.timeZone)), more: rows.length > PATIENTS };
});

/** Somebody the clinic writes down. */
function newPatient(body: Record<string, unknown>) {
    const empty = (v: unknown) => v === undefined || v === null || v === '';
    const phone = empty(body.phone) ? null : nameField(body, 'phone', 7, 40);
    const email = empty(body.email) ? null : nameField(body, 'email', 3, 254);
    if (phone !== null && (!/^[\d\s()+.-]+$/.test(phone) || phone.replace(/\D/g, '').length < 7)) throw invalid('phone');
    if (email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid('email');
    if (phone === null && email === null) throw invalid('phone');
    const born = empty(body.born) ? null : body.born;
    if (born !== null && (!isDay(born) || born <= '1900-01-01' || born > new Date().toISOString().slice(0, 10))) throw invalid('born');
    return { name: nameField(body, 'name', 1, 120), phone, email, born };
}

// ---------------------------------------------------------------- changes

/** A day and a minute of it, as a moment on the clinic's clock. */
function timeField(body: Record<string, unknown>, zone: string): { day: string; minute: number; at: string } {
    const { day, minute } = body;
    if (!isDay(day)) throw invalid('day');
    if (!Number.isInteger(minute) || (minute as number) < 0 || (minute as number) > 1439) throw invalid('minute');
    const m = minute as number;
    const at = momentIn(day, `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, zone);
    if (at === null) throw invalid('minute');
    return { day, minute: m, at: new Date(at).toISOString() };
}
/** Refused when they are busy in Google then: it isn't offered either. Asked before any transaction. */
async function notBusy(q: Asked, calendar: string, when: { day: string; minute: number }, long: number) {
    const busy = await google(q, [when.day], [calendar], true);
    if (busyThen(byDay(busy, q.at.place.timeZone, when.day, when.day))(calendar, when.day, when.minute, long)) throw new HttpError(409, 'time_taken');
}

/** Books for a patient: one of theirs (`id`), someone who writes to them (`account`), or someone new. With a new one's name already here, it answers who that is (`same`) and books nothing, until `sure`.
 * `client` sent again is the one booked the first time: with something else in it, or called off since, `already` says that this is how it is. */
export async function bookVisit(q: Asked, body: Record<string, unknown>) {
    const when = timeField(body, q.at.place.timeZone);
    const calendar = uuidField(body, 'calendar');
    const service = uuidField(body, 'service');
    const client = uuidField(body, 'client');
    const who = body.patient as Record<string, unknown>;
    if (!who || typeof who !== 'object' || Array.isArray(who)) throw invalid('patient');
    const fresh = who.id === undefined && who.account === undefined ? newPatient(who) : null;
    const [known, account] = fresh ? [null, null] : who.id === undefined ? [null, uuidField(who, 'account')] : [uuidField(who, 'id'), null];
    /** What this `client` booked before, if it did. */
    const before = async (tx: Tx) => {
        const [sent] = await ask<{ id: string; same: boolean }>(tx, `select v.id, v.status = 'confirmed' and v.service_id = $3 and v.calendar_id = $4 and v.starts_at = $5 and case when $6::uuid is not null then p.id = $6 when $7::uuid is not null then p.user_id = $7
                       else (p.name, p.phone, p.email, p.born) is not distinct from ($8::text, $9::text, $10::text, $11::date) end as same
                  from messaging.visits v join messaging.patients p on p.id = v.patient_id where v.provider_id = $1 and v.created_by = messaging.app_user() and v.client_id = $2`,
            [q.at.id, client, service, calendar, when.at, known, account, fresh?.name ?? null, fresh?.phone ?? null, fresh?.email ?? null, fresh?.born ?? null]);
        return sent && { visit: await oneVisit(tx, q, sent.id), ...(sent.same ? {} : { already: true }) };
    };
    const { sent, what } = await reading(q, async (tx) => ({
        sent: await before(tx),
        what: (await ask<{ long: number }>(tx, 'select v.minutes + v.gap_minutes as long from messaging.services v where v.provider_id = $1 and v.id = $2', [q.at.id, service]))[0],
    }));
    if (sent) return sent;
    if (!what) throw new HttpError(409, 'appointment_changed');
    await notBusy(q, calendar, when, what.long);
    return reading(q, async (tx) => {
        if (fresh && body.sure !== true) {
            const same = await patientRows(tx, q.at, 'same', fold(fresh.name), fresh.born, 3, 0);
            if (same.length > 0) return { same: same.map((p) => patientJson(p, q.at.place.timeZone)) };
        }
        const [p] = fresh ? await ask<{ id: string }>(tx, 'select messaging.add_patient($1, $2, $3, $4, $5, $6) as id', [q.at.id, fresh.name, fresh.phone, fresh.email, fresh.born, client])
            : account ? await ask<{ id: string }>(tx, 'select messaging.patient_of_account($1, $2) as id', [q.at.id, account]) : [{ id: known! }];
        const [b] = await ask<{ r: { id: string; changed: boolean } }>(tx, 'select messaging.book_visit($1, $2, $3, $4, $5, $6) as r', [q.at.id, p!.id, service, calendar, when.at, client]);
        // Both at once: this one waited for the other, which is the one booked.
        return (b!.r.changed ? null : await before(tx)) ?? { visit: await oneVisit(tx, q, b!.r.id) };
    });
}

/** One change to one appointment of this listing, and how it is after. */
const change = (q: Asked, id: string, call: string, params: unknown[]) => reading(q, async (tx) => {
    // The address says which clinic: an appointment of another one isn't there.
    const [here] = await ask<{ n: number }>(tx, 'select 1 as n from messaging.visits where id = $1 and provider_id = $2', [id, q.at.id]);
    if (!here) throw new HttpError(404, 'not_found');
    await ask(tx, `select messaging.${call}`, [id, ...params]);
    return call.startsWith('decline_visit') ? { id } : { visit: await oneVisit(tx, q, id) };
});
/** Once a colleague has answered a request that could have been theirs, a doctor is refused: this is why, and what they are told. */
async function answer(q: Asked, work: () => Promise<unknown>, id: string) {
    try { return await work(); } catch (err) {
        if (!(err instanceof HttpError) || err.status !== 404) throw err;
        const [v] = await reading(q, (tx) => ask<{ n: number }>(tx, `select 1 as n from messaging.visits v where v.id = $1 and v.provider_id = $2 and v.status <> 'requested'
            and exists (select 1 from messaging.visit_choices c where c.visit_id = v.id and (c.calendar_id is null or c.calendar_id = any ($3::uuid[])))`, [id, q.at.id, own(q.ctx, q.at.id)]));
        throw v ? new HttpError(409, 'appointment_changed') : err;
    }
}
/** Yes, to one of the times asked for. `calendar`: with whom, when the patient chose nobody. */
export async function confirmVisit(q: Asked, id: string, body: Record<string, unknown>) {
    const { choice } = body;
    if (choice !== 1 && choice !== 2 && choice !== 3) throw invalid('choice');
    const calendar = body.calendar === null || body.calendar === undefined ? null : uuidField(body, 'calendar');
    return answer(q, () => change(q, id, 'confirm_visit($1, $2, $3)', [choice, calendar]), id);
}
export const declineVisit = (q: Asked, id: string) => answer(q, () => change(q, id, 'decline_visit($1)', []), id);
export const cancelVisit = (q: Asked, id: string) => change(q, id, 'cancel_visit($1)', []);
export async function moveVisit(q: Asked, id: string, body: Record<string, unknown>) {
    const when = timeField(body, q.at.place.timeZone);
    const calendar = uuidField(body, 'calendar');
    const { visit } = await readVisit(q, id);
    await notBusy(q, calendar, when, visit.minutes);
    return change(q, id, 'move_visit($1, $2, $3)', [calendar, when.at]);
}
const yes = (body: Record<string, unknown>, key: string): boolean => { if (typeof body[key] !== 'boolean') throw invalid(key); return body[key]; };
/** `came` false: they didn't; true: they did after all. */
export const noShow = async (q: Asked, id: string, body: Record<string, unknown>) => change(q, id, 'mark_no_show($1, $2)', [yes(body, 'came')]);
/** `back` false: they don't want a new date; true: on the list again. */
export const letGo = async (q: Asked, id: string, body: Record<string, unknown>) => change(q, id, 'let_go($1, $2)', [yes(body, 'back')]);
