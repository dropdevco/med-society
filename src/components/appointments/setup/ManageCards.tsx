import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { monthLabel, type TypeKind } from '../../../lib/appointments';
import { addDays, colourOf, dateText, monthDays, type DayOff, type PersonSetup, type SetupService, type Weekly } from '../../../lib/setup';
import { messagingApi } from '../../../lib/messaging';
import { nameMatches } from '../../../utils/nameSearch';
import { IconChevronLeft, IconChevronRight } from '../../icons/Icons';
import { FindBox } from '../FindBox';
import { offText } from './draft';
import { Sheet } from './Sheet';
import { Tiles } from './Tiles';
import { kindNamed, LENGTHS } from './serviceName';
import type { SetupWords } from './usePeople';

/** What patients can book with somebody, and their days off: each line opens, and everything here is saved one thing at a time. */
export function ManageCard({ title, listTitle, services, week, daysOff, nameOf, mayDrop, words, busy, onService, onAdd, onDrop, onOff, onLeave, children }: {
    title: string; listTitle: string; services: SetupService[]; week: (service: string) => readonly Weekly[]; daysOff: DayOff[]; nameOf: (service: string) => string;
    /** The whole clinic's are only its team's to remove. */ mayDrop: (f: DayOff) => boolean; words: SetupWords; busy: boolean;
    onService: (id: string) => void; onAdd: () => void; onDrop: (f: DayOff) => void; onOff: () => void; onLeave: () => void; /** What just happened, with its Undo. */ children: ReactNode;
}) {
    const { t } = useTranslation();
    return (
        <Sheet title={title} wide onLeave={onLeave}>
            <div className="su-two">
                <section>
                    <h3>{listTitle}</h3>
                    {services.length === 0 ? <p className="ap-sub">{t('appointments.setup.noServices')}</p> : (
                        <ul className="su-scroll su-cards">{services.map((s) => (
                            <li key={s.id}><button type="button" onClick={() => onService(s.id)}>
                                <span aria-hidden="true" className={`su-dot ${colourOf(s)}`} />
                                <span><strong>{words.serviceName(s)}</strong><small>{words.week(week(s.id))}</small></span>
                                <small>{words.length(s.minutes)}</small>
                            </button></li>
                        ))}</ul>
                    )}
                    <button type="button" className="ms-mytrips-ghost" onClick={onAdd}>{t('appointments.setup.addService')}</button>
                </section>
                <section>
                    <h3>{t('appointments.setup.daysOff')}</h3>
                    {daysOff.length === 0 ? <p className="ap-sub">{t('appointments.setup.noDaysOff')}</p> : (
                        <ul className="su-scroll su-lines">{daysOff.map((f) => {
                            const when = offText(f, words.lang, t('appointments.setup.to'));
                            return (
                                <li key={f.id}>
                                    <span><strong>{when}</strong><small>{[f.everyone ? t('appointments.setup.wholeClinic') : '', f.services ? f.services.map(nameOf).join(', ') : t('appointments.setup.allServices')].filter(Boolean).join(' · ')}</small></span>
                                    {mayDrop(f) && <button type="button" className="inq-link" disabled={busy} aria-label={t('appointments.setup.removeOff', { when })} onClick={() => onDrop(f)}>{t('appointments.remove')}</button>}
                                </li>
                            );
                        })}</ul>
                    )}
                    <button type="button" className="ms-mytrips-ghost" onClick={onOff}>{t('appointments.setup.addDayOff')}</button>
                </section>
            </div>
            {children}
        </Sheet>
    );
}

export interface NewService { kind: TypeKind; name: string | null; minutes: number }

