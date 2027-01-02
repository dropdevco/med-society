import { useEffect, useLayoutEffect, useRef, type CSSProperties, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { shortTime, timeText, type Span } from '../../../lib/setup';
import { fitsAt, hoursShown, inOn, lanes, longDay, outside, slotsOf, type CalendarDays, type CalendarVisit, type Slot, type Visit, type VisitRequest } from '../../../lib/visits';
import { useDeskWords, type Desk } from './words';

/** An hour, in pixels. */
const HOUR = 72;
export interface Column { calendar: string; day: string; top: string; sub: string; label?: string; onTop?: () => void }
/** A time somebody asks for. `chosen`: the one being looked at, with whom it would be; `could`: one of those free for it. */
export interface Ask { request: VisitRequest; position: number; calendar: string; day: string; minute: number; is: 'asking' | 'chosen' | 'could' }
export interface Mark { calendar: string; day: string; minute: number; minutes: number; title: string; what: string }

/** One column per person in on a day, or per day of one person's week: what is booked, asked for, open and closed. */
export function DayGrid({ desk, days, columns, service, asks, mark, selected, moving, now, old, onSlot, onVisit, onAsk }: {
    desk: Desk; days: CalendarDays; columns: Column[]; /** Only its times are open. */ service: string | null; asks: Ask[]; /** What is being booked. */ mark: Mark | null; selected: string | null;
    /** An open time is where this one goes. */ moving: Visit | null; now: { day: string; minute: number }; /** Another day is on its way. */ old: boolean;
    onSlot: (column: Column, slot: Slot, e: MouseEvent) => void; onVisit: (v: CalendarVisit, e: MouseEvent) => void; onAsk: (a: Ask) => void;
}) {
    const { t } = useTranslation();
    const { colour, what, who } = useDeskWords(desk);
    const { words: { lang, personName }, setup } = desk;
    const box = useRef<HTMLDivElement>(null);
    const view = hoursShown(days);
    const [A, Z] = view;
    const y = (m: number) => ((m - A) / 60) * HOUR;
    const place = ([a, b]: Span): CSSProperties => ({ top: y(a), height: y(b) - y(a) });
    const block = (minute: number, minutes: number, lane?: { at: number; of: number }): CSSProperties => ({
        top: y(minute) + 1, height: Math.max(16, (minutes / 60) * HOUR - 3), ...(lane && lane.of > 1 ? { left: `${(lane.at / lane.of) * 100}%`, width: `calc(${100 / lane.of}% - 3px)`, right: 'auto' } : {}),
    });
    const long = (id: string) => setup.services.find((s) => s.id === id)?.minutes ?? 30;

    // A day opens where it is now, or where it starts.
    const shown = `${days.from} ${columns.length > 0}`;
    const nowIn = now.day >= days.from && now.day <= days.to;
    useLayoutEffect(() => {
        const first = Math.min(...days.hours.map((h) => h[3]), ...days.visits.map((v) => v.minute), 1440);
        if (box.current) box.current.scrollTop = Math.max(0, y(nowIn ? Math.max(A, now.minute - 90) : first === 1440 ? 480 : first) - 12);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- only when another day comes, not as the clock goes on
    }, [shown]);
    // Something to look at is brought into view: a request's time, or what is being booked.
    const chosen = asks.find((a) => a.is === 'chosen') ?? asks.find((a) => a.is === 'could');
    const spot = chosen ? `${chosen.request.id} ${chosen.calendar} ${chosen.day} ${chosen.minute}` : mark ? `${mark.calendar} ${mark.day} ${mark.minute}` : selected;
    useEffect(() => {
        const b = box.current;
        const m = spot && b?.querySelector('[data-spot]');
        if (!b || !m) return;
        const [o, x] = [b.getBoundingClientRect(), m.getBoundingClientRect()];
        if (x.left < o.left + 56) b.scrollLeft -= o.left + 62 - x.left; else if (x.right > o.right) b.scrollLeft += x.right - o.right + 10;
        if (x.top < o.top + 60) b.scrollTop -= o.top + 90 - x.top; else if (x.bottom > o.bottom) b.scrollTop += x.bottom - o.bottom + 40;
    }, [spot, days]);

    return (
        <div className={`cal-grid${old ? ' is-old' : ''}`} ref={box} tabIndex={-1} aria-busy={old}>
            <div className="cal-clock" aria-hidden="true">
                <div className="cal-top" />
                <div style={{ height: y(Z) }}>{Array.from({ length: (Z - A) / 60 }, (_, i) => <span key={i} style={{ top: i * HOUR }}>{timeText(A + i * 60, lang)}</span>)}</div>
            </div>
            {columns.map((c) => {
                const visits = days.visits.filter((v) => v.calendar === c.calendar && v.day === c.day);
                const mine = asks.filter((a) => a.calendar === c.calendar && a.day === c.day);
                const taken = [...mine.map((a): Span => [a.minute, a.minute + a.request.minutes]), ...(mark?.calendar === c.calendar && mark.day === c.day ? [[mark.minute, mark.minute + mark.minutes] as const] : [])];
                const side = lanes([...visits.map((v): Span => [v.minute, v.minute + v.minutes]), ...mine.map((a): Span => [a.minute, a.minute + a.request.minutes])]);
                const name = personName(c.calendar);
                const fits = moving && fitsAt(days, c.calendar, c.day, moving);
                return (
                    <section key={`${c.calendar} ${c.day}`} className="cal-col" aria-label={c.label ?? `${name}, ${longDay(c.day, lang)}`}>
                        <div className={`cal-top${c.day === now.day && columns.length > 1 && columns.some((o) => o.day !== c.day) ? ' is-today' : ''}`}>
                            {c.onTop ? <button type="button" onClick={c.onTop}><strong>{c.top}</strong><small>{c.sub}</small></button> : <><strong>{c.top}</strong><small>{c.sub}</small></>}
                        </div>
                        <div className="cal-day" style={{ height: y(Z), '--hour': `${HOUR}px` } as CSSProperties} data-column={`${c.calendar} ${c.day}`}>
                            {outside(inOn(days, c.calendar, c.day, service), view).map((s) => <div key={s[0]} className="cal-shut" style={place(s)} />)}
                            {days.busy.filter(([who, day, a, b]) => who === c.calendar && day === c.day && b > A && a < Z).map(([, , a, b]) => <div key={a} className="cal-busy" style={place([Math.max(A, a), Math.min(Z, b)])}><span>{t('appointments.calendar.busy')}</span></div>)}
                            {slotsOf(days.open, c.calendar, c.day, service, long, taken).filter((s) => !fits || fits(s.from)).map((s) => (
                                <button key={s.from} type="button" className={`cal-slot${moving ? ' is-move' : ''}`} style={place([s.from, s.to])} onClick={(e) => onSlot(c, s, e)}
                                    aria-label={t(moving ? 'appointments.calendar.moveHere' : 'appointments.calendar.bookHere', { who: name, day: longDay(c.day, lang), time: timeText(s.from, lang) })}>
                                    <span>{moving ? t('appointments.calendar.moveTo', { time: shortTime(s.from) }) : `+ ${shortTime(s.from)}`}</span>
                                </button>
                            ))}
                            {visits.map((v, i) => {
                                const missed = v.status === 'no_show';
                                return (
                                    <button key={v.id} type="button" className={`cal-visit ${missed ? 'is-missed' : colour(v.service)}${selected === v.id ? ' is-on' : ''}${service && service !== v.service ? ' is-dim' : ''}`}
                                        style={block(v.minute, v.minutes, side[i])} data-spot={selected === v.id ? '' : undefined} data-visit={v.id} onClick={(e) => onVisit(v, e)}
                                        aria-label={`${who(v)}, ${what(v)}, ${timeText(v.minute, lang)}, ${name}${missed ? `, ${t('appointments.calendar.status.no_show')}` : ''}`}>
                                        <strong>{shortTime(v.minute)} {who(v)}</strong><span>{missed ? t('appointments.calendar.status.no_show') : what(v)}</span>
                                    </button>
                                );
                            })}
                            {mine.map((a, i) => (
                                <button key={`${a.request.id} ${a.position} ${a.is}`} type="button" className={`cal-ask ${colour(a.request.service)} is-${a.is}`} style={block(a.minute, a.request.minutes, side[visits.length + i])} data-spot={a.is === 'chosen' ? '' : undefined} onClick={() => onAsk(a)}
                                    aria-label={t('appointments.calendar.asksFor', { who: who(a.request), service: what(a.request), time: timeText(a.minute, lang), with: name })}>
                                    <strong>{shortTime(a.minute)} {who(a.request)}</strong><span>{t(`appointments.calendar.${a.is}`, { service: what(a.request) })}</span>
                                </button>
                            ))}
                            {mark?.calendar === c.calendar && mark.day === c.day && <div className="cal-mark" style={block(mark.minute, mark.minutes)} data-spot=""><strong>{shortTime(mark.minute)} {mark.title}</strong><span>{mark.what}</span></div>}
                            {c.day === now.day && now.minute >= A && now.minute < Z && <div className="cal-now" style={{ top: y(now.minute) }} />}
                        </div>
                    </section>
                );
            })}
        </div>
    );
}
