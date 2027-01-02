import { dateText, readSpan, spansOn, withSpans, type Day, type DayOff, type Hours, type Span } from '../../../lib/setup';

/** A column of the calendar, by name. */
export const dayKey = (d: Day): string => d.date ?? String(d.weekday);

/** What is being changed in the overlay. Nothing of it is saved until Save, and the calendar shows it meanwhile. */
export interface HoursDraft {
    hours: Hours;
    /** One column of the calendar, or null for all of them. */
    only: string | null;
    /** What was typed and isn't a time yet, by "day|which|from or to"; what it means is only in `hours` once it makes sense. */
    typed: Record<string, string>;
    /** The ones to point out: whoever is still typing isn't told off. */
    seen: string[];
    /** The day whose hours are open to type in, among all of them. */
    row: string | null;
    touched: boolean;
}
const without = (typed: Record<string, string>, day: string) => Object.fromEntries(Object.entries(typed).filter(([k]) => !k.startsWith(`${day}|`)));
export const typedAt = (d: HoursDraft, day: string, i: number) => ({ from: d.typed[`${day}|${i}|from`], to: d.typed[`${day}|${i}|to`] });

/** The days with something typed that doesn't make sense. */
export function wrongIn(d: HoursDraft, days: readonly Day[], minutes: number): string[] {
    return days.flatMap((day) => spansOn(d.hours, day).flatMap((_, i, spans) => ('bad' in readSpan(spans, i, typedAt(d, dayKey(day), i), minutes) ? [`${dayKey(day)}|${i}`] : [])));
}
/** With one day's hours put in place of what was there, and what was typed there forgotten. */
export const putDay = (d: HoursDraft, day: Day, spans: readonly Span[]): HoursDraft => ({ ...d, hours: withSpans(d.hours, day, spans), typed: without(d.typed, dayKey(day)), touched: true });

/** "Jan 8 to Jan 10", or one day with its weekday. */
export const offText = (f: Pick<DayOff, 'from' | 'to'>, lang: string, to: string): string => (f.from === f.to
    ? dateText(f.from, lang, { weekday: 'short', month: 'short', day: 'numeric' })
    : `${dateText(f.from, lang, { month: 'short', day: 'numeric' })} ${to} ${dateText(f.to, lang, { month: 'short', day: 'numeric' })}`);
