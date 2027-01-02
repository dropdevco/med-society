import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { IconChevronDown, IconClose } from '../../icons/Icons';
import { colourOf, dateText, readSpan, spansOn, timeText, weekdayText, withGap, withSpans, sentence, type Day, type Read, type SetupService, type Span } from '../../../lib/setup';
import { Sheet } from './Sheet';
import { dayKey, putDay, typedAt, type HoursDraft } from './draft';
import type { SetupWords } from './usePeople';

/** Somebody's hours for one service, typed: one day beside where it was clicked, or every day. */
export function HoursCard({ service, days, draft: d, set, shut, lead, back, modal, style, words, nag, busy, error, stop, onSave, onCancel, onLeave }: {
    service: SetupService; days: Day[]; draft: HoursDraft; set: (d: HoursDraft) => void; shut: (day: Day) => 'off' | 'past' | null;
    lead: string; /** One week only: back to the hours of every week. */ back?: () => void; modal: boolean; style?: CSSProperties; words: SetupWords; nag: string | null; busy: boolean; error: string | null;
    stop?: { text: string; go: () => void }; onSave: () => void; onCancel: () => void; onLeave: () => void;
}) {
    const { t } = useTranslation();
    const short = (m: number) => timeText(m, words.lang);
    const name = words.serviceName(service);
    const shown = days.filter((day) => d.only === null || dayKey(day) === d.only);
    /** What a closed day opens with: the same as the last open one, or nine to five. */
    const usual = (): readonly Span[] => days.map((day) => spansOn(d.hours, day)).filter((x) => x.length > 0).pop() ?? [[540, Math.max(1020, 540 + Math.ceil(service.minutes / 30) * 30)]];
    const why = (r: Read) => ('bad' in r ? sentence(t(`appointments.setup.bad.${r.bad}`, { service: name, minutes: service.minutes, from: r.from === undefined ? '' : short(r.from), to: r.to === undefined ? '' : short(r.to) })) : '');

    function type(day: Day, spans: readonly Span[], i: number, which: 'from' | 'to', text: string) {
        const key = dayKey(day);
        const typed = { ...d.typed, [`${key}|${i}|${which}`]: text };
        const r = readSpan(spans, i, { from: typed[`${key}|${i}|from`], to: typed[`${key}|${i}|to`] }, service.minutes);
        set({ ...d, typed, seen: d.seen.filter((k) => k !== `${key}|${i}`), touched: true, hours: 'span' in r ? withSpans(d.hours, day, spans.map((x, k) => (k === i ? r.span : x))) : d.hours });
    }
    /** On leaving a field: written as the page writes it when it makes sense, and pointed out when it doesn't. */
    function done(day: Day, spans: readonly Span[], i: number) {
        const key = `${dayKey(day)}|${i}`;
        const typed = typedAt(d, dayKey(day), i);
        if (typed.from === undefined && typed.to === undefined) return;
        if ('bad' in readSpan(spans, i, typed, service.minutes)) { set({ ...d, seen: [...new Set([...d.seen, key])] }); return; }
        const rest = { ...d.typed };
        delete rest[`${key}|from`];
        delete rest[`${key}|to`];
        set({ ...d, typed: rest });
    }

    return (
        <Sheet title={name} dot={colourOf(service)} modal={modal} style={style} onLeave={onLeave} foot={(
            <>
                <button type="button" className="ms-mytrips-primary" disabled={busy} onClick={onSave}>{t(busy ? 'appointments.settings.saving' : 'appointments.setup.save')}</button>
                <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={onCancel}>{t('appointments.setup.cancel')}</button>
            </>
        )}>
            <div className="su-lead"><span>{lead}</span>{d.only !== null && <button type="button" className="inq-link" onClick={() => set({ ...d, only: null, row: d.only })}>{t('appointments.setup.allDays')}</button>}</div>
            <ul className="su-rows">
                {shown.map((day) => {
                    const key = dayKey(day);
                    const spans = spansOn(d.hours, day);
                    const closed = shut(day);
                    const dayName = day.date === null ? weekdayText(day.weekday, words.lang) : dateText(day.date, words.lang, { weekday: 'long', month: 'long', day: 'numeric' });
                    const label = day.date === null ? dayName : dateText(day.date, words.lang, { weekday: 'short', day: 'numeric' });
                    const text = spans.map(([a, b]) => `${short(a)} ${t('appointments.setup.to')} ${short(b)}`).join(', ');
                    const open = spans.length > 0 && !closed && (d.only !== null || d.row === key);
                    const gap = open ? withGap(spans, service.minutes) : null;
                    const off = closed === 'off' ? t('appointments.setup.dayOff') : closed === 'past' ? t('appointments.setup.past') : t('appointments.setup.closed');
                    return (
                        <li key={key}>
                            {d.only === null ? (
                                <div className="su-row">
                                    <label className="ap-check"><input type="checkbox" checked={spans.length > 0 && !closed} disabled={Boolean(closed)} aria-label={dayName}
                                        onChange={() => set({ ...putDay(d, day, spans.length > 0 ? [] : usual()), row: spans.length > 0 ? (d.row === key ? null : d.row) : key })} />{label}</label>
                                    {(spans.length === 0 || closed) && <span>{off}</span>}
                                    {spans.length > 0 && !closed && !open && <button type="button" className="su-fold" aria-expanded={false} aria-label={t('appointments.setup.change', { service: name, day: dayName, from: short(spans[0]![0]), to: short(spans[spans.length - 1]![1]) })} onClick={() => set({ ...d, row: key })}><span>{text}</span><IconChevronDown size={15} /></button>}
                                </div>
                            ) : (spans.length === 0 || closed) && (
                                <div className="su-row is-between"><span>{off}</span>{!closed && <button type="button" className="inq-link" onClick={() => set(putDay(d, day, usual()))}>{t('appointments.setup.addHours')}</button>}</div>
                            )}
                            {open && (
                                <div className={`su-times${d.only === null ? ' is-in' : ''}`}>
                                    {spans.map(([a, b], i) => {
                                        const typed = typedAt(d, key, i);
                                        const r = readSpan(spans, i, typed, service.minutes);
                                        const bad = 'bad' in r && d.seen.includes(`${key}|${i}`);
                                        const field = (which: 'from' | 'to', value: number) => (
                                            <input type="text" inputMode="text" autoComplete="off" maxLength={12} value={typed[which] ?? short(value).replace(/\u00a0/g, ' ')} aria-invalid={bad} aria-describedby={bad ? `su-bad-${key}-${i}` : undefined}
                                                aria-label={t(which === 'from' ? 'appointments.setup.fromLabel' : 'appointments.setup.toLabel', { day: dayName, n: i + 1 })}
                                                onChange={(e) => type(day, spans, i, which, e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => done(day, spans, i)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                                        );
                                        return (
                                            <div key={i}>
                                                <div className="su-span">
                                                    {field('from', a)}<span>{t('appointments.setup.to')}</span>{field('to', b)}
                                                    {(spans.length > 1 || d.only !== null) && <button type="button" className="su-round" aria-label={t('appointments.setup.removeSpan', { day: dayName, from: short(a), to: short(b) })} onClick={() => set(putDay(d, day, spans.filter((_, k) => k !== i)))}><IconClose size={15} /></button>}
                                                </div>
                                                {bad && <p id={`su-bad-${key}-${i}`} role="status" className="acct-msg--error">{why(r)}</p>}
                                            </div>
                                        );
                                    })}
                                    {gap && <button type="button" className="inq-link" onClick={() => set(putDay(d, day, gap))}>{t('appointments.setup.addGap')}</button>}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            {d.only === null && days.every((day) => spansOn(d.hours, day).length === 0) && <p className="ap-note">{t('appointments.setup.tickDays')}</p>}
            {back && <button type="button" className="inq-link su-start" onClick={back}>{t('appointments.setup.backToUsual')}</button>}
            {(nag || error) && <p role="status" className="acct-msg--error">{error ?? nag}</p>}
            {stop && <button type="button" className="inq-link ap-remove su-stop" disabled={busy} onClick={stop.go}>{stop.text}</button>}
        </Sheet>
    );
}
