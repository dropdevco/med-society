/**
 * What a clinic sets up for appointments, second version (docs/appointments-architecture-plan.md, step 3): the
 * shapes messaging/api/src/setup.ts answers with, and hours as people type, drag and read them. Times are minutes
 * of the day on the clinic's clock, and weekdays 1 (Monday) to 7 (Sunday).
 *
 * Imports nothing that needs the browser, so `scripts/setup-selftest.ts` can run it.
 */
import type { TypeKind } from './appointments';

export interface SetupService {
    id: string; kind: TypeKind; name: string | null; minutes: number; gapMinutes: number; needsAppointment: boolean; note: string | null; position: number;
    /** How many do it. */
    people: number; stamp: string;
}
export type Weekly = [weekday: number, from: number, to: number];
export type Dated = [day: string, from: number, to: number];

/** GET /listings/:id/setup. */
export interface ClinicSetup {
    listingId: string; timeZone: string; today: string; taking: boolean; noticeDays: number; monthsAhead: number;
    /** May change everything; otherwise only their own hours. */
    all: boolean;
    people: { id: string; kind: 'doctor' | 'room'; name: string | null }[];
    services: SetupService[]; does: { service: string; calendar: string; week: Weekly[] }[];
}
export interface PersonService { id: string; does: boolean; stamp: string; week: Weekly[]; dates: Dated[] }
/** services null: all of them. */
export interface DayOff { id: string; everyone: boolean; services: string[] | null; from: string; to: string }
/** GET /listings/:id/setup/people/:id. */
export interface PersonSetup { calendar: string; services: PersonService[]; daysOff: DayOff[] }

export type Span = readonly [from: number, to: number];
/** Somebody's hours for one service: every week, and on dates of their own, where [] is closed. */
export interface Hours { week: Readonly<Record<number, readonly Span[]>>; dates: Readonly<Record<string, readonly Span[]>> }
/** A column of the calendar: a weekday of every week, or one date. */
export interface Day { weekday: number; date: string | null }

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
/** What dragging moves by. */
export const SNAP = 15;

const group = <K extends string | number>(all: readonly (readonly [K, number, number])[]): Record<K, Span[]> => {
    const by = {} as Record<K, Span[]>;
    for (const [key, from, to] of all) (by[key] ??= []).push([from, to]);
    return by;
};
/** One day off for one service alone is that service's date being closed. */
const closes = (f: DayOff, service: string) => !f.everyone && f.from === f.to && f.services?.length === 1 && f.services[0] === service;

export function hoursOf(person: PersonSetup, service: string): Hours {
    const s = person.services.find((x) => x.id === service);
    return {
        week: group(s?.week ?? []),
        dates: { ...group(s?.dates ?? []), ...Object.fromEntries(person.daysOff.filter((f) => closes(f, service)).map((f) => [f.from, []])) },
    };
}
/** As the API takes them. */
export function hoursBody(h: Hours) {
    const dates = Object.entries(h.dates);
    return {
        week: Object.entries(h.week).flatMap(([w, all]) => all.map(([a, b]) => [Number(w), a, b])),
        dates: dates.flatMap(([day, all]) => all.map(([a, b]) => [day, a, b])),
        closed: dates.filter(([, all]) => all.length === 0).map(([day]) => day),
    };
}

/** The days off that take a service's date away, whatever its hours say. */
export const offOn = (person: PersonSetup, service: string, date: string): DayOff | undefined =>
    person.daysOff.find((f) => f.from <= date && date <= f.to && (f.services === null || f.services.includes(service)) && !closes(f, service));

/** What is open in a column. */
export const spansOn = (h: Hours, { weekday, date }: Day): readonly Span[] => (date !== null && h.dates[date]) || h.week[weekday] || [];

/** In order, with what touches or overlaps made one. */
export function tidy(all: readonly Span[]): Span[] {
    const out: [number, number][] = [];
    for (const [a, b] of [...all].sort((x, y) => x[0] - y[0])) {
        const last = out[out.length - 1];
        if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
    }
    return out;
}
const same = (a: readonly Span[], b: readonly Span[]) => JSON.stringify(a) === JSON.stringify(b);

/** With one column's hours changed. A date with the same hours as every week has none of its own. */
export function withSpans(h: Hours, { weekday, date }: Day, spans: readonly Span[]): Hours {
    if (date === null) return { ...h, week: { ...h.week, [weekday]: spans } };
    const dates = { ...h.dates };
    if (same(tidy(spans), tidy(h.week[weekday] ?? []))) delete dates[date]; else dates[date] = spans;
    return { ...h, dates };
}
/** As saved: in order, and nothing twice. */
export const tidyHours = (h: Hours): Hours => ({
    week: Object.fromEntries(Object.entries(h.week).map(([k, v]) => [k, tidy(v)]).filter(([, v]) => v!.length > 0)),
    dates: Object.fromEntries(Object.entries(h.dates).map(([k, v]) => [k, tidy(v)])),
});

// ---------------------------------------------------------------- times

