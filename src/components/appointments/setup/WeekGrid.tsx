import { useEffect, useRef, useState, type MouseEvent, type PointerEvent as Pointer } from 'react';
import { useTranslation } from 'react-i18next';
import { briefly, clicked, colourOf, dateText, dragged, spansOn, timeText, weekdayText, type Day, type Grip, type Hours, type SetupService, type Span } from '../../../lib/setup';
import { dayKey } from './draft';
import type { SetupWords } from './usePeople';

/** Half an hour, in pixels. */
const HALF = { wide: 26, narrow: 28 };
/** The narrowest a service's own lane gets; with more of them the calendar scrolls sideways. */
const LANE = 34;

interface Drag { service: string; day: string; grip: Grip; i: number; span: Span; view: Span }

/**
 * A week of somebody's hours: each day a column, and in it each service its own lane and colour, side by side. Dragging
 * an edge changes when it starts or ends, the middle moves it, and an empty space adds more; a click opens the overlay.
 */
export function WeekGrid({ days, services, hours, shut, today, words, narrow, marked, busy, mayMove, onRefused, onChange, onOpen }: {
    days: Day[]; services: SetupService[]; hours: (service: string) => Hours;
    /** Why a lane can't be changed that day: a day off, or it has passed. */
    shut: (service: string, day: Day) => 'off' | 'past' | null;
    today: string; words: SetupWords; narrow: boolean; /** What is open in the overlay: one day of it, or (day null) all. */ marked: { service: string; day: string | null } | null; busy: boolean;
    mayMove: (service: string, day: Day) => boolean; onRefused: () => void;
    onChange: (service: string, day: Day, spans: Span[]) => void;
    /** `add`: the hour to start from, where somebody clicked an empty space. */
    onOpen: (service: string, day: Day, at: { column: Element; y: number }, add?: Span) => void;
}) {
    const { t } = useTranslation();
    const [drag, setDrag] = useState<Drag | null>(null);
    const letGo = useRef<(() => void) | null>(null);
    /** The click that ends a drag isn't one. */
    const dropped = useRef(false);
    useEffect(() => () => letGo.current?.(), []);

    // From early morning to evening, and more when somebody works outside that. Still while something is dragged.
    const all = services.flatMap((s) => days.flatMap((d) => spansOn(hours(s.id), d)));
    const [A, Z]: Span = drag?.view ?? [Math.min(360, ...all.map((x) => Math.floor(x[0] / 60) * 60)), Math.max(1200, ...all.map((x) => Math.ceil(x[1] / 60) * 60))];
    const px = narrow ? HALF.narrow : HALF.wide;
    const y = (m: number) => ((m - A) / 30) * px;
    const height = y(Z);
    const at = (column: Element, clientY: number) => { const r = column.getBoundingClientRect(); return A + ((clientY - r.top) / r.height) * (Z - A); };
    const columnOf = (e: { currentTarget: Element }) => e.currentTarget.closest('[data-day]')!;

    function grab(e: Pointer, s: SetupService, day: Day, grip: Grip, i: number) {
        // A finger on the calendar scrolls the page; only the edges can be pulled with one.
        if (busy || e.button !== 0 || (e.pointerType === 'touch' && (grip === 'new' || grip === 'move'))) return;
        e.stopPropagation();
        if (!mayMove(s.id, day)) { onRefused(); return; }
        const column = columnOf(e);
        const spans = spansOn(hours(s.id), day);
        const view: Span = [A, Z];
        const from = at(column, e.clientY);
        const began = e.clientY;
        let made: Span | null = null;
        const move = (ev: PointerEvent) => {
            if (!made && Math.abs(ev.clientY - began) < 4) return;
            const next = dragged(spans, i, grip, from, at(column, ev.clientY), s.minutes, view);
            if (!next) return;
            made = next;
            setDrag({ service: s.id, day: dayKey(day), grip, i, span: next, view });
        };
        const stop = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', drop);
            letGo.current = null;
        };
        const drop = () => { stop(); setDrag(null); };
        const up = () => {
            drop();
            if (!made) return;
            // Let go where it was: a click by an unsteady hand, which opens it.
            const was = spans[i];
            if (was && was[0] === made[0] && was[1] === made[1]) return;
            dropped.current = true;
            setTimeout(() => { dropped.current = false; }, 60);
            onChange(s.id, day, grip === 'new' ? [...spans, made] : spans.map((x, k) => (k === i ? made! : x)));
        };
        letGo.current = stop;
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', drop);
    }
    function addAt(e: MouseEvent, s: SetupService, day: Day) {
        if (dropped.current || busy) return;
        const column = columnOf(e);
        const made = clicked(spansOn(hours(s.id), day), at(column, e.clientY), s.minutes, [A, Z]);
        if (made) onOpen(s.id, day, { column, y: e.clientY }, made);
    }

    const short = (m: number) => timeText(m, words.lang);
    const heading = (d: Day) => (d.date === null ? weekdayText(d.weekday, words.lang, narrow ? 'long' : 'short') : dateText(d.date, words.lang, { weekday: narrow ? 'long' : 'short', day: 'numeric' }));
    return (
        <div className="su-grid" style={{ '--half': `${px}px` } as React.CSSProperties}>
            <div className="su-hours" aria-hidden="true">
                <div className="su-top" />
                <div style={{ height }}>{Array.from({ length: (Z - A) / 60 }, (_, i) => <span key={i} style={{ top: i * px * 2 }}>{short(A + i * 60)}</span>)}</div>
            </div>
            {days.map((day) => {
                const key = dayKey(day);
                const closed = services.length > 0 && services.every((s) => shut(s.id, day) === 'off');
                return (
                    <div key={key} className={`su-col${day.date === today ? ' is-today' : ''}`} style={{ minWidth: services.length * LANE }}>
                        <div className="su-top">{heading(day)}<div className="su-ribbon">{services.map((s) => <i key={s.id} className={colourOf(s)} />)}</div></div>
                        <div className="su-day" data-day={key} style={{ height }}>
                            {closed ? <div className="su-off">{t('appointments.setup.dayOff')}</div> : services.map((s) => {
                                const why = shut(s.id, day);
                                if (why) return <div key={s.id} className="su-lane is-shut"><div className={why === 'off' ? 'su-off' : ''}>{why === 'off' ? t('appointments.setup.off') : ''}</div></div>;
                                const mine = drag?.service === s.id && drag.day === key ? drag : null;
                                const spans = spansOn(hours(s.id), day);
                                const shown = [...spans.map((x, i) => ({ x: mine?.i === i ? mine.span : x, i, held: mine?.i === i })), ...(mine?.grip === 'new' ? [{ x: mine.span, i: -1, held: true }] : [])];
                                const on = marked?.service === s.id && (marked.day === null || marked.day === key);
                                const name = words.serviceName(s);
                                return (
                                    <div key={s.id} className={`su-lane ${colourOf(s)}`} title={t('appointments.setup.dragHint', { service: name })} onPointerDown={(e) => grab(e, s, day, 'new', -1)} onClick={(e) => addAt(e, s, day)}>
                                        {shown.map(({ x: [a, b], i, held }) => (
                                            <div key={i} className={`su-block${held || on ? ' is-on' : ''}${marked && !on ? ' is-dim' : ''}${held ? ' is-held' : ''}`} style={{ top: y(a) + 1, height: y(b) - y(a) - 2 }} onClick={(e) => e.stopPropagation()}>
                                                <div className="su-edge is-top" onPointerDown={(e) => grab(e, s, day, 'start', i)} />
                                                <button type="button" aria-label={t('appointments.setup.change', { service: name, day: day.date === null ? weekdayText(day.weekday, words.lang) : dateText(day.date, words.lang, { weekday: 'long', month: 'long', day: 'numeric' }), from: short(a), to: short(b) })}
                                                    onPointerDown={(e) => grab(e, s, day, 'move', i)} onClick={(e) => { if (!dropped.current && !busy) onOpen(s.id, day, { column: columnOf(e), y: e.clientY || e.currentTarget.getBoundingClientRect().top + 20 }); }}>
                                                    <strong>{narrow && services.length < 3 ? `${short(a)} ${t('appointments.setup.to')} ${short(b)}` : briefly([a, b])}</strong>
                                                    <span>{name}</span>
                                                </button>
                                                <div className="su-edge is-end" onPointerDown={(e) => grab(e, s, day, 'end', i)} />
                                                {held && <em className={mine!.grip === 'start' ? 'is-above' : ''}>{mine!.grip === 'start' ? short(a) : mine!.grip === 'end' ? short(b) : `${short(a)} ${t('appointments.setup.to')} ${short(b)}`}</em>}
                                            </div>
                                        ))}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
