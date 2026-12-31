/**
 * Appointments (ADR 0025): the shapes messaging/api answers with, and how days and times are
 * worded. An appointment is on its own, not part of a conversation. An appointment is one moment;
 * everyone reads it on the clinic's clock, wherever their own phone or computer is.
 *
 * Imports nothing that needs the browser, so `scripts/appointments-selftest.ts` can run it.
 */
import { icsText } from '../utils/calendarFile';
import type { OpeningHours, Span } from '../utils/openingHours';
import { nameMatches } from '../utils/nameSearch';
import { waitedTooLong } from './workingHours';

export const TYPE_KINDS = ['consultation', 'checkup', 'followup', 'xray', 'ultrasound', 'lab', 'cleaning', 'vaccine', 'procedure', 'surgery', 'other'] as const;
export type TypeKind = (typeof TYPE_KINDS)[number];
export const isTypeKind = (v: string): v is TypeKind => (TYPE_KINDS as readonly string[]).includes(v);

/** Who or what has the time: the clinic as a whole (ref: its listing), a doctor (theirs), or a department. */
export interface CalendarRef { ref: string; kind: 'clinic' | 'doctor' | 'department'; name: string | null }

export interface BookingType {
    id: string; kind: TypeKind; name: string | null; minutes: number;
    /** false: patients walk in while its calendars are open. */
    needsAppointment: boolean; note: string | null; calendars: string[];
}

/** Days off, of one calendar or (ref null) of everyone. */
export interface DaysOff { ref: string | null; from: string; to: string }
/** One day with hours of its own, in place of the usual ones: of one calendar, or (ref null) of everyone. */
export interface ExtraDay { ref: string | null; day: string; spans: Span[] }

/** GET /listings/:id/booking: what a patient can choose. */
export interface BookingInfo {
    listingId: string; accepting: boolean; timeZone: string; from: string; to: string; types: (BookingType & { hours?: Record<string, OpeningHours> })[];
    calendars: (CalendarRef & { hours: OpeningHours | null })[]; closures: DaysOff[]; openings: ExtraDay[];
    /** The person asking works here. */
    own: boolean;
    /** They asked for their data to be deleted: nothing new can be asked for until that is done or taken back. */
    deleting: boolean;
}

/** GET /listings/:id/booking/times: the open times of one month. */
export interface MonthTimes {
    month: string; timeZone: string;
    /** false: nobody has said when the clinic opens, so any day can be asked for. */
    hoursKnown: boolean; days: { day: string; times: string[] }[];
}

/** A type as its clinic sets it: with the minutes left free after each one, which patients aren't told. */
export type SettingsType = BookingType & { gapMinutes: number };

/** GET and POST /listings/:id/booking/settings. */
export interface BookingSettings {
    listingId: string; version: number; accepting: boolean; noticeDays: number; monthsAhead: number; timeZone: string;
    /** typeHours: of what they do, by its id, what is only offered at some of their hours (an older server doesn't say). */
    calendars: (CalendarRef & { hours: OpeningHours | null; capacity: number; typeHours?: Record<string, OpeningHours> })[];
    types: SettingsType[]; closures: DaysOff[]; openings: ExtraDay[];
    listingHours: OpeningHours | null; doctors: { ref: string; name: string | null }[];
    /** The last few changes of each doctor's hours, latest first (an older server doesn't say). */
    changes?: HoursChange[];
}
/** One change of a doctor's hours: by the doctor, or by somebody else at the clinic. */
export interface HoursChange { ref: string; what: ('does' | 'hours' | 'types' | 'off' | 'extra')[]; byDoctor: boolean; at: string }

/** GET and POST /doctors/:id/hours?clinic=: a doctor's own at one clinic, for that doctor. */
export interface DoctorHours {
    /** ref: the doctor's listing. */
    clinicId: string; ref: string; stamp: string; timeZone: string;
    /** false: the clinic hasn't set its appointments up yet. */
    ready: boolean;
    /** Which of `types` patients can come to them for. */
    does: string[];
    /** null: the same as the clinic's. */
    hours: OpeningHours | null; clinicHours: OpeningHours | null;
    /** All the clinic offers. hours: theirs for it, null for all of their hours. onlyTheirs: nobody else does it, so they can't stop. */
    types: (Pick<BookingType, 'id' | 'kind' | 'name' | 'minutes' | 'needsAppointment'> & { hours: OpeningHours | null; onlyTheirs: boolean })[];
    /** Theirs, and (ref null) the whole clinic's, which only the clinic changes. */
    closures: DaysOff[]; openings: ExtraDay[];
    changes: HoursChange[];
    /** How many booked with them are outside these hours, or for something they no longer do. They stay booked. */
    bookedOutside: number;
}

