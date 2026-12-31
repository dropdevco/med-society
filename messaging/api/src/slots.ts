// When a clinic can see someone: its weekly hours, on its own clock, less its days off and
// the times already taken. Pure functions, no database and no network, so they can be
// checked on their own (selftest-appointments.ts).
//
// Hours are kept as a listing's own opening hours are saved (providers.hours in Supabase):
// {"mon": [["09:00","14:00"],["16:00","19:00"]], "sun": []}. A day that isn't named is closed.

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];
export type Hours = Partial<Record<Day, [string, string][]>>;
export const TIME_ZONES = ['America/Denver', 'America/Tijuana'] as const;
export type TimeZone = (typeof TIME_ZONES)[number];

/** Hours nobody has stated: any day may be asked for, at a reasonable hour, and the clinic's answer settles it. */
const ANY_DAY: [string, string][] = [['08:00', '19:00']];
export const ANY_HOURS: Hours = Object.fromEntries(DAYS.map((d) => [d, ANY_DAY]));

export const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** One day's spans as given, or null if they aren't: up to two, in order, not overlapping. */
export function parseSpans(raw: unknown): [string, string][] | null {
    if (!Array.isArray(raw) || raw.length > 2) return null;
    const clean: [string, string][] = [];
    for (const s of raw as unknown[]) {
        if (!Array.isArray(s) || s.length !== 2) return null;
        const [from, to] = s as unknown[];
        if (typeof from !== 'string' || typeof to !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(from) || !/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(to)) return null;
        if (minutesOf(to) <= minutesOf(from) || (clean.length && minutesOf(from) <= minutesOf(clean.at(-1)![1]))) return null;
        clean.push([from, to]);
    }
    return clean;
}

/** "9:00" as "09:00"; null when it isn't a time of day. */
function timeOf(raw: unknown): string | null {
    const m = typeof raw === 'string' ? /^\s*(\d{1,2}):([0-5]\d)\s*$/.exec(raw) : null;
    const total = m ? Number(m[1]) * 60 + Number(m[2]) : Infinity;
    return total <= 1440 ? clock(total) : null;
}

/**
 * The opening hours on a listing's page, read as that page reads them (hoursOf() in the site's
 * src/utils/openingHours.ts; scripts/appointments-selftest.ts compares the two): the older
 * "9:00-14:00, 16:00-19:00" too, and a day that can't be read is left out, not the whole week.
 * Null when no day is open. Shifts that overlap or touch are put together, so no time is offered twice.
 */
export function listingHours(raw: unknown): Hours | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: Hours = {};
    for (const day of DAYS) {
        const given = (raw as Record<string, unknown>)[day];
        const list: unknown[] | null = typeof given === 'string' ? given.split(',').map((s) => s.split(/[-–—]/)) : Array.isArray(given) ? given : null;
        if (!list) continue;
        const spans = list.flatMap((pair): [string, string][] => {
            const [from, to] = Array.isArray(pair) && pair.length === 2 ? [timeOf(pair[0]), timeOf(pair[1])] : [null, null];
            return from && to && minutesOf(to) > minutesOf(from) ? [[from, to]] : [];
        }).sort((a, b) => minutesOf(a[0]) - minutesOf(b[0]));
        if (list.length && !spans.length) continue;
        const joined: [string, string][] = [];
        for (const [from, to] of spans) {
            const last = joined.at(-1);
            if (!last || minutesOf(from) > minutesOf(last[1])) joined.push([from, to]);
            else if (minutesOf(to) > minutesOf(last[1])) last[1] = to;
        }
        out[day] = joined;
    }
    return DAYS.some((d) => out[d]?.length) ? out : null;
}

/**
 * A week's hours as given, or null if they aren't hours. A week with no open day is
 * null too, except from a clinic's own settings (`closedIsFine`), where it means "only on the
 * extra days it opens". Strict, for what we save ourselves; a listing's page is read by listingHours().
 */
export function parseHours(raw: unknown, closedIsFine = false): Hours | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: Hours = {};
    for (const day of DAYS) {
        const given = (raw as Record<string, unknown>)[day];
        if (given === undefined) continue;
        const spans = parseSpans(given);
        if (!spans) return null;
        out[day] = spans;
    }
    return closedIsFine || DAYS.some((d) => out[d]?.length) ? out : null;
}

/**
 * When one kind of appointment is offered in somebody's usual week: its own hours, only where they are in at all, so
 * a day they stop coming is gone from everything they do. `week` null: nobody has said when they are in, so its own hours count
 * as they are. `own` missing: any time of theirs.
 */
