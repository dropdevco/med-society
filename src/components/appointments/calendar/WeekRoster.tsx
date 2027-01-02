import { type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { dateText } from '../../../lib/setup';
import { longDay } from '../../../lib/visits';
import type { Desk } from './words';

/** Everyone's week: how many times each has left each day. A click on a day says which. */
export function WeekRoster({ desk, people, days, left, today, selected, old, onCell, onPerson, onDay }: {
    desk: Desk; people: string[]; days: string[]; left: (calendar: string, day: string) => number; today: string; selected: { calendar: string; day: string } | null; old: boolean;
    onCell: (calendar: string, day: string, e: MouseEvent) => void; onPerson: (calendar: string) => void; onDay: (day: string) => void;
}) {
    const { t } = useTranslation();
    const { lang, personName, specialty } = desk.words;
    return (
        <div className={`cal-roster${old ? ' is-old' : ''}`} aria-busy={old}>
            <table>
                <thead><tr><td />{days.map((d) => <th key={d} scope="col" className={d === today ? 'is-today' : ''}><button type="button" aria-label={t('appointments.calendar.dayOfAll', { day: longDay(d, lang) })} onClick={() => onDay(d)}>{dateText(d, lang, { weekday: 'short', day: 'numeric' })}</button></th>)}</tr></thead>
                <tbody>{people.map((id) => (
                    <tr key={id}>
                        <th scope="row"><button type="button" aria-label={t('appointments.calendar.weekOf', { name: personName(id) })} onClick={() => onPerson(id)}><strong>{personName(id)}</strong><small>{specialty(id)}</small></button></th>
                        {days.map((d) => {
                            const n = left(id, d);
                            return <td key={d}>{n > 0 && <button type="button" aria-pressed={selected?.calendar === id && selected.day === d} aria-label={`${personName(id)}, ${longDay(d, lang)}: ${t('appointments.calendar.slots', { count: n })}`} onClick={(e) => onCell(id, d, e)}>{t('appointments.calendar.slots', { count: n })}</button>}</td>;
                        })}
                    </tr>
                ))}</tbody>
            </table>
        </div>
    );
}
