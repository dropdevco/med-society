import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { messagingApi, newClientId, refreshUnread, useMediaQuery, useMessagingGet, WIDE_DESKTOP } from '../../../lib/messaging';
import { errorKey } from '../../../lib/appointments';
import { addDays, dateText, mondayOf, sentence, timeText, weekdayText, weekdayOf } from '../../../lib/setup';
import {
    clockIn, inOn, lateFirst, longDay, monthAfter, monthOf, monthTitle, newDraft, settled, typedIn, whenText,
    type CalendarDays, type CalendarVisit, type Choice, type Draft, type MonthBooked, type Requests, type Slot, type Visit, type WeekLeft, type WhoCan,
} from '../../../lib/visits';
import { confirmDialog } from '../../form/confirm';
import { Select } from '../../form/Select';
import { IconChevronLeft, IconChevronRight } from '../../icons/Icons';
import { Said, type Saying } from '../setup/Said';
import { Sheet } from '../setup/Sheet';
import { placeBeside, type Place } from '../setup/place';
import { DayGrid, type Ask, type Column } from './DayGrid';
import { FindVisit } from './FindVisit';
import { MonthGrid } from './MonthGrid';
import { NewVisit } from './NewVisit';
import { RequestsPanel, type Picked } from './RequestsPanel';
import { SidePanel } from './SidePanel';
import { SlotsCard } from './SlotsCard';
import { VisitCard } from './VisitCard';
import { WeekRoster } from './WeekRoster';
import { CARD, FORM } from './overlay';
import { VIEWS, pathAt, useMinute, useVisitNews, type Spot } from './useCalendar';
import { useNamesOf } from './useDesk';
import { offersOf, useDeskWords, visitRefusal, type Desk } from './words';

/** The one overlay that is open. */
type Pop =
    | { is: 'visit'; id: string; at: Place | null }
    | { is: 'slots'; calendar: string; day: string; at: Place | null }
    | { is: 'new'; draft: Draft; at: Place | null; /** The week's day it came from. */ from?: { calendar: string; day: string } };

