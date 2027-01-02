/**
 * The clinic's calendar, second version (docs/appointments-architecture-plan.md, step 4): the shapes
 * messaging/api/src/visits.ts answers with, and how they are laid out on screen. Days are YYYY-MM-DD and times
 * minutes of the day, both on the clinic's clock.
 *
 * Imports nothing that needs the browser, so `scripts/calendar-selftest.ts` can run it.
 */
import type { TypeKind } from './appointments';
import { dateText, tidy, timeText, type Span } from './setup';
import { waitedTooLong } from './workingHours';

export type VisitStatus = 'confirmed' | 'no_show' | 'cancelled';
export interface CalendarVisit {
    id: string; calendar: string; service: string; kind: TypeKind; name: string | null; minutes: number; day: string; minute: number; status: VisitStatus; patient: string | null;
}
export type OpenTimes = [calendar: string, service: string, day: string, minutes: number[]];
/** GET /listings/:id/calendar. */
export interface CalendarDays {
    listingId: string; from: string; to: string; now: { day: string; minute: number }; visits: CalendarVisit[];
    hours: [calendar: string, service: string, day: string, from: number, to: number][]; open: OpenTimes[];
    busy: [calendar: string, day: string, from: number, to: number][];
    /** Whose Google Calendar couldn't be read. */
    unread: string[];
}
/** GET …/calendar/week: how many times are left. */
export interface WeekLeft { from: string; left: [calendar: string, day: string, n: number][] }
/** GET …/calendar/month: day of the month, whom (by place in `calendars`), service (by place in `services`), how many. */
export interface MonthBooked { month: string; calendars: string[]; services: string[]; booked: [day: number, calendar: number, service: number, n: number][] }
/** GET …/calendar/times: each open day's times, and with whom. */
export interface MonthTimes { month: string; service: string; days: Record<string, [minute: number, calendar: string][]> }
export interface NextOpen { service: string; next: Record<string, string> }

export interface Choice { position: number; calendar: string | null; day: string; minute: number; passed: boolean }
export interface VisitRequest {
    id: string; service: string; kind: TypeKind; name: string | null; minutes: number; askedAt: string; timeZone: string; patient: string | null; phone: string | null; choices: Choice[];
    /** The appointment it would replace, which stands until then. */
    moves: { id: string; day: string; minute: number } | null;
    /** False for a doctor when a colleague could take it too. */
    mayDecline: boolean;
}
export interface Requests { requests: VisitRequest[]; more: boolean }
/** GET …/visits/:id/free. `busy`: of those free, who has something in Google then. */
export interface WhoCan { id: string; choices: { position: number; free: string[]; busy: string[] }[] }

/** GET …/visits/:id. */
export interface Visit extends CalendarVisit {
    patientId: string; number: string; note: string | null; cancelledBy: 'patient' | 'clinic' | null; cancelledAt: string | null; letGo: boolean; begun: boolean;
    /** Kept free after it. */ gapMinutes: number;
    phone: string | null; email: string | null; born: string | null; connected: boolean; thread: string | null;
    /** Somebody at the clinic still does it, so it can be moved. */
    offered: boolean;
    next: CalendarVisit | null; others: CalendarVisit[];
}
export type HistoryTab = 'again' | 'cancelled' | 'no_show' | 'done';
export const HISTORY_TABS: readonly HistoryTab[] = ['again', 'cancelled', 'no_show', 'done'];
export interface PastVisit extends CalendarVisit {
    phone: string | null; cancelledBy: 'patient' | 'clinic' | null; letGo: boolean; sortedDay: string;
    next: Pick<CalendarVisit, 'calendar' | 'service' | 'kind' | 'name' | 'day' | 'minute'> | null;
}
/** `again`: how many are to book again, 100 at most. */
export interface History { tab: HistoryTab; visits: PastVisit[]; before: string | null; again: number }

/** Somebody the clinic can book for. `account`: who writes to it and has had no appointment yet; they have no `id`. */
export interface Known {
    id: string | null; account: string | null; name: string; phone: string | null; email: string | null; born: string | null; connected: boolean; last: string | null; next: string | null;
    /** Somebody else here has the same name. */
    alike: boolean;
}
export interface KnownPage { by: 'name' | 'phone' | 'email'; page: number; patients: Known[]; more: boolean }

// ---------------------------------------------------------------- a day's column

/** An open time, as wide as until the next one; and what can be booked then. */
export interface Slot { from: number; to: number; services: string[] }
/** `long`: how long each service takes. `taken`: where something is drawn already. */
export function slotsOf(open: readonly OpenTimes[], calendar: string, day: string, service: string | null, long: (service: string) => number, taken: readonly Span[] = []): Slot[] {
    const by = new Map<number, string[]>();
    for (const [c, s, d, minutes] of open) if (c === calendar && d === day && (service === null || s === service)) for (const m of minutes) by.set(m, [...(by.get(m) ?? []), s]);
    const all = [...by].sort((a, b) => a[0] - b[0]);
    return all.map(([from, services], i) => ({ from, to: Math.min(all[i + 1]?.[0] ?? Infinity, from + Math.min(...services.map(long))), services }))
        .filter((x) => !taken.some(([a, b]) => a < x.to && x.from < b));
}

