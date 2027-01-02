import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { messagingApi, useMessagingGet } from '../../../lib/messaging';
import { errorKey } from '../../../lib/appointments';
import { timeText } from '../../../lib/setup';
import { ANY, longDay, monthOf, monthTitle, settled, shortDay, stepOf, whenText, type Draft, type MonthTimes, type NextOpen } from '../../../lib/visits';
import { nameMatches } from '../../../utils/nameSearch';
import { confirmDialog } from '../../form/confirm';
import { FindBox } from '../FindBox';
import { Tiles } from '../setup/Tiles';
import { SmallMonth } from './SmallMonth';
import type { PathAt } from './useCalendar';
import { offersOf, useDeskWords, type Desk } from './words';

/** A list longer than this gets a search box. */
const LONG = 6;

/** What is chosen already, in a line, and how to choose again. */
function Chosen({ dot, title, sub, change, onChange }: { dot?: string; title: string; sub: string; change?: string; onChange?: () => void }) {
    const { t } = useTranslation();
    return <div className="cal-chosen">{dot && <i className={`su-dot ${dot}`} />}<span><strong>{title}</strong><small>{sub}</small></span>{onChange && <button type="button" className="inq-link" aria-label={change} onClick={onChange}>{t('appointments.calendar.change')}</button>}</div>;
}

