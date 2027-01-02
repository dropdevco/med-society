// Appointments (ADR 0025), on their own: no conversation is needed for one and none is made.
//   the clinic sets up what it takes appointments for, how long each takes and the time left
//     free after it, with whom (a doctor, a department, or the clinic as a whole), whose hours,
//     its days off and its extra open days;
//   the patient picks an open time, up to a year ahead, and may add two others that suit them;
//   the clinic confirms one, or says it has none; either side can call it off, and the patient
//     can ask for another time while the one they have stands.
// Only clinics somebody runs (a claimed listing) take them: appointment-routes.ts asks before each of these.
// Which times are open is worked out here (slots.ts); who may do what, and that no time is
// given twice, are the database's rules (0002_appointments.sql).
import { audit } from './audit.js';
import { requireBookingConsent } from './consent.js';
import { isUuid, type RequestContext } from './context.js';
import { doctorClinics, isRefusal, type Db, type Tx } from './db.js';
import type { ClinicDoctor } from './doctors.js';
import { HttpError, forbidden, invalid, notFound } from './errors.js';
import { nameField, textField } from './http.js';
import type { ListingPlace } from './listings.js';
import { fold, foldedSql, likeText } from './name-search.js';
import {
    ANY_HOURS, addDays, addMonths, byCalendar, dayIn, dayPlan, isDay, isFull, isIn, openTimes, parseHours, parseSpans, typeWeek, type Calendar, type Closure, type Hours, type Opening, type Taken, type WallTime, wallTime,
} from './slots.js';

export const TYPE_KINDS = ['consultation', 'checkup', 'followup', 'xray', 'ultrasound', 'lab', 'cleaning', 'vaccine', 'procedure', 'surgery', 'other'] as const;
export type TypeKind = (typeof TYPE_KINDS)[number];
type CalendarKind = 'clinic' | 'doctor' | 'department';

/** Sees and answers this listing's appointments: its team and every doctor there. */
export const runsAppointments = (ctx: RequestContext, listingId: string) =>
    ctx.providerIds.includes(listingId) || ctx.doctorLinks.includes(`${listingId}:${listingId}`) || doctorClinics(ctx.doctorLinks).includes(listingId);
/** Changes its settings: its team, or the doctor whose own listing it is. */
export const setsBooking = (ctx: RequestContext, listingId: string) =>
    ctx.providerIds.includes(listingId) || ctx.doctorLinks.includes(`${listingId}:${listingId}`);

/** Turn the database's own refusals into answers. */
export function refusal(err: unknown): unknown {
    if (isRefusal(err)) return notFound();
    switch ((err as { code?: unknown })?.code) {
        case '55000': return new HttpError(409, 'appointment_changed');
        case '55006': return new HttpError(409, 'deletion_scheduled');
        case '22008': return new HttpError(409, 'appointment_passed');
        case '23P01': return new HttpError(409, 'time_taken');
        case '54000': return new HttpError(409, 'too_many_waiting');
        case '22023': return invalid((err as { message?: string }).message ?? 'request');
        default: return err;
    }
}
async function step<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); } catch (err) { throw refusal(err); }
}

// ---------------------------------------------------------------- what a clinic has set up

interface Setup {
    version: number; accepting: boolean; noticeDays: number; monthsAhead: number; zone: string;
    /** typeHours: of what they do, by its id, what is only offered at some of their hours (typeHoursOf). */
    calendars: { ref: string; kind: CalendarKind; name: string | null; hours: Hours | null; capacity: number; typeHours: Record<string, Hours> }[];
    types: { id: string; kind: TypeKind; name: string | null; minutes: number; gapMinutes: number; needsAppointment: boolean; note: string | null; calendars: string[] }[];
    closures: Closure[]; openings: Opening[];
}

/**
 * A clinic's settings, made on first sight (one consultation, with the clinic or a doctor there). A doctor who no
 * longer works there is left out: nobody can book them, and the settings screen no longer lists them. Their clock
 * follows the listing's when our team corrects where it is, but never a guess.
 */
export async function readSetup(tx: Tx, listingId: string, place: ListingPlace, doctors: readonly ClinicDoctor[]): Promise<Setup> {
    const read = async () => (await tx.query<{ version: number; accepting: boolean; notice_days: number; months_ahead: number; time_zone: string }>(
        'select version, accepting, notice_days, months_ahead, time_zone from messaging.booking_settings where provider_id = $1', [listingId])).rows[0];
    let s = await read();
    const there = new Set(doctors.map((d) => d.doctorId));
    // Nothing set up yet, so nobody can ask for anything: its doctors are part of the starting settings, those who joined since included.
    const known = s && s.version === 0 && there.size
        ? new Set((await tx.query<{ ref: string }>('select ref from messaging.booking_calendars where provider_id = $1', [listingId])).rows.map((c) => c.ref)) : null;
    const start = [...there].slice(0, 100);
    const zone = s && place.guessed ? s.time_zone : place.timeZone;
    if (!s || s.time_zone !== zone || (known && start.some((d) => !known.has(d)))) {
        await tx.query('select messaging.booking_ready($1, $2, $3::uuid[])', [listingId, zone, start]);
        s = (await read())!;
    }
    const found = (await tx.query<{ ref: string; kind: CalendarKind; name: string | null; hours: unknown; capacity: number; type_hours: Record<string, unknown> }>(
        `select ref, kind, name, hours, capacity, type_hours from messaging.booking_calendars where provider_id = $1 and archived_at is null
          order by kind = 'department', kind = 'doctor', name, ref`, [listingId])).rows
        .filter((c) => c.kind !== 'doctor' || there.has(c.ref));
    const live = new Set(found.map((c) => c.ref));
    const types = (await tx.query<{ id: string; kind: TypeKind; name: string | null; minutes: number; gap_minutes: number; needs_appointment: boolean; note: string | null; calendars: string[] }>(
        `select id, kind, name, minutes, gap_minutes, needs_appointment, note, calendars::text[] as calendars from messaging.booking_types
          where provider_id = $1 and archived_at is null order by position, id`, [listingId])).rows
        .map((t) => ({ id: t.id, kind: t.kind, name: t.name, minutes: t.minutes, gapMinutes: t.gap_minutes, needsAppointment: t.needs_appointment, note: t.note, calendars: t.calendars.filter((c) => live.has(c)) }));
    const calendars = found.map(({ type_hours: own, hours, ...c }) => ({
        ...c, hours: parseHours(hours, true),
        typeHours: Object.fromEntries(types.flatMap((t) => { const h = parseHours(own[t.id], true); return h ? [[t.id, h]] : []; })),
    }));
    // Days off that are over are left out: they no longer say anything.
    const closures = (await tx.query<{ ref: string | null; from: string; to: string }>(
        `select ref, from_day::text as "from", to_day::text as "to" from messaging.booking_closures
          where provider_id = $1 and to_day >= (now() at time zone $2)::date order by from_day, to_day, ref`, [listingId, s.time_zone])).rows
        .filter((c) => c.ref === null || live.has(c.ref));
    const openings = (await tx.query<{ ref: string | null; day: string; spans: unknown }>(
        `select ref, day::text as day, spans from messaging.booking_openings
          where provider_id = $1 and day >= (now() at time zone $2)::date order by day, ref`, [listingId, s.time_zone])).rows
        .filter((o) => o.ref === null || live.has(o.ref))
        .map((o) => ({ ref: o.ref, day: o.day, spans: parseSpans(o.spans) ?? [] }));
    return { version: s.version, accepting: s.accepting, noticeDays: s.notice_days, monthsAhead: s.months_ahead, zone: s.time_zone, calendars, types, closures, openings };
}