/** When somebody is in that day, for one service or any. */
export const inOn = (days: Pick<CalendarDays, 'hours'>, calendar: string, day: string, service: string | null): Span[] =>
    tidy(days.hours.filter(([c, s, d]) => c === calendar && d === day && (service === null || s === service)).map(([, , , a, b]) => [a, b] as const));
/** Whether one being moved fits at a minute: it keeps its own length, which its service may not have any more. */
export const fitsAt = (days: Pick<CalendarDays, 'hours' | 'visits' | 'busy'>, calendar: string, day: string, v: Pick<Visit, 'id' | 'service' | 'minutes' | 'gapMinutes'>) => {
    const spans = inOn(days, calendar, day, v.service);
    const held: Span[] = [
        ...days.visits.filter((x) => x.id !== v.id && x.calendar === calendar && x.day === day && x.status === 'confirmed').map((x): Span => [x.minute, x.minute + x.minutes]),
        ...days.busy.filter(([c, d]) => c === calendar && d === day).map(([, , a, b]): Span => [a, b]),
    ];
    return (from: number) => spans.some(([a, b]) => a <= from && from + v.minutes <= b) && !held.some(([a, b]) => a < from + v.minutes + v.gapMinutes && from < b);
};
/** The rest of what is on screen. */
export function outside(spans: readonly Span[], [A, Z]: Span): Span[] {
    const out: Span[] = [];
    let at = A;
    for (const [a, b] of spans) { if (a > at) out.push([at, a]); at = Math.max(at, b); }
    if (at < Z) out.push([at, Z]);
    return out;
}
/** The hours on screen: eight to six, and more when somebody is in or booked outside that. */
export function hoursShown(days: Pick<CalendarDays, 'hours' | 'visits'>): Span {
    const from = [...days.hours.map((h) => h[3]), ...days.visits.map((v) => v.minute)];
    const to = [...days.hours.map((h) => h[4]), ...days.visits.map((v) => Math.min(1440, v.minute + v.minutes))];
    return [Math.min(480, ...from.map((m) => Math.floor(m / 60) * 60)), Math.max(1080, ...to.map((m) => Math.ceil(m / 60) * 60))];
}
/** What is at the same time goes side by side: two who ask for one time, or a time given again after a no show. */
export function lanes(all: readonly Span[]): { at: number; of: number }[] {
    const out = all.map(() => ({ at: 0, of: 1 }));
    let group: number[] = [];
    let ends: number[] = [];
    const close = () => { for (const i of group) out[i]!.of = ends.length; group = []; ends = []; };
    for (const i of all.map((_, k) => k).sort((a, b) => all[a]![0] - all[b]![0] || a - b)) {
        const [from, to] = all[i]!;
        if (ends.length > 0 && ends.every((e) => e <= from)) close();
        const free = ends.findIndex((e) => e <= from);
        const at = free < 0 ? ends.length : free;
        ends[at] = to;
        out[i]!.at = at;
        group.push(i);
    }
    close();
    return out;
}

// ---------------------------------------------------------------- requests, months

/** Waiting longer than 8 of the clinic's working hours first (the released rule, workingHours.ts), then the oldest. */
export const lateFirst = (all: readonly VisitRequest[], now: number): (VisitRequest & { late: boolean })[] =>
    all.map((r) => ({ ...r, late: waitedTooLong(r.askedAt, now, r.timeZone) })).sort((a, b) => Number(b.late) - Number(a.late) || a.askedAt.localeCompare(b.askedAt));

/** What a day of the month has: how many of each service, of those shown. */
export function monthDay(m: MonthBooked, day: string, shown: (calendar: string) => boolean, service: string | null): { service: string; n: number }[] {
    const by = new Map<string, number>();
    for (const [d, c, s, n] of m.booked) {
        const id = m.services[s]!;
        if (d === Number(day.slice(8)) && shown(m.calendars[c]!) && (service === null || id === service)) by.set(id, (by.get(id) ?? 0) + n);
    }
    return [...by].map(([id, n]) => ({ service: id, n }));
}
/** How many are asking for that day, of those this is about. */
export const askingOn = (all: readonly VisitRequest[], day: string, shown: (calendar: string) => boolean, service: string | null): number =>
    all.filter((r) => (service === null || r.service === service) && r.choices.some((c) => c.day === day && !c.passed && (c.calendar === null || shown(c.calendar)))).length;

// ---------------------------------------------------------------- words