/** The service, then the doctor, then the day and time, one at a time. What still fits stays when an earlier one changes; what doesn't is only cleared after asking. */
export function WhenSteps({ desk, path, draft: d, today, onDraft, onTime }: {
    desk: Desk; path: PathAt; draft: Draft; today: string; onDraft: (d: Draft) => void; /** A time was chosen: the calendar goes there. */ onTime: (d: Draft) => void;
}) {
    const { t } = useTranslation();
    const { words, setup, alone } = desk;
    const { colour, withWhom } = useDeskWords(desk);
    const { lang, personName, specialty, length, serviceName } = words;
    const { services, offers } = offersOf(desk);
    const [find, setFind] = useState('');
    const [seen, setSeen] = useState<string | null>(null);
    const [dayAt, setDayAt] = useState<string | null>(null);
    const [checking, setChecking] = useState(false);
    const step = stepOf(d);
    const service = setup.services.find((s) => s.id === d.service);
    const next = useMessagingGet<NextOpen>(d.service && (step === 'who' || step === 'time') ? path('calendar/next', { service: d.service }) : null);
    const soonest = next.data ? (d.who && d.who !== ANY ? next.data.next[d.who] : Object.values(next.data.next).sort()[0]) ?? null : null;
    const month = seen ?? monthOf(d.day ?? soonest ?? today);
    const waits = step === 'time' && seen === null && d.day === null && !next.data && !next.error;
    const times = useMessagingGet<MonthTimes>(step === 'time' && !waits ? path('calendar/times', { month, service: d.service, calendar: d.who === ANY ? null : d.who }) : null, { keepWhileLoading: true });

    /** Another service or doctor: whatever no longer goes with it is asked about first. */
    async function choose(patch: Pick<Partial<Draft>, 'service' | 'who'>) {
        setFind('');
        setSeen(null);
        setDayAt(null);
        const to = { ...d, ...patch, edit: null };
        const lost: string[] = [];
        if (to.who !== null && to.who !== ANY && to.service !== null && !offers(to.service).includes(to.who)) { lost.push(personName(to.who)); to.who = null; }
        if (d.minute !== null && d.day !== null) {
            setChecking(true);
            const open = to.who === null || to.service === null ? null
                : await messagingApi<MonthTimes>('GET', path('calendar/times', { month: monthOf(d.day), service: to.service, calendar: to.who === ANY ? null : to.who })).then((m) => m.days[d.day!]?.find(([m1]) => m1 === d.minute) ?? null).catch(() => null);
            setChecking(false);
            if (open) to.calendar = open[1]; else { lost.push(whenText({ day: d.day, minute: d.minute }, lang, today)); to.minute = null; to.calendar = null; }
        }
        if (lost.length > 0 && !(await confirmDialog(t('appointments.calendar.clears', { what: lost.join(` ${t('appointments.setup.and')} `) }), { confirm: t('appointments.calendar.changeIt'), cancel: t('appointments.keep') }))) { onDraft({ ...d, edit: null }); return; }
        onDraft(settled(to, services, offers));
    }
    const edit = (at: Draft['edit']) => () => { setFind(''); setSeen(null); setDayAt(null); onDraft({ ...d, edit: at, quick: false }); };
    const pick = (key: string, on: boolean, go: () => void, body: ReactNode) => <li key={key}><button type="button" className="cal-pick" aria-pressed={on} disabled={checking} onClick={go}>{body}</button></li>;

    if (d.quick && step === null && service) {
        return <Chosen dot={colour(service.id)} title={whenText({ day: d.day!, minute: d.minute! }, lang, today)} sub={`${withWhom({ ...service, service: service.id, calendar: d.calendar })}, ${length(service.minutes)}`} change={t('appointments.calendar.changeAny')} onChange={edit(services.length > 1 ? 'service' : offers(service.id).length > 1 ? 'who' : 'time')} />;
    }
    const list = services.map((id) => setup.services.find((s) => s.id === id)!).filter((s) => nameMatches(serviceName(s), find));
    const doers = d.service ? [...offers(d.service)] : [];
    const found = doers.filter((id) => nameMatches(`${personName(id)} ${specialty(id)}`, find));
    const soon = (id: string) => (next.data ? (next.data.next[id] ? t('appointments.calendar.nextOpen', { day: shortDay(next.data.next[id]!, lang, today) }) : t('appointments.calendar.nothingSoon')) : '');
    const days = times.data?.service === d.service && times.data?.month === month ? times.data.days : {};
    const day = [dayAt, d.day, soonest].find((x) => x && days[x]) ?? Object.keys(days).sort()[0] ?? null;
    return (
        <div className="cal-steps">
            {service && step !== 'service' && <Chosen dot={colour(service.id)} title={serviceName(service)} sub={length(service.minutes)} change={t('appointments.calendar.changeService')} onChange={services.length > 1 ? edit('service') : undefined} />}
            {step === 'service' && (
                <section role="group" aria-label={t('appointments.calendar.chooseService')}>
                    <h3>{t('appointments.calendar.chooseService')}</h3>
                    {services.length > LONG && <FindBox value={find} onChange={setFind} label={t('appointments.setup.findService')} />}
                    <ul className="cal-list">{list.map((s) => pick(s.id, s.id === d.service, () => void choose({ service: s.id }), <><i className={`su-dot ${colour(s.id)}`} /><span><strong>{serviceName(s)}</strong><small>{length(s.minutes)}</small></span></>))}</ul>
                    {list.length === 0 && <p className="ap-sub">{services.length === 0 ? t('appointments.calendar.nothingToBook') : t('appointments.find.none', { q: find.trim() })}</p>}
                </section>
            )}
            {d.who !== null && step !== 'service' && step !== 'who' && !alone && <Chosen title={d.who === ANY ? (d.calendar ? personName(d.calendar) : t('appointments.calendar.any')) : personName(d.who)} sub={d.who === ANY ? (d.calendar ? t('appointments.calendar.anyPicked') : t('appointments.calendar.anySub')) : specialty(d.who)} change={t('appointments.calendar.changeDoctor')} onChange={doers.length > 1 ? edit('who') : undefined} />}
            {step === 'who' && (
                <section role="group" aria-label={t('appointments.calendar.chooseDoctor')}>
                    <h3>{t('appointments.calendar.chooseDoctor')}</h3>
                    {doers.length > LONG && <FindBox value={find} onChange={setFind} label={t('appointments.setup.findDoctor')} />}
                    <ul className="cal-list">
                        {!find.trim() && pick(ANY, d.who === ANY, () => void choose({ who: ANY }), <span><strong>{t('appointments.calendar.any')}</strong><small>{t('appointments.calendar.anySub')}</small>{soonest && <small className="is-soon">{t('appointments.calendar.nextOpen', { day: shortDay(soonest, lang, today) })}</small>}</span>)}
                        {found.map((id) => pick(id, id === d.who, () => void choose({ who: id }), <span><strong>{personName(id)}</strong><small>{specialty(id)}</small><small className="is-soon">{soon(id)}</small></span>))}
                    </ul>
                    {found.length === 0 && <p className="ap-sub">{t('appointments.find.none', { q: find.trim() })}</p>}
                </section>
            )}
            {step === null && <Chosen title={longDay(d.day!, lang)} sub={`${timeText(d.minute!, lang)} ${t('appointments.setup.to')} ${timeText(d.minute! + (service?.minutes ?? 0), lang)}`} change={t('appointments.calendar.changeTime')} onChange={edit('time')} />}
            {step === 'time' && (
                <section role="group" aria-label={t('appointments.calendar.chooseTime')}>
                    <h3>{t('appointments.calendar.chooseTime')}</h3>
                    {waits ? <p className="ap-sub">{t('messaging.loading')}</p> : (
                        <>
                            <SmallMonth month={month} lang={lang} today={today} on={(x) => x === day} open={(x) => days[x] !== undefined} first={monthOf(today)} onMonth={setSeen} onDay={setDayAt} />
                            {times.error ? <p className="acct-msg acct-msg--error" role="alert">{t(errorKey(times.error.code))}</p>
                                : day ? <Tiles label={longDay(day, lang)} across={3} on={d.day === day && d.minute !== null ? [d.minute] : []} options={days[day]!.map(([m]) => ({ id: m, text: timeText(m, lang) }))} onPick={(m) => onTime({ ...d, day, minute: m, calendar: days[day]!.find(([x]) => x === m)![1], edit: null })} />
                                    : <p className="ap-sub" role="status">{times.loading ? t('messaging.loading') : t('appointments.calendar.nothingIn', { month: monthTitle(month, lang) })}</p>}
                            {!day && !times.loading && soonest && monthOf(soonest) !== month && <button type="button" className="inq-link su-start" onClick={() => { setDayAt(soonest); setSeen(monthOf(soonest)); }}>{t('appointments.calendar.nextOpen', { day: shortDay(soonest, lang, today) })}</button>}
                        </>
                    )}
                </section>
            )}
        </div>
    );
}
