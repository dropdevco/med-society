import { useTranslation } from 'react-i18next';
import { addDays, monthDays, weekdayText, WEEKDAYS } from '../../../lib/setup';
import { longDay, monthAfter, monthTitle } from '../../../lib/visits';
import { IconChevronLeft, IconChevronRight } from '../../icons/Icons';

/** A month small enough for the side, or for choosing a day in an overlay, where only the `open` ones can be. */
export function SmallMonth({ month, lang, today, on, open, first, last, onMonth, onDay }: {
    month: string; lang: string; today: string; /** The day or days on screen. */ on: (day: string) => boolean; open?: (day: string) => boolean; /** Months before and after can't be looked at. */ first?: string; last?: string;
    onMonth: (month: string) => void; onDay: (day: string) => void;
}) {
    const { t } = useTranslation();
    const { blanks, days } = monthDays(`${month}-01`);
    return (
        <div className="su-month cal-month">
            <div>
                <strong aria-live="polite">{monthTitle(month, lang)}</strong>
                <button type="button" className="su-round" aria-label={t('appointments.setup.monthBefore')} disabled={first !== undefined && month <= first} onClick={() => onMonth(monthAfter(month, -1))}><IconChevronLeft size={17} /></button>
                <button type="button" className="su-round" aria-label={t('appointments.setup.monthAfter')} disabled={last !== undefined && month >= last} onClick={() => onMonth(monthAfter(month, 1))}><IconChevronRight size={17} /></button>
            </div>
            <div className={`su-days${open ? ' is-open' : ''}`}>
                {WEEKDAYS.map((w) => <span key={w} aria-hidden="true">{weekdayText(w, lang, 'short').charAt(0)}</span>)}
                {Array.from({ length: blanks }, (_, i) => { const d = addDays(days[0]!, i - blanks); return open ? <i key={i} /> : <button key={i} type="button" className="is-other" aria-hidden="true" aria-pressed={on(d)} tabIndex={-1} onClick={() => onDay(d)}>{Number(d.slice(8))}</button>; })}
                {days.map((d) => <button key={d} type="button" className={d === today ? 'is-today' : ''} aria-pressed={on(d)} aria-label={longDay(d, lang)} disabled={open ? !open(d) : false} onClick={() => onDay(d)}>{Number(d.slice(8))}</button>)}
            </div>
        </div>
    );
}