/** "Thu, Jan 7, 10 AM"; with the year when it isn't this one. */
export const whenText = (v: { day: string; minute: number }, lang: string, today: string): string => `${shortDay(v.day, lang, today)}, ${timeText(v.minute, lang)}`;
export const shortDay = (day: string, lang: string, today: string): string =>
    dateText(day, lang, { weekday: 'short', month: 'short', day: 'numeric', ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
export const longDay = (day: string, lang: string): string => { const text = dateText(day, lang, { weekday: 'long', month: 'long', day: 'numeric' }); return text.charAt(0).toUpperCase() + text.slice(1); };

/** A month, as YYYY-MM. */
export const monthOf = (day: string): string => day.slice(0, 7);
export const monthAfter = (month: string, n: number): string => { const [y, m] = month.split('-').map(Number) as [number, number]; return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
export const monthTitle = (month: string, lang: string): string => { const text = dateText(`${month}-01`, lang, { month: 'long', year: 'numeric' }); return text.charAt(0).toUpperCase() + text.slice(1); };

const locale = (lang: string) => (lang.startsWith('es') ? 'es-MX' : 'en-US');
/** A day as written in the address. */
export const isDayText = (text: string | null): text is string => text !== null && /^20\d\d-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text);
/** "20 minutes ago", "yesterday". */
export function agoText(at: string, now: number, lang: string): string {
    const say = new Intl.RelativeTimeFormat(locale(lang), { numeric: 'auto' });
    const minutes = Math.max(0, Math.round((now - Date.parse(at)) / 60_000));
    return minutes < 60 ? say.format(-minutes, 'minute') : minutes < 1440 ? say.format(-Math.round(minutes / 60), 'hour') : say.format(-Math.round(minutes / 1440), 'day');
}
/** "today", "3 days ago"; null when it is long enough ago to say the date. */
export function daysAgo(day: string, today: string, lang: string): string | null {
    const n = Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000);
    return n >= 0 && n < 14 ? new Intl.RelativeTimeFormat(locale(lang), { numeric: 'auto' }).format(-n, 'day') : null;
}
/** The day and the minute of it a clock in that zone shows. */
export function clockIn(timeZone: string, at: number): { day: string; minute: number } {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

// ---------------------------------------------------------------- a new appointment

/** Whoever has room, in the doctor step. */
export const ANY = 'any';
export interface Draft {
    /** Its id here, so sending it twice books one. */
    client: string; service: string | null; who: string | null; day: string | null; minute: number | null; /** Who it is with: of "any doctor", the one that time has. */ calendar: string | null;
    edit: Step | null; /** From a slot: what, whom and when are one line. */ quick: boolean; /** Its service was chosen by hand before that. */ kept: boolean;
    patient: Known | null; /** Somebody else has that name, and they were asked who they are. */ checked: boolean;
    fresh: boolean; find: string; sought: string | null; page: number; name: string; phone: string; email: string; born: string;
}
export type Step = 'service' | 'who' | 'time';
export const newDraft = (client: string, over: Partial<Draft> = {}): Draft => ({
    client, service: null, who: null, day: null, minute: null, calendar: null, edit: null, quick: false, kept: false, patient: null, checked: false, fresh: false, find: '', sought: null, page: 0, name: '', phone: '', email: '', born: '', ...over,
});
/** Whom a service can be booked with. */
export type Offers = (service: string) => readonly string[];
/** With what there is no choice about chosen: the only service, or the only one who does it. */
export function settled(d: Draft, services: readonly string[], offers: Offers): Draft {
    const service = d.service ?? (services.length === 1 ? services[0]! : null);
    const does = service === null ? [] : offers(service);
    return { ...d, service, who: d.who ?? (does.length === 1 ? does[0]! : null) };
}
/** What is asked next; null: what, whom and when are known. */
export const stepOf = (d: Draft): Step | null => d.edit ?? (d.service === null ? 'service' : d.who === null ? 'who' : d.minute === null || d.day === null || d.calendar === null ? 'time' : null);
/** Something about the patient was typed or chosen: not to be lost without a word. */
export const typedIn = (d: Draft): boolean => d.patient !== null || [d.find, d.name, d.phone, d.email, d.born].some((x) => x.trim() !== '');
/** Everything the clinic needs is there. */
export function readyToBook(d: Draft): boolean {
    if (stepOf(d) !== null) return false;
    if (d.patient) return !d.patient.alike || d.checked;
    return d.fresh && d.name.trim() !== '' && d.born !== '' && (d.phone.replace(/\D/g, '').length >= 7 || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) && (d.email.trim() === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim()));
}
/** POST …/visits. `sure`: not one of those with the same name. */
export const bookBody = (d: Draft, sure: boolean) => ({
    client: d.client, service: d.service, calendar: d.calendar, day: d.day, minute: d.minute, sure,
    patient: d.patient ? (d.patient.id ? { id: d.patient.id } : { account: d.patient.account }) : { name: d.name.trim(), phone: d.phone.trim() || null, email: d.email.trim() || null, born: d.born || null },
});
/** A search that can be sent: two letters, or three digits of a phone. */
export const canSearch = (text: string): boolean => (/^[\d\s()+.-]+$/.test(text.trim()) ? text.replace(/\D/g, '').length > 2 : text.trim().length > 1);