export function typeWeek(week: Hours | null, own: Hours | undefined): Hours | null {
    if (!own || !week) return own ?? week;
    return Object.fromEntries(DAYS.map((d) => [d, (week[d] ?? []).flatMap(([a, b]) => (own[d] ?? []).flatMap(([c, e]): [string, string][] => {
        const [from, to] = [a > c ? a : c, b < e ? b : e];
        return from < to ? [[from, to]] : [];
    }))]));
}

const formats = new Map<string, Intl.DateTimeFormat>();
function parts(at: number, zone: string): Record<string, string> {
    let f = formats.get(zone);
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        formats.set(zone, f);
    }
    return Object.fromEntries(f.formatToParts(new Date(at)).map((p) => [p.type, p.value]));
}

/** The day (YYYY-MM-DD) it is at a moment, on that zone's calendar. */
export function dayIn(at: number, zone: string): string {
    return wallTime(at, zone).day;
}

/** The moment a clock in that zone reads `time` (HH:MM) on `day`, or null if it never does (the hour skipped in spring). */
export function momentIn(day: string, time: string, zone: string): number | null {
    const wanted = Date.parse(`${day}T${time}:00Z`);
    if (Number.isNaN(wanted)) return null;
    // Read the wanted wall time as if it were UTC, see how far off that zone's clock is there,
    // and correct; twice, for a guess that landed on the other side of a clock change.
    let at = wanted;
    for (let i = 0; i < 2; i++) {
        const p = parts(at, zone);
        at += wanted - Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
    }
    const p = parts(at, zone);
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}` === `${day}T${time}` ? at : null;
}

/** The day and the minute of it that a clock in that zone shows at a moment. */
export interface WallTime { day: string; minute: number }
export function wallTime(at: number, zone: string): WallTime {
    const p = parts(at, zone);
    return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

/** The day of the week a date falls on. */
export const weekdayOf = (day: string): Day => DAYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7]!;

export function addDays(day: string, n: number): string {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

/** The same date that many months on, or that month's last day (31 August + 6 is 28 February). */
export function addMonths(day: string, n: number): string {
    const [y, m, d] = day.split('-').map(Number) as [number, number, number];
    const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

/** A real date written YYYY-MM-DD. */
export const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

export interface Calendar { ref: string; hours: Hours; capacity: number }
/** Days off, of one calendar or (ref null) of everyone. */
export interface Closure { ref: string | null; from: string; to: string }
/** One day with hours of its own, of one calendar or (ref null) of everyone: they take the place of the usual ones. */
export interface Opening { ref: string | null; day: string; spans: [string, string][] }
/**
 * Something that keeps a calendar busy: a confirmed appointment (its length and the time left
 * free after it) or a busy time in Google Calendar, their own or the clinic's (busy.ts). Never whose or what.
 */
export interface Taken { ref: string; at: number; minutes: number }

/** The same, by whose they are: to look at each calendar's without going through everybody's. */
export function byCalendar(taken: readonly Taken[]): Map<string, Taken[]> {
    const out = new Map<string, Taken[]>();
    for (const t of taken) {
        const its = out.get(t.ref);
        if (its) its.push(t); else out.set(t.ref, [t]);
    }
    return out;
}

/**
 * Whether a calendar has no room left at that moment for an appointment that keeps it busy that long: at some
 * moment of it, as many are there already as it sees at once. Two short ones in a row are one at a time, not two.
 * The database counts the same way (booked_at_once() in 0002_appointments.sql).
 */
export function isFull(cal: { ref: string; capacity: number }, at: number, busy: number, taken: readonly Taken[]): boolean {
    const end = (t: Taken) => t.at + t.minutes * 60_000;
    const then = taken.filter((t) => t.ref === cal.ref && t.at < at + busy * 60_000 && end(t) > at);
    if (then.length < cal.capacity) return false;
    // It is fullest as one of them starts, or as this one does.
    return then.map((x) => Math.max(x.at, at)).some((m) => then.filter((t) => t.at <= m && end(t) > m).length >= cal.capacity);
}

/** How far apart the times on offer are: how long one keeps the calendar busy, between a quarter of an hour and an hour. */
export const stepOf = (busy: number) => Math.min(60, Math.max(15, busy));

/** When a calendar is open on a day: not on a day off; its own hours for that day, else everyone's for that day, else its usual week. */
export function spansOn(cal: { ref: string; hours: Hours }, day: string, closures: readonly Closure[], openings: readonly Opening[]): [string, string][] {
    if (closures.some((c) => (c.ref === null || c.ref === cal.ref) && c.from <= day && day <= c.to)) return [];
    const extra = openings.find((o) => o.day === day && o.ref === cal.ref) ?? openings.find((o) => o.day === day && o.ref === null);
    return extra?.spans ?? cal.hours[weekdayOf(day)] ?? [];
}

/** Whether an appointment of that length, starting then on its clock, fits inside the hours a calendar keeps that day. */
export function isIn(cal: { ref: string; hours: Hours }, { day, minute: from }: WallTime, minutes: number, closures: readonly Closure[], openings: readonly Opening[]): boolean {
    return spansOn(cal, day, closures, openings).some(([open, close]) => minutesOf(open) <= from && from + minutes <= minutesOf(close));
}

/**
 * The moments someone could be seen on one day, with any of these calendars: inside their
 * hours, not on a day off, with room left. `gap`: minutes left free after each one; it may run
 * past closing. In order, each once.
 */
export function openTimes(q: { day: string; calendars: readonly Calendar[]; closures: readonly Closure[]; openings?: readonly Opening[]; taken: readonly Taken[]; minutes: number; gap?: number; zone: string; after: number }): number[] {
    const busy = q.minutes + (q.gap ?? 0);
    const open = new Set<number>();
    // What touches that day, by calendar, so a clinic with a hundred full calendars stays quick.
    const day = Date.parse(`${q.day}T00:00:00Z`);
    const near = byCalendar(q.taken.filter((t) => t.at < day + 3 * 86_400_000 && t.at + t.minutes * 60_000 > day - 86_400_000));
    // Reading a clock is slow, and a hundred calendars share the same times: each is read once.
    const moments = new Map<number, number | null>();
    const momentOf = (m: number): number | null => {
        const known = moments.get(m);
        if (known !== undefined) return known;
        const at = momentIn(q.day, clock(m), q.zone);
        moments.set(m, at);
        return at;
    };
    for (const cal of q.calendars) {
        const taken = near.get(cal.ref) ?? [];
        for (const [from, to] of spansOn(cal, q.day, q.closures, q.openings ?? [])) {
            for (let m = minutesOf(from); m + q.minutes <= minutesOf(to); m += stepOf(busy)) {
                const at = momentOf(m);
                if (at !== null && at > q.after && !open.has(at) && !isFull(cal, at, busy, taken)) open.add(at);
            }
        }
    }
    return [...open].sort((a, b) => a - b);
}

/** From and to, in milliseconds. */
export type Range = [from: number, to: number];
const rangeOf = (t: Taken): Range => [t.at, t.at + t.minutes * 60_000];
function merge(ranges: readonly Range[]): Range[] {
    const out: Range[] = [];
    for (const [from, to] of ranges.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])) {
        const last = out.at(-1);
        if (last && from <= last[1]) last[1] = Math.max(last[1], to); else out.push([from, to]);
    }
    return out;
}
/** What is left of `ranges` without `taken`, in order. */
export function without(ranges: readonly Range[], taken: readonly Range[]): Range[] {
    let left = merge(ranges);
    for (const [from, to] of merge(taken)) left = left.flatMap(([a, b]): Range[] => [[a, Math.min(b, from)] as Range, [Math.max(a, to), b] as Range].filter(([x, y]) => y > x));
    return left;
}

/** A shorter gap isn't called free time, nor a shorter rest of a busy time worth a line. */
const FREE_MIN = 15 * 60_000;
const BUSY_MIN = 5 * 60_000;
/**
 * The rest of one day of someone who sees one patient at a time: the hours they keep, when Google Calendar
 * says they are busy, and what is free. Only inside their hours: what they do in the evening is nobody's business here.
 * What is booked isn't said twice, also when the clinic wrote it in Google too.
 */
export function dayPlan(q: { cal: { ref: string; hours: Hours }; day: string; closures: readonly Closure[]; openings: readonly Opening[]; booked: readonly Taken[]; google: readonly Taken[]; zone: string; now: number }) {
    const hours = spansOn(q.cal, q.day, q.closures, q.openings).flatMap(([from, to]): Range[] => {
        const [a, b] = [momentIn(q.day, from, q.zone), to === '24:00' ? momentIn(addDays(q.day, 1), '00:00', q.zone) : momentIn(q.day, to, q.zone)];
        return a !== null && b !== null ? [[a, b]] : [];
    });
    const its = (all: readonly Taken[]) => all.filter((t) => t.ref === q.cal.ref).map(rangeOf);
    const [booked, google] = [its(q.booked), its(q.google)];
    const inside = without(hours, without(hours, google));
    // "Free from 12:10", not from 12:07.
    const next = Math.ceil(q.now / 300_000) * 300_000;
    return {
        hours,
        busy: without(inside, booked).filter(([from, to]) => to > q.now && to - from >= BUSY_MIN),
        free: without(hours, [...booked, ...google]).map(([from, to]): Range => [Math.max(from, next), to]).filter(([from, to]) => to - from >= FREE_MIN),
    };
}
