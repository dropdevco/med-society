import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { MessagingError, messagingApi, newClientId, useMediaQuery, type Me } from '../lib/messaging';
import { errorKey } from '../lib/appointments';
import { sentence } from '../lib/setup';
import { HISTORY_TABS, canSearch, clockIn, daysAgo, monthOf, monthTitle, newDraft, settled, shortDay, typedIn, whenText, type Draft, type History, type HistoryTab, type Known, type PastVisit, type Visit } from '../lib/visits';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { ClinicAppointmentTabs } from '../components/appointments/ClinicAppointmentTabs';
import { FindBox } from '../components/appointments/FindBox';
import { NewVisit } from '../components/appointments/calendar/NewVisit';
import { VisitCard } from '../components/appointments/calendar/VisitCard';
import { CARD, FORM } from '../components/appointments/calendar/overlay';
import { pathAt, useMinute, useSettled, useVisitNews } from '../components/appointments/calendar/useCalendar';
import { useDesk, useNamesOf } from '../components/appointments/calendar/useDesk';
import { offersOf, useDeskWords, type Desk } from '../components/appointments/calendar/words';
import { Said, type Saying } from '../components/appointments/setup/Said';
import { placeBeside, type Place } from '../components/appointments/setup/place';
import { useClinicAt } from '../components/appointments/setup/useClinicSetup';
import { confirmDialog } from '../components/form/confirm';
import { Select } from '../components/form/Select';
import { useLeaveGuard } from '../hooks/useLeaveGuard';
import '../components/appointments/setup/setup.css';
import '../components/appointments/calendar/calendar.css';

/** /appointments/clinic/history: who to book again, and what was cancelled, missed or took place. Behind VITE_NEW_APPOINTMENTS. */
export function ClinicHistoryPage() {
    const { t } = useTranslation();
    return <AppointmentPage title={t('appointments.calendar.history')} why={t('appointments.calendar.signIn')} wide="full">{(me) => <Clinic key={me.userId} me={me} />}</AppointmentPage>;
}

function Clinic({ me }: { me: Me }) {
    const { t } = useTranslation();
    const { at, listings, names, setParams } = useClinicAt(me);
    const narrow = useMediaQuery('(max-width: 860px)');
    // Who it is for came with it: only a change by hand is worth asking about.
    const [touched, setTouched] = useState(false);
    useLeaveGuard(touched, t('appointments.calendar.leaveNew'), t('appointments.settings.discard'));
    // As it is now, also after something was waited for.
    const typing = useRef(false);
    const onTouched = (on: boolean) => { typing.current = on; setTouched(on); };
    /** Closing what was being filled in asks first. */
    const mayLeave = async () => {
        if (typing.current && !(await confirmDialog(t('appointments.calendar.leaveNew'), { confirm: t('appointments.settings.discard'), danger: true }))) return false;
        onTouched(false);
        return true;
    };
    if (!at) return <><h1>{t('appointments.calendar.history')}</h1><p className="ap-sub">{t('appointments.setup.clinicsOnly')}</p></>;
    return (
        <>
            <ClinicAppointmentTabs me={me} listingId={at} listings={listings} nameOf={(id) => names[id] ?? t('messaging.aClinic')} onListing={(id) => void mayLeave().then((ok) => { if (ok) setParams({ at: id }); })} />
            <Read key={at} me={me} listingId={at} narrow={narrow} mayLeave={mayLeave} onTouched={onTouched} />
        </>
    );
}

type Leaving = { mayLeave: () => Promise<boolean>; onTouched: (on: boolean) => void };

function Read({ me, listingId, narrow, ...leaving }: { me: Me; listingId: string; narrow: boolean } & Leaving) {
    const { t } = useTranslation();
    const { desk, error } = useDesk(me, listingId, narrow);
    return desk ? <Past desk={desk} {...leaving} /> : <p className="msg-empty">{error ? t(errorKey(error.code)) : t('messaging.loading')}</p>;
}

/** A tab's list, a page at a time. When something changes, as many pages as were open are read again. */
function useHistory(path: string) {
    const [got, setGot] = useState<{ path: string; data: History } | null>(null);
    const [error, setError] = useState<MessagingError | null>(null);
    const [loading, setLoading] = useState(true);
    const pages = useRef(1);
    const asked = useRef(0);
    const read = useCallback(async (from: History | null, count: number) => {
        const n = ++asked.current;
        setLoading(true);
        try {
            let all = from;
            for (let i = 0; i < count && (all === null || all.before); i += 1) {
                const next: History = await messagingApi<History>('GET', all ? `${path}&before=${all.before}` : path);
                const had = new Set(all?.visits.map((v) => v.id));
                all = { ...next, visits: [...(all?.visits ?? []), ...next.visits.filter((v) => !had.has(v.id))] };
            }
            if (n === asked.current) { setGot({ path, data: all! }); setError(null); }
        } catch (err) { if (n === asked.current) setError(err instanceof MessagingError ? err : new MessagingError(0, 'network')); } finally { if (n === asked.current) setLoading(false); }
    }, [path]);
    useEffect(() => { pages.current = 1; void read(null, 1); return () => { asked.current += 1; }; }, [read]);
    const reload = useCallback(() => void read(null, pages.current), [read]);
    const more = () => { if (got?.path === path) { pages.current += 1; void read(got.data, 1); } };
    return { data: got?.data ?? null, old: got?.path !== path, error, loading, reload, more };
}

