/**
 * The appointment settings form (ADR 0025): the saved settings as rows to edit, what is missing
 * before they can be saved, and the settings to send. Checked by scripts/appointments-selftest.ts.
 */
import { anyOpen, dayError, DAYS, hoursColumn, hoursDraftOf, type HoursDraft, type Span } from '../utils/openingHours';
import type { BookingSettings, CalendarRef, DaysOff, ExtraDay, SettingsType } from './appointments';

/**
 * The hours of a usual week: `same` as the clinic's (for the clinic itself: the opening hours on
 * its page), `own` ones, or `none`: in only on the extra days added.
 */
export type Week = 'same' | 'own' | 'none';
export interface CalendarDraft extends CalendarRef {
    week: Week;
    hours: HoursDraft;
    capacity: number;
}
export interface BookingDraft {
    version: number; accepting: boolean; noticeDays: number; monthsAhead: number;
    calendars: CalendarDraft[]; types: SettingsType[]; closures: DaysOff[]; openings: ExtraDay[];
}

/** Every doctor at the clinic gets a row, used yet or not. Never set up (version 0): the first save is what opens it, unless they save it for later. */
export function draftOf(s: BookingSettings): BookingDraft {
    const row = (c: BookingSettings['calendars'][number]): CalendarDraft => {
        const hours = hoursDraftOf(c.hours);
        return { ref: c.ref, kind: c.kind, name: c.name, week: c.hours === null ? 'same' : anyOpen(hours) ? 'own' : 'none', hours, capacity: c.capacity };
    };
    const known = new Set(s.calendars.map((c) => c.ref));
    const more = s.doctors.filter((d) => !known.has(d.ref)).map((d): CalendarDraft => ({ ref: d.ref, kind: 'doctor', name: null, week: 'same', hours: hoursDraftOf(null), capacity: 1 }));
    const of = (kind: CalendarRef['kind']) => [...s.calendars.map(row), ...more].filter((c) => c.kind === kind);
    return {
        version: s.version, accepting: s.accepting || s.version === 0, noticeDays: s.noticeDays, monthsAhead: s.monthsAhead,
        calendars: [...of('clinic'), ...of('doctor'), ...of('department')], types: s.types.map((x) => ({ ...x, calendars: [...x.calendars] })), closures: s.closures.map((c) => ({ ...c })),
        openings: s.openings.map((o) => ({ ...o })),
    };
}

export type DraftProblem = { at: string; key: 'name' | 'who' | 'hours' | 'department' };

/** What must be put right first, by the row it is on. */
export function problemsOf(d: BookingDraft): DraftProblem[] {
    return [
        ...d.types.flatMap((x): DraftProblem[] => [
            ...(x.kind === 'other' && !x.name?.trim() ? [{ at: x.id, key: 'name' as const }] : []),
            ...(x.calendars.length === 0 ? [{ at: x.id, key: 'who' as const }] : []),
        ]),
        ...d.calendars.flatMap((c): DraftProblem[] => [
            ...(c.kind === 'department' && !c.name?.trim() ? [{ at: c.ref, key: 'department' as const }] : []),
            ...(c.week === 'own' && (!anyOpen(c.hours) || DAYS.some((day) => dayError(c.hours[day]))) ? [{ at: c.ref, key: 'hours' as const }] : []),
        ]),
    ];
}

/** The settings to send. A doctor nothing was set for is left out: they are only a row on the screen. */
export function bodyOf(d: BookingDraft) {
    const used = new Set([...d.types.flatMap((x) => x.calendars), ...[...d.closures, ...d.openings].flatMap((c) => (c.ref ? [c.ref] : []))]);
    return {
        version: d.version, accepting: d.accepting, noticeDays: d.noticeDays, monthsAhead: d.monthsAhead,
        calendars: d.calendars.filter((c) => c.kind !== 'doctor' || used.has(c.ref) || c.week !== 'same' || c.capacity !== 1).map((c) => ({
            ref: c.ref, kind: c.kind, name: c.kind === 'department' ? c.name!.trim() : null, hours: c.week === 'own' ? hoursColumn(c.hours) : c.week === 'none' ? {} : null, capacity: c.capacity,
        })),
        types: d.types.map((x) => ({ ...x, name: x.name?.trim() || null, note: x.note?.trim() || null })),
        closures: d.closures,
        openings: d.openings,
    };
}

/** A department gone: nothing is with it any more, and its days off and extra days go too. */
export function withoutCalendar(d: BookingDraft, ref: string): BookingDraft {
    return {
        ...d, calendars: d.calendars.filter((c) => c.ref !== ref), closures: d.closures.filter((c) => c.ref !== ref),
        openings: d.openings.filter((o) => o.ref !== ref),
        types: d.types.map((x) => ({ ...x, calendars: x.calendars.filter((c) => c !== ref) })),
    };
}

/** Extra days added, all with the same hours: one that already had its own for that person takes the new ones. */
export function withExtraDays(openings: readonly ExtraDay[], ref: string | null, days: readonly string[], span: Span): ExtraDay[] {
    return [...openings.filter((o) => o.ref !== ref || !days.includes(o.day)), ...days.map((day): ExtraDay => ({ ref, day, spans: [span] }))].sort((a, b) => a.day.localeCompare(b.day));
}

/** Off that day, themselves or with everyone: an extra day then would change nothing. */
export const isOff = (closures: readonly DaysOff[], ref: string | null, day: string): boolean =>
    closures.some((c) => (c.ref === null || c.ref === ref) && c.from <= day && day <= c.to);

/** The lengths on offer, plus the one already set. */
export const lengthChoices = (current: number): number[] => [...new Set([10, 15, 20, 30, 40, 45, 60, 75, 90, 120, 150, 180, 240, 300, 360, 480, current])].sort((a, b) => a - b);
