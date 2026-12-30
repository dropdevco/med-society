import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { addMonths, monthStart } from '../../utils/monthGrid';
import { dayIn, dayLabel, timeLabel, type AppointmentRequest, type ClinicAppointment } from '../../lib/appointments';
import { MonthPicker } from './MonthPicker';
import type { useAppointmentWords } from './words';

/** What is booked as a month, how many each day, with the chosen day's own list beside it. Days somebody is asking for are dashed. */
export function ClinicCalendar({ days, last, requests, today, day, onDay, headOf, row, onAnswer, words, plan }: {
    days: ReadonlyMap<string, ClinicAppointment[]>;
    /** The last day known in part, when more is booked than was sent; else null. */
    last: string | null;
    requests: readonly AppointmentRequest[];
    today: string; day: string; onDay: (day: string) => void;
    headOf: (day: string) => string; row: (a: ClinicAppointment) => ReactNode; onAnswer: (id: string) => void;
    words: ReturnType<typeof useAppointmentWords>;
    /** With one person chosen: the day in full, in place of only what is booked. */
    plan?: (day: string, items: ClinicAppointment[]) => ReactNode;
}) {
    const { t, i18n } = useTranslation();
    const [month, setMonth] = useState(monthStart(day));
    // A request confirmed up in the list moves the calendar to its day.
    const [at, setAt] = useState(day);
    if (at !== day) { setAt(day); setMonth(monthStart(day)); }

    const asked = new Map<string, { r: AppointmentRequest; time: string }[]>();
    for (const r of requests) for (const time of r.times) {
        const d = dayIn(Date.parse(time), r.timeZone);
        asked.set(d, [...(asked.get(d) ?? []), { r, time }]);
    }
    // As far as there is something to see, and at least a year on.
    const furthest = last ?? [...days.keys(), ...asked.keys(), addMonths(today, 12)].sort().at(-1)!;
    const items = days.get(day) ?? [];
    const asking = asked.get(day) ?? [];
    const next = [...days.keys()].find((d) => d > day);

    return (
        <div className="ap-when is-clinic">
            <div>
                <MonthPicker month={month} onMonth={setMonth} min={today} max={furthest} isOpen={() => true} picked={(d) => d === day} marked={(d) => d === today} onPick={onDay}
                    about={(d) => {
                        const n = days.get(d)?.length ?? 0;
                        return {
                            under: n > 0 && n,
                            said: [n > 0 && t('appointments.clinic.dayCount', { count: n }), asked.has(d) && t('appointments.clinic.dayAsked')].filter(Boolean).join(', '),
                            className: `${n > 0 ? 'has-some' : ''}${asked.has(d) ? ' is-asked' : ''}`,
                        };
                    }} />
                <p className="ap-sub ap-legend">{t('appointments.clinic.legend')}{asked.size > 0 && <> {t('appointments.clinic.dashed')}</>}</p>
            </div>
            <div className="ap-day" aria-live="polite">
                <h3>{headOf(day)}</h3>
                {plan ? plan(day, items) : items.length > 0 && <ul className="ap-folds">{items.map(row)}</ul>}
                {!plan && items.length === 0 && asking.length === 0 && <p className="ap-sub">{t('appointments.clinic.dayEmpty')}</p>}
                {asking.length > 0 && (
                    <ul className="ap-rows ap-asking">
                        {asking.map(({ r, time }) => (
                            <li key={`${r.id}${time}`}>
                                <time dateTime={time}>{timeLabel(time, r.timeZone, i18n.language)}</time>
                                <span className="ap-row-main"><strong>{r.patient.name}</strong><small>{t('appointments.clinic.asking')} · {words.typeName(r.type)}</small></span>
                                <button type="button" className="inq-link" onClick={() => onAnswer(r.id)}>{t('appointments.clinic.answer')}</button>
                            </li>
                        ))}
                    </ul>
                )}
                {items.length === 0 && next && <button type="button" className="inq-link ap-more-rows" onClick={() => onDay(next)}>{t('appointments.clinic.nextBooked', { day: dayLabel(next, i18n.language) })}</button>}
            </div>
        </div>
    );
}
