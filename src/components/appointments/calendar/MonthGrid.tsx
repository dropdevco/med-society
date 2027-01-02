import { useTranslation } from 'react-i18next';
import { WEEKDAYS, monthDays, weekdayText } from '../../../lib/setup';
import { askingOn, longDay, monthDay, type MonthBooked, type VisitRequest } from '../../../lib/visits';
import { useDeskWords, type Desk } from './words';

/** A month: how many of each service each day has, and how many ask for it. A click opens the day. */
export function MonthGrid({ desk, booked, shown, service, requests, today, old, onDay }: {
    desk: Desk; booked: MonthBooked; shown: (calendar: string) => boolean; service: string | null; requests: VisitRequest[]; today: string; old: boolean; onDay: (day: string) => void;
}) {
    const { t } = useTranslation();
    const { colour } = useDeskWords(desk);
    const { words: { lang, serviceName }, setup, narrow } = desk;
    const { blanks, days } = monthDays(`${booked.month}-01`);
    const order = (id: string) => { const i = setup.services.findIndex((s) => s.id === id); return i < 0 ? Infinity : i; };
    return (
        <div className={`cal-big${old ? ' is-old' : ''}`} aria-busy={old}>
            {WEEKDAYS.map((w) => <span key={w} aria-hidden="true">{narrow ? weekdayText(w, lang, 'short').charAt(0) : weekdayText(w, lang, 'short')}</span>)}
            {Array.from({ length: blanks }, (_, i) => <i key={i} />)}
            {days.map((d) => {
                const all = monthDay(booked, d, shown, service).sort((a, b) => order(a.service) - order(b.service));
                const n = all.reduce((sum, x) => sum + x.n, 0);
                const asking = askingOn(requests, d, shown, service);
                return (
                    <button key={d} type="button" className={d === today ? 'is-today' : ''} onClick={() => onDay(d)} aria-label={[`${longDay(d, lang)}: ${t('appointments.calendar.bookedCount', { count: n })}`, asking ? t('appointments.calendar.askingCount', { count: asking }) : ''].filter(Boolean).join(', ')}>
                        <strong>{Number(d.slice(8))}</strong>
                        {narrow ? n > 0 && <b>{n}</b> : all.map((x) => { const s = setup.services.find((y) => y.id === x.service); return <span key={x.service}><i className={`su-dot ${colour(x.service)}`} /><span>{x.n} {s ? serviceName(s) : t('appointments.calendar.otherService')}</span></span>; })}
                        {asking > 0 && <em>{narrow ? '•' : t('appointments.calendar.askingCount', { count: asking })}</em>}
                    </button>
                );
            })}
        </div>
    );
}