/** The hours a calendar keeps: its own, else the clinic's, else the opening hours on the listing; null when nobody has said. */
export function hoursOf(setup: Setup, listingId: string, ref: string, place: ListingPlace): Hours | null {
    return setup.calendars.find((c) => c.ref === ref)?.hours ?? setup.calendars.find((c) => c.ref === listingId)?.hours ?? place.hours;
}

/** When a calendar can be asked for one thing it does, in a usual week: all its hours, or the ones set for that. */
export const typeHoursOf = (setup: Setup, listingId: string, ref: string, typeId: string, place: ListingPlace): Hours | null =>
    typeWeek(hoursOf(setup, listingId, ref, place), setup.calendars.find((c) => c.ref === ref)?.typeHours[typeId]);

/** The first and last day a patient can ask for. */
function range(setup: Setup, now: number) {
    const today = dayIn(now, setup.zone);
    return { from: addDays(today, setup.noticeDays), to: addMonths(today, setup.monthsAhead) };
}

const calendarJson = (c: { ref: string; kind: CalendarKind; name: string | null }) => ({ ref: c.ref, kind: c.kind, name: c.name });

/** SQL: a request (`v`) still has a time that hasn't passed, so it waits for an answer. */
export const TIME_AHEAD = 'exists (select 1 from unnest(v.times) x where x > now())';

/** How long the answer below is kept: a save here is seen at once (forget()), and it changes nowhere else. */
const OPEN_FOR_MS = 30_000;
/** Per database, so separate servers don't share it. */
const openClinics = new WeakMap<Db, { ids: Promise<Set<string>>; until: number }>();

/**
 * Which of these clinics patients can ask for an appointment at: those that set theirs up, take requests
 * and have something to come for. For a clinic's public page, so it needs no sign-in; one read answers
 * everyone for a while, so however many ask, the database is asked twice a minute.
 */
export async function openForBooking(db: Db, ids: readonly string[]): Promise<string[]> {
    let known = openClinics.get(db);
    if (!known || known.until <= Date.now()) {
        const read = db.query<{ id: string }>('select o as id from messaging.booking_open() o').then((r) => new Set(r.rows.map((x) => x.id)));
        known = { ids: read, until: Date.now() + OPEN_FOR_MS };
        openClinics.set(db, known);
        // A failure isn't kept: the next one asks again.
        read.catch(() => { if (openClinics.get(db)?.ids === read) openClinics.delete(db); });
    }
    const open = await known.ids;
    return ids.filter((id) => open.has(id));
}
/** After a clinic's settings change. */
export const forgetOpen = (db: Db): void => { openClinics.delete(db); };

/** Whether this person has asked for their data to be deleted, and it hasn't happened yet. */
const erasureOpen = async (tx: Tx) => (await tx.query(
    'select 1 from messaging.erasure_requests where user_id = messaging.app_user() and cancelled_at is null and completed_at is null')).rows.length > 0;

/** What a patient sees before choosing a day: the types, with whom, and which need no appointment. */
export async function bookingInfo(tx: Tx, ctx: RequestContext, listingId: string, place: ListingPlace, doctors: readonly ClinicDoctor[]) {
    const setup = await readSetup(tx, listingId, place, doctors);
    const types = setup.types.filter((t) => t.calendars.length > 0);
    const used = new Set(types.flatMap((t) => t.calendars));
    return {
        listingId,
        accepting: setup.accepting,
        timeZone: setup.zone,
        ...range(setup, Date.now()),
        // The time a clinic leaves free between patients is its own business.
        types: types.map((t) => ({ id: t.id, kind: t.kind, name: t.name, minutes: t.minutes, needsAppointment: t.needsAppointment, note: t.note, calendars: t.calendars,
            /** Only with whom it isn't offered in all of their hours. */
            hours: Object.fromEntries(setup.calendars.filter((c) => t.calendars.includes(c.ref) && c.typeHours[t.id]).map((c) => [c.ref, typeHoursOf(setup, listingId, c.ref, t.id, place)])),
        })),
        calendars: setup.calendars.filter((c) => used.has(c.ref)).map((c) => ({ ...calendarJson(c), hours: hoursOf(setup, listingId, c.ref, place) })),
        // For what needs no appointment: the days its hours aren't the usual ones.
        closures: setup.closures.filter((c) => c.ref === null || used.has(c.ref)),
        openings: setup.openings.filter((o) => o.ref === null || used.has(o.ref)),
        // They work here: they can look, but not ask for an appointment.
        own: runsAppointments(ctx, listingId),
        // They asked for their data to be deleted: nothing new until then, unless they take that back.
        deleting: await erasureOpen(tx),
    };
}

/** Confirmed appointments between two moments: when and with whom, never whose. */
async function readTaken(tx: Tx, listingId: string, from: number, to: number, except: string | null): Promise<Taken[]> {
    return (await tx.query<{ ref: string; starts_at: Date; minutes: number }>(
        'select ref, starts_at, minutes from messaging.booking_taken($1, $2, $3, $4)', [listingId, new Date(from), new Date(to), except],
    )).rows.map((t) => ({ ref: t.ref, at: t.starts_at.getTime(), minutes: t.minutes }));
}

/** The type asked about and the calendars it can be with (one, or all of them for no preference). */
function pick(setup: Setup, listingId: string, place: ListingPlace, typeId: string, calendar: string | null) {
    const type = setup.types.find((t) => t.id === typeId && t.needsAppointment && t.calendars.length > 0);
    if (!type || (calendar !== null && !type.calendars.includes(calendar))) throw new HttpError(409, 'appointment_changed');
    let hoursKnown = true;
    const calendars: Calendar[] = setup.calendars.filter((c) => (calendar ? c.ref === calendar : type.calendars.includes(c.ref))).map((c) => {
        const hours = typeHoursOf(setup, listingId, c.ref, type.id, place);
        if (!hours) hoursKnown = false;
        return { ref: c.ref, capacity: c.capacity, hours: hours ?? ANY_HOURS };
    });
    return { type, calendars, hoursKnown };
}

