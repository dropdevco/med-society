/**
 * "Plan with AI" (docs/roadmap/ai-trip-planner.md): the traveller asks in their
 * own words, our server asks the model, and the proposal comes back as a list
 * of changes, each with a tick box. Nothing is written until they accept, and
 * nothing is booked or paid for.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Select } from '../form/Select';
import { IconBed, IconBorder, IconCar, IconClinic, IconClipboard, IconMeal, IconPlane, IconSparkle } from '../icons/Icons';
import { applyProposal, dismissProposal, PlanError, requestPlan, type PlanResult } from '../../lib/tripPlanner';
import { CITY, timeline, tripChecks, type BookingLike, type Check, type ItemKind, type RegionId, type Trip, type TripItem } from '../../utils/itinerary';
import { previewTrip, type PlanOp, type Proposal } from '../../utils/tripPlan';

const ICON: Record<ItemKind, (p: { size?: number }) => ReactNode> = {
    visit: IconClinic, hotel: IconBed, flight: IconPlane, crossing: IconBorder, ride: IconCar, activity: IconSparkle, meal: IconMeal, note: IconClipboard,
};

export interface PlannerDoctor { provider_id: string; name: string }

function useFmt() {
    const { i18n } = useTranslation();
    const locale = i18n.language.startsWith('es') ? 'es-MX' : 'en-US';
    return useMemo(() => ({
        day: (iso: string) => new Intl.DateTimeFormat(locale, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`)),
        short: (iso: string) => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`)),
        time: (hhmm: string) => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(`2000-01-01T${hhmm.slice(0, 5)}:00Z`)),
    }), [locale]);
}

/** The day a change belongs on, for grouping. */
function dayOf(op: PlanOp, items: TripItem[]): string {
    if (op.op === 'add') return op.item.on_day;
    if (op.op === 'dates') return '';
    const cur = items.find((i) => i.id === op.item_id);
    return (op.op === 'update' ? op.patch.on_day : null) ?? cur?.on_day ?? '';
}