export type AppointmentStatus = 'requested' | 'confirmed' | 'declined' | 'cancelled' | 'replaced';
export interface Appointment {
    /** The confirmation number, once it has been confirmed (an older server doesn't say). */
    number?: string | null;
    id: string; listingId: string; status: AppointmentStatus; typeId: string; type: { kind: TypeKind; name: string | null };
    minutes: number; note: string | null;
    /** null: the patient has no preference. */
    with: CalendarRef | null;
    /** What was asked for, first choice first. */
    times: string[]; startsAt: string | null; timeZone: string; cancelledBy: 'patient' | 'clinic' | null;
    /** The confirmed one this is to take the place of: it stands until this is confirmed. */
    moves: { id: string; startsAt: string; status: AppointmentStatus } | null;
    moveAsked: boolean; threadId: string | null; createdAt: string; updatedAt: string;
}
export type ClinicAppointment = Appointment & { patient: { userId: string; name: string } };
export type AppointmentRequest = ClinicAppointment & {
    /** Who does what it is for, and which of them are in and have room at each of its times (none: it can't be confirmed). */
    choices: CalendarRef[]; free: Record<string, string[]>;
    /** Which of them Google Calendar shows as busy at each of its times: told, never a refusal. */
    googleBusy: Record<string, string[]>;
};
/** GET /listings/:id/appointments. What is booked is asked for by day: ClinicBooked and ClinicMonth. */
export interface ClinicAppointments {
    canSet: boolean;
    /** false: it hasn't set its appointments up, or stopped taking requests. */
    accepting: boolean;
    timeZone: string;
    /** Whether its Google Calendar could be read just now; `none`: it has none. */
    googleCalendar: 'none' | 'ok' | 'unchecked';
    /** Everyone who takes appointments there, whether or not anything is booked with them, and those who left with some still ahead. */
    people: CalendarRef[];
    /** How many are booked and not over, counted up to 50. */
    booked: number;
    requests: ClinicAppointment[]; over: ClinicAppointment[];
}
/** GET /listings/:id/appointments/booked: the next days of what is booked. `later`: there are more after them. */
export interface ClinicBooked { booked: ClinicAppointment[]; later: boolean }
/** GET /listings/:id/appointments/month: how many each day, one day's own (`more`: not all of them), and the next day that has any. */
export interface ClinicMonth { month: string; day: string; calendar: string | null; days: { day: string; n: number }[]; booked: ClinicAppointment[]; more: boolean; next: string | null }
/** GET /listings/:id/appointments/request: one as it is opened to answer; null once it is answered. `dayHas`: how many each person has booked on the day of each of its times. */
export interface OpenedRequest { request: (AppointmentRequest & { dayHas: Record<string, Record<string, number>> }) | null }
/** GET /listings/:id/appointments/find: by the patient's name or the confirmation number, whenever they are or were. `more`: only the latest are here. */
export interface FoundAppointments { more: boolean; requests: ClinicAppointment[]; booked: ClinicAppointment[]; over: ClinicAppointment[] }
/** GET /listings/:id/appointments?patient=: one patient's, for their conversation. */
export interface PatientAppointments { requests: AppointmentRequest[]; booked: ClinicAppointment[]; over: ClinicAppointment[] }

interface Stretch { from: string; to: string }
/** GET /listings/:id/appointments/day: what is left of one person's day. */
export interface ClinicDay {
    day: string; timeZone: string;
    /** The hours they keep that day; null: nobody has said. */
    hours: Stretch[] | null;
    /** Busy in Google Calendar inside those hours, less what is booked here. Never what with. */
    busy: Stretch[];
    /** Null when it isn't known. */
    free: Stretch[] | null;
    googleUnread: boolean;
}
export type PlanLine = { what: 'booked'; a: ClinicAppointment } | ({ what: 'busy' | 'free' } & Stretch);
/** A day in order: what is booked, and the busy and free time around it once that is known. */
export function planLines(booked: readonly ClinicAppointment[], day: Pick<ClinicDay, 'busy' | 'free'> | null): PlanLine[] {
    const start = (l: PlanLine) => Date.parse(l.what === 'booked' ? l.a.startsAt! : l.from);
    return [
        ...booked.map((a): PlanLine => ({ what: 'booked', a })),
        ...(day?.busy ?? []).map((s): PlanLine => ({ what: 'busy', ...s })), ...(day?.free ?? []).map((s): PlanLine => ({ what: 'free', ...s })),
    ].sort((a, b) => start(a) - start(b));
}

