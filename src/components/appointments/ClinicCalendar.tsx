import { useCallback, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMessagingGet, useVisibleInterval } from '../../lib/messaging';
import { addMonths, monthStart } from '../../utils/monthGrid';
import { dayIn, dayLabel, errorKey, timeLabel, type CalendarRef, type ClinicAppointment, type ClinicMonth } from '../../lib/appointments';
import { MonthPicker } from './MonthPicker';
import type { useAppointmentWords } from './words';

const REFRESH_MS = 30_000;

/** What is booked as a month, how many each day, with the chosen day's own list beside it. Days somebody is asking for are dashed. */
export function ClinicCalendar({ listingId, userId, who, changes, requests, today, day, onDay, headOf, row, onAnswer, words, plan }: {
    listingId: string; userId: string;
    /** Only what is booked with this one; null: with everyone. */
    who: CalendarRef | null;
    /** Goes up each time something here was answered or cancelled, to ask again. */
    changes: number;
    requests: readonly ClinicAppointment[];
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

    const { data, error, reload } = useMessagingGet<ClinicMonth>(`/listings/${listingId}/appointments/month?u=${userId}&calendar=${who?.ref ?? ''}&month=${month.slice(0, 7)}&day=${day}&n=${changes}`, { keepWhileLoading: true });
    useVisibleInterval(useCallback(() => reload(), [reload]), REFRESH_MS);
    // While another month, day or person is asked for, the last answer only says what it still says.
    const theirs = data && data.calendar === (who?.ref ?? null) ? data : null;
    const that = theirs?.day === day ? theirs : null;
    const counts = new Map(theirs?.days.map((d) => [d.day, d.n]));

    const asked = new Map<string, { r: ClinicAppointment; time: string }[]>();
    for (const r of requests) for (const time of r.times) {
        const d = dayIn(Date.parse(time), r.timeZone);
        asked.set(d, [...(asked.get(d) ?? []), { r, time }]);
    }
    // As far ahead as anybody can ask for, and as far as somebody did.
    const furthest = [...asked.keys(), addMonths(today, 12)].sort().at(-1)!;
    const items = that?.booked ?? [];
    const asking = asked.get(day) ?? [];
    const next = that?.next;

    return (
        <div className="ap-when is-clinic">
            <div>
                <MonthPicker month={month} onMonth={setMonth} min={today} max={furthest} isOpen={() => true} picked={(d) => d === day} marked={(d) => d === today} onPick={onDay} busy={!theirs || theirs.month !== month.slice(0, 7)}
                    about={(d) => {
                        const n = counts.get(d) ?? 0;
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
                {!that && <p className="ap-sub">{t(error ? errorKey(error.code) : 'messaging.loading')}</p>}
                {that && plan ? plan(day, items) : items.length > 0 && <ul className="ap-folds">{items.map(row)}</ul>}
                {that?.more && <p className="ap-sub">{t('appointments.clinic.dayMore', { count: items.length })}</p>}
                {that && !plan && items.length === 0 && asking.length === 0 && <p className="ap-sub">{t('appointments.clinic.dayEmpty')}</p>}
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
