import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { nameMatches } from '../../../utils/nameSearch';
import { FindBox } from '../FindBox';
import { SmallMonth } from './SmallMonth';
import { useDeskWords, type Desk } from './words';

/** Beside the calendar: a month to jump with, one service at a time, and whose calendars are shown. */
export function SidePanel({ desk, month, today, on, service, hidden, sub, google, onMonth, onDay, onService, onHidden, onWeek }: {
    desk: Desk; month: string; today: string; on: (day: string) => boolean; service: string | null; hidden: ReadonlySet<string>; /** Under a name: that day's hours, or what they do. */ sub: (calendar: string) => string; /** Their own Google Calendar can be looked after here. */ google: boolean;
    onMonth: (month: string) => void; onDay: (day: string) => void; onService: (service: string | null) => void; onHidden: (hidden: Set<string>) => void; onWeek: (calendar: string) => void;
}) {
    const { t } = useTranslation();
    const { words, setup, people, alone } = desk;
    const { colour } = useDeskWords(desk);
    const [find, setFind] = useState('');
    const services = setup.services.filter((s) => s.needsAppointment && setup.does.some((d) => d.service === s.id && people.includes(d.calendar)));
    const found = people.filter((id) => nameMatches(`${words.personName(id)} ${words.specialty(id)}`, find));
    return (
        <aside className="cal-side">
            <SmallMonth month={month} lang={words.lang} today={today} on={on} onMonth={onMonth} onDay={onDay} />
            <section>
                <h2>{t('appointments.setup.servicesTab')}</h2>
                <ul className="cal-services">
                    <li><button type="button" aria-pressed={service === null} onClick={() => onService(null)}><i className="su-dot cal-gone" />{t('appointments.setup.allServices')}</button></li>
                    {services.map((s) => <li key={s.id}><button type="button" aria-pressed={service === s.id} onClick={() => onService(s.id)}><i className={`su-dot ${colour(s.id)}`} />{words.serviceName(s)}</button></li>)}
                </ul>
            </section>
            {!alone && (
                <section>
                    <div className="cal-heading">
                        <h2>{t('appointments.setup.doctorsTitle')}</h2>
                        <button type="button" className="inq-link" onClick={() => onHidden(new Set())}>{t('appointments.calendar.all')}</button>
                        <button type="button" className="inq-link" onClick={() => onHidden(new Set(people))}>{t('appointments.calendar.none')}</button>
                    </div>
                    <FindBox value={find} onChange={setFind} label={t('appointments.setup.findDoctor')} />
                    <ul className="cal-people">{found.map((id) => (
                        <li key={id}>
                            <label><input type="checkbox" checked={!hidden.has(id)} onChange={() => { const next = new Set(hidden); if (!next.delete(id)) next.add(id); onHidden(next); }} /><span>{words.personName(id)}<small>{sub(id)}</small></span></label>
                            <button type="button" className="inq-link" aria-label={t('appointments.calendar.weekOf', { name: words.personName(id) })} onClick={() => onWeek(id)}>{t('appointments.calendar.week')}</button>
                        </li>
                    ))}</ul>
                    {found.length === 0 && <p className="ap-sub">{t('appointments.find.none', { q: find.trim() })}</p>}
                </section>
            )}
            {google && <section><h2>{t('appointments.settings.google.title')}</h2><p className="ap-sub">{t('appointments.calendar.google')}</p><Link className="inq-link" to="/appointments/calendar">{t('appointments.setup.manage')}</Link></section>}
        </aside>
    );
}