interface GoogleBase {
    /** `away`: Google can't be reached; `broken`: it has to be connected again. */
    status: 'off' | 'on' | 'away' | 'broken';
    /** Whether the person looking made the connection: only they see its calendars. */
    mine: boolean;
    /** The demo's made-up calendars. */
    invented: boolean;
    calendars: GoogleCalendarName[] | null;
}
export interface GoogleCalendarName { id: string; name: string; main?: boolean }
/** GET /listings/:id/google-calendar: the clinic's. */
export interface GoogleConnection extends GoogleBase {
    listingId: string;
    /** Whose calendar is which: a Google calendar's id by doctor, department or clinic. Empty unless `mine`. */
    matches: Record<string, string>;
    /** Whom the clinic chose a calendar for. */
    chosen: string[];
    /** The doctors who connected their own, used in place of the clinic's choice. */
    own: Record<string, 'on' | 'broken'>;
}
/** GET /doctors/:id/google-calendar: a doctor's own, for that doctor only. `chosen`: the ones that count as busy. */
export interface OwnGoogleCalendar extends GoogleBase { listingId: string; chosen: string[] }

export type PersonCalendar = 'own' | 'ownBroken' | 'clinic' | 'none';
/** Whose calendar says when one person is busy: their own before the clinic's choice. */
export const personCalendar = (g: Pick<GoogleConnection, 'chosen' | 'own'>, ref: string): PersonCalendar =>
    (g.own[ref] === 'on' ? 'own' : g.own[ref] === 'broken' ? 'ownBroken' : g.chosen.includes(ref) ? 'clinic' : 'none');
/** Where "Connect Google Calendar" may send someone: Google's own page, or this site's (the demo). */
export function isGoogleAddress(url: string, site: string): boolean {
    try { return ['https://accounts.google.com', site].includes(new URL(url).origin); } catch { return false; }
}

/** The clock's name in the wording files (appointments.clock.*), by time zone. */
export const CLOCK_NAME: Record<string, string> = { 'America/Denver': 'juarez', 'America/Tijuana': 'tijuana' };

/** The day (YYYY-MM-DD) it is at a moment, on that zone's calendar. */
export function dayIn(at: number, timeZone: string): string {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date(at)).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
}

const localeOf = (lang: string) => (lang.startsWith('es') ? 'es-MX' : 'en-US');
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "10:00 AM" for a moment, on the clinic's clock. */
export const timeLabel = (iso: string, timeZone: string, lang: string) =>
    new Date(iso).toLocaleTimeString(localeOf(lang), { hour: 'numeric', minute: '2-digit', timeZone });

/** "Tuesday, January 5" for a calendar day; with the year when it isn't this one (people book far ahead). */
export function dayLabel(day: string, lang: string, now = Date.now(), width: 'long' | 'short' = 'long'): string {
    const year = Number(day.slice(0, 4)) !== new Date(now).getFullYear() ? { year: 'numeric' as const } : {};
    return capital(new Date(`${day}T12:00:00Z`).toLocaleDateString(localeOf(lang), { weekday: width, month: width, day: 'numeric', ...year, timeZone: 'UTC' }));
}

/** "Tuesday, January 5, 2027, 10:00 AM" for a moment, on the clinic's clock. */
export const whenLabel = (iso: string, timeZone: string, lang: string, now = Date.now(), width: 'long' | 'short' = 'long') =>
    `${dayLabel(dayIn(Date.parse(iso), timeZone), lang, now, width)}, ${timeLabel(iso, timeZone, lang)}`;

/** "January 2027" for a month's first day. */
export const monthLabel = (first: string, lang: string) =>
    capital(new Date(`${first.slice(0, 7)}-01T12:00:00Z`).toLocaleDateString(localeOf(lang), { month: 'long', year: 'numeric', timeZone: 'UTC' }));

/** Booked appointments by the day they are on, on the clinic's calendar; in the order given. */
export function groupByDay<T extends Pick<Appointment, 'startsAt' | 'timeZone'>>(items: readonly T[]): Map<string, T[]> {
    const days = new Map<string, T[]>();
    for (const a of items) {
        const day = dayIn(Date.parse(a.startsAt!), a.timeZone);
        const that = days.get(day);
        if (that) that.push(a); else days.set(day, [a]);
    }
    return days;
}

/** Where one of a patient's appointments belongs on their page. */
export type Shelf = 'upcoming' | 'waiting' | 'past';
export function shelfOf(a: Pick<Appointment, 'status' | 'times' | 'startsAt' | 'minutes'>, now: number): Shelf {
    if (a.status === 'confirmed' && a.startsAt && Date.parse(a.startsAt) + a.minutes * 60_000 > now) return 'upcoming';
    return a.status === 'requested' && a.times.some((t) => Date.parse(t) > now) ? 'waiting' : 'past';
}