const localeOf = (lang: string) => (lang.startsWith('es') ? 'es-MX' : 'en-US');
const clocks = new Map<string, Intl.DateTimeFormat>();
/** "8 AM", "8:30 AM"; in Spanish "8 a.m.". Its spaces don't break. */
export function timeText(minutes: number, lang: string): string {
    const locale = localeOf(lang);
    let clock = clocks.get(locale);
    if (!clock) clocks.set(locale, clock = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' }));
    return clock.format(new Date(minutes * 60_000)).replace(':00', '').replace(/a\.\s?m\./, 'a.m.').replace(/p\.\s?m\./, 'p.m.').replace(/\s/g, '\u00a0');
}
/** One full stop where a time that ends in one ("5 p.m.") ends the sentence. */
export const sentence = (text: string): string => text.replace(/\.\.(?!\.)/g, '.');
/** "8:30–12" where there is little room. */
export function briefly([a, b]: Span): string {
    return `${shortTime(a)}–${shortTime(b)}`.replace(/:00/g, '');
}
/** "8:30", "1:00": in a calendar, where the hours are written beside it. */
export const shortTime = (m: number): string => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')}`;

/**
 * A typed time: "8", "8:30 am", "noon", "1730", "5 p. m.". Without am or pm it is the first one at or past `after`;
 * as an end, the first one past it, and midnight is the end of the day. Null: not a time.
 */
export function readTime(text: string, after: number, end = false): number | null {
    const typed = text.trim().toLowerCase().replace(/[.\u00a0\u202f]/g, (c) => (c === '.' ? '' : ' '));
    if (/^(noon|mediod[ií]a)$/.test(typed)) return 720;
    if (/^(midnight|medianoche)$/.test(typed)) return end ? 1440 : 0;
    const m = /^(\d{1,2})(?:\s*:?\s*(\d{2}))?\s*(?:([ap])\s*m?)?$/.exec(typed);
    if (!m) return null;
    const [h, x] = [Number(m[1]), Number(m[2] ?? 0)];
    if (h > 24 || x > 59 || (h === 24 && x > 0)) return null;
    if (m[3]) {
        if (h < 1 || h > 12) return null;
        const v = (h % 12) * 60 + x + (m[3] === 'p' ? 720 : 0);
        return end && v === 0 ? 1440 : v;
    }
    if (h === 0 || h === 24) return end && x === 0 ? 1440 : h === 24 ? null : x;
    if (h > 12) return h * 60 + x;
    const both = [(h % 12) * 60 + x, (h % 12) * 60 + x + 720];
    if (end && h === 12 && x === 0) both.push(1440);
    return both.find((v) => (end ? v > after : v >= after)) ?? both[both.length - 1]!;
}

/** What is wrong with one stretch as it is typed, by its key in appointments.setup.bad; or the stretch. */
export type Read = { span: Span } | { bad: 'notTime' | 'order' | 'short' | 'overlap' | 'step'; from?: number; to?: number };
export function readSpan(all: readonly Span[], i: number, typed: { from?: string; to?: string }, minutes: number): Read {
    const before = i > 0 ? all[i - 1]![1] : 0;
    const next = i < all.length - 1 ? all[i + 1]![0] : 1440;
    // Nobody opens at 5 in the morning by typing "5".
    const from = typed.from === undefined ? all[i]![0] : readTime(typed.from, i > 0 ? before : 360);
    const to = typed.to === undefined ? all[i]![1] : readTime(typed.to, from ?? 0, true);
    if (from === null || to === null) return { bad: 'notTime' };
    if (from % 5 || to % 5) return { bad: 'step' };
    if (to <= from) return { bad: 'order', from, to };
    if (to - from < minutes) return { bad: 'short' };
    if (from < before || to > next) return { bad: 'overlap' };
    return { span: [from, to] };
}

/** With an hour free in the longest stretch, at noon when it is open then; or, when that is too short, more hours after the last. Null: no room. */
export function withGap(all: readonly Span[], minutes: number): Span[] | null {
    if (all.length === 0) return null;
    const big = all.reduce((o, x, i) => (x[1] - x[0] > all[o]![1] - all[o]![0] ? i : o), 0);
    const [a, b] = all[big]!;
    if (b - a >= Math.max(240, 2 * minutes + 60)) {
        const fits = (at: number) => at - a >= minutes && b - at - 60 >= minutes;
        const cut = a < 720 && b > 780 && fits(720) ? 720 : Math.floor((a + b - 60) / 2 / 5) * 5;
        return all.flatMap((x, i): Span[] => (i === big ? [[a, cut], [cut + 60, b]] : [x]));
    }
    const end = all[all.length - 1]![1];
    return end + 60 + Math.max(60, minutes) <= 1440 ? [...all, [end + 60, Math.min(1440, end + 60 + Math.max(120, minutes))]] : null;
}

// ---------------------------------------------------------------- dragging

export type Grip = 'start' | 'end' | 'move' | 'new';
/**
 * The stretch a drag makes. `at`: where it began, and `now`: where the pointer is, in minutes. It stays within `view`
 * (the hours on screen), off its neighbours, and never shorter than one appointment. Null: no room there.
 */
export function dragged(all: readonly Span[], i: number, grip: Grip, at: number, now: number, minutes: number, view: Span): Span | null {
    const least = Math.max(30, Math.ceil(minutes / SNAP) * SNAP);
    const snap = (m: number) => Math.round(m / SNAP) * SNAP;
    const cut = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const lo = Math.max(view[0], ...all.filter((x, k) => (grip === 'new' ? x[1] <= at : k < i)).map((x) => x[1]));
    const hi = Math.min(view[1], ...all.filter((x, k) => (grip === 'new' ? x[0] >= at : k > i)).map((x) => x[0]));
    if (grip === 'new') {
        if (hi - lo < least) return null;
        const [p, q] = [cut(snap(at), lo, hi), cut(snap(now), lo, hi)];
        if (q >= p) { const from = Math.min(p, hi - least); return [from, Math.max(q, from + least)]; }
        const to = Math.max(p, lo + least);
        return [Math.min(q, to - least), to];
    }
    const [a, b] = all[i]!;
    // By how far it was pulled, not to the pointer: a handle is picked up a little off the edge, more so with a finger.
    if (grip === 'start') return [cut(snap(a + now - at), lo, Math.max(lo, b - least)), b];
    if (grip === 'end') return [a, cut(snap(b + now - at), Math.min(hi, a + least), hi)];
    const from = cut(snap(a + now - at), lo, Math.max(lo, hi - (b - a)));
    return [from, from + b - a];
}
/** An hour where somebody clicked an empty space, or as long as one appointment takes. */
export function clicked(all: readonly Span[], at: number, minutes: number, view: Span): Span | null {
    const long = Math.max(60, Math.ceil(minutes / 30) * 30);
    const lo = Math.max(view[0], ...all.filter((x) => x[1] <= at).map((x) => x[1]));
    const hi = Math.min(view[1], ...all.filter((x) => x[0] >= at).map((x) => x[0]));
    if (hi - lo < long) return null;
    const from = Math.max(lo, Math.min(Math.floor(at / 30) * 30, hi - long));
    return [from, from + long];
}

// ---------------------------------------------------------------- days

const noon = (day: string) => new Date(`${day}T12:00:00Z`);
export const addDays = (day: string, n: number): string => new Date(noon(day).getTime() + n * 86_400_000).toISOString().slice(0, 10);
export const weekdayOf = (day: string): number => noon(day).getUTCDay() || 7;
export const mondayOf = (day: string): string => addDays(day, 1 - weekdayOf(day));
export const dateText = (day: string, lang: string, how: Intl.DateTimeFormatOptions): string => noon(day).toLocaleDateString(localeOf(lang), { ...how, timeZone: 'UTC' });
/** "Monday" or "Mon", for a weekday of every week. The 4th of January 2027 is a Monday. */
export const weekdayText = (weekday: number, lang: string, width: 'long' | 'short' = 'long'): string => {
    const text = dateText(addDays('2027-01-03', weekday), lang, { weekday: width }).replace('.', '');
    return text.charAt(0).toUpperCase() + text.slice(1);
};

/** A month as its calendar shows it: how many blanks come before the 1st (weeks start on Monday), and its days. */
export function monthDays(month: string): { blanks: number; days: string[] } {
    const first = `${month.slice(0, 7)}-01`;
    const days = [first];
    for (let d = addDays(first, 1); d.slice(0, 7) === first.slice(0, 7); d = addDays(d, 1)) days.push(d);
    return { blanks: weekdayOf(first) - 1, days };
}

/** "Mon to Fri, 9 AM to 5 PM; Sat, 9 AM to 1 PM": a week in words, or '' with no hours. */
export function weekText(week: readonly Weekly[], lang: string, words: { to: string; and: string }): string {
    const by: { text: string; days: number[] }[] = [];
    const hours = group(week);
    for (const w of WEEKDAYS) {
        const spans = tidy(hours[w] ?? []);
        if (spans.length === 0) continue;
        const text = spans.map(([a, b]) => `${timeText(a, lang)} ${words.to} ${timeText(b, lang)}`).join(` ${words.and} `);
        const found = by.find((g) => g.text === text);
        if (found) found.days.push(w); else by.push({ text, days: [w] });
    }
    const name = (w: number) => weekdayText(w, lang, 'short');
    return by.map(({ text, days }) => {
        const run = days.length > 2 && days.every((d, i) => i === 0 || d === days[i - 1]! + 1);
        return `${run ? `${name(days[0]!)} ${words.to} ${name(days[days.length - 1]!)}` : days.map(name).join(', ')}, ${text}`;
    }).join('; ');
}

/** How many colours there are (setup.css, .su-c0 on). A service keeps its own: its place in the clinic's list doesn't change. */
export const COLOURS = 10;
export const colourOf = (s: Pick<SetupService, 'position'>): string => `su-c${s.position % COLOURS}`;
