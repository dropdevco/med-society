import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { messagingApi, useMessagingGet } from '../../../lib/messaging';
import { sentence, timeText } from '../../../lib/setup';
import { clockIn, daysAgo, longDay, shortDay, whenText, type Visit } from '../../../lib/visits';
import { Sheet } from '../setup/Sheet';
import type { Place } from '../setup/place';
import type { Saying } from '../setup/Said';
import { CARD, placed } from './overlay';
import { useNamesOf } from './useDesk';
import { useVisitNews, type PathAt } from './useCalendar';
import { useDeskWords, visitRefusal, type Desk } from './words';

/** One appointment: who, when, its number, and what can be done with it. `history`: with what else the patient had. */
export function VisitCard({ desk, path, id, at, today, history = false, onMove, onAgain, onChanged, onLeave }: {
    desk: Desk; path: PathAt; id: string; at: Place | null; today: string; history?: boolean;
    onMove?: (v: Visit) => void; onAgain: (v: Visit) => void; /** Saved, and what is said about it. */ onChanged: (said: Saying) => void; onLeave: () => void;
}) {
    const { t } = useTranslation();
    const { withWhom, what, named, colour, who } = useDeskWords(desk);
    const { lang, length, personName } = desk.words;
    const read = useMessagingGet<{ visit: Visit }>(path(`visits/${id}`));
    useVisitNews(desk.setup.listingId, read.reload, read.error, id);
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const v = read.data?.visit;
    useNamesOf(desk, v ? [v.calendar, ...(v.next ? [v.next.calendar] : [])] : []);

    async function send(action: string, body: object, said: (v: Visit) => Saying) {
        setBusy(true);
        setError('');
        try { onChanged(said((await messagingApi<{ visit: Visit }>('POST', path(`visits/${id}/${action}`), body)).visit)); } catch (err) { setError(t(visitRefusal(err))); read.reload(); } finally { setBusy(false); }
    }
    const back = (action: string, body: object) => () => { void messagingApi('POST', path(`visits/${id}/${action}`), body).then(() => onChanged({ text: t('appointments.setup.undone') })).catch((err: unknown) => onChanged({ text: t(visitRefusal(err)), bad: true })); };
    const came = (yes: boolean) => void send('no-show', { came: yes }, (x) => ({ text: t(yes ? 'appointments.calendar.didCome' : 'appointments.calendar.markedMissed', { who: who(x) }), undo: back('no-show', { came: !yes }) }));
    const letGo = (off: boolean) => void send('let-go', { back: !off }, (x) => ({ text: t(off ? 'appointments.calendar.letGone' : 'appointments.calendar.letBack', { who: who(x) }), undo: back('let-go', { back: off }) }));

    if (!v) return <Sheet title={t('appointments.calendar.appointment')} {...placed(at, CARD.wide)} onLeave={onLeave}><p className="ap-sub">{read.error ? t(visitRefusal(read.error)) : t('messaging.loading')}</p></Sheet>;
    const state = v.status === 'cancelled' ? 'cancelled' : v.status === 'no_show' ? 'no_show' : v.begun && history ? 'done' : null;
    const gone = v.status !== 'confirmed';
    const off = v.cancelledAt && clockIn(desk.setup.timeZone, Date.parse(v.cancelledAt)).day;
    const ago = off ? daysAgo(off, today, lang) ?? shortDay(off, lang, today) : '';
    const cancelled = v.status === 'cancelled' ? sentence(`${t(`appointments.calendar.by.${v.cancelledBy === 'patient' ? 'patient' : desk.setup.all ? 'clinic' : 'us'}`)}, ${ago}.`) : '';
    const again = (style: string) => <button type="button" className={style} onClick={() => onAgain(v)}>{t('appointments.calendar.again')}</button>;
    const talk = (style: string) => v.thread && <Link className={style} to={`/messages/${v.thread}`}>{t('appointments.calendar.conversation')}</Link>;
    return (
        <Sheet title={who(v)} dot={colour(v.service)} {...placed(at, CARD.wide)} onLeave={onLeave}>
            <p className="cal-contact">{[v.phone && <a key="p" href={`tel:${v.phone.replace(/[^\d+]/g, '')}`}>{v.phone}</a>, v.email && <span key="e">{v.email}</span>]}</p>
            <div className="cal-facts">
                {state && <em className={`cal-state is-${state}`}>{t(`appointments.calendar.status.${state}`)}</em>}
                <strong>{longDay(v.day, lang)}{v.day.slice(0, 4) === today.slice(0, 4) ? '' : `, ${v.day.slice(0, 4)}`}</strong>
                <span>{timeText(v.minute, lang)} {t('appointments.setup.to')} {timeText(v.minute + v.minutes, lang)}</span>
                <span>{what(v)}, {length(v.minutes)}</span>
                {named(v.calendar) && <span>{personName(v.calendar)}</span>}
                {cancelled && <span>{cancelled}</span>}
            </div>
            {v.note && <p className="ap-note">{v.note}</p>}
            <p className="cal-number">{t('appointments.number')} <strong>{v.number}</strong></p>
            {history && v.next && <div className="ap-note"><strong>{t(gone ? 'appointments.calendar.newDate' : 'appointments.calendar.nextOne')}</strong><br />{withWhom(v.next)}, {whenText(v.next, lang, today)}</div>}
            {history && v.others.length > 0 && <section className="cal-others"><h3>{t('appointments.calendar.others')}</h3><ul>{v.others.map((o) => <li key={o.id}><span>{shortDay(o.day, lang, today)}, {what(o)}</span><small>{t(`appointments.calendar.status.${o.status === 'confirmed' ? 'done' : o.status}`)}</small></li>)}</ul></section>}
            {error && <p className="acct-msg acct-msg--error" role="alert">{error}</p>}
            {asking ? (
                <div className="cal-ask-box" role="group" aria-label={t('appointments.calendar.cancelSure')}>
                    <p>{t('appointments.calendar.cancelSure')}</p>
                    <div className="cal-two">
                        <button type="button" className="ms-mytrips-primary" disabled={busy} onClick={() => void send('cancel', {}, (x) => ({ text: t('appointments.calendar.cancelled', { who: who(x), when: whenText(x, lang, today) }) }))}>{t('appointments.calendar.cancelYes')}</button>
                        <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => setAsking(false)}>{t('appointments.keep')}</button>
                    </div>
                </div>
            ) : (
                <>
                    {gone ? again('ms-mytrips-primary su-full') : talk('ms-mytrips-primary su-full')}
                    <div className="cal-two">
                        {gone ? talk('ms-mytrips-ghost') : v.begun && again('ms-mytrips-ghost')}
                        {!gone && !v.begun && onMove && v.offered && <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => onMove(v)}>{t('appointments.calendar.move')}</button>}
                        {!gone && !v.begun && <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => setAsking(true)}>{t('appointments.calendar.cancelIt')}</button>}
                        {v.status === 'confirmed' && v.begun && <button type="button" className="ms-mytrips-ghost cal-missed" disabled={busy} onClick={() => came(false)}>{t('appointments.calendar.status.no_show')}</button>}
                        {v.status === 'no_show' && <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => came(true)}>{t('appointments.calendar.came')}</button>}
                    </div>
                    {history && gone && !v.next && <button type="button" className="inq-link su-stop" disabled={busy} onClick={() => letGo(!v.letGo)}>{t(v.letGo ? 'appointments.calendar.wantAgain' : 'appointments.calendar.dontWant')}</button>}
                </>
            )}
        </Sheet>
    );
}
