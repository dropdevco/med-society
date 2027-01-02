import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dateText, timeText } from '../../../lib/setup';
import { agoText, whenText, type Choice, type VisitRequest } from '../../../lib/visits';
import { LONG_LIST, nameMatches } from '../../../utils/nameSearch';
import { IconChevronDown } from '../../icons/Icons';
import { FindBox } from '../FindBox';
import { Tiles } from '../setup/Tiles';
import { useDeskWords, type Desk } from './words';

/** What is being looked at of a request: one of its times, and whom it would be with. */
export interface Picked { position: number; calendar: string | null; /** Who can, as far as is known. */ free: readonly string[] | null; busy: readonly string[] }

/** The requests waiting, the late ones first, one open at a time. Its time shows in the calendar while it is open. */
export function RequestsPanel({ desk, requests, more, open, gone, picked, today, now, busy, error, onOpen, onTime, onWho, onConfirm, onDecline }: {
    desk: Desk; requests: (VisitRequest & { late: boolean })[]; more: boolean; open: string | null; /** The one that was open was answered by somebody else. */ gone: boolean; picked: Picked | null; today: string; now: number; busy: boolean; error: string;
    onOpen: (id: string | null) => void; onTime: (c: Choice) => void; onWho: (calendar: string) => void; onConfirm: () => void; onDecline: () => void;
}) {
    const { t } = useTranslation();
    const { words: { lang, personName }, alone } = desk;
    const { withWhom, what, named, colour, who } = useDeskWords(desk);
    const [find, setFind] = useState('');
    if (requests.length === 0) return <p className="ap-sub">{t('appointments.calendar.allAnswered')}</p>;
    return (<>
        {gone && <p className="ap-note" role="status">{t('appointments.calendar.notWaiting')}</p>}
        <ul className="cal-requests">{requests.map((r) => {
            const on = r.id === open;
            const choice = on && picked ? r.choices.find((c) => c.position === picked.position) : undefined;
            const anyone = choice?.calendar === null && !alone;
            const free = picked?.free ?? null;
            const ready = picked?.calendar !== null && picked?.calendar !== undefined && free !== null && free.includes(picked.calendar);
            const names = (free ?? []).filter((id) => nameMatches(personName(id), find));
            return (
                <li key={r.id}>
                    <button type="button" className="cal-request" aria-expanded={on} onClick={() => { setFind(''); onOpen(on ? null : r.id); }}>
                        <span><strong>{who(r)}{r.late && <em>{t('appointments.calendar.late')}</em>}</strong><small><i className={`su-dot ${colour(r.service)}`} />{withWhom({ ...r, calendar: r.choices[0]?.calendar ?? null })}</small></span>
                        <IconChevronDown size={17} />
                    </button>
                    {on && (
                        <div className="cal-request-in">
                            <p className="ap-sub">{t('appointments.calendar.asked', { ago: agoText(r.askedAt, now, lang) })} {r.moves && t('appointments.calendar.replaces', { when: whenText(r.moves, lang, today) })}</p>
                            {r.phone && <p className="cal-contact"><a href={`tel:${r.phone.replace(/[^\d+]/g, '')}`}>{r.phone}</a></p>}
                            <div className="su-tiles cal-halves">{r.choices.map((c, i) => (
                                <button key={c.position} type="button" aria-pressed={c.position === picked?.position} disabled={c.passed} onClick={() => onTime(c)}>
                                    {dateText(c.day, lang, { weekday: 'short', month: 'short', day: 'numeric' })}<br />{timeText(c.minute, lang)}<small>{c.passed ? t('appointments.calendar.passed') : t(i === 0 ? 'appointments.first' : 'appointments.backup')}{c.calendar !== null && named(c.calendar) && r.choices.some((x) => x.calendar !== c.calendar) ? ` · ${personName(c.calendar)}` : ''}</small>
                                </button>
                            ))}</div>
                            {choice && free === null && !error && <p className="ap-sub">{t('messaging.loading')}</p>}
                            {choice && free !== null && free.length === 0 && <p className="ap-note" role="status">{anyone ? t('appointments.calendar.nobodyFree') : t('appointments.calendar.notFree', { who: named(choice.calendar) ? personName(choice.calendar!) : t('appointments.calendar.youThen') })}</p>}
                            {anyone && free !== null && free.length > 0 && (
                                <div className="cal-who">
                                    {free.length > LONG_LIST && <FindBox value={find} onChange={setFind} label={t('appointments.setup.findDoctor')} />}
                                    <div className="su-scroll"><Tiles label={t('appointments.calendar.whoIsFree')} across={2} on={picked?.calendar ? [picked.calendar] : []} options={names.map((id) => ({ id, text: personName(id) }))} onPick={onWho} /></div>
                                </div>
                            )}
                            {ready && picked!.busy.includes(picked!.calendar!) && <p className="ap-note">{t('appointments.calendar.busyThen', { who: alone ? t('appointments.calendar.youThen') : personName(picked!.calendar!) })}</p>}
                            {error && <p className="acct-msg acct-msg--error" role="alert">{error}</p>}
                            <div className="cal-two">
                                <button type="button" className="ms-mytrips-primary" disabled={busy || !ready} aria-label={t('appointments.calendar.confirmLabel', { who: who(r), service: what(r) })} onClick={onConfirm}>{t('appointments.calendar.confirm')}</button>
                                {r.mayDecline && <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={onDecline}>{t('appointments.calendar.decline')}</button>}
                            </div>
                            {!r.mayDecline && <p className="ap-sub">{t('appointments.calendar.othersCan')}</p>}
                        </div>
                    )}
                </li>
            );
        })}{more && <li><p className="ap-sub">{t('appointments.calendar.moreRequests')}</p></li>}</ul>
    </>);
}
