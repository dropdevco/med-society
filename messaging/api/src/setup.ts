// What a clinic sets up for appointments, second version (docs/appointments-architecture-plan.md, step 3):
// its services and who does each, and every doctor's hours for each service. No patient is in any of it.
// Who may change what, and the free times that follow, are the database's (0009_hours_and_services.sql).
//
// Each overlay of the screens saves one thing, and what it was read with (`stamp`) goes back with it: a save over
// somebody else's newer change is refused (409 settings_changed).
import { TYPE_KINDS, setsBooking, type TypeKind } from './appointments.js';
import { audit } from './audit.js';
import { isUuid, type RequestContext } from './context.js';
import { isRefusal, type Tx } from './db.js';
import type { ClinicDoctor } from './doctors.js';
import { HttpError, forbidden, invalid } from './errors.js';
import { nameField, uuidField } from './http.js';
import type { ListingPlace } from './listings.js';
import { isDay } from './slots.js';

/** The listing, as the routes found it. */
export interface SetupAt { id: string; place: ListingPlace; doctors: readonly ClinicDoctor[] }

/** One stretch of hours, in minutes of the day on the clinic's clock: every week (1 Monday to 7 Sunday), or on one date. */
type Weekly = [weekday: number, from: number, to: number];
type Dated = [day: string, from: number, to: number];

/** The database's refusals, as answers to whoever is saving. */
function refused(err: unknown): unknown {
    if (isRefusal(err)) return forbidden('not_yours');
    switch ((err as { code?: unknown })?.code) {
        case '55000': return new HttpError(409, 'settings_changed');
        case '54000': return new HttpError(409, 'too_many');
        case '22023': return invalid((err as { message?: string }).message ?? 'request');
        default: return err;
    }
}
async function ask<T extends Record<string, unknown>>(tx: Tx, sql: string, params: unknown[]): Promise<T[]> {
    try { return (await tx.query<T>(sql, params)).rows; } catch (err) { throw refused(err); }
}

/** First in every read and every change: the clinic's row, and its people as Supabase has them now. Refuses anyone who doesn't work there. */
export async function ready(tx: Tx, at: SetupAt): Promise<void> {
    // A listing with no doctors (a practice of one, or a clinic that hasn't added any) is booked as itself.
    const people = at.doctors.length > 0 ? at.doctors.map((d) => d.doctorId) : [at.id];
    await ask(tx, 'select messaging.setup_ready($1, $2, $3::uuid[])', [at.id, at.place.guessed ? null : at.place.timeZone, people]);
}
const changed = (tx: Tx, ctx: RequestContext, requestId: string, at: SetupAt) => audit(tx, ctx, requestId, 'booking.settings', { providerId: at.id });