/** The open times of one month, day by day. `google`: when its calendars are busy there. `except`: the patient's own appointment they are choosing another time for. */
export async function monthTimes(
    tx: Tx, listingId: string, place: ListingPlace, doctors: readonly ClinicDoctor[],
    q: { typeId: string; calendar: string | null; month: string; except: string | null }, google: readonly Taken[] = [],
) {
    const setup = await readSetup(tx, listingId, place, doctors);
    const { type, calendars, hoursKnown } = pick(setup, listingId, place, q.typeId, q.calendar);
    const { from, to } = range(setup, Date.now());
    const days: { day: string; times: string[] }[] = [];
    if (setup.accepting) {
        const first = `${q.month}-01`;
        const start = first > from ? first : from;
        const last = addDays(addMonths(first, 1), -1);
        const end = last < to ? last : to;
        if (start <= end) {
            const taken = await readTaken(tx, listingId, Date.parse(`${start}T00:00:00Z`) - 86_400_000, Date.parse(`${end}T00:00:00Z`) + 2 * 86_400_000, q.except);
            taken.push(...google);
            for (let day = start; day <= end; day = addDays(day, 1)) {
                const times = openTimes({ day, calendars, closures: setup.closures, openings: setup.openings, taken, minutes: type.minutes, gap: type.gapMinutes, zone: setup.zone, after: Date.now() });
                if (times.length) days.push({ day, times: times.map((t) => new Date(t).toISOString()) });
            }
        }
    }
    return { month: q.month, timeZone: setup.zone, hoursKnown, days };
}

// ---------------------------------------------------------------- the clinic's settings

export interface HoursChange { ref: string; what: ('does' | 'hours' | 'types' | 'off' | 'extra')[]; byDoctor: boolean; at: string }
/** The last three changes of each doctor's hours at a clinic, or of one doctor's, latest first. Whoever may not see them gets none (row-level security). */
export async function readChanges(tx: Tx, clinicId: string, doctorId: string | null = null): Promise<HoursChange[]> {
    return (await tx.query<{ ref: string; what: HoursChange['what']; by_doctor: boolean; at: Date }>(
        `select x.ref, x.what, x.by_doctor, x.at
           from messaging.booking_calendars c
          cross join lateral (select b.id, b.ref, b.what, b.by_doctor, b.at from messaging.booking_changes b
                               where b.provider_id = c.provider_id and b.ref = c.ref order by b.id desc limit 3) x
          where c.provider_id = $1 and c.kind = 'doctor' and c.archived_at is null and ($2::uuid is null or c.ref = $2)
          order by x.id desc`, [clinicId, doctorId])).rows
        .map((r) => ({ ref: r.ref, what: r.what, byDoctor: r.by_doctor, at: r.at.toISOString() }));
}

export async function readSettings(tx: Tx, ctx: RequestContext, listingId: string, place: ListingPlace, doctors: readonly ClinicDoctor[]) {
    if (!setsBooking(ctx, listingId)) throw forbidden('not_yours');
    const { zone, ...setup } = await readSetup(tx, listingId, place, doctors);
    return { ...setup, listingId, timeZone: zone, listingHours: place.hours, doctors: doctors.map((d) => ({ ref: d.doctorId, name: d.name })), changes: await readChanges(tx, listingId) };
}

const int = (v: unknown, field: string, min: number, max: number): number => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw invalid(field);
    return v;
};
const bool = (v: unknown, field: string): boolean => { if (typeof v !== 'boolean') throw invalid(field); return v; };
const list = (v: unknown, field: string, max: number): Record<string, unknown>[] => {
    if (!Array.isArray(v) || v.length > max || v.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) throw invalid(field);
    return v as Record<string, unknown>[];
};
const uuid = (v: unknown, field: string): string => { if (!isUuid(v)) throw invalid(field); return v.toLowerCase(); };
const optionalText = (o: Record<string, unknown>, key: string, read: () => string) => (o[key] === undefined || o[key] === null || o[key] === '' ? null : read());

/** Days off still ahead, and extra days: as many as anything else ever leaves (decline_appointment() in 0002, save_doctor_hours() in 0005), so what a clinic has can always be saved. */
const DAYS_MAX = 2_000;
const furthest = () => addMonths(dayIn(Date.now(), 'UTC'), 36);
/** Hours of their own, or null for the clinic's. */
export function parseHoursField(v: unknown): Hours | null {
    const hours = v === null || v === undefined ? null : parseHours(v, true);
    if (hours === null && v) throw invalid('hours');
    return hours;
}
/** Hours of one kind of appointment, by its id: some of these `types`, each with at least one open day. */
export function parseTypeHours(v: unknown, field: string, types: ReadonlySet<string>): Record<string, Hours> {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw invalid(field);
    return Object.fromEntries(Object.entries(v).map(([id, raw]) => {
        const hours = parseHours(raw);
        if (!types.has(id) || !hours) throw invalid(field);
        return [id, hours];
    }));
}
const refField = (v: unknown, field: string, refs: ReadonlySet<string>): string | null => {
    const ref = v === null || v === undefined ? null : uuid(v, field);
    if (ref && !refs.has(ref)) throw invalid(field);
    return ref;
};
/** Days off, of one of `refs` or (null) of everyone. */
export function parseClosures(v: unknown, refs: ReadonlySet<string>): Closure[] {
    const last = furthest();
    return list(v, 'closures', DAYS_MAX).map((c) => {
        const ref = refField(c.ref, 'closures', refs);
        if (!isDay(c.from) || !isDay(c.to) || c.to < c.from || c.to > last) throw invalid('closures');
        return { ref, from: c.from, to: c.to };
    });
}
/** Extra days with their hours: one at most for each of `refs`, and for everyone (null), on any day. */
export function parseOpenings(v: unknown, refs: ReadonlySet<string>): Opening[] {
    const last = furthest();
    const openings = list(v, 'openings', DAYS_MAX).map((o) => {
        const ref = refField(o.ref, 'openings', refs);
        const spans = parseSpans(o.spans);
        if (!isDay(o.day) || o.day > last || !spans?.length) throw invalid('openings');
        return { ref, day: o.day, spans };
    });
    if (new Set(openings.map((o) => `${o.ref} ${o.day}`)).size !== openings.length) throw invalid('openings');
    return openings;
}

