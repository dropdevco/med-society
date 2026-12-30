import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { addMonths, monthCells, monthStart } from '../../utils/monthGrid';
import { dayLabel, monthLabel } from '../../lib/appointments';
import { IconChevronLeft, IconChevronRight } from '../icons/Icons';

/**
 * One month at a time, from `min` to `max`. Days that are not `isOpen` can't be picked; those with a time already chosen carry a dot.
 * `about`: what else to say of a day, in larger cells: under its number, to a screen reader, and as a class.
 */
export function MonthPicker({ month, onMonth, min, max, isOpen, picked, marked, about, onPick, busy = false }: {
    /** The first day of the month shown. */
    month: string;
    onMonth: (first: string) => void;
    min: string;
    max: string;
    isOpen: (day: string) => boolean;
    picked: (day: string) => boolean;
    marked?: (day: string) => boolean;
    about?: (day: string) => { under: ReactNode; said: string; className: string };
    onPick: (day: string) => void;
    busy?: boolean;
}) {
    const { t, i18n } = useTranslation();
    // 7 January 2024 was a Sunday.
    const weekdays = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2024, 0, 7 + i)).toLocaleDateString(i18n.language, { weekday: 'narrow', timeZone: 'UTC' }));
    return (
        <div className={`ap-cal${about ? ' is-roomy' : ''}`} aria-busy={busy}>
            <div className="ap-cal-head">
                <button type="button" className="ap-cal-nav" aria-label={t('hotels.prevMonth')} disabled={month <= monthStart(min)} onClick={() => onMonth(addMonths(month, -1))}>
                    <IconChevronLeft size={18} />
                </button>
                <strong aria-live="polite">{monthLabel(month, i18n.language)}</strong>
                <button type="button" className="ap-cal-nav" aria-label={t('hotels.nextMonth')} disabled={month >= monthStart(max)} onClick={() => onMonth(addMonths(month, 1))}>
                    <IconChevronRight size={18} />
                </button>
            </div>
            <div className="ms-cal-grid">
                {weekdays.map((w, i) => <span key={i} className="ms-cal-dow" aria-hidden="true">{w}</span>)}
                {monthCells(month).map((d, i) => {
                    if (d === null) return <span key={`b${i}`} />;
                    const more = about?.(d);
                    return <button
                        key={d}
                        type="button"
                        className={`ms-cal-day${picked(d) ? ' is-start' : ''}${marked?.(d) ? ' is-today' : ''}${more ? ` ${more.className}` : ''}`}
                        disabled={d < min || d > max || !isOpen(d)}
                        aria-pressed={picked(d)}
                        aria-label={[dayLabel(d, i18n.language), more?.said].filter(Boolean).join(', ')}
                        onClick={() => onPick(d)}
                    >
                        <span>{Number(d.slice(8))}</span>
                        {more && <small>{more.under}</small>}
                    </button>;
                })}
            </div>
        </div>
    );
}