/** How one of a patient's own appointments stands, as they are told it (appointments.status.*). */
export type MineStatus = 'upcoming' | 'waiting' | 'cancelled' | 'cancelledClinic' | 'declined' | 'done' | 'expired';
export function mineStatus(a: Pick<Appointment, 'status' | 'times' | 'startsAt' | 'minutes' | 'cancelledBy'>, now: number): MineStatus {
    const shelf = shelfOf(a, now);
    if (shelf !== 'past') return shelf;
    if (a.status === 'cancelled') return a.cancelledBy === 'clinic' ? 'cancelledClinic' : 'cancelled';
    return a.status === 'declined' ? 'declined' : a.status === 'confirmed' ? 'done' : 'expired';
}
/** The same, as the clinic is told it. */
export type ClinicStatus = Exclude<MineStatus, 'cancelledClinic'> | 'cancelledPatient';
export function clinicStatus(a: Parameters<typeof mineStatus>[0], now: number): ClinicStatus {
    const s = mineStatus(a, now);
    return s === 'cancelled' ? 'cancelledPatient' : s === 'cancelledClinic' ? 'cancelled' : s;
}
export const statusTone = (s: MineStatus | ClinicStatus): '' | ' is-info' | ' is-warn' => (s === 'upcoming' ? ' is-info' : s === 'waiting' ? ' is-warn' : '');

/**
 * The appointment to name beside each clinic in the patient's messages: the one that changed last, of those
 * confirmed, waiting, or turned down by the clinic for a time still ahead. By listing.
 */
export function appointmentNews(all: readonly Appointment[], now: number): Map<string, Appointment> {
    const news = new Map<string, Appointment>();
    for (const a of all) {
        const status = mineStatus(a, now);
        const ahead = (a.startsAt ? [a.startsAt] : a.times).some((x) => Date.parse(x) > now);
        if (a.status === 'replaced' || !(status === 'upcoming' || status === 'waiting' || ((status === 'declined' || status === 'cancelledClinic') && ahead))) continue;
        const other = news.get(a.listingId);
        if (!other || Date.parse(a.updatedAt) > Date.parse(other.updatedAt)) news.set(a.listingId, a);
    }
    return news;
}

/** A request with no answer after 8 of the clinic's working hours, as messages count it (workingHours.ts). Nothing is sent about it. */
export const isLate = (a: Pick<Appointment, 'status' | 'createdAt' | 'timeZone'>, now: number): boolean =>
    a.status === 'requested' && waitedTooLong(a.createdAt, now, a.timeZone);

/** Taps on a time: a new one is added after those chosen (three at most), a chosen one is taken out. */
export const MAX_TIMES = 3;
export const toggleTime = (picked: readonly string[], time: string): string[] =>
    picked.includes(time) ? picked.filter((t) => t !== time) : picked.length < MAX_TIMES ? [...picked, time] : [...picked];

/** A confirmed appointment as a calendar file, made on the patient's own device: the time and `title`, nothing else. */
export function appointmentFile(a: { id: string; startsAt: string; minutes: number }, title: string, now = new Date()): string {
    const stamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
    const from = Date.parse(a.startsAt);
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MedSociety//Appointments//EN', 'BEGIN:VEVENT', `UID:appointment-${a.id}@medsociety.one`,
        `DTSTAMP:${stamp(now.getTime())}`, `DTSTART:${stamp(from)}`, `DTEND:${stamp(from + a.minutes * 60_000)}`, `SUMMARY:${icsText(title)}`,
        'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}

/** Whether a clinic's search finds it: by the patient's name, or its confirmation number, with or without the dash. */
export function foundBy(a: Pick<ClinicAppointment, 'number' | 'patient'>, query: string): boolean {
    const bare = (text: string) => text.replace(/[\s-]/g, '').toUpperCase();
    return nameMatches(a.patient.name, query) || (bare(query).length >= 4 && bare(a.number ?? '').startsWith(bare(query)));
}

/** API error code → wording key under appointments.error. */
export function errorKey(code: string | undefined): string {
    const known: Record<string, string> = {
        appointment_changed: 'changed', appointment_passed: 'passed', time_taken: 'taken', time_not_open: 'notOpen', too_many_waiting: 'tooMany', deletion_scheduled: 'deleting',
        settings_changed: 'settingsChanged', own_listing: 'own', rate_limited: 'slow', too_many_requests: 'slow', network: 'network', invalid_request: 'invalid', not_messageable: 'notHere', listing_not_found: 'notHere', not_claimed: 'notClaimed',
    };
    const google: Record<string, string> = { google_start_over: 'startOver', google_permission: 'notAll' };
    if (code && google[code]) return `appointments.settings.google.${google[code]}`;
    return `appointments.error.${known[code ?? ''] ?? 'generic'}`;
}