/** The settings as sent, checked: the clinic's own calendar, its doctors and departments, its types, days off and extra open days. */
export function parseSettings(body: Record<string, unknown>, listingId: string, doctors: readonly ClinicDoctor[]) {
    const there = new Set(doctors.map((d) => d.doctorId));
    const typeIds = new Set(list(body.types, 'types', 40).map((t) => uuid(t.id, 'types')));
    const calendars = list(body.calendars, 'calendars', 200).map((c) => {
        const ref = uuid(c.ref, 'calendars');
        const kind: CalendarKind = ref === listingId ? 'clinic' : there.has(ref) ? 'doctor' : 'department';
        if (c.kind !== kind) throw invalid('calendars');
        return { ref, kind, name: kind === 'department' ? nameField(c, 'name', 1, 80) : null, hours: parseHoursField(c.hours), capacity: int(c.capacity, 'capacity', 1, 50),
            // Left out by a screen that doesn't know of them: the ones there stay (save_booking()).
            ...(c.typeHours === undefined ? {} : { typeHours: parseTypeHours(c.typeHours, 'typeHours', typeIds) }) };
    });
    const refs = new Set(calendars.map((c) => c.ref));
    if (refs.size !== calendars.length || !refs.has(listingId)) throw invalid('calendars');
    const types = list(body.types, 'types', 40).map((t) => {
        if (!(TYPE_KINDS as readonly unknown[]).includes(t.kind)) throw invalid('kind');
        const name = optionalText(t, 'name', () => nameField(t, 'name', 1, 80));
        if (t.kind === 'other' && !name) throw invalid('name');
        if (!Array.isArray(t.calendars) || t.calendars.length === 0 || !t.calendars.every((c) => typeof c === 'string' && refs.has(c.toLowerCase()))) throw invalid('typeCalendars');
        return {
            id: uuid(t.id, 'types'), kind: t.kind as TypeKind, name, minutes: int(t.minutes, 'minutes', 5, 600),
            gapMinutes: int(t.gapMinutes ?? 0, 'gapMinutes', 0, 120), needsAppointment: bool(t.needsAppointment, 'needsAppointment'),
            note: optionalText(t, 'note', () => textField(t, 'note', 1, 300)), calendars: [...new Set(t.calendars.map((c) => (c as string).toLowerCase()))],
        };
    });
    if (new Set(types.map((t) => t.id)).size !== types.length) throw invalid('types');
    return {
        accepting: bool(body.accepting, 'accepting'), noticeDays: int(body.noticeDays, 'noticeDays', 0, 60), monthsAhead: int(body.monthsAhead, 'monthsAhead', 1, 12),
        calendars, types, closures: parseClosures(body.closures, refs), openings: parseOpenings(body.openings ?? [], refs),
    };
}

export async function saveSettings(
    tx: Tx, ctx: RequestContext, requestId: string, listingId: string, place: ListingPlace, doctors: readonly ClinicDoctor[], body: Record<string, unknown>,
) {
    if (!setsBooking(ctx, listingId)) throw forbidden('not_yours');
    const version = int(body.version, 'version', 0, 1_000_000_000);
    const config = parseSettings(body, listingId, doctors);
    try {
        await tx.query('select messaging.save_booking($1, $2, $3::jsonb)', [listingId, version, JSON.stringify(config)]);
    } catch (err) {
        if ((err as { code?: unknown })?.code === '55000') throw new HttpError(409, 'settings_changed');
        throw refusal(err);
    }
    await audit(tx, ctx, requestId, 'booking.settings', { providerId: listingId });
    return readSettings(tx, ctx, listingId, place, doctors);
}

// ---------------------------------------------------------------- appointments

interface Row {
    id: string; number: string | null; provider_id: string; patient_user_id: string; patient_name: string; type_id: string; kind: TypeKind; type_name: string | null; minutes: number; gap_minutes: number; note: string | null;
    calendar: string | null; calendar_kind: CalendarKind | null; calendar_name: string | null; times: Date[]; starts_at: Date | null; time_zone: string;
    status: 'requested' | 'confirmed' | 'declined' | 'cancelled' | 'replaced'; cancelled_by: 'patient' | 'clinic' | null; created_at: Date; updated_at: Date;
    moves_id: string | null; moves_at: Date | null; moves_calendar: string | null; moves_busy: number | null; moves_status: Row['status'] | null; move_asked: boolean; thread_id: string | null;
}
const COLUMNS = `v.id, v.number, v.provider_id, v.patient_user_id, v.patient_name, v.type_id, v.kind, v.type_name, v.minutes, v.gap_minutes, v.note, v.calendar, c.kind as calendar_kind, c.name as calendar_name,
        v.times, v.starts_at, v.time_zone, v.status, v.cancelled_by, v.created_at, v.updated_at, v.moves_id, m.starts_at as moves_at, m.calendar as moves_calendar, m.minutes + m.gap_minutes as moves_busy, m.status as moves_status,
        exists (select 1 from messaging.appointments n where n.moves_id = v.id and n.status = 'requested') as move_asked,
        (select t.id from messaging.conversations t where t.provider_id = v.provider_id and t.patient_user_id = v.patient_user_id) as thread_id
   from messaging.appointments v
   left join messaging.booking_calendars c on c.provider_id = v.provider_id and c.ref = v.calendar
   left join messaging.appointments m on m.id = v.moves_id`;

export const appointmentJson = (v: Row) => ({
    id: v.id,
    /** The confirmation number, from the first time it was confirmed; one moved to another time keeps it. */
    number: v.number,
    listingId: v.provider_id,
    status: v.status,
    typeId: v.type_id,
    type: { kind: v.kind, name: v.type_name },
    minutes: v.minutes,
    note: v.note,
    /** With whom; null: no preference, until the clinic confirms. */
    with: v.calendar && v.calendar_kind ? { ref: v.calendar, kind: v.calendar_kind, name: v.calendar_name } : null,
    times: v.times.map((t) => t.toISOString()),
    startsAt: v.starts_at?.toISOString() ?? null,
    timeZone: v.time_zone,
    cancelledBy: v.cancelled_by,
    /** The confirmed one this is to take the place of: it stands until this is confirmed. */
    moves: v.moves_id && v.moves_at ? { id: v.moves_id, startsAt: v.moves_at.toISOString(), status: v.moves_status! } : null,
    /** Confirmed, and the patient asked for another time. */
    moveAsked: v.move_asked,
    /** Their conversation, if they have one: for a question, never needed for the appointment. */
    threadId: v.thread_id,
    createdAt: v.created_at.toISOString(),
    updatedAt: v.updated_at.toISOString(),
});

