import { useCallback, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { messagingApi, newClientId, useMessagingGet } from '../../../lib/messaging';
import { errorKey } from '../../../lib/appointments';
import {
    WEEKDAYS, addDays, dateText, hoursBody, hoursOf, mondayOf, offOn, spansOn, tidy, tidyHours, timeText, weekdayOf, weekdayText,
    sentence, type ClinicSetup, type Day, type DayOff, type Hours, type PersonSetup, type SetupService, type Span,
} from '../../../lib/setup';
import { IconChevronLeft, IconChevronRight } from '../../icons/Icons';
import { dayKey, putDay, wrongIn, type HoursDraft } from './draft';
import { HoursCard } from './HoursCard';
import { AddService, DayOffForm, ManageCard, type NewDayOff, type NewService } from './ManageCards';
import { Said, type Saying } from './Said';
import { WeekGrid } from './WeekGrid';
import { refusal, type SetupWords } from './usePeople';

type Place = { left: number; top: number; height: number };
type Card =
    | { is: 'manage' } | { is: 'add'; touched: boolean } | { is: 'off'; touched: boolean }
    | { is: 'hours'; service: SetupService; draft: HoursDraft; /** They don't do it yet. */ joins: boolean; /** The clinic doesn't have it yet. */ fresh: boolean; at: Place | null };

/** The overlay's width, and the least of its height. */
const CARD = { wide: 372, high: 420 };
/** The site's bar stays over the page. */
const BAR = 76;
const NO_HOURS: Hours = { week: {}, dates: {} };

/** One person's week: dragged, typed in an overlay beside the day, or opened from Manage. Everything is saved by itself, and can be taken back. */
export function HoursBoard({ setup, calendar, mine, solo, userId, narrow, words, onSetup, onTouched }: {
    setup: ClinicSetup; calendar: string; /** It is the reader's own. */ mine: boolean; /** A practice of one. */ solo: boolean; userId: string; narrow: boolean; words: SetupWords;
    /** The clinic's setup changed: as answered, or to be read again. */ onSetup: (s: ClinicSetup | null) => void; /** Something is open and not saved. */ onTouched: (on: boolean) => void;
}) {
    const { t } = useTranslation();
    const path = `/listings/${setup.listingId}/setup/people/${calendar}`;
    const first = useMessagingGet<PersonSetup>(`${path}?u=${userId}`);
    const [latest, setLatest] = useState<PersonSetup | null>(null);
    const person = latest ?? first.data;
    const [card, setCardNow] = useState<Card | null>(null);
    const [nag, setNag] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    /** Just dragged, and on its way to be saved. */
    const [ahead, setAhead] = useState<{ service: string; hours: Hours } | null>(null);
    const [said, setSaid] = useState<Saying | null>(null);
    const thisWeek = mondayOf(setup.today);
    const [monday, setMonday] = useState<string | null>(null);
    const [shownDay, setShownDay] = useState<number>(() => weekdayOf(setup.today));
    const root = useRef<HTMLDivElement>(null);
    const hush = useCallback(() => setSaid(null), []);

    const { lang } = words;
    const name = words.personName(calendar);
    const days: Day[] = WEEKDAYS.map((weekday) => ({ weekday, date: monday === null ? null : addDays(monday, weekday - 1) }));
    const mode = monday === null ? 'usual' : 'week';

    const touchedCard = (c: Card | null) => c !== null && ((c.is === 'hours' && c.draft.touched) || ((c.is === 'off' || c.is === 'add') && c.touched));
    const touched = touchedCard(card);
    function setCard(next: Card | null) { setCardNow(next); setNag(false); setError(null); onTouched(touchedCard(next)); }
    /** Nothing that was typed goes without being told. */
    const calmly = (go: () => void) => () => { if (touched) setNag(true); else if (!busy) go(); };
    const leave = calmly(() => setCard(null));

    if (!person) return <p className="msg-empty">{first.error ? t(errorKey(first.error.code)) : t('messaging.loading')}</p>;

    const does = new Set(person.services.filter((s) => s.does).map((s) => s.id));
    const open = card?.is === 'hours' ? card : null;
    const lanes = [...setup.services.filter((s) => does.has(s.id) && s.needsAppointment), ...(open?.joins ? [open.service] : [])];
    const hoursFor = (id: string): Hours => (open?.service.id === id ? open.draft.hours : ahead?.service === id ? ahead.hours : does.has(id) ? hoursOf(person, id) : NO_HOURS);
    const shut = (service: string, { date }: Day) => (date === null ? null : date < setup.today ? 'past' : offOn(person, service, date) ? 'off' : null);
    const serviceOf = (id: string) => (open?.service.id === id ? open.service : setup.services.find((s) => s.id === id)!);

    /** Beside a day of the calendar, where it can be seen. */
    function beside(column: Element, y?: number): Place | null {
        if (narrow || !root.current) return null;
        const r = root.current.getBoundingClientRect();
        const b = column.getBoundingClientRect();
        const right = b.right - r.left + 8;
        const left = right + CARD.wide <= r.width ? right : Math.max(0, b.left - r.left - CARD.wide - 8);
        const roof = Math.max(0, BAR - r.top);
        const floor = window.innerHeight - r.top - 12;
        const top = Math.max(roof, Math.min((y ?? b.top + 80) - r.top - 70, floor - CARD.high));
        return { left, top, height: Math.max(CARD.high, floor - top) };
    }
    const besideDay = (key: string) => { const column = root.current?.querySelector(`[data-day="${key}"]`); return column ? beside(column) : null; };
    const draftOf = (hours: Hours, more: Partial<HoursDraft>): HoursDraft => ({ hours, only: null, typed: {}, seen: [], row: null, touched: false, ...more });
    /** Every day of one service, from Manage. */
    function openAll(service: SetupService, joins: boolean, fresh = false) {
        const hours = joins ? NO_HOURS : hoursFor(service.id);
        const row = days.find((d) => spansOn(hours, d).length > 0 && !shut(service.id, d)) ?? null;
        setSaid(null);
        setCard({ is: 'hours', service, joins, fresh, draft: draftOf(hours, { row: row && dayKey(row), touched: joins }), at: besideDay(dayKey(row ?? days[0]!)) });
    }
    /** One day of it, where it was clicked. */
    function openDay(id: string, day: Day, at: { column: Element; y: number }, add?: Span) {
        if (open && open.service.id === id && (open.draft.only === null || open.draft.only === dayKey(day))) {
            if (add) setCard({ ...open, draft: putDay(open.draft, day, tidy([...spansOn(open.draft.hours, day), add])) });
            return;
        }
        if (touched) { setNag(true); return; }
        const draft = draftOf(hoursFor(id), { only: dayKey(day) });
        setSaid(null);
        setCard({ is: 'hours', service: serviceOf(id), joins: false, fresh: false, at: beside(at.column, at.y), draft: add ? putDay(draft, day, tidy([...spansOn(draft.hours, day), add])) : draft });
    }

    /** One step after another, and what went wrong said where the person is looking: `inCard` for what an overlay's own button saves. */
    async function saving(go: () => Promise<void>, inCard = false): Promise<void> {
        setBusy(true);
        setError(null);
        setNag(false);
        try { await go(); } catch (err) {
            const key = refusal(err);
            // Somebody else changed it: what is there now is shown, and what was typed can't be saved over it.
            if (key === 'appointments.setup.changedSince') {
                setCard(null);
                setSaid({ text: t(key), bad: true });
                await messagingApi<PersonSetup>('GET', path).then(setLatest).catch(() => { /* Said already; the next save asks again. */ });
                onSetup(null);
            } else if (inCard) setError(t(key)); else setSaid({ text: t(key), bad: true });
        } finally { setBusy(false); setAhead(null); }
    }
    const stampOf = (p: PersonSetup, id: string) => p.services.find((s) => s.id === id)?.stamp ?? null;
    /** Somebody's hours for a service, or null: they no longer do it. What is said offers to put back what was there. */
    async function store(from: PersonSetup, id: string, hours: Hours | null, text: string, undoable = true) {
        const was = from.services.find((s) => s.id === id)?.does ? hoursOf(from, id) : null;
        const r = await messagingApi<{ person: PersonSetup; outside: number }>('POST', `${path}/hours`, { service: id, stamp: stampOf(from, id), hours: hours && hoursBody(tidyHours(hours)) });
        setLatest(r.person);
        setCard(null);
        onSetup(null);
        setSaid({
            text: r.outside > 0 ? `${text} ${t('appointments.setup.outside', { count: r.outside })}` : text,
            undo: undoable ? () => void saving(() => store(r.person, id, was, t('appointments.setup.undone'), false)) : undefined,
        });
    }
    const dayName = (d: Day) => (d.date === null ? t('appointments.setup.every', { day: lang.startsWith('es') ? weekdayText(d.weekday, lang).toLowerCase() : weekdayText(d.weekday, lang) }) : dateText(d.date, lang, { weekday: 'long', month: 'short', day: 'numeric' }));
    const said1 = (id: string, d: Day, hours: Hours) => {
        const spans = spansOn(tidyHours(hours), d);
        return sentence(t('appointments.setup.savedDay', { service: words.serviceName(serviceOf(id)), day: dayName(d), hours: spans.length === 0 ? t('appointments.setup.closed') : spans.map(([a, b]) => `${timeText(a, lang)} ${t('appointments.setup.to')} ${timeText(b, lang)}`).join(` ${t('appointments.setup.and')} `) }));
    };
    /** Let go of in the calendar: saved at once, or part of what is open. */
    function changed(id: string, day: Day, spans: Span[]) {
        if (open?.service.id === id) { setCard({ ...open, draft: putDay(open.draft, day, tidy(spans)) }); return; }
        const draft = putDay(draftOf(hoursFor(id), {}), day, tidy(spans));
        setCard(null);
        setAhead({ service: id, hours: draft.hours });
        void saving(() => store(person!, id, draft.hours, said1(id, day, draft.hours)));
    }
    function saveCard() {
        if (!open) return;
        const { draft, service } = open;
        const wrong = wrongIn(draft, days, service.minutes);
        if (wrong.length > 0) { setCardNow({ ...open, draft: { ...draft, seen: wrong, row: wrong[0]!.split('|')[0]! } }); return; }
        const day = days.find((d) => dayKey(d) === draft.only);
        const text = day ? said1(service.id, day, draft.hours) : t('appointments.setup.saved', { service: words.serviceName(service) });
        void saving(async () => {
            let from = person!;
            if (open.fresh) {
                // Its id was made here, so trying again after a lost answer doesn't make two.
                onSetup(await messagingApi<ClinicSetup>('POST', `/listings/${setup.listingId}/setup/services`, { id: service.id, stamp: null, kind: service.kind, name: service.name, minutes: service.minutes, gapMinutes: 0, needsAppointment: true, note: null, people: [calendar] }));
                from = await messagingApi<PersonSetup>('GET', path);
            }
            await store(from, service.id, draft.hours, text, !open.fresh);
        }, true);
    }
    function create(s: NewService) {
        const position = Math.max(-1, ...setup.services.map((x) => x.position)) + 1;
        openAll({ id: newClientId(), kind: s.kind, name: s.name, minutes: s.minutes, gapMinutes: 0, needsAppointment: true, note: null, position, people: 0, stamp: '' }, true, true);
    }
    async function addOff(f: NewDayOff, text: string, undoable: boolean) {
        const r = await messagingApi<{ person: PersonSetup; id: string }>('POST', `${path}/days-off`, f);
        setLatest(r.person);
        setCard({ is: 'manage' });
        setSaid({ text, undo: undoable ? () => void saving(() => dropOff({ ...f, id: r.id, everyone: f.calendar === null }, t('appointments.setup.undone'), false)) : undefined });
    }
    async function dropOff(f: DayOff, text: string, undoable: boolean) {
        const r = await messagingApi<{ person: PersonSetup }>('POST', `${path}/days-off/remove`, { id: f.id });
        setLatest(r.person);
        setSaid({ text, undo: undoable ? () => void saving(() => addOff({ calendar: f.everyone ? null : calendar, services: f.services, from: f.from, to: f.to }, t('appointments.setup.undone'), false)) : undefined });
    }

    const md = (day: string) => dateText(day, lang, { month: 'short', day: 'numeric' });
    const span = monday === null ? '' : `${md(monday)} ${t('appointments.setup.to')} ${md(addDays(monday, 6))}`;
    const until = addDays(setup.today, 364);
    const go = (next: string | null) => calmly(() => { setCard(null); setMonday(next); });
    const who = mine ? 'mine' : 'theirs';
    const nagText = nag ? t('appointments.setup.nag') : null;
    // The page behind Manage can't be pressed while it is open, so there it is inside.
    const line = <Said said={said} onDone={hush} />;
    const onlyDay = open ? days.find((d) => dayKey(d) === open.draft.only) : undefined;
    const ownDate = open && monday !== null && days.some((d) => d.date !== null && (open.draft.only === null || open.draft.only === d.date) && open.draft.hours.dates[d.date] !== undefined);
    const style: CSSProperties | undefined = open?.at ? { left: open.at.left, top: open.at.top, maxHeight: open.at.height, width: CARD.wide } : undefined;
    return (
        <div className="su-board" ref={root}>
            <header className="su-head">
                <div>
                    <h1>{solo ? t('appointments.setup.soloTitle') : mine ? t('appointments.setup.mineTitle') : name}</h1>
                    <p className="ap-sub">{solo ? t('appointments.setup.soloSub') : mine ? t('appointments.setup.mineSub') : [words.specialty(calendar), t('appointments.setup.theirsSub')].filter(Boolean).join('. ')}</p>
                </div>
                {monday !== null && (
                    <div className="su-week">
                        <button type="button" className="su-round" aria-label={t('appointments.setup.weekBefore')} disabled={monday <= thisWeek} onClick={go(addDays(monday, -7))}><IconChevronLeft size={18} /></button>
                        <strong aria-live="polite">{span}</strong>
                        <button type="button" className="su-round" aria-label={t('appointments.setup.weekAfter')} disabled={addDays(monday, 7) > until} onClick={go(addDays(monday, 7))}><IconChevronRight size={18} /></button>
                    </div>
                )}
                <div className="su-switch" role="group" aria-label={t('appointments.setup.hoursFor')}>
                    <button type="button" aria-pressed={mode === 'usual'} onClick={go(null)}>{t('appointments.setup.everyWeek')}</button>
                    <button type="button" aria-pressed={mode === 'week'} onClick={go(monday ?? thisWeek)}>{t('appointments.setup.oneWeek')}</button>
                </div>
                <button type="button" className="ms-mytrips-ghost" aria-label={t('appointments.setup.manageLabel')} onClick={calmly(() => { setSaid(null); setCard({ is: 'manage' }); })}>{t('appointments.setup.manage')}</button>
            </header>
            {lanes.length === 0 ? (
                <div className="su-empty"><p>{t(`appointments.setup.nothing.${who}`, { name })}</p><button type="button" className="ms-mytrips-primary" onClick={calmly(() => setCard({ is: 'add', touched: false }))}>{t('appointments.setup.addService')}</button></div>
            ) : (
                <>
                    <p className="ap-sub">{t(narrow ? 'appointments.setup.tipNarrow' : 'appointments.setup.tip')}</p>
                    {narrow && <div className="su-chips" role="group" aria-label={t('appointments.setup.whichDay')}>{days.map((d) => <button key={d.weekday} type="button" aria-pressed={shownDay === d.weekday} onClick={calmly(() => { setCard(null); setShownDay(d.weekday); })}>{weekdayText(d.weekday, lang, 'short')}{d.date && <small>{Number(d.date.slice(8))}</small>}</button>)}</div>}
                    <WeekGrid days={narrow ? days.filter((d) => d.weekday === shownDay) : days} services={lanes} hours={hoursFor} shut={shut} today={setup.today} words={words} narrow={narrow} busy={busy}
                        marked={open ? { service: open.service.id, day: open.draft.only } : null} mayMove={(id, d) => !touched || (open?.service.id === id && (open.draft.only === null || open.draft.only === dayKey(d)))}
                        onRefused={() => setNag(true)} onChange={changed} onOpen={openDay} />
                </>
            )}
            {card?.is === 'manage' && (
                <ManageCard title={t(`appointments.setup.manageTitle.${who}`, { name })} listTitle={t(`appointments.setup.bookWith.${who}`, { name })} services={lanes} week={(id) => person.services.find((s) => s.id === id)?.week ?? []} daysOff={person.daysOff}
                    nameOf={(id) => { const s = setup.services.find((x) => x.id === id); return s ? words.serviceName(s) : ''; }} mayDrop={(f) => !f.everyone || setup.all} words={words} busy={busy}
                    onService={(id) => openAll(serviceOf(id), false)} onAdd={() => setCard({ is: 'add', touched: false })} onDrop={(f) => void saving(() => dropOff(f, t('appointments.setup.offRemoved'), true))} onOff={() => setCard({ is: 'off', touched: false })} onLeave={leave}>{line}</ManageCard>
            )}
            {card?.is === 'add' && (
                <AddService all={setup.services.filter((s) => s.needsAppointment)} theirs={does} solo={solo} notice={solo ? '' : t(`appointments.setup.forAll.${who}`, { name })} words={words} nag={nag ? t('appointments.setup.nagBack') : null}
                    onTouch={(touched) => setCard({ is: 'add', touched })} onPick={(id) => openAll(serviceOf(id), true)} onCreate={create} onBack={() => setCard({ is: 'manage' })} onLeave={leave} />
            )}
            {card?.is === 'off' && (
                <DayOffForm listing={setup.listingId} person={person} today={setup.today} until={until} mine={mine ? t('appointments.setup.onlyMe') : name} whole={setup.all && !solo} services={lanes} words={words} busy={busy} error={error} nag={nag ? t('appointments.setup.nagBack') : null}
                    onTouch={() => { if (!card.touched) setCard({ is: 'off', touched: true }); }} onSave={(f) => void saving(() => addOff(f, t('appointments.setup.offAdded'), true), true)} onBack={() => setCard({ is: 'manage' })} onLeave={leave} />
            )}
            {open && (
                <HoursCard service={open.service} days={days} draft={open.draft} set={(draft) => setCard({ ...open, draft })} shut={(d) => shut(open.service.id, d)} modal={narrow || !open.at} style={style} words={words} busy={busy} error={error} nag={nagText}
                    lead={onlyDay ? dayName(onlyDay).replace(/^./, (c) => c.toUpperCase()) : monday === null ? t(`appointments.setup.leadUsual.${who}`, { name }) : t('appointments.setup.leadWeek', { week: span })}
                    back={ownDate ? () => setCard({ ...open, draft: days.filter((d) => open.draft.only === null || open.draft.only === d.date).reduce((d, day) => putDay(d, day, d.hours.week[day.weekday] ?? []), open.draft) }) : undefined}
                    stop={!open.joins && open.draft.only === null && monday === null ? { text: t('appointments.setup.stop', { service: words.serviceName(open.service) }), go: () => void saving(() => store(person, open.service.id, null, t(`appointments.setup.stopped.${who}`, { service: words.serviceName(open.service), name })), true) } : undefined}
                    onSave={saveCard} onCancel={() => setCard(null)} onLeave={leave} />
            )}
            {card?.is !== 'manage' && line}
        </div>
    );
}