/** A service for somebody: one the clinic has, or a new one for the whole clinic. */
export function AddService({ all, theirs, solo, notice, words, nag, onTouch, onPick, onCreate, onBack, onLeave }: {
    all: SetupService[]; /** What they do already. */ theirs: ReadonlySet<string>; /** A practice of one has no list to choose from. */ solo: boolean; notice: string; words: SetupWords; nag: string | null; /** Whether a new one is half filled in. */ onTouch: (on: boolean) => void;
    onPick: (id: string) => void; onCreate: (s: NewService) => void; onBack: () => void; onLeave: () => void;
}) {
    const { t, i18n } = useTranslation();
    const [find, setFind] = useState('');
    const left = all.filter((s) => !theirs.has(s.id));
    const [form, setForm] = useState<{ name: string; minutes: number } | null>(solo && left.length === 0 ? { name: '', minutes: 30 } : null);
    const q = find.trim();
    const shown = left.filter((s) => nameMatches(words.serviceName(s), q));
    const same = (name: string) => {
        const is = kindNamed(name, i18n);
        return all.find((s) => words.serviceName(s).toLowerCase() === name.trim().toLowerCase() || (is !== null && s.kind === is && s.name === null));
    };
    const twin = form?.name.trim() ? same(form.name) : undefined;
    const fill = (next: typeof form) => { setForm(next); onTouch(Boolean(next?.name.trim())); };
    const back = solo && left.length === 0 ? onBack : () => fill(null);
    if (form) {
        const create = () => { const kind = kindNamed(form.name, i18n); onCreate(kind ? { kind, name: null, minutes: form.minutes } : { kind: 'other', name: form.name.trim(), minutes: form.minutes }); };
        return (
            <Sheet title={t('appointments.setup.newService')} onLeave={onLeave} onBack={back} foot={(
                <>
                    <button type="button" className="ms-mytrips-primary" disabled={!form.name.trim() || Boolean(twin)} onClick={create}>{t('appointments.setup.next')}</button>
                    <button type="button" className="ms-mytrips-ghost" onClick={back}>{t('appointments.back')}</button>
                </>
            )}>
                <label className="ap-field">{t('appointments.setup.name')}<input type="text" autoComplete="off" maxLength={80} value={form.name} onChange={(e) => fill({ ...form, name: e.target.value })} /></label>
                <Tiles label={t('appointments.setup.howLong')} options={LENGTHS.map((m) => ({ id: m, text: words.length(m) }))} on={[form.minutes]} onPick={(minutes) => fill({ ...form, minutes })} across={3} />
                {twin && <p role="status" className="acct-msg--error">{t('appointments.setup.twin')}</p>}
                {notice && <p className="ap-note">{notice}</p>}
                {nag && <p role="status" className="acct-msg--error">{nag}</p>}
            </Sheet>
        );
    }
    return (
        <Sheet title={t('appointments.setup.addService')} onLeave={onLeave} onBack={onBack}>
            <FindBox value={find} onChange={setFind} label={t('appointments.setup.findService')} />
            <h3>{t('appointments.setup.clinicServices')}</h3>
            <ul className="su-scroll su-lines">
                {shown.map((s) => (
                    <li key={s.id}><button type="button" className="su-pick" onClick={() => onPick(s.id)}>
                        <span aria-hidden="true" className={`su-dot ${colourOf(s)}`} />
                        <span><strong>{words.serviceName(s)}</strong><small>{words.length(s.minutes)} · {s.people > 0 ? t('appointments.setup.doctors', { count: s.people }) : t('appointments.setup.noDoctor')}</small></span>
                        <b>{t('appointments.setup.add')}</b>
                    </button></li>
                ))}
                {q && all.filter((s) => theirs.has(s.id) && nameMatches(words.serviceName(s), q)).map((s) => <li key={s.id}><span className="ap-sub">{t('appointments.setup.already', { service: words.serviceName(s) })}</span></li>)}
                {!q && left.length === 0 && <li><span className="ap-sub">{t('appointments.setup.hasAll')}</span></li>}
            </ul>
            <button type="button" className="ms-mytrips-ghost su-full" onClick={() => fill({ name: same(q) ? '' : q, minutes: 30 })}>{q && !same(q) ? t('appointments.setup.createNamed', { name: q }) : t('appointments.setup.create')}</button>
        </Sheet>
    );
}

export interface NewDayOff { calendar: string | null; services: string[] | null; from: string; to: string }