/** The patient's own appointments, at every clinic, latest first. */
export async function myAppointments(tx: Tx, requestId: string) {
    const rows = (await tx.query<Row>(`select ${COLUMNS} where v.patient_user_id = messaging.app_user() order by v.created_at desc limit 200`)).rows;
    await tx.query('select messaging.clear_appointment_alerts()');
    if (rows.length) await tx.query('select messaging.audit_appointments($1::uuid[], $2)', [rows.map((r) => r.id), requestId]);
    return { appointments: rows.map(appointmentJson) };
}

/** SQL, of an appointment (`v`) at a clinic ($1). Someone there who is also its patient: their own is on their My appointments, not here. */
const HERE = 'v.provider_id = $1 and v.patient_user_id <> messaging.app_user()';
const WAITING = `v.status = 'requested' and ${TIME_AHEAD}`;
/** Booked and not over. None takes more than 10 hours: without the first limit, everything the clinic ever booked would be read. */
const BOOKED = `v.status = 'confirmed' and v.starts_at > now() - interval '12 hours' and v.starts_at + make_interval(mins => v.minutes) > now()`;
const OVER = `v.status <> 'replaced' and not (${WAITING}) and not (v.status = 'confirmed' and v.starts_at + make_interval(mins => v.minutes) > now())`;
const LAST_FIRST = 'coalesce(v.starts_at, v.updated_at) desc';
/** SQL: with one person ($2), or with anyone. */
const WITH = '($2::uuid is null or v.calendar = $2)';
/** SQL: the day it is on, on its clinic's clock. */
const ITS_DAY = '(v.starts_at at time zone v.time_zone)::date';
/** At a clinic ($1), those that are `which`, in that order; `params` from $2 on. */
const atClinic = async (tx: Tx, listingId: string, which: string, order: string, limit: number, ...params: unknown[]) =>
    (await tx.query<Row>(`select ${COLUMNS} where ${HERE} and ${which} order by ${order} limit ${limit}`, [listingId, ...params])).rows;
const clinicJson = (r: Row) => ({ ...appointmentJson(r), patient: { userId: r.patient_user_id, name: r.patient_name } });
/** Each one the clinic is shown is recorded. */
const recordShown = async (tx: Tx, requestId: string, rows: readonly Row[]) => {
    if (rows.length) await tx.query('select messaging.audit_appointments($1::uuid[], $2)', [rows.map((r) => r.id), requestId]);
};

/**
 * A clinic's: requests to answer (oldest first), how many are booked, and the last 50 that are over. What is booked
 * is read by day (clinicBooked, clinicMonth), and who can take a request as it is opened (clinicRequest).
 */
export async function clinicAppointments(tx: Tx, ctx: RequestContext, requestId: string, listingId: string, place: ListingPlace, doctors: readonly ClinicDoctor[]) {
    if (!runsAppointments(ctx, listingId)) throw forbidden('not_yours');
    const setup = await readSetup(tx, listingId, place, doctors);
    const requests = await atClinic(tx, listingId, WAITING, 'v.created_at', 200);
    const over = await atClinic(tx, listingId, OVER, LAST_FIRST, 50);
    // Everyone who takes appointments here, to look at one's day whether or not anything is booked; and those who left with some still ahead.
    const people = setup.calendars.filter((c) => setup.types.some((t) => t.needsAppointment && t.calendars.includes(c.ref))).map(calendarJson);
    people.push(...(await tx.query<{ ref: string; kind: CalendarKind; name: string | null }>(
        `select c.ref, c.kind, c.name from messaging.booking_calendars c
          where c.provider_id = $1 and c.ref <> all($2::uuid[]) and (c.ref = any($3::uuid[]) or exists (select 1 from messaging.appointments v where ${HERE} and v.calendar = c.ref and ${BOOKED}))`,
        [listingId, people.map((c) => c.ref), requests.flatMap((r) => r.calendar ?? [])])).rows.map(calendarJson));
    const booked = (await tx.query<{ n: number }>(`select count(*)::int as n from (select 1 from messaging.appointments v where ${HERE} and ${BOOKED} limit 50) x`, [listingId])).rows[0]!.n;
    await tx.query('select messaging.clear_appointment_alerts($1, null)', [listingId]);
    await recordShown(tx, requestId, [...requests, ...over]);
    const does = await whoDoes(tx, listingId, setup, requests);
    return {
        out: {
            canSet: setsBooking(ctx, listingId),
            /** false: it hasn't set its appointments up, or stopped taking requests. */
            accepting: setup.accepting,
            timeZone: setup.zone,
            people,
            /** How many are booked and not over, counted up to 50. */
            booked,
            requests: requests.map(clinicJson), over: over.map(clinicJson),
        },
        /** Whoever could be asked to take one of them, to look for in Google Calendar. */
        refs: [...new Set([...does.values()].flat().map((c) => c.ref))],
    };
}

/** The most booked ones listed at once, and as many of a full day as come with fewer asked for. */
export const BOOKED_LIMIT = 500;
export const DAY_LIMIT = 200;
/**
 * The next days of what is booked, whole, until they hold `count` at least: a day is only cut in two when it is
 * a very full one. `later`: there are more after them. `calendar`: only with that one.
 */
export async function clinicBooked(tx: Tx, ctx: RequestContext, requestId: string, listingId: string, q: { calendar: string | null; count: number }) {
    if (!runsAppointments(ctx, listingId)) throw forbidden('not_yours');
    const most = Math.max(q.count, DAY_LIMIT);
    const found = await atClinic(tx, listingId, `${BOOKED} and ${WITH}`, 'v.starts_at, v.id', most + 1, q.calendar);
    const day = (i: number) => dayIn(found[i]!.starts_at!.getTime(), found[i]!.time_zone);
    let n = Math.min(q.count, found.length);
    while (n > 0 && n < Math.min(found.length, most) && day(n) === day(n - 1)) n += 1;
    const booked = found.slice(0, n);
    await recordShown(tx, requestId, booked);
    return { booked: booked.map(clinicJson), later: found.length > n };
}

/** One patient's at a clinic, for their conversation, with who can take each request. The alerts about other patients keep waiting. */
export async function patientAppointments(
    tx: Tx, ctx: RequestContext, requestId: string, listingId: string, place: ListingPlace, doctors: readonly ClinicDoctor[], patientId: string,
) {
    if (!runsAppointments(ctx, listingId)) throw forbidden('not_yours');
    const theirs = (which: string, order: string, limit: number) => atClinic(tx, listingId, `v.patient_user_id = $2 and ${which}`, order, limit, patientId);
    const requests = await theirs(WAITING, 'v.created_at', 200);
    const [booked, over] = [await theirs(BOOKED, 'v.starts_at, v.id', DAY_LIMIT), await theirs(OVER, LAST_FIRST, 50)];
    const able = await whoCanTake(tx, listingId, place, await readSetup(tx, listingId, place, doctors), requests);
    await tx.query('select messaging.clear_appointment_alerts($1, $2)', [listingId, patientId]);
    await recordShown(tx, requestId, [...requests, ...booked, ...over]);
    return { requests: requests.map((r) => ({ ...clinicJson(r), ...able.get(r.id)! })), booked: booked.map(clinicJson), over: over.map(clinicJson) };
}