/** The clinic's calendar: what is booked, asked for and open, and everything done with it, each in a small overlay beside it. */
export function CalendarBoard({ desk, spot, google, onSpot, onTouched }: {
    desk: Desk; spot: Spot; /** They look after a Google Calendar of their own. */ google: boolean; onSpot: (s: Spot) => void; onTouched: (on: boolean) => void;
}) {
    const { t } = useTranslation();
    const { setup, words, people, alone, narrow, userId } = desk;
    const { lang, personName } = words;
    const { who, what } = useDeskWords(desk);
    const listing = setup.listingId;
    const path = pathAt(listing, userId);
    const ms = useMinute();
    const now = clockIn(setup.timeZone, ms);
    const roomy = useMediaQuery(WIDE_DESKTOP);
    const root = useRef<HTMLDivElement>(null);

    const { view, day } = spot;
    const one = alone ? people[0] ?? null : spot.who;
    /** Everyone's, though only one works there: with what is booked with whoever has left. */
    const all = alone && setup.all;
    const monday = mondayOf(day);
    const [service, setService] = useState<string | null>(null);
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    const [month, setMonth] = useState({ of: day, shown: monthOf(day) });
    const sideMonth = month.of === day ? month.shown : monthOf(day);
    const [pop, setPop] = useState<Pop | null>(null);
    const [moving, setMoving] = useState<Visit | null>(null);
    const [said, setSaid] = useState<Saying | null>(null);
    const hush = useCallback(() => setSaid(null), []);
    const [panel, setPanel] = useState<boolean | null>(null);
    const panelOpen = panel ?? (!narrow && roomy);
    /** undefined: nobody chose yet, so the first one, once they are read. It then stays that one: never another under the pointer because somebody answered it. */
    const [asked, setAsked] = useState<string | null | undefined>(undefined);
    const [pick, setPick] = useState<{ id: string; position: number; calendar: string | null } | null>(null);
    const [answering, setAnswering] = useState(false);
    const [refused, setRefused] = useState<{ id: string; why: string } | null>(null);

    // ------------------------------------------------ what is read
    const grid = view === 'day' || (view === 'week' && one !== null);
    const only = moving?.service ?? service;
    const gridPath = grid ? path('calendar', { from: view === 'day' ? day : monday, days: view === 'day' ? 1 : 7, calendar: all ? null : one }) : null;
    const weekPath = view === 'week' && one === null ? path('calendar/week', { from: monday, service: only }) : null;
    const monthPath = view === 'month' ? path('calendar/month', { month: monthOf(day) }) : null;
    const days = useMessagingGet<CalendarDays>(gridPath, { keepWhileLoading: true });
    const week = useMessagingGet<WeekLeft>(weekPath, { keepWhileLoading: true });
    const booked = useMessagingGet<MonthBooked>(monthPath, { keepWhileLoading: true });
    const waiting = useMessagingGet<Requests>(path('visits/requests'));
    const requests = lateFirst(waiting.data?.requests ?? [], ms);
    if (asked === undefined && requests.length > 0) setAsked(requests[0]!.id);
    const open = requests.find((r) => r.id === asked) ?? null;
    const gone = typeof asked === 'string' && !open && waiting.data !== null && !answering;
    const freePath = open && panelOpen ? path(`visits/${open.id}/free`) : null;
    const canRead = useMessagingGet<WhoCan>(freePath);
    const { reload: again1 } = days;
    const { reload: again2 } = week;
    const { reload: again3 } = booked;
    const { reload: again4 } = waiting;
    const { reload: again5 } = canRead;
    const reload = useCallback(() => { again1(); again2(); again3(); again4(); again5(); }, [again1, again2, again3, again4, again5]);
    const failed = days.error ?? week.error ?? booked.error ?? waiting.error;
    useVisitNews(listing, reload, failed);
    const changed = (text: Saying) => { setSaid({ ...text, text: sentence(text.text) }); reload(); refreshUnread(); };

    // ------------------------------------------------ the request being looked at
    const position = open ? (pick?.id === open.id ? pick.position : open.choices.find((c) => !c.passed)?.position ?? 0) : 0;
    const choice = open?.choices.find((c) => c.position === position) ?? null;
    const can: { free: string[]; busy: string[] } | null = canRead.data && canRead.data.id === open?.id ? canRead.data.choices.find((c) => c.position === position) ?? { free: [], busy: [] } : null;
    const withWho = choice?.calendar ?? (pick && pick.id === open?.id && (can === null || can.free.includes(pick.calendar ?? '')) ? pick.calendar : null) ?? (can?.free.length === 1 ? can.free[0]! : null);
    const picked: Picked | null = open && choice ? { position, calendar: withWho, free: can?.free ?? null, busy: can?.busy ?? [] } : null;
    const looking = panelOpen ? open : null;
    const asks: Ask[] = requests.flatMap((r) => r.choices.filter((c) => !c.passed).flatMap((c): Ask[] => {
        const base = { request: r, position: c.position, day: c.day, minute: c.minute };
        if (looking?.id === r.id && c.position === position) return [
            ...(withWho ? [{ ...base, calendar: withWho, is: 'chosen' as const }] : []),
            ...(c.calendar === null ? (can?.free ?? []).filter((id) => id !== withWho).map((calendar) => ({ ...base, calendar, is: 'could' as const })) : []),
        ];
        return c.calendar ? [{ ...base, calendar: c.calendar, is: 'asking' }] : [];
    })).filter((a) => service === null || a.request.service === service || a.is !== 'asking');

    // ------------------------------------------------ the overlays
    const touched = pop?.is === 'new' && typedIn(pop.draft);
    useEffect(() => { onTouched(touched); return () => onTouched(false); }, [touched, onTouched]);
    const beside = (target: Element, size: { wide: number; high: number }, y?: number, under = false): Place | null => (narrow || !root.current ? null : placeBeside(root.current, target, { ...size, y, under }));
    /** Closing what was being filled in asks first. */
    async function put(next: Pop | null) {
        if (touched && !(await confirmDialog(t('appointments.calendar.leaveNew'), { confirm: t('appointments.settings.discard'), danger: true }))) return false;
        setPop(next);
        setSaid(null);
        return true;
    }
    /** To a day, and to whoever it is about. One person's week stays one. */
    function show(next: string, calendar?: string) {
        const same = one !== null && (calendar === undefined || calendar === one);
        if (view === 'week' && same) onSpot({ ...spot, day: next }); else onSpot({ view: alone && !narrow && view !== 'day' ? 'week' : 'day', day: next, who: same ? spot.who : null });
    }
    const { services, offers } = offersOf(desk);
    /** From an open time: only the patient is left to say. What was typed already stays. */
    async function fromSlot(s: Slot, calendar: string, on: string, at: Place | null, from?: { calendar: string; day: string }) {
        const before = pop?.is === 'new' ? pop.draft : newDraft(newClientId());
        const wanted = [before.service, service].find((x) => x && s.services.includes(x)) ?? setup.services.find((x) => s.services.includes(x.id))?.id ?? s.services[0]!;
        // The service they chose themself isn't changed under them; one that came with an open time is.
        const kept = before.service !== null && (!before.quick || before.kept);
        if (kept && before.service !== wanted) {
            const named = (id: string) => { const x = setup.services.find((y) => y.id === id); return x ? words.serviceName(x) : ''; };
            if (!(await confirmDialog(t('appointments.calendar.changeToOther', { service: named(before.service!), other: named(wanted) }), { confirm: t('appointments.calendar.changeIt'), cancel: t('appointments.keep') }))) return;
        }
        setPop({ is: 'new', at, from, draft: { ...before, service: wanted, who: calendar, calendar, day: on, minute: s.from, quick: true, kept: kept && before.service === wanted, edit: null } });
        setSaid(null);
    }
    async function moveTo(calendar: string, on: string, minute: number) {
        if (!moving) return;
        const v = moving;
        setMoving(null);
        setPop(null);
        try {
            const r = await messagingApi<{ visit: Visit }>('POST', path(`visits/${v.id}/move`), { calendar, day: on, minute });
            changed({ text: t('appointments.calendar.moved', { who: who(r.visit), when: whenText(r.visit, lang, now.day) }) });
        } catch (err) { setMoving(v); setSaid({ text: t(visitRefusal(err)), bad: true }); reload(); }
    }
    const onSlot = (c: Column, s: Slot, e: MouseEvent) => { if (moving) void moveTo(c.calendar, c.day, s.from); else void fromSlot(s, c.calendar, c.day, beside(e.currentTarget, FORM)); };
    const onVisit = (v: CalendarVisit, e: MouseEvent) => void put({ is: 'visit', id: v.id, at: beside(e.currentTarget, CARD) });
    function bookAgain(v: Visit) {
        const draft = settled(newDraft(newClientId(), {
            service: services.includes(v.service) ? v.service : null, who: offers(v.service).includes(v.calendar) ? v.calendar : null, edit: null, checked: true,
            patient: { id: v.patientId, account: null, name: who(v), phone: v.phone, email: v.email, born: v.born, connected: v.connected, last: null, next: null, alike: false },
        }), services, offers);
        setPop((p) => ({ is: 'new', draft, at: p?.at ?? null }));
    }
    async function start(e: MouseEvent) {
        const at = beside(e.currentTarget, FORM, undefined, true);
        setMoving(null);
        await put({ is: 'new', at, draft: settled(newDraft(newClientId(), { service: service && services.includes(service) ? service : null }), services, offers) });
    }
    function startMove(v: Visit) {
        setPop(null);
        setSaid(null);
        setMoving(v);
        if (!grid) show(v.day, v.calendar);
    }
    async function answer(action: 'confirm' | 'decline') {
        if (!open || !choice) return;
        if (action === 'decline' && !(await confirmDialog(t('appointments.calendar.declineSure', { who: who(open) }), { confirm: t('appointments.calendar.decline'), danger: true }))) return;
        const { id } = open;
        setAnswering(true);
        setRefused(null);
        try {
            const r = await messagingApi<{ visit?: Visit }>('POST', path(`visits/${open.id}/${action}`), action === 'confirm' ? { choice: position, calendar: choice.calendar === null ? withWho : null } : {});
            changed({ text: r.visit ? t('appointments.calendar.confirmed', { who: who(open), when: whenText(r.visit, lang, now.day) }) : t('appointments.calendar.declined', { who: who(open) }) });
            // Another one may have been opened meanwhile: it stays.
            setAsked((now) => (now === id ? requests.find((x) => x.id !== id)?.id ?? null : now));
            setPick((p) => (p?.id === id ? null : p));
        } catch (err) { setRefused({ id, why: t(visitRefusal(err)) }); reload(); } finally { setAnswering(false); }
    }
    const openRequest = (id: string | null, at?: { position: number; day: string; calendar: string | null }) => {
        setRefused(null);
        setAsked(id);
        const r = requests.find((x) => x.id === id);
        const c = at ?? r?.choices.find((x) => !x.passed);
        if (!id || !c) return;
        setPick({ id, position: c.position, calendar: c.calendar });
        show(c.day, c.calendar ?? undefined);
    };

    // ------------------------------------------------ the columns
    const shown = (id: string) => (all || (one !== null ? id === one : !hidden.has(id)));
    const drafted = pop?.is === 'new' ? setup.services.find((s) => s.id === pop.draft.service) : undefined;
    const mark = pop?.is === 'new' && pop.draft.calendar && pop.draft.day && pop.draft.minute !== null ? { calendar: pop.draft.calendar, day: pop.draft.day, minute: pop.draft.minute, minutes: drafted?.minutes ?? 30, title: t('appointments.calendar.new'), what: drafted ? words.serviceName(drafted) : '' } : null;
    const d = days.data;
    const departed = setup.all ? [...new Set(d?.visits.map((v) => v.calendar))].filter((id) => !people.includes(id)) : [];
    useNamesOf(desk, departed);
    const leftOn = (x: string): Column[] => departed.filter((id) => d!.visits.some((v) => v.calendar === id && v.day === x && (!only || v.service === only))).map((id) => ({ calendar: id, day: x, top: personName(id), sub: t('appointments.calendar.leftClinic') }));
    let columns: Column[] = [];
    if (grid && d && d.from === d.to) {
        // Whoever it is about has a column, ticked or not; and nobody moves when a request is opened.
        const due = (id: string) => mark?.calendar === id || (pop?.is === 'visit' && d.visits.some((v) => v.id === pop.id && v.calendar === id)) || asks.some((a) => a.day === d.from && a.calendar === id && a.is === 'chosen');
        columns = people.filter((id) => (one !== null ? id === one : due(id) || (shown(id) && (inOn(d, id, d.from, only).length > 0 || d.visits.some((v) => v.calendar === id && (!only || v.service === only)) || asks.some((a) => a.day === d.from && a.calendar === id)))))
            .map((id) => ({ calendar: id, day: d.from, top: alone ? weekdayText(weekdayOf(d.from), lang) : personName(id), sub: alone ? dateText(d.from, lang, { month: 'short', day: 'numeric' }) : words.specialty(id) }));
        // Whoever left the clinic with appointments still to come has them here, until they are with somebody else.
        if (one === null || all) columns.push(...leftOn(d.from));
    } else if (grid && d && one) {
        columns = Array.from({ length: 7 }, (_, i) => addDays(d.from, i)).filter((x, i) => i < 6 || d.hours.some((h) => h[2] === x) || d.visits.some((v) => v.day === x) || asks.some((a) => a.day === x && a.calendar === one))
            .flatMap((x) => [{ calendar: one, day: x, top: weekdayText(weekdayOf(x), lang, 'short'), sub: dateText(x, lang, { month: 'short', day: 'numeric' }), onTop: alone && !narrow ? undefined : () => onSpot({ view: 'day', day: x, who: null }) }, ...(all ? leftOn(x) : [])]);
    }
    const weekDays = Array.from({ length: 7 }, (_, i) => addDays(week.data?.from ?? monday, i)).filter((x, i) => i < 6 || week.data?.left.some(([, w]) => w === x));
    const left = new Map(week.data?.left.map(([c, w, n]) => [`${c} ${w}`, n]));
    const md = (x: string) => dateText(x, lang, { month: 'long', day: 'numeric' });
    const title = view === 'day' ? longDay(day, lang) : view === 'week' ? `${md(monday)} ${t('appointments.setup.to')} ${md(addDays(monday, 5))}` : monthTitle(monthOf(day), lang);
    const step = (n: number) => onSpot({ ...spot, day: view === 'day' ? addDays(day, n) : view === 'week' ? addDays(day, 7 * n) : `${monthAfter(monthOf(day), n)}-01` });
    const old = grid ? days.dataPath !== gridPath : view === 'week' ? week.dataPath !== weekPath : booked.dataPath !== monthPath;
    const reading = grid ? d : view === 'week' ? week.data : booked.data;
    const theService = setup.services.find((s) => s.id === only);
    const unread = d?.unread.filter(shown) ?? [];
    const sub = (id: string) => {
        if (view !== 'day' || !d || d.from !== day || d.to !== day) return words.specialty(id);
        const spans = inOn(d, id, day, null);
        return spans.length === 0 ? t('appointments.calendar.notIn') : spans.map(([a, b]) => `${timeText(a, lang)} ${t('appointments.setup.to')} ${timeText(b, lang)}`).join(', ');
    };
    const requestsPanel = (
        <RequestsPanel desk={desk} requests={requests} more={waiting.data?.more ?? false} open={open?.id ?? null} gone={gone} picked={picked} today={now.day} now={ms} busy={answering} error={(refused !== null && refused.id === open?.id && refused.why) || (canRead.error && !canRead.data ? t(errorKey(canRead.error.code)) : '')}
            onOpen={openRequest} onTime={(c: Choice) => { if (open) openRequest(open.id, { ...c, calendar: c.calendar }); }} onWho={(calendar) => { if (!open || !choice) return; setPick({ id: open.id, position, calendar }); show(choice.day, calendar); }}
            onConfirm={() => void answer('confirm')} onDecline={() => void answer('decline')} />
    );
    return (
        <div className="cal-board" ref={root}>
            <header className="cal-bar">
                <button type="button" className="ms-mytrips-ghost" onClick={() => onSpot({ ...spot, day: now.day })}>{t('appointments.calendar.today')}</button>
                <span className="cal-steps-of">
                    <button type="button" className="su-round" aria-label={t(`appointments.calendar.before.${view}`)} onClick={() => step(-1)}><IconChevronLeft size={18} /></button>
                    <button type="button" className="su-round" aria-label={t(`appointments.calendar.after.${view}`)} onClick={() => step(1)}><IconChevronRight size={18} /></button>
                </span>
                <h1 aria-live="polite">{title}</h1>
                <FindVisit desk={desk} path={path} today={now.day} onPick={(v, box) => { const at = beside(box, CARD, undefined, true); void put({ is: 'visit', id: v.id, at }).then((ok) => { if (ok && v.status !== 'cancelled') show(v.day, v.calendar); }); }} />
                <div className="su-switch" role="group" aria-label={t('appointments.calendar.view')}>{VIEWS.map((v) => <button key={v} type="button" aria-pressed={view === v} onClick={() => { void put(null).then((ok) => { if (ok) onSpot({ ...spot, view: v }); }); }}>{t(`appointments.calendar.${v}`)}</button>)}</div>
                {narrow && <button type="button" className="ms-mytrips-ghost" onClick={() => setPanel(true)}>{t('appointments.calendar.requests', { count: requests.length })}</button>}
                <button type="button" className="ms-mytrips-primary cal-new" onClick={(e) => void start(e)}>{t('appointments.calendar.newTitle')}</button>
            </header>
            {narrow && !alone && (
                <Select value={one ?? ''} aria-label={t('appointments.setup.doctorsTitle')} onChange={(id) => onSpot({ ...spot, who: id || null })} search={{ label: t('appointments.setup.findDoctor'), none: (q) => t('appointments.find.none', { q }) }}>
                    <option value="">{t('appointments.calendar.everyone')}</option>
                    {people.map((id) => <option key={id} value={id}>{personName(id)}</option>)}
                </Select>
            )}
            <div className={`cal-in${narrow ? '' : panelOpen ? ' has-requests' : ' has-strip'}`}>
                {!narrow && (
                    <SidePanel desk={desk} month={sideMonth} today={now.day} service={service} hidden={hidden} sub={sub} google={google} on={(x) => (view === 'week' ? mondayOf(x) === monday : x === day)}
                        onMonth={(m) => setMonth({ of: day, shown: m })} onDay={(x) => onSpot({ ...spot, view: view === 'month' ? 'day' : view, day: x })} onService={setService}
                        onHidden={(h) => { setHidden(h); if (spot.who) onSpot({ ...spot, who: null }); }} onWeek={(id) => onSpot({ view: 'week', day, who: id })} />
                )}
                <div className="cal-main">
                    {one !== null && !alone && !narrow && <p className="cal-one"><strong>{personName(one)}</strong><button type="button" className="inq-link" onClick={() => onSpot({ ...spot, who: null })}>{t('appointments.calendar.showEveryone')}</button></p>}
                    {failed && !reading ? <p className="ap-note" role="alert">{t(errorKey(failed.code))}</p> : !reading ? <p className="msg-empty">{t('messaging.loading')}</p> : grid && d ? (
                        <>
                            {columns.length === 0 ? <p className="ap-note">{t('appointments.calendar.nobodyIn')}</p> : (
                                <DayGrid desk={desk} days={d} columns={columns} service={only} asks={asks} now={now} old={old} moving={moving} selected={pop?.is === 'visit' ? pop.id : null}
                                    mark={mark}
                                    onSlot={onSlot} onVisit={onVisit} onAsk={(a) => { setPanel(true); openRequest(a.request.id, a); }} />
                            )}
                            <p className="ap-sub">{theService ? t('appointments.calendar.openFor', { service: words.serviceName(theService) }) : t('appointments.calendar.openIs')} {t('appointments.calendar.legend')}</p>
                            {unread.length > 0 && <p className="ap-note" role="status">{t('appointments.calendar.unread', { who: unread.slice(0, 3).map(personName).join(', '), count: unread.length })}</p>}
                        </>
                    ) : view === 'week' ? (
                        <>
                            <WeekRoster desk={desk} people={people.filter((id) => shown(id) && (weekDays.some((x) => left.has(`${id} ${x}`))))} days={weekDays} left={(c, x) => left.get(`${c} ${x}`) ?? 0} today={now.day} old={old} selected={pop?.is === 'slots' ? pop : null}
                                onCell={(calendar, x, e) => void put({ is: 'slots', calendar, day: x, at: beside(e.currentTarget, CARD) })} onPerson={(id) => onSpot({ ...spot, who: id })} onDay={(x) => onSpot({ view: 'day', day: x, who: null })} />
                            <p className="ap-sub">{t(left.size === 0 ? 'appointments.calendar.noneLeft' : 'appointments.calendar.slotsHint')}</p>
                        </>
                    ) : booked.data && <MonthGrid desk={desk} booked={booked.data} shown={shown} service={service} requests={requests} today={now.day} old={old} onDay={(x) => onSpot({ ...spot, view: 'day', day: x })} />}
                </div>
                {!narrow && (panelOpen ? (
                    <section className="cal-panel" aria-label={t('appointments.calendar.toAnswer')}>
                        <div className="cal-heading"><h2>{t('appointments.calendar.requestsTitle')}</h2>{requests.length > 0 && <b className="cal-badge">{requests.length}{waiting.data?.more ? '+' : ''}</b>}<button type="button" className="su-round" aria-expanded="true" aria-label={t('appointments.calendar.closeRequests')} onClick={() => setPanel(false)}><IconChevronRight size={17} /></button></div>
                        {waiting.data ? requestsPanel : <p className="ap-sub">{waiting.error ? t(errorKey(waiting.error.code)) : t('messaging.loading')}</p>}
                    </section>
                ) : (
                    <button type="button" className="cal-strip" aria-expanded="false" aria-label={t('appointments.calendar.openRequests', { count: requests.length })} onClick={() => setPanel(true)}><IconChevronLeft size={17} />{requests.length > 0 && <b className="cal-badge">{requests.length}</b>}<strong>{t('appointments.calendar.requestsTitle')}</strong></button>
                ))}
            </div>
            {narrow && panelOpen && <Sheet title={t('appointments.calendar.requestsTitle')} onLeave={() => setPanel(false)}>{requestsPanel}</Sheet>}
            {pop?.is === 'visit' && <VisitCard key={pop.id} desk={desk} path={path} id={pop.id} at={pop.at} today={now.day} onMove={startMove} onAgain={bookAgain} onChanged={(text) => { setPop((p) => (p?.is === 'visit' && p.id === pop.id ? null : p)); changed(text); }} onLeave={() => setPop(null)} />}
            {pop?.is === 'slots' && <SlotsCard key={`${pop.calendar} ${pop.day}`} desk={desk} path={path} calendar={pop.calendar} day={pop.day} service={only} moving={moving} at={pop.at} onLeave={() => setPop(null)} onDay={() => { setPop(null); onSpot({ view: 'day', day: pop.day, who: null }); }}
                onPick={(s) => { if (moving) void moveTo(pop.calendar, pop.day, s.from); else void fromSlot(s, pop.calendar, pop.day, pop.at, { calendar: pop.calendar, day: pop.day }); }} />}
            {pop?.is === 'new' && <NewVisit key={pop.draft.client} desk={desk} path={path} draft={pop.draft} at={pop.at} today={now.day} onDraft={(draft) => setPop({ ...pop, draft })} onTaken={reload} onLeave={() => void put(null)}
                onTime={(draft) => { setPop({ ...pop, draft }); if (!narrow && draft.day && draft.calendar) show(draft.day, draft.calendar); }}
                onBack={pop.from ? () => { const { from, at } = pop; void put({ is: 'slots', ...from!, at }); } : undefined}
                onBooked={(v, already, still) => {
                    if (still) setPop(already ? { is: 'visit', id: v.id, at: null } : null);
                    if (already && still) show(v.day, v.calendar);
                    changed(already ? { text: t(v.status === 'confirmed' ? 'appointments.calendar.already' : 'appointments.calendar.alreadyOff', { who: who(v), when: whenText(v, lang, now.day) }), bad: true } : { text: t('appointments.calendar.booked', { who: who(v), when: whenText(v, lang, now.day), number: v.number }) });
                }} />}
            {moving && <div className="su-said cal-moving" role="status"><span>{t('appointments.calendar.moving', { who: who(moving), service: what(moving) })}</span><button type="button" onClick={() => setMoving(null)}>{t('appointments.calendar.keepIt')}</button></div>}
            {!(moving && !said) && <Said said={said} onDone={hush} />}
        </div>
    );
}