/** What the clinic offers and who does it. The hours in `does` are everyone's for its team, and for a doctor only their own. */
export async function readSetup2(tx: Tx, ctx: RequestContext, at: SetupAt) {
    await ready(tx, at);
    const all = setsBooking(ctx, at.id);
    const own = ctx.doctorLinks.filter((l) => l.startsWith(`${at.id}:`)).map((l) => l.split(':')[1]!);
    const [s] = await ask<{ time_zone: string; taking: boolean; notice_days: number; months_ahead: number; today: string }>(tx,
        `select time_zone, taking, notice_days, months_ahead, ((now() at time zone time_zone)::date)::text as today from messaging.schedules where provider_id = $1`, [at.id]);
    const people = await ask<{ id: string; kind: 'doctor' | 'room'; name: string | null }>(tx,
        'select calendar_id as id, kind, name from messaging.calendars where provider_id = $1 and archived_at is null order by kind, name, calendar_id', [at.id]);
    const services = await ask<{ id: string; kind: TypeKind; name: string | null; minutes: number; gapMinutes: number; needsAppointment: boolean; note: string | null; position: number; people: number; stamp: string }>(tx,
        `select v.id, v.kind, v.name, v.minutes, v.gap_minutes as "gapMinutes", v.needs_appointment as "needsAppointment", v.note, v.position, messaging.service_stamp(v.provider_id, v.id) as stamp,
                (select count(*)::int from messaging.service_calendars d join messaging.calendars c using (provider_id, calendar_id) where d.provider_id = v.provider_id and d.service_id = v.id and c.archived_at is null) as people
           from messaging.services v where v.provider_id = $1 and v.archived_at is null order by v.position, v.id`, [at.id]);
    const does = await ask<{ service: string; calendar: string; week: Weekly[] }>(tx,
        `select d.service_id as service, d.calendar_id as calendar,
                coalesce((select json_agg(json_build_array(h.weekday, h.from_minute, h.to_minute) order by h.weekday, h.from_minute) from messaging.calendar_hours h
                           where h.provider_id = d.provider_id and h.service_id = d.service_id and h.calendar_id = d.calendar_id and h.weekday is not null), '[]') as week
           from messaging.service_calendars d join messaging.services v on v.id = d.service_id and v.archived_at is null
           join messaging.calendars c on c.provider_id = d.provider_id and c.calendar_id = d.calendar_id and c.archived_at is null
          where d.provider_id = $1 and ($2 or d.calendar_id = any ($3::uuid[])) order by 1, 2`, [at.id, all, own]);
    return {
        listingId: at.id, timeZone: s!.time_zone, today: s!.today, taking: s!.taking, noticeDays: s!.notice_days, monthsAhead: s!.months_ahead,
        /** May change the services and everyone's hours; otherwise only their own. */
        all, people: all ? people : people.filter((p) => own.includes(p.id)), services, does,
    };
}

/** One person's hours for every service of the clinic, and the days off that are theirs or everyone's, from today on. */
export async function readPerson(tx: Tx, ctx: RequestContext, at: SetupAt, calendar: string) {
    await ready(tx, at);
    if (!setsBooking(ctx, at.id) && !ctx.doctorLinks.includes(`${at.id}:${calendar}`)) throw forbidden('not_yours');
    const [there] = await ask<{ today: string }>(tx, `select ((now() at time zone s.time_zone)::date)::text as today from messaging.calendars c join messaging.schedules s using (provider_id)
        where c.provider_id = $1 and c.calendar_id = $2 and c.archived_at is null`, [at.id, calendar]);
    // No longer there: a change since the list was read, not a mistake.
    if (!there) throw new HttpError(409, 'settings_changed');
    const services = await ask<{ id: string; does: boolean; stamp: string; week: Weekly[]; dates: Dated[] }>(tx,
        `select v.id, messaging.hours_stamp(v.provider_id, v.id, $2) as stamp,
                exists (select 1 from messaging.service_calendars d where d.provider_id = v.provider_id and d.service_id = v.id and d.calendar_id = $2) as does,
                coalesce(h.week, '[]') as week, coalesce(h.dates, '[]') as dates
           from messaging.services v
           left join lateral (
               select json_agg(json_build_array(x.weekday, x.from_minute, x.to_minute) order by x.weekday, x.from_minute) filter (where x.weekday is not null) as week,
                      json_agg(json_build_array(x.day::text, x.from_minute, x.to_minute) order by x.day, x.from_minute) filter (where x.day >= $3::date) as dates
                 from messaging.calendar_hours x where x.provider_id = v.provider_id and x.service_id = v.id and x.calendar_id = $2) h on true
          where v.provider_id = $1 and v.archived_at is null order by v.position, v.id`, [at.id, calendar, there.today]);
    const live = new Set(services.map((v) => v.id));
    const daysOff = (await ask<{ id: string; everyone: boolean; services: string[] | null; from: string; to: string }>(tx,
        `select id::text, calendar_id is null as everyone, service_ids::text[] as services, from_day::text as "from", to_day::text as "to" from messaging.days_off
          where provider_id = $1 and (calendar_id is null or calendar_id = $2) and to_day >= $3::date order by from_day, to_day, id`, [at.id, calendar, there.today]))
        // For something no longer offered it says nothing.
        .map((f) => ({ ...f, services: f.services?.filter((id) => live.has(id)) ?? null })).filter((f) => f.services?.length !== 0);
    return { calendar, services, daysOff };
}