/**
 * One request as it is opened to answer: who can take it, and how many each of them has booked (`dayHas`) on the
 * day of each of its times. Null once it is answered, or its times have passed.
 */
export async function clinicRequest(
    tx: Tx, ctx: RequestContext, requestId: string, listingId: string, place: ListingPlace, doctors: readonly ClinicDoctor[], id: string,
) {
    if (!runsAppointments(ctx, listingId)) throw forbidden('not_yours');
    const [r] = await atClinic(tx, listingId, `v.id = $2 and ${WAITING}`, 'v.id', 1, id);
    if (!r) return null;
    const able = (await whoCanTake(tx, listingId, place, await readSetup(tx, listingId, place, doctors), [r])).get(r.id)!;
    const dayHas: Record<string, Record<string, number>> = Object.fromEntries(r.times.map((t) => [t.toISOString(), {}]));
    for (const n of (await tx.query<{ at: Date; ref: string; n: number }>(
        `select t.at, v.calendar as ref, count(*)::int as n from unnest($2::timestamptz[]) t(at)
           join messaging.appointments v on ${HERE} and ${BOOKED} and v.starts_at between t.at - interval '25 hours' and t.at + interval '25 hours'
            and ${ITS_DAY} = (t.at at time zone $3)::date
          group by 1, 2`, [listingId, r.times, r.time_zone])).rows) dayHas[n.at.toISOString()]![n.ref] = n.n;
    await recordShown(tx, requestId, [r]);
    return { ...clinicJson(r), ...able, dayHas };
}

/** A month of what is booked, as how many each day (never whose), with one day's own list and the next day that has any. `calendar`: only with that one. */
export async function clinicMonth(tx: Tx, ctx: RequestContext, requestId: string, listingId: string, q: { month: string; day: string; calendar: string | null }) {
    if (!runsAppointments(ctx, listingId)) throw forbidden('not_yours');
    // A day either side, whatever the clock; which day each is on is then asked exactly.
    const near = (from: string, to: string) => `${BOOKED} and ${WITH} and v.starts_at > ${from}::date - interval '1 day' and v.starts_at < ${to}::date + interval '2 days'`;
    const first = `${q.month}-01`;
    const days = (await tx.query<{ day: string; n: number }>(
        `select ${ITS_DAY}::text as day, count(*)::int as n from messaging.appointments v
          where ${HERE} and ${near('$3', '$4')} and ${ITS_DAY} between $3::date and $4::date group by 1 order by 1`, [listingId, q.calendar, first, addDays(addMonths(first, 1), -1)])).rows;
    const booked = await atClinic(tx, listingId, `${near('$3', '$3')} and ${ITS_DAY} = $3::date`, 'v.starts_at, v.id', DAY_LIMIT + 1, q.calendar, q.day);
    const [next] = await atClinic(tx, listingId, `${BOOKED} and ${WITH} and v.starts_at > $3::date - interval '1 day' and ${ITS_DAY} > $3::date`, 'v.starts_at', 1, q.calendar, q.day);
    const more = booked.length > DAY_LIMIT;
    if (more) booked.pop();
    await recordShown(tx, requestId, booked);
    return { ...q, days, booked: booked.map(clinicJson), more, next: next ? dayIn(next.starts_at!.getTime(), next.time_zone) : null };
}

/** The start of a confirmation number (0006), however it was typed; null if it can't be one. */
function numberLike(text: string): string | null {
    const bare = text.replace(/[\s-]/g, '').toUpperCase();
    return /^[2-9B-DF-HJKMNP-TV-Z]{4,8}$/.test(bare) ? `${bare.slice(0, 4)}-${bare.slice(4)}%` : null;
}

/** Every appointment of the clinic's, whenever it is or was, that a patient's name or a confirmation number finds: the 200 latest. */
export async function findAppointments(tx: Tx, ctx: RequestContext, requestId: string, listingId: string, search: string) {
    if (!runsAppointments(ctx, listingId)) throw forbidden('not_yours');
    // Every word of it, in any order. The names are gone through once, whatever they turn out to be.
    const ids = (await tx.query<{ id: string }>(
        `select v.id from messaging.appointments v where ${HERE} and v.status <> 'replaced' and (${foldedSql('v.patient_name')} like all($2::text[]) or v.number like $3)
          order by ${LAST_FIRST} limit ${DAY_LIMIT + 1}`, [listingId, fold(search).split(/\s+/).map((w) => `%${likeText(w)}%`), numberLike(search)])).rows.map((r) => r.id);
    const more = ids.length > DAY_LIMIT;
    if (more) ids.pop();
    const those = (which: string, order: string) => atClinic(tx, listingId, `v.id = any($2::uuid[]) and ${which}`, order, DAY_LIMIT, ids);
    const [requests, booked, over] = [await those(WAITING, 'v.created_at'), await those(BOOKED, 'v.starts_at, v.id'), await those(OVER, LAST_FIRST)];
    await recordShown(tx, requestId, [...requests, ...booked, ...over]);
    return { more, requests: requests.map(clinicJson), booked: booked.map(clinicJson), over: over.map(clinicJson) };
}

/**
 * The rest of one person's day at the clinic: their hours, when Google says they are busy, and what is free; never who or why.
 * `free` is null when it isn't known: nobody has said their hours, their Google Calendar can't be read, or they see several patients at once.
 */
export async function clinicDay(
    tx: Tx, ctx: RequestContext, listingId: string, place: ListingPlace, doctors: readonly ClinicDoctor[], q: { calendar: string; day: string }, google: { taken: readonly Taken[]; unread: readonly string[] },
) {
    if (!runsAppointments(ctx, listingId)) throw forbidden('not_yours');
    const setup = await readSetup(tx, listingId, place, doctors);
    const c = setup.calendars.find((x) => x.ref === q.calendar);
    if (!c) throw new HttpError(409, 'appointment_changed');
    const hours = hoursOf(setup, listingId, c.ref, place);
    const noon = Date.parse(`${q.day}T12:00:00Z`);
    const booked = await readTaken(tx, listingId, noon - 2 * 86_400_000, noon + 2 * 86_400_000, null);
    const plan = dayPlan({ cal: { ref: c.ref, hours: hours ?? ANY_HOURS }, day: q.day, closures: setup.closures, openings: setup.openings, booked, google: google.taken, zone: setup.zone, now: Date.now() });
    const unread = google.unread.includes(c.ref);
    const json = (all: readonly (readonly [number, number])[]) => all.map(([from, to]) => ({ from: new Date(from).toISOString(), to: new Date(to).toISOString() }));
    return {
        day: q.day, timeZone: setup.zone,
        /** Null: nobody has said. */
        hours: hours ? json(plan.hours) : null,
        busy: json(plan.busy), free: hours && c.capacity === 1 && !unread ? json(plan.free) : null,
        googleUnread: unread,
    };
}

