/**
 * A clinic's opening hours: reading `providers.hours`, the rows its dashboard
 * edits (HoursEditor), and the lines the public profile shows (OpeningHours).
 *
 * Stored as migration 0003 describes: {"mon": [["09:00","14:00"],["16:00","19:00"]], "sun": []}.
 * An empty list is a day the clinic said it is closed; a missing day was never
 * stated. "24:00" is midnight at the end of the day. A shift past midnight is
 * not supported. Checked by scripts/hours-insurance-selftest.ts.
 */
import { REGION_TIME_ZONE, DEFAULT_TIME_ZONE } from '../lib/workingHours';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];
/** From and to, "HH:MM" on a 24-hour clock. */
export type Span = [string, string];
export type OpeningHours = Partial<Record<Day, Span[]>>;

/** Two shifts a day covers a clinic that closes for lunch. */
export const MAX_SPANS = 2;

const minutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const clock = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** "9:00" → "09:00"; null when it is not a time of day. */
function timeOf(raw: unknown): string | null {
    const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(raw ?? ''));
    if (!m) return null;
    const total = Number(m[1]) * 60 + Number(m[2]);
    return Number(m[2]) < 60 && total <= 1440 ? clock(total) : null;
}

/** One stored day → its shifts, in order; null when it holds nothing we can read. */
function spansOf(raw: unknown): Span[] | null {
    // One hand-made listing stores "9:00-17:00" instead of [["09:00","17:00"]].
    const list: unknown[] | null = typeof raw === 'string' ? raw.split(',').map((s) => s.split(/[-–—]/)) : Array.isArray(raw) ? raw : null;
    if (!list) return null;
    const spans: Span[] = [];
    for (const pair of list) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const [from, to] = [timeOf(pair[0]), timeOf(pair[1])];
        if (from && to && minutes(to) > minutes(from)) spans.push([from, to]);
    }
    if (list.length && !spans.length) return null;
    return spans.sort((a, b) => minutes(a[0]) - minutes(b[0]));
}

/** `providers.hours` as stored → hours we can show, or null when no day is open. */
export function hoursOf(raw: unknown): OpeningHours | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: OpeningHours = {};
    for (const day of DAYS) {
        const spans = spansOf((raw as Record<string, unknown>)[day]);
        if (spans) out[day] = spans;
    }
    return DAYS.some((d) => out[d]?.length) ? out : null;
}

// ── The editor ──────────────────────────────────────────────────────────────

export interface DayDraft { open: boolean; spans: Span[] }
export type HoursDraft = Record<Day, DayDraft>;
export type DayError = 'order' | 'overlap';

export function hoursDraftOf(raw: unknown): HoursDraft {
    const hours = hoursOf(raw);
    return Object.fromEntries(DAYS.map((d) => [d, { open: Boolean(hours?.[d]?.length), spans: hours?.[d] ?? [] }])) as HoursDraft;
}

export const anyOpen = (draft: HoursDraft): boolean => DAYS.some((d) => draft[d].open);

/** Opens or closes a day. A day opened for the first time takes the hours of the open day before it. */
export function toggleDay(draft: HoursDraft, day: Day): HoursDraft {
    const now = draft[day];
    if (now.open) return { ...draft, [day]: { ...now, open: false } };
    const before = DAYS.slice(0, DAYS.indexOf(day)).reverse().find((d) => draft[d].open);
    const spans: Span[] = now.spans.length ? now.spans : before ? draft[before].spans.map((s) => [...s] as Span) : [['09:00', '18:00']];
    return { ...draft, [day]: { open: true, spans } };
}

/** Adds the second shift: a long day is split for lunch, a short one gets an evening. Null when neither fits. */
export function addShift(spans: Span[]): Span[] | null {
    if (spans.length !== 1 || allDay(spans)) return null;
    const [from, to] = spans[0].map(minutes);
    if (from < 14 * 60 && to > 16 * 60) return [[clock(from), '14:00'], ['16:00', clock(to)]];
    if (to + 120 > 1440) return null;
    return [spans[0], [clock(to + 60), clock(Math.min(to + 240, 1440))]];
}

export function dayError(d: DayDraft): DayError | null {
    if (!d.open) return null;
    if (d.spans.some(([from, to]) => minutes(to) <= minutes(from))) return 'order';
    return d.spans.some((s, i) => i > 0 && minutes(s[0]) <= minutes(d.spans[i - 1][1])) ? 'overlap' : null;
}

/** The value for the `hours` column: every day stated, or null when none is open. */
export function hoursColumn(draft: HoursDraft): OpeningHours | null {
    if (!anyOpen(draft)) return null;
    return Object.fromEntries(DAYS.map((d) => [d, draft[d].open ? draft[d].spans : []])) as OpeningHours;
}

/** Same hours? A closed day's remembered times do not count. */
export const sameHours = (a: HoursDraft, b: HoursDraft): boolean => JSON.stringify(hoursColumn(a)) === JSON.stringify(hoursColumn(b));