// ---------------------------------------------------------------- what is sent

const whole = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
function ids(v: unknown, key: string, max: number): string[] {
    if (!Array.isArray(v) || v.length > max || !v.every(isUuid)) throw invalid(key);
    return [...new Set(v.map((id: string) => id.toLowerCase()))];
}
/** `stamp`: what the screen was read with; null when it makes something new. */
function stampField(body: Record<string, unknown>): string | null {
    if (body.stamp === null) return null;
    if (typeof body.stamp !== 'string' || !/^[0-9a-f]{32}$/.test(body.stamp)) throw invalid('stamp');
    return body.stamp;
}
const needed = (stamp: string | null): string => { if (stamp === null) throw invalid('stamp'); return stamp; };
/** Stretches within a day, each checked by itself; that two don't overlap is the database's to check. */
function spans<T extends number | string>(v: unknown, max: number, when: (x: unknown) => x is T): [T, number, number][] {
    if (!Array.isArray(v) || v.length > max) throw invalid('hours');
    return v.map((x: unknown) => {
        if (!Array.isArray(x) || x.length !== 3 || !when(x[0]) || !whole(x[1], 0, 1435) || !whole(x[2], 5, 1440) || x[2] <= x[1]) throw invalid('hours');
        return [x[0], x[1], x[2]];
    });
}
const isWeekday = (x: unknown): x is number => whole(x, 1, 7);
const isDate = (x: unknown): x is string => typeof x === 'string' && isDay(x);

export async function saveService(tx: Tx, ctx: RequestContext, requestId: string, at: SetupAt, body: Record<string, unknown>) {
    const { kind, minutes, gapMinutes, needsAppointment } = body;
    if (!TYPE_KINDS.includes(kind as TypeKind)) throw invalid('kind');
    const name = body.name === null ? null : nameField(body, 'name', 1, 80);
    const note = body.note === null || body.note === undefined ? null : nameField(body, 'note', 1, 300);
    if (kind === 'other' && name === null) throw invalid('name');
    if (!whole(minutes, 5, 600)) throw invalid('minutes');
    if (!whole(gapMinutes, 0, 120)) throw invalid('gapMinutes');
    if (typeof needsAppointment !== 'boolean') throw invalid('needsAppointment');
    await ready(tx, at);
    await ask(tx, 'select messaging.save_service($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::uuid[])',
        [at.id, uuidField(body, 'id'), stampField(body), kind, name, minutes, gapMinutes, needsAppointment, note, ids(body.people, 'people', 300)]);
    await changed(tx, ctx, requestId, at);
    return readSetup2(tx, ctx, at);
}

export async function removeService(tx: Tx, ctx: RequestContext, requestId: string, at: SetupAt, service: string, body: Record<string, unknown>) {
    await ready(tx, at);
    await ask(tx, 'select messaging.remove_service($1, $2, $3)', [at.id, service, needed(stampField(body))]);
    await changed(tx, ctx, requestId, at);
    return readSetup2(tx, ctx, at);
}

export async function saveOnline(tx: Tx, ctx: RequestContext, requestId: string, at: SetupAt, body: Record<string, unknown>) {
    if (typeof body.taking !== 'boolean') throw invalid('taking');
    if (!whole(body.noticeDays, 0, 60)) throw invalid('noticeDays');
    if (!whole(body.monthsAhead, 1, 12)) throw invalid('monthsAhead');
    await ready(tx, at);
    await ask(tx, 'select messaging.save_online($1, $2, $3, $4)', [at.id, body.taking, body.noticeDays, body.monthsAhead]);
    await changed(tx, ctx, requestId, at);
    return readSetup2(tx, ctx, at);
}