/** For each request: who does what it is for, or whom the patient chose. */
async function whoDoes(tx: Tx, listingId: string, setup: Setup, requests: readonly Row[]) {
    if (!requests.length) return new Map<string, never[]>();
    // Those who left or were taken off are still here for a request made with them.
    const calendars = new Map((await tx.query<{ ref: string; kind: CalendarKind; name: string | null; capacity: number }>(
        'select ref, kind, name, capacity from messaging.booking_calendars where provider_id = $1', [listingId])).rows.map((c) => [c.ref, c]));
    const does = new Map((await tx.query<{ id: string; calendars: string[] }>(
        'select id, calendars::text[] as calendars from messaging.booking_types where provider_id = $1', [listingId])).rows.map((t) => [t.id, t.calendars]));
    const live = new Set(setup.calendars.map((c) => c.ref));
    return new Map(requests.map((r) => [r.id, (r.calendar ? [r.calendar] : (does.get(r.type_id) ?? []).filter((ref) => live.has(ref)))
        .map((ref) => calendars.get(ref)).filter((c) => c !== undefined)]));
}
/**
 * For each request: who does what it is for (`choices`), and who of them could take each of its times (`free`).
 * With no preference, only those who are in then (their hours, days off and extra days, as they are now) and have room.
 * With somebody the patient chose, only room counts: they were in when it was asked for, and the clinic may see them all the same.
 */
async function whoCanTake(tx: Tx, listingId: string, place: ListingPlace, setup: Setup, requests: readonly Row[]) {
    const out = new Map<string, { choices: ReturnType<typeof calendarJson>[]; free: Record<string, string[]> }>();
    if (!requests.length) return out;
    const does = await whoDoes(tx, listingId, setup, requests);
    const asked = requests.flatMap((r) => r.times.map((t) => t.getTime()));
    const taken = byCalendar(await readTaken(tx, listingId, Math.min(...asked), Math.max(...asked) + 86_400_000, null));
    for (const r of requests) {
        const able = does.get(r.id)!;
        // The one it is to move leaves its own place, so it doesn't count against it.
        const moved = r.moves_at && r.moves_calendar && r.moves_status === 'confirmed'
            ? { ref: r.moves_calendar, at: r.moves_at.getTime(), minutes: r.moves_busy! } : null;
        const others = (ref: string) => (moved?.ref === ref ? withoutOne(taken.get(ref) ?? [], moved) : taken.get(ref) ?? []);
        const canTake = (c: (typeof able)[number], at: number, then: WallTime) => !isFull(c, at, r.minutes + r.gap_minutes, others(c.ref))
            && (r.calendar !== null || isIn({ ref: c.ref, hours: typeHoursOf(setup, listingId, c.ref, r.type_id, place) ?? ANY_HOURS }, then, r.minutes, setup.closures, setup.openings));
        out.set(r.id, {
            choices: able.map(calendarJson),
            free: Object.fromEntries(r.times.map((t) => {
                const then = wallTime(t.getTime(), setup.zone);
                return [t.toISOString(), able.filter((c) => canTake(c, t.getTime(), then)).map((c) => c.ref)];
            })),
        });
    }
    return out;
}
/** One calendar's, less that one, by when and how long: any other just like it leaves the same room. */
function withoutOne(taken: Taken[], one: Taken): Taken[] {
    const i = taken.findIndex((t) => t.at === one.at && t.minutes === one.minutes);
    return i < 0 ? taken : taken.filter((_, n) => n !== i);
}

async function one(tx: Tx, id: string) {
    const row = (await tx.query<Row>(`select ${COLUMNS} where v.id = $1`, [id])).rows[0];
    if (!row) throw notFound();
    return appointmentJson(row);
}

export interface Ask { typeId: string; calendar: string | null; times: string[]; movesId: string | null; displayName: string; clientId: string }

/** One to three different moments, as ISO 8601 with a zone; the first is the first choice. */
export function timesField(body: Record<string, unknown>): string[] {
    const raw = body.times;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 3) throw invalid('times');
    const times = raw.map((t) => {
        if (typeof t !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(t) || Number.isNaN(Date.parse(t))) throw invalid('times');
        return new Date(t).toISOString();
    });
    if (new Set(times).size !== times.length) throw invalid('times');
    return times;
}

/** The patient asks. Every time must be open now; if one no longer is, nothing is stored and it says which. */
export async function askAppointment(
    tx: Tx, ctx: RequestContext, requestId: string, listingId: string, place: ListingPlace, doctors: readonly ClinicDoctor[], input: Ask, google: readonly Taken[] = [],
) {
    await requireBookingConsent(tx);
    const repeat = (await tx.query<{ id: string }>(
        'select id from messaging.appointments where patient_user_id = messaging.app_user() and client_id = $1', [input.clientId])).rows[0];
    if (repeat) return { created: false, appointment: await one(tx, repeat.id) };
    if (await erasureOpen(tx)) throw new HttpError(409, 'deletion_scheduled');
    const setup = await readSetup(tx, listingId, place, doctors);
    if (!setup.accepting) throw new HttpError(409, 'appointment_changed');
    const { type, calendars } = pick(setup, listingId, place, input.typeId, input.calendar);
    const { from, to } = range(setup, Date.now());
    const at = input.times.map((t) => Date.parse(t));
    const taken = await readTaken(tx, listingId, Math.min(...at) - 86_400_000, Math.max(...at) + 86_400_000, input.movesId);
    taken.push(...google);
    const gone = at.filter((t) => {
        const day = dayIn(t, setup.zone);
        return day < from || day > to || !openTimes({ day, calendars, closures: setup.closures, openings: setup.openings, taken, minutes: type.minutes, gap: type.gapMinutes, zone: setup.zone, after: Date.now() }).includes(t);
    });
    if (gone.length) throw new HttpError(409, 'time_not_open', undefined, { times: gone.map((t) => new Date(t).toISOString()) });
    const out = await step(async () => (await tx.query<{ r: { id: string; changed: boolean } }>(
        'select messaging.ask_appointment($1, $2, $3, $4::timestamptz[], $5, $6, $7) as r',
        [listingId, input.typeId, input.calendar, input.times, input.movesId, input.displayName, input.clientId])).rows[0]!.r);
    if (out.changed) {
        // Where to tell the patient that the clinic answered: their account's e-mail, kept current.
        if (ctx.email) await tx.query('select messaging.remember_patient_email($1)', [ctx.email]);
        await audit(tx, ctx, requestId, 'appointment.ask', { appointmentId: out.id, providerId: listingId });
    }
    return { created: out.changed, appointment: await one(tx, out.id) };
}