type Pop = { is: 'visit'; id: string; at: Place | null } | { is: 'new'; draft: Draft; at: Place | null };

function Past({ desk, mayLeave, onTouched }: { desk: Desk } & Leaving) {
    const { t } = useTranslation();
    const { setup, words, people, alone, narrow, userId } = desk;
    const { lang } = words;
    const { withWhom, colour, who } = useDeskWords(desk);
    const [params, setParams] = useSearchParams();
    const tab = HISTORY_TABS.find((x) => x === params.get('tab')) ?? 'again';
    const today = clockIn(setup.timeZone, useMinute()).day;
    const path = pathAt(setup.listingId, userId);
    const [text, setText] = useState('');
    const [calendar, setCalendar] = useState('');
    const [service, setService] = useState('');
    const q = useSettled(text.trim());
    const { data, old, error, loading, reload, more } = useHistory(path('visits/history', { tab, calendar, service, q: canSearch(q) ? q : '' }));
    useVisitNews(setup.listingId, reload, error);
    useNamesOf(desk, data?.visits.flatMap((v) => (v.next ? [v.calendar, v.next.calendar] : [v.calendar])) ?? []);
    const root = useRef<HTMLDivElement>(null);
    const [pop, setPop] = useState<Pop | null>(null);
    const [said, setSaid] = useState<Saying | null>(null);
    const hush = useCallback(() => setSaid(null), [setSaid]);
    /** Goes up with every overlay opened or closed: what was being read for an older one is left out. */
    const turn = useRef(0);
    const put = async (next: Pop | null) => { if (!(await mayLeave())) return false; turn.current += 1; setPop(next); setSaid(null); return true; };
    const beside = (e: MouseEvent, size: { wide: number; high: number }): Place | null => {
        if (narrow || !root.current) return null;
        // A row is as wide as the page: the overlay goes to where in it was pressed.
        const place = placeBeside(root.current, e.currentTarget, { ...size, y: e.clientY || undefined });
        const r = root.current.getBoundingClientRect();
        return e.currentTarget.getBoundingClientRect().width > r.width / 2 ? { ...place, left: Math.max(0, Math.min(r.width - size.wide, (e.clientX || r.left + 260) - r.left + 16)) } : place;
    };
    const { services, offers } = offersOf(desk);
    function again(v: Pick<PastVisit, 'service' | 'calendar'>, patient: Known, at: Place | null) {
        const does = offers(v.service).includes(v.calendar);
        void put({ is: 'new', at, draft: settled(newDraft(newClientId(), { service: services.includes(v.service) ? v.service : null, who: does ? v.calendar : null, patient, checked: true }), services, offers) });
    }
    const knownOf = (v: Visit): Known => ({ id: v.patientId, account: null, name: who(v), phone: v.phone, email: v.email, born: v.born, connected: v.connected, last: null, next: null, alike: false });
    /** From the list only the appointment is known: it is read, and then booked again. */
    async function bookRow(v: PastVisit, e: MouseEvent) {
        const at = beside(e, FORM);
        if (!(await put(null))) return;
        const mine = turn.current;
        try { const { visit } = await messagingApi<{ visit: Visit }>('GET', path(`visits/${v.id}`)); if (mine === turn.current) again(v, knownOf(visit), at); } catch (err) { if (mine === turn.current) setSaid({ text: t(errorKey(err instanceof MessagingError ? err.code : undefined)), bad: true }); }
    }
    const ago = (day: string) => daysAgo(day, today, lang) ?? shortDay(day, lang, today);
    const by = (v: PastVisit) => t(`appointments.calendar.by.${v.cancelledBy === 'patient' ? 'patient' : setup.all ? 'clinic' : 'us'}`);
    const filtered = calendar !== '' || service !== '' || canSearch(q);
    const list = data?.visits ?? [];
    const go = async (next: HistoryTab) => { if (await put(null)) setParams({ ...(params.get('at') ? { at: params.get('at')! } : {}), tab: next }, { replace: true }); };
    return (
        <div className="cal-board cal-history" ref={root}>
            <header className="su-head">
                <h1>{t('appointments.calendar.history')}</h1>
                <div className="su-switch" role="group" aria-label={t('appointments.calendar.showing')}>{HISTORY_TABS.map((x) => <button key={x} type="button" aria-pressed={tab === x} onClick={() => void go(x)}>{t(`appointments.calendar.tabs.${x}`)}{x === 'again' && data && data.again > 0 && <b className="cal-badge">{data.again > 99 ? '99+' : data.again}</b>}</button>)}</div>
            </header>
            <p className="ap-sub">{t(`appointments.calendar.about.${tab}`)}</p>
            <div className="cal-filters">
                <FindBox value={text} onChange={setText} label={t('appointments.calendar.findPast')} />
                {!alone && <Select value={calendar} aria-label={t('appointments.calendar.doctor')} onChange={setCalendar} search={{ label: t('appointments.setup.findDoctor'), none: (x) => t('appointments.find.none', { q: x }) }}><option value="">{t('appointments.calendar.allDoctors')}</option>{people.map((id) => <option key={id} value={id}>{words.personName(id)}</option>)}</Select>}
                <Select value={service} aria-label={t('appointments.calendar.service')} onChange={setService} search={{ label: t('appointments.setup.findService'), none: (x) => t('appointments.find.none', { q: x }) }}><option value="">{t('appointments.setup.allServices')}</option>{setup.services.filter((s) => s.needsAppointment).map((s) => <option key={s.id} value={s.id}>{words.serviceName(s)}</option>)}</Select>
            </div>
            {error && <p className="ap-note" role="alert">{t(errorKey(error.code))}</p>}
            {!data && !error && <p className="msg-empty">{t('messaging.loading')}</p>}
            {data && (
                <div className={old ? 'is-old' : ''} aria-busy={loading}>
                    {[...new Set(list.map((v) => monthOf(v.sortedDay)))].map((m) => (
                        <section key={m} className="cal-past">
                            <h2>{monthTitle(m, lang)}</h2>
                            <ul>{list.filter((v) => monthOf(v.sortedDay) === m).map((v) => {
                                const gone = v.status !== 'confirmed';
                                return (
                                    <li key={v.id}>
                                        <button type="button" className="cal-row" onClick={(e) => void put({ is: 'visit', id: v.id, at: beside(e, { ...CARD, high: 500 }) })}>
                                            <span><strong>{who(v)}</strong><small>{v.phone}</small></span>
                                            <span><span><i className={`su-dot ${colour(v.service)}`} />{withWhom(v)}</span><small>{whenText(v, lang, today)}</small></span>
                                            <span>{gone && <><span>{v.status === 'no_show' ? t('appointments.calendar.status.no_show') : by(v)}</span><small>{ago(v.sortedDay)}</small></>}</span>
                                        </button>
                                        {v.next ? <span className="cal-new-date"><small>{t(gone ? 'appointments.calendar.newDate' : 'appointments.calendar.nextOne')}</small><strong>{whenText(v.next, lang, today)}</strong></span>
                                            : <button type="button" className="ms-mytrips-ghost" aria-label={t('appointments.calendar.againLabel', { who: who(v) })} onClick={(e) => void bookRow(v, e)}>{t('appointments.calendar.again')}</button>}
                                    </li>
                                );
                            })}</ul>
                        </section>
                    ))}
                    {list.length === 0 && <p className="ap-note">{t(filtered ? 'appointments.calendar.noMatch' : tab === 'again' ? 'appointments.calendar.allAgain' : 'appointments.calendar.noneYet')}</p>}
                    {data.before && <button type="button" className="ms-mytrips-ghost" disabled={loading || old} onClick={more}>{t('appointments.calendar.showMore')}</button>}
                </div>
            )}
            {pop?.is === 'visit' && <VisitCard key={pop.id} desk={desk} path={path} id={pop.id} at={pop.at} today={today} history onAgain={(v) => again(v, knownOf(v), pop.at)} onChanged={(x) => { setPop((p) => (p?.is === 'visit' && p.id === pop.id ? null : p)); setSaid(x); reload(); }} onLeave={() => setPop(null)} />}
            {pop?.is === 'new' && <NewVisit key={pop.draft.client} desk={desk} path={path} draft={pop.draft} at={pop.at} today={today} onDraft={(draft) => { onTouched(typedIn(draft)); setPop({ ...pop, draft }); }} onTaken={() => undefined} onLeave={() => void put(null)}
                onBooked={(v, already, still) => {
                    if (still) { onTouched(false); setPop(already ? { is: 'visit', id: v.id, at: null } : null); }
                    setSaid({ text: sentence(t(!already ? 'appointments.calendar.booked' : v.status === 'confirmed' ? 'appointments.calendar.already' : 'appointments.calendar.alreadyOff', { who: who(v), when: whenText(v, lang, today), number: v.number })), bad: already });
                    reload();
                }} />}
            <Said said={said} onDone={hush} />
        </div>
    );
}