/** Somebody's hours for one service, all of them; `hours` null when they no longer do it. `outside`: booked at a time that was in them and isn't now. */
export async function saveHours(tx: Tx, ctx: RequestContext, requestId: string, at: SetupAt, calendar: string, body: Record<string, unknown>) {
    const service = uuidField(body, 'service');
    let hours: string | null = null;
    if (body.hours !== null) {
        const { week, dates, closed } = (typeof body.hours === 'object' && !Array.isArray(body.hours) ? body.hours : {}) as Record<string, unknown>;
        if (!Array.isArray(closed) || closed.length > 400 || !closed.every(isDate)) throw invalid('hours');
        hours = JSON.stringify({ week: spans(week, 70, isWeekday), dates: spans(dates, 2_000, isDate), closed });
    }
    await ready(tx, at);
    const [r] = await ask<{ outside: number }>(tx, 'select messaging.save_hours($1, $2, $3, $4, $5::jsonb) as outside', [at.id, service, calendar, needed(stampField(body)), hours]);
    await changed(tx, ctx, requestId, at);
    return { person: await readPerson(tx, ctx, at, calendar), outside: r!.outside };
}

/** `calendar` null: the whole clinic. `services` null: all of them. */
function dayOff(body: Record<string, unknown>) {
    const services = body.services === null ? null : ids(body.services, 'services', 100);
    if (!isDate(body.from) || !isDate(body.to) || services?.length === 0) throw invalid('days');
    return { calendar: body.calendar === null ? null : uuidField(body, 'calendar'), services, from: body.from, to: body.to };
}
export async function addDayOff(tx: Tx, ctx: RequestContext, requestId: string, at: SetupAt, calendar: string, body: Record<string, unknown>) {
    const f = dayOff(body);
    await ready(tx, at);
    const [r] = await ask<{ id: string }>(tx, 'select messaging.add_day_off($1, $2, $3::uuid[], $4, $5)::text as id', [at.id, f.calendar, f.services, f.from, f.to]);
    await changed(tx, ctx, requestId, at);
    return { person: await readPerson(tx, ctx, at, calendar), id: r!.id };
}
export async function removeDayOff(tx: Tx, ctx: RequestContext, requestId: string, at: SetupAt, calendar: string, body: Record<string, unknown>) {
    if (typeof body.id !== 'string' || !/^\d{1,18}$/.test(body.id)) throw invalid('id');
    await ready(tx, at);
    await ask(tx, 'select messaging.remove_day_off($1, $2::bigint)', [at.id, body.id]);
    await changed(tx, ctx, requestId, at);
    return { person: await readPerson(tx, ctx, at, calendar) };
}

/** How many are booked on days about to be off: a number, asked before saving. */
export async function bookedThen(tx: Tx, ctx: RequestContext, at: SetupAt, body: Record<string, unknown>) {
    const f = dayOff(body);
    if (!(setsBooking(ctx, at.id) || (f.calendar && ctx.doctorLinks.includes(`${at.id}:${f.calendar}`)))) throw forbidden('not_yours');
    const [r] = await ask<{ n: number }>(tx,
        `select count(*)::int as n from messaging.visits v join messaging.schedules s using (provider_id)
          where v.provider_id = $1 and v.status = 'confirmed' and v.starts_at > now() and ($2::uuid is null or v.calendar_id = $2) and ($3::uuid[] is null or v.service_id = any ($3))
            and v.starts_at >= $4::date::timestamp at time zone s.time_zone and v.starts_at < ($5::date + 1)::timestamp at time zone s.time_zone`, [at.id, f.calendar, f.services, f.from, f.to]);
    return { booked: r!.n };
}
