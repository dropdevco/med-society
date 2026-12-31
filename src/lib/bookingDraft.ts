/**
 * The appointment settings form (ADR 0025): the saved settings as rows to edit, what is missing
 * before they can be saved, and the settings to send. Checked by scripts/appointments-selftest.ts.
 */
import { anyOpen, dayError, DAYS, hoursColumn, hoursDraftOf, within, type HoursDraft, type OpeningHours, type Span } from '../utils/openingHours';
import type { BookingSettings, CalendarRef, DaysOff, DoctorHours, ExtraDay, SettingsType } from './appointments';

/**
 * The hours of a usual week: `same` as the clinic's (for the clinic itself: the opening hours on
 * its page), `own` ones, or `none`: in only on the extra days added.
 */
export type Week = 'same' | 'own' | 'none';
export interface CalendarDraft extends CalendarRef {
    week: Week;
    hours: HoursDraft;
    capacity: number;
    /** Of what they do, by its id: offered only at these hours of their week when `on`; what isn't here, in all of it. */
    byType: Record<string, { on: boolean; hours: HoursDraft }>;
}
export interface BookingDraft {
    version: number; accepting: boolean; noticeDays: number; monthsAhead: number;
    calendars: CalendarDraft[]; types: SettingsType[]; closures: DaysOff[]; openings: ExtraDay[];
}

/** Every doctor at the clinic gets a row, used yet or not. Never set up (version 0): the first save is what opens it, unless they save it for later. */
export function draftOf(s: BookingSettings): BookingDraft {
    const row = (c: BookingSettings['calendars'][number]): CalendarDraft => {
        const hours = hoursDraftOf(c.hours);
        return { ref: c.ref, kind: c.kind, name: c.name, week: c.hours === null ? 'same' : anyOpen(hours) ? 'own' : 'none', hours, capacity: c.capacity,
            byType: Object.fromEntries(Object.entries(c.typeHours ?? {}).map(([id, own]) => [id, { on: true, hours: hoursDraftOf(own) }])) };
    };
    const known = new Set(s.calendars.map((c) => c.ref));
    const more = s.doctors.filter((d) => !known.has(d.ref)).map((d): CalendarDraft => ({ ref: d.ref, kind: 'doctor', name: null, week: 'same', hours: hoursDraftOf(null), capacity: 1, byType: {} }));
    const of = (kind: CalendarRef['kind']) => [...s.calendars.map(row), ...more].filter((c) => c.kind === kind);
    return {
        version: s.version, accepting: s.accepting || s.version === 0, noticeDays: s.noticeDays, monthsAhead: s.monthsAhead,
        calendars: [...of('clinic'), ...of('doctor'), ...of('department')], types: s.types.map((x) => ({ ...x, calendars: [...x.calendars] })), closures: s.closures.map((c) => ({ ...c })),
        openings: s.openings.map((o) => ({ ...o })),
    };
}

export type DraftProblem = { at: string; key: 'name' | 'who' | 'hours' | 'department'; /** Hours of this one kind of appointment. */ type?: string };

/** What a person or department does. */
export const typesOf = (d: BookingDraft, ref: string): SettingsType[] => d.types.filter((x) => x.calendars.includes(ref));
const wrong = (h: HoursDraft) => !anyOpen(h) || DAYS.some((day) => dayError(h[day]));

const clinicOf = (d: BookingDraft) => d.calendars.find((c) => c.kind === 'clinic');

/** In only on the extra days added, as set for them or as the clinic they follow. */
export const onlyExtra = (d: BookingDraft, c: CalendarDraft): boolean => c.week === 'none' || (c.week === 'same' && c.kind !== 'clinic' && clinicOf(d)?.week === 'none');

/** Somebody's usual week, wherever it is set: their own, the clinic's, or `listing` (the opening hours on its page). {}: only extra days; null: nobody has said. */
export function usualWeek(d: BookingDraft, c: CalendarDraft, listing: OpeningHours | null): OpeningHours | null {
    if (onlyExtra(d, c)) return {};
    if (c.week === 'own') return hoursColumn(c.hours);
    const clinic = clinicOf(d);
    return c.kind === 'clinic' || !clinic ? listing : usualWeek(d, clinic, listing);
}
/** When they are offered for one thing they do: all of that week, or the hours of it set for that. */
export function weekFor(d: BookingDraft, c: CalendarDraft, type: string, listing: OpeningHours | null): OpeningHours | null {
    const [week, own] = [usualWeek(d, c, listing), c.byType[type]];
    return own?.on ? within(week, hoursColumn(own.hours) ?? {}) : week;
}