/** Days off: the first and last day, and for what. Says how many are booked then before anything is saved. */
export function DayOffForm({ listing, person, today, until, mine, whole, services, words, busy, error, onSave, onTouch, nag, onBack, onLeave }: {
    listing: string; person: PersonSetup; today: string; /** The last day that can be booked. */ until: string; /** "You", or their name. */ mine: string; /** Whether it can be the whole clinic's. */ whole: boolean; services: SetupService[];
    words: SetupWords; busy: boolean; error: string | null; onSave: (f: NewDayOff) => void; onTouch: () => void; nag: string | null; onBack: () => void; onLeave: () => void;
}) {
    const { t } = useTranslation();
    const [month, setMonth] = useState(today.slice(0, 7));
    const [from, setFrom] = useState<string | null>(null);
    const [to, setTo] = useState<string | null>(null);
    const [everyone, setEveryone] = useState(false);
    const [which, setWhich] = useState<string[]>(() => services.map((s) => s.id));
    const last = to ?? from;
    const all = services.length === 0 || which.length === services.length;
    const ok = from !== null && (everyone || all || which.length > 0);
    const asked: NewDayOff | null = ok ? { calendar: everyone ? null : person.calendar, services: everyone || all ? null : which, from: from!, to: last! } : null;
    const key = asked ? JSON.stringify(asked) : null;
    const [booked, setBooked] = useState<{ key: string; n: number } | null>(null);
    useEffect(() => {
        if (!key) return;
        let live = true;
        messagingApi<{ booked: number }>('POST', `/listings/${listing}/setup/booked`, JSON.parse(key)).then((r) => { if (live) setBooked({ key, n: r.booked }); }).catch(() => { /* Only a warning: saving says what is wrong. */ });
        return () => { live = false; };
    }, [key, listing]);
    const { blanks, days } = monthDays(month);
    const step = (n: number) => setMonth(addDays(n < 0 ? `${month}-01` : days[days.length - 1]!, n).slice(0, 7));
    const pick = (day: string) => { onTouch(); if (from && !to && day > from) setTo(day); else { setFrom(day); setTo(null); } };
    const md = (day: string) => dateText(day, words.lang, { month: 'short', day: 'numeric' });
    const toggle = (id: string) => { onTouch(); setWhich(which.includes(id) ? which.filter((x) => x !== id) : services.map((s) => s.id).filter((x) => x === id || which.includes(x))); };
    return (
        <Sheet title={t('appointments.setup.dayOff')} onLeave={onLeave} onBack={onBack} foot={(
            <>
                <button type="button" className="ms-mytrips-primary" disabled={!ok || busy} onClick={() => onSave(asked!)}>{t(busy ? 'appointments.settings.saving' : 'appointments.setup.addIt')}</button>
                <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={onBack}>{t('appointments.back')}</button>
            </>
        )}>
            <div className="su-month">
                <div><strong aria-live="polite">{monthLabel(month, words.lang)}</strong>
                    <button type="button" className="su-round" aria-label={t('appointments.setup.monthBefore')} disabled={month <= today.slice(0, 7)} onClick={() => step(-1)}><IconChevronLeft size={16} /></button>
                    <button type="button" className="su-round" aria-label={t('appointments.setup.monthAfter')} disabled={month >= until.slice(0, 7)} onClick={() => step(1)}><IconChevronRight size={16} /></button></div>
                <div className="su-days">
                    {days.slice(0, 7).map((_, i) => <span key={i} aria-hidden="true">{dateText(addDays('2027-01-04', i), words.lang, { weekday: 'narrow' })}</span>)}
                    {Array.from({ length: blanks }, (_, i) => <i key={i} />)}
                    {days.map((day) => <button key={day} type="button" aria-pressed={from !== null && from <= day && day <= last!} disabled={day < today || day > until} aria-label={dateText(day, words.lang, { weekday: 'long', month: 'long', day: 'numeric' })} onClick={() => pick(day)}>{Number(day.slice(8))}</button>)}
                </div>
            </div>
            <p className="ap-sub" role="status">{from === null ? t('appointments.setup.pickDay') : last! > from ? `${md(from)} ${t('appointments.setup.to')} ${md(last!)}` : t('appointments.setup.pickLonger', { day: md(from) })}</p>
            {whole && <Tiles label={t('appointments.setup.offWho')} options={[{ id: 'one', text: mine }, { id: 'all', text: t('appointments.setup.wholeClinic') }]} on={[everyone ? 'all' : 'one']} onPick={(id) => { onTouch(); setEveryone(id === 'all'); }} across={2} />}
            {!everyone && services.length > 1 && (
                <Tiles label={t('appointments.setup.offFor')} many across={2} options={[{ id: '', text: t('appointments.setup.allServices') }, ...services.map((s) => ({ id: s.id, text: words.serviceName(s) }))]} on={[...(all ? [''] : []), ...which]}
                    onPick={(id) => { if (id === '') { onTouch(); setWhich(all ? [] : services.map((s) => s.id)); } else toggle(id); }} />
            )}
            {booked && booked.key === key && booked.n > 0 && <p role="status" className="acct-msg--error">{t('appointments.setup.bookedThen', { count: booked.n })}</p>}
            {(error || nag) && <p role="status" className="acct-msg--error">{error ?? nag}</p>}
        </Sheet>
    );
}