/**
 * `own` where it is inside `week`; as it is when nobody has said the week. As the messaging API cuts what it offers
 * (typeWeek() in messaging/api/src/slots.ts; scripts/appointments-selftest.ts compares the two).
 */
export function within(week: OpeningHours | null, own: OpeningHours): OpeningHours {
    if (!week) return own;
    return Object.fromEntries(DAYS.map((d) => [d, (week[d] ?? []).flatMap(([a, b]) => (own[d] ?? []).flatMap(([c, e]): Span[] => {
        const [from, to] = [a > c ? a : c, b < e ? b : e];
        return from < to ? [[from, to]] : [];
    }))]));
}
/** Whether all of `own` is inside `week`. */
export const isWithin = (week: OpeningHours | null, own: OpeningHours): boolean => {
    const cut = within(week, own);
    const length = (h: OpeningHours, d: Day) => (h[d] ?? []).reduce((n, [from, to]) => n + minutes(to) - minutes(from), 0);
    return DAYS.every((d) => length(cut, d) === length(own, d));
};
/** The mornings or the afternoons of a week: its first or second shift, or a single one parted at 1 PM. Null when it has none. */
export function halfOf(week: OpeningHours | null, half: 'morning' | 'afternoon'): OpeningHours | null {
    const early = half === 'morning';
    const out = Object.fromEntries(DAYS.map((d): [Day, Span[]] => {
        const spans = week?.[d] ?? [];
        if (spans.length !== 1) return [d, spans.filter((_, i) => (i === 0) === early)];
        const [from, to] = spans[0]!;
        // One that ends for lunch is a morning, one that starts after it an afternoon: neither is worth parting.
        if (to <= '14:00' || from >= '12:00') return [d, (to <= '14:00' && from < '12:00') === early ? spans : []];
        return [d, [early ? [from, '13:00'] : ['13:00', to]]];
    })) as OpeningHours;
    return DAYS.some((d) => out[d]?.length) ? out : null;
}

/** The start or end times on offer: every half hour, plus the one already set. */
export function timeChoices(kind: 'from' | 'to', current: string): string[] {
    const list = Array.from({ length: 48 }, (_, i) => clock((kind === 'to' ? i + 1 : i) * 30));
    return list.includes(current) ? list : [...list, current].sort();
}

// ── Words ───────────────────────────────────────────────────────────────────

const localeOf = (lang: string) => (lang.startsWith('es') ? 'es-MX' : 'en-US');

/** "14:00" → "2:00 PM" / "2:00 p.m." */
export function timeLabel(time: string, lang: string): string {
    const m = minutes(time);
    return new Intl.DateTimeFormat(localeOf(lang), { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1, 0, m)));
}

/** "Monday" / "Lunes"; short: "Mon" / "Lun". */
export function dayLabel(day: Day, lang: string, width: 'long' | 'short' = 'long'): string {
    // 1 January 2024 was a Monday.
    const s = new Intl.DateTimeFormat(localeOf(lang), { weekday: width, timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1 + DAYS.indexOf(day)))).replace('.', '');
    return s.charAt(0).toUpperCase() + s.slice(1);
}

export interface HoursLine { days: Day[]; spans: Span[] }

/** Neighbouring days with the same hours on one line. Days nobody stated are left out. */
export function hoursLines(hours: OpeningHours): HoursLine[] {
    const lines: HoursLine[] = [];
    let previous = -2;
    DAYS.forEach((day, i) => {
        const spans = hours[day];
        if (!spans) return;
        const last = lines.at(-1);
        if (last && previous === i - 1 && JSON.stringify(last.spans) === JSON.stringify(spans)) last.days.push(day);
        else lines.push({ days: [day], spans });
        previous = i;
    });
    return lines;
}

/** "7:00 AM – 12:00 PM, 4:00 PM – 7:00 PM" */
export const spansText = (spans: readonly Span[], lang: string): string => spans.map(([a, b]) => `${timeLabel(a, lang)} – ${timeLabel(b, lang)}`).join(', ');

/** "Mon–Sat 7:00 AM – 12:00 PM · Sun 9:00 AM – 1:00 PM": the open days on one line; '' when there are none. */
export const hoursText = (hours: OpeningHours | null, lang: string): string => (hours ? hoursLines(hours) : []).filter((l) => l.spans.length > 0).map(({ days, spans }) => {
    const first = dayLabel(days[0]!, lang, 'short');
    return `${days.length > 1 ? `${first}–${dayLabel(days.at(-1)!, lang, 'short')}` : first} ${spansText(spans, lang)}`;
}).join(' · ');

export const allDay = (spans: Span[]): boolean => spans.length === 1 && spans[0][0] === '00:00' && spans[0][1] === '24:00';

/** Today on the clinic's own clock, not the visitor's. */
export function todayAt(region: string | undefined, now: Date = new Date()): Day {
    const timeZone = REGION_TIME_ZONE[region ?? ''] ?? DEFAULT_TIME_ZONE;
    return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone }).format(now).toLowerCase() as Day;
}