/** What must be put right first, by the row it is on. */
export function problemsOf(d: BookingDraft): DraftProblem[] {
    return [
        ...d.types.flatMap((x): DraftProblem[] => [
            ...(x.kind === 'other' && !x.name?.trim() ? [{ at: x.id, key: 'name' as const }] : []),
            ...(x.calendars.length === 0 ? [{ at: x.id, key: 'who' as const }] : []),
        ]),
        ...d.calendars.flatMap((c): DraftProblem[] => [
            ...(c.kind === 'department' && !c.name?.trim() ? [{ at: c.ref, key: 'department' as const }] : []),
            ...(c.week === 'own' && wrong(c.hours) ? [{ at: c.ref, key: 'hours' as const }] : []),
            // Not shown for someone in only on extra days, so not asked to be put right.
            ...(onlyExtra(d, c) ? [] : typesOf(d, c.ref).filter((x) => c.byType[x.id]?.on && wrong(c.byType[x.id]!.hours)).map((x) => ({ at: c.ref, key: 'hours' as const, type: x.id }))),
        ]),
    ];
}

/** The hours of a usual week, to send. */
const weekOf = (c: CalendarDraft) => (c.week === 'own' ? hoursColumn(c.hours) : c.week === 'none' ? {} : null);

/** Hours of one kind of appointment, to send, of these types. One that isn't on screen now is kept if it is right. */
const typeHoursIn = (c: CalendarDraft, d: BookingDraft) =>
    Object.fromEntries(d.types.flatMap((x) => { const own = c.byType[x.id]; return own?.on && ((!onlyExtra(d, c) && x.calendars.includes(c.ref)) || !wrong(own.hours)) ? [[x.id, hoursColumn(own.hours) ?? {}]] : []; }));

/** The settings to send. A doctor nothing was set for is left out: they are only a row on the screen. */
export function bodyOf(d: BookingDraft) {
    const used = new Set([...d.types.flatMap((x) => x.calendars), ...[...d.closures, ...d.openings].flatMap((c) => (c.ref ? [c.ref] : []))]);
    return {
        version: d.version, accepting: d.accepting, noticeDays: d.noticeDays, monthsAhead: d.monthsAhead,
        calendars: d.calendars.filter((c) => c.kind !== 'doctor' || used.has(c.ref) || c.week !== 'same' || c.capacity !== 1 || Object.keys(typeHoursIn(c, d)).length > 0).map((c) => ({
            ref: c.ref, kind: c.kind, name: c.kind === 'department' ? c.name!.trim() : null, hours: weekOf(c), capacity: c.capacity, typeHours: typeHoursIn(c, d),
        })),
        types: d.types.map((x) => ({ ...x, name: x.name?.trim() || null, note: x.note?.trim() || null })),
        closures: d.closures,
        openings: d.openings,
    };
}

/** A doctor's My hours as the same form: the clinic, themself and all the clinic offers. Whoever else does it stands as the clinic: a doctor isn't told who. */
export const hoursDraftFrom = (h: DoctorHours): BookingDraft => draftOf({
    listingId: h.clinicId, version: 1, accepting: true, noticeDays: 0, monthsAhead: 12, timeZone: h.timeZone, closures: h.closures, openings: h.openings, listingHours: h.clinicHours, doctors: [],
    types: h.types.map((x) => ({ id: x.id, kind: x.kind, name: x.name, minutes: x.minutes, needsAppointment: x.needsAppointment, gapMinutes: 0, note: null, calendars: [...(x.onlyTheirs ? [] : [h.clinicId]), ...(h.does.includes(x.id) ? [h.ref] : [])] })),
    calendars: [{ ref: h.clinicId, kind: 'clinic', name: null, hours: h.clinicHours, capacity: 1 }, { ref: h.ref, kind: 'doctor', name: null, hours: h.hours, capacity: 1, typeHours: Object.fromEntries(h.types.flatMap((x) => (x.hours ? [[x.id, x.hours]] : []))) }],
});
/** What a doctor sends: what they do, their own hours and days, and which ones they started from. */
export function hoursBodyOf(d: BookingDraft, { ref, stamp }: Pick<DoctorHours, 'ref' | 'stamp'>) {
    const theirs = <T extends { ref: string | null }>(all: T[]) => all.filter((x) => x.ref === ref);
    const c = d.calendars.find((x) => x.ref === ref)!;
    return { stamp, does: typesOf(d, ref).map((x) => x.id), hours: weekOf(c), typeHours: typeHoursIn(c, d), closures: theirs(d.closures), openings: theirs(d.openings) };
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