export function TripPlanner({ trip, items = [], bookings, doctors = [], initial, onClose, onApplied }: {
    trip: Trip | null;
    items?: TripItem[];
    bookings?: Map<string, BookingLike>;
    /** Doctors the traveller already asked (their requests), to pick from on a new trip. */
    doctors?: PlannerDoctor[];
    /** A proposal saved earlier (one another AI made through MCP, or one not yet accepted). */
    initial?: PlanResult;
    onClose: () => void;
    onApplied: (tripId: string) => void;
}) {
    const { t, i18n } = useTranslation();
    const fmt = useFmt();
    const [message, setMessage] = useState('');
    const [region, setRegion] = useState<RegionId>(trip?.region ?? 'sandiego-tijuana');
    const [doctor, setDoctor] = useState(doctors[0]?.provider_id ?? '');
    const [visitDay, setVisitDay] = useState('');
    const [visitTime, setVisitTime] = useState('');
    const [nights, setNights] = useState(trip ? '' : '2');
    const [from, setFrom] = useState('');
    const [travellers, setTravellers] = useState('1');
    const [side, setSide] = useState<'mx' | 'us'>('mx');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState<PlanResult | null>(initial ?? null);
    const [chosen, setChosen] = useState<Set<number>>(() => new Set(initial?.proposal.ops.map((_, i) => i) ?? []));

    const ask = async () => {
        setBusy(true); setError('');
        try {
            const r = await requestPlan({
                trip_id: trip?.id ?? null, message: message.trim(), lang: i18n.language,
                ask: {
                    region, provider_id: doctor || null, visit_day: visitDay || null, visit_time: visitTime || null,
                    nights: nights === '' ? null : Number(nights), from: from.trim() || null, travellers: Number(travellers) || 1, stay_side: side,
                },
            });
            setResult(r);
            setChosen(new Set(r.proposal.ops.map((_, i) => i)));
        } catch (e) {
            const code = e instanceof PlanError ? e.code : '';
            setError(code === 'daily_limit' ? t('planner.errLimit') : code === 'slow_down' ? t('planner.errSlow') : code === 'nothing_to_add' ? t('planner.errNothing') : t('planner.errFailed'));
        } finally { setBusy(false); }
    };

    const accept = async (all: boolean) => {
        if (!result) return;
        setBusy(true); setError('');
        try {
            const list = all ? undefined : [...chosen].sort((a, b) => a - b);
            const id = await applyProposal(result.proposal_id, list);
            onApplied(id);
        } catch { setError(t('planner.errApply')); } finally { setBusy(false); }
    };
    const dismiss = async () => {
        if (result) await dismissProposal(result.proposal_id).catch(() => undefined);
        onClose();
    };

    const p: Proposal | null = result?.proposal ?? null;
    const checks: Check[] = useMemo(() => {
        if (!p) return [];
        const v = previewTrip(trip, items, p, [...chosen]);
        return v ? tripChecks(v.trip, timeline(v.trip, v.items, bookings ?? new Map())) : [];
    }, [p, trip, items, bookings, chosen]);

    if (p && result) {
        const groups = new Map<string, number[]>();
        p.ops.forEach((op, i) => { const d = dayOf(op, items); groups.set(d, [...(groups.get(d) ?? []), i]); });
        const days = [...groups.keys()].sort();
        const toggle = (i: number) => setChosen((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
        return (
            <section className="ms-planner" aria-label={t('planner.reviewTitle')}>
                <header className="ms-planner-head">
                    <span className="ms-planner-badge"><IconSparkle size={16} /> {t('planner.badge')}</span>
                    <h2>{t('planner.reviewTitle')}</h2>
                    {p.summary && <p className="ms-planner-summary">{p.summary}</p>}
                    {p.new_trip && <p className="ms-planner-trip">{t('planner.newTrip', { name: p.new_trip.name })}</p>}
                    {result.source === 'rules' && <p className="ms-mytrips-note">{t('planner.rulesNote')}</p>}
                    <p className="ms-mytrips-note">{t('planner.reviewText')}</p>
                </header>
                {days.map((d) => (
                    <div key={d || 'trip'} className="ms-planner-day">
                        <h3>{d ? fmt.day(d) : t('planner.wholeTrip')}</h3>
                        <ul>
                            {groups.get(d)!.map((i) => <OpRow key={i} op={p.ops[i]} items={items} on={chosen.has(i)} onToggle={() => toggle(i)} fmt={fmt} />)}
                        </ul>
                    </div>
                ))}
                {checks.length > 0 && (
                    <div className="ms-mytrips-check">
                        <p><b>{t('planner.checksTitle')}</b></p>
                        <ul className="ms-planner-checks">{checks.map((c, i) => <li key={i}>{checkLine(c, t, fmt)}</li>)}</ul>
                    </div>
                )}
                <p className="ms-planner-fine">{p.ops.some((o) => o.op === 'add' && o.item.kind === 'visit') ? t('planner.noBookingVisit') : t('planner.noBooking')}</p>
                {error && <p className="ms-book-error" role="alert">{error}</p>}
                <div className="ms-mytrips-actions">
                    <button type="button" className="ms-mytrips-ghost is-start" disabled={busy} onClick={() => void dismiss()}>{t('planner.dismiss')}</button>
                    {!initial && <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => setResult(null)}>{t('planner.again')}</button>}
                    <button type="button" className="ms-mytrips-primary" disabled={busy || chosen.size === 0} onClick={() => void accept(chosen.size === p.ops.length)}>
                        {chosen.size === p.ops.length ? t('planner.acceptAll') : t('planner.acceptSome', { count: chosen.size })}
                    </button>
                </div>
            </section>
        );
    }

    const ex = t('planner.examples', { returnObjects: true }) as string[];
    return (
        <section className="ms-planner" aria-label={t('planner.title')}>
            <header className="ms-planner-head">
                <span className="ms-planner-badge"><IconSparkle size={16} /> {t('planner.badge')}</span>
                <h2>{trip ? t('planner.titleChange') : t('planner.title')}</h2>
                <p className="ms-mytrips-note">{trip ? t('planner.introChange') : t('planner.intro')}</p>
            </header>
            <form className="ms-planner-form" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
                <label className="ms-planner-ask">
                    <span>{t('planner.askLabel')}</span>
                    <textarea value={message} maxLength={1000} rows={3} placeholder={Array.isArray(ex) ? ex[trip ? 1 : 0] : ''} onChange={(e) => setMessage(e.target.value)} />
                </label>
                <details className="ms-planner-more" open={!trip}>
                    <summary>{t('planner.details')}</summary>
                    <div className="ms-planner-grid">
                        {!trip && (
                            <label><span>{t('planner.city')}</span>
                                <Select value={region} onChange={(v) => setRegion(v as RegionId)} aria-label={t('planner.city')}>
                                    {(Object.keys(CITY) as RegionId[]).map((r) => <option key={r} value={r}>{CITY[r]}</option>)}
                                </Select>
                            </label>
                        )}
                        {!trip && doctors.length > 0 && (
                            <label><span>{t('planner.doctor')}</span>
                                <Select value={doctor} onChange={setDoctor} aria-label={t('planner.doctor')}>
                                    <option value="">{t('planner.noDoctor')}</option>
                                    {doctors.map((d) => <option key={d.provider_id} value={d.provider_id}>{d.name}</option>)}
                                </Select>
                            </label>
                        )}
                        <label><span>{t('planner.visitDay')}</span><input type="date" value={visitDay} onChange={(e) => setVisitDay(e.target.value)} /></label>
                        <label><span>{t('planner.visitTime')}</span><input type="time" value={visitTime} step={900} onChange={(e) => setVisitTime(e.target.value)} /></label>
                        <label><span>{t('planner.nights')}</span><input type="number" min={0} max={14} inputMode="numeric" value={nights} onChange={(e) => setNights(e.target.value)} /></label>
                        <label><span>{t('planner.travellers')}</span><input type="number" min={1} max={10} inputMode="numeric" value={travellers} onChange={(e) => setTravellers(e.target.value)} /></label>
                        <label className="is-wide"><span>{t('planner.from')}</span><input value={from} maxLength={40} placeholder={t('planner.fromHint')} autoComplete="address-level2" onChange={(e) => setFrom(e.target.value)} /></label>
                        <label className="is-wide"><span>{t('planner.side')}</span>
                            <Select value={side} onChange={(v) => setSide(v as 'mx' | 'us')} aria-label={t('planner.side')}>
                                <option value="mx">{t('planner.sideMx', { city: CITY[trip?.region ?? region] })}</option>
                                <option value="us">{t('planner.sideUs')}</option>
                            </Select>
                        </label>
                    </div>
                </details>
                <p className="ms-planner-fine">{t('planner.privacy')}</p>
                {error && <p className="ms-book-error" role="alert">{error}</p>}
                <div className="ms-mytrips-actions">
                    <button type="button" className="ms-mytrips-ghost is-start" disabled={busy} onClick={onClose}>{t('planner.cancel')}</button>
                    <button type="submit" className="ms-mytrips-primary" disabled={busy}>{busy ? t('planner.working') : t('planner.go')}</button>
                </div>
                {busy && <p className="ms-planner-wait" role="status">{t('planner.wait')}</p>}
            </form>
        </section>
    );
}

function OpRow({ op, items, on, onToggle, fmt }: { op: PlanOp; items: TripItem[]; on: boolean; onToggle: () => void; fmt: ReturnType<typeof useFmt> }) {
    const { t } = useTranslation();
    const cur = op.op === 'update' || op.op === 'remove' ? items.find((i) => i.id === op.item_id) : undefined;
    const kind: ItemKind = op.op === 'add' ? op.item.kind : cur?.kind ?? 'note';
    const I = ICON[kind];
    let verb = ''; let title = ''; let detail = '';
    if (op.op === 'add') {
        verb = t('planner.opAdd');
        title = op.item.title || t(`mytrips.kind.${kind}`);
        const when = [op.item.at_time ? fmt.time(op.item.at_time) : '', op.item.until_day && op.item.until_day !== op.item.on_day ? `→ ${fmt.short(op.item.until_day)}${op.item.until_time ? ` ${fmt.time(op.item.until_time)}` : ''}` : (op.item.until_time ? `→ ${fmt.time(op.item.until_time)}` : '')].filter(Boolean).join(' ');
        detail = [when, op.item.place !== op.item.title ? op.item.place : ''].filter(Boolean).join(' · ');
    } else if (op.op === 'update') {
        verb = t('planner.opChange');
        title = cur?.title || t(`mytrips.kind.${kind}`);
        const ch = op.patch;
        detail = [ch.on_day ? fmt.short(ch.on_day) : '', ch.at_time ? fmt.time(ch.at_time) : '', ch.title && ch.title !== cur?.title ? `“${ch.title}”` : ''].filter(Boolean).join(' · ');
    } else if (op.op === 'remove') {
        verb = t('planner.opRemove');
        title = cur?.title || t(`mytrips.kind.${kind}`);
    } else {
        verb = t('planner.opDates');
        title = `${fmt.short(op.starts_on)} – ${fmt.short(op.ends_on)}`;
    }
    return (
        <li className={`ms-planner-op is-${op.op}${on ? '' : ' is-off'}`}>
            <label>
                <input type="checkbox" checked={on} onChange={onToggle} />
                <i aria-hidden="true"><I size={18} /></i>
                <span className="ms-planner-op-what">
                    <span className="ms-mytrip-eyebrow">{verb} · {t(`mytrips.kind.${kind}`)}</span>
                    <b>{title}</b>
                    {detail && <small>{detail}</small>}
                    {op.why && <small className="ms-planner-why">{op.why}</small>}
                </span>
            </label>
        </li>
    );
}

function checkLine(c: Check, t: (k: string, o?: Record<string, unknown>) => string, fmt: ReturnType<typeof useFmt>): string {
    switch (c.id) {
        case 'lateArrival': return t('mytrips.chkLateTitle');
        case 'leavesEarly': return t('mytrips.chkEarlyTitle');
        case 'cancelled': return t('mytrips.chkCancelledTitle', { title: c.entry.title || t(`mytrips.kind.${c.entry.kind}`) });
        case 'noHotel': return t('planner.chkNoHotel');
        case 'nights': return `${t('mytrips.chkNightsTitle', { count: c.count })} (${fmt.short(c.from)})`;
        case 'noReturn': return t('mytrips.chkNoReturnTitle');
    }
}

/** Proposals waiting for the traveller: ones another AI saved through MCP, or ones not accepted yet. */
export function PendingProposals({ list, onReview }: { list: { id: string; via: 'site' | 'mcp'; created_at: string; summary: string }[]; onReview: (id: string) => void }) {
    const { t } = useTranslation();
    if (!list.length) return null;
    return (
        <section className="ms-planner-pending" aria-label={t('planner.pendingTitle')}>
            {list.map((p) => (
                <div key={p.id} className="ms-mytrips-check">
                    <p><b><IconSparkle size={15} /> {p.via === 'mcp' ? t('planner.pendingMcp') : t('planner.pendingSite')}</b> {p.summary}</p>
                    <div className="ms-mytrips-actions is-left">
                        <button type="button" className="ms-mytrips-ghost" onClick={() => onReview(p.id)}>{t('planner.review')}</button>
                    </div>
                </div>
            ))}
        </section>
    );
}