async function change(tx: Tx, ctx: RequestContext, requestId: string, id: string, action: 'appointment.confirm' | 'appointment.decline' | 'appointment.cancel', sql: string, params: unknown[]) {
    const out = await step(async () => (await tx.query<{ r: { changed: boolean } }>(`select ${sql} as r`, params)).rows[0]!.r);
    const appointment = await one(tx, id);
    if (out.changed) await audit(tx, ctx, requestId, action, { appointmentId: id, providerId: appointment.listingId });
    return { changed: out.changed, appointment };
}

/** The listing a waiting request with no preference is at, for someone who answers there: whose hours to look up before confirming it. */
export async function openChoiceAt(tx: Tx, ctx: RequestContext, id: string): Promise<string | null> {
    const row = (await tx.query<{ provider_id: string }>(
        `select provider_id from messaging.appointments where id = $1 and status = 'requested' and calendar is null and patient_user_id <> messaging.app_user()`, [id])).rows[0];
    return row && runsAppointments(ctx, row.provider_id) ? row.provider_id : null;
}
/**
 * `at`: the clinic, when the patient had no preference: whoever takes it must be in and free then, and with
 * nobody named it is the first who is (one not busy in Google Calendar before one who is). Anything else wrong with the answer is the database's to refuse.
 */
export async function confirmAppointment(
    tx: Tx, ctx: RequestContext, requestId: string, id: string, time: string, calendar: string | null, at: { id: string; place: ListingPlace; doctors: readonly ClinicDoctor[] } | null,
    google: readonly Taken[] = [],
) {
    let who = calendar;
    const row = at && (await tx.query<Row>(`select ${COLUMNS} where v.id = $1`, [id])).rows[0];
    if (at && row && row.times.some((t) => t.toISOString() === time) && Date.parse(time) > Date.now()) {
        const { choices, free } = (await whoCanTake(tx, at.id, at.place, await readSetup(tx, at.id, at.place, at.doctors), [row])).get(id)!;
        // Somebody Google Calendar shows as free then, if there is one.
        who ??= free[time]!.find((ref) => !isFull({ ref, capacity: 1 }, Date.parse(time), row.minutes, google)) ?? free[time]![0] ?? null;
        if (!who || (choices.some((c) => c.ref === who) && !free[time]!.includes(who))) throw new HttpError(409, 'time_taken');
    }
    return change(tx, ctx, requestId, id, 'appointment.confirm', 'messaging.confirm_appointment($1, $2, $3)', [id, time, who]);
}
/** The clinic has none of those times. `closeDays`: which of those days no one else should be offered. */
export const declineAppointment = (tx: Tx, ctx: RequestContext, requestId: string, id: string, closeDays: string[]) =>
    change(tx, ctx, requestId, id, 'appointment.decline', 'messaging.decline_appointment($1, $2::date[])', [id, closeDays]);
export const cancelAppointment = (tx: Tx, ctx: RequestContext, requestId: string, id: string) =>
    change(tx, ctx, requestId, id, 'appointment.cancel', 'messaging.cancel_appointment($1)', [id]);

/**
 * What asking for deletion just called off, in this same transaction (cancel_for_erasure() in 0002). Each is
 * recorded; returned is one confirmed appointment per clinic, and one per person it was with there, for the one
 * alert that tells each there is news.
 */
export async function calledOffByErasure(tx: Tx, ctx: RequestContext, requestId: string): Promise<{ clinics: string[]; doctors: string[] }> {
    const rows = (await tx.query<{ id: string; provider_id: string; calendar: string | null; starts_at: Date | null }>(
        `select id, provider_id, calendar, starts_at from messaging.appointments
          where patient_user_id = messaging.app_user() and status = 'cancelled' and cancelled_by = 'patient' and updated_at = now() order by starts_at`)).rows;
    for (const v of rows) await audit(tx, ctx, requestId, 'appointment.cancel', { appointmentId: v.id, providerId: v.provider_id });
    // As when a patient cancels: a request nobody had answered just leaves the clinic's list.
    const one = (by: (v: (typeof rows)[number]) => string) => [...new Map(rows.filter((v) => v.starts_at).map((v) => [by(v), v.id])).values()];
    return { clinics: one((v) => v.provider_id), doctors: one((v) => `${v.provider_id}:${v.calendar}`) };
}

/** For the site menu: whether this person answers for a clinic, its requests waiting, and whether they have any of their own. */
export async function appointmentCounts(tx: Tx, ctx: RequestContext) {
    const clinics = [...new Set([...ctx.providerIds, ...doctorClinics(ctx.doctorLinks)])];
    const row = (await tx.query<{ mine: boolean; to_answer: number }>(
        `select exists (select 1 from messaging.appointments where patient_user_id = messaging.app_user()) as mine,
                (select count(*)::int from messaging.appointments v
                  where v.provider_id = any($1::uuid[]) and v.status = 'requested' and v.patient_user_id <> messaging.app_user()
                    and ${TIME_AHEAD})
                + (select count(*)::int from unnest($1::uuid[]) c cross join lateral messaging.waiting_visits(c)) as to_answer`, [clinics])).rows[0]!;
    return { clinic: clinics.length > 0, mine: row.mine, toAnswer: row.to_answer };
}

/** For the patient's copy of their data (rights.ts). */
export async function exportAppointments(tx: Tx) {
    const rows = (await tx.query<Row>(`select ${COLUMNS} where v.patient_user_id = messaging.app_user() order by v.created_at`)).rows;
    return rows.map((v) => {
        const a = appointmentJson(v);
        return {
            id: a.id, confirmationNumber: a.number, listingId: a.listingId, yourName: v.patient_name, status: a.status, type: a.type, minutes: a.minutes, note: a.note, with: a.with,
            timesYouAskedFor: a.times, startsAt: a.startsAt, timeZone: a.timeZone, cancelledBy: a.cancelledBy, movesId: v.moves_id, askedAt: a.createdAt, lastChangedAt: a.updatedAt,
        };
    });
}
