import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { confirmDialog } from '../components/form/confirm';
import { Select } from '../components/form/Select';
import { StayDates } from '../components/hotels/StayDates';
import { IconBed, IconBorder, IconCar, IconChevronLeft, IconClinic, IconClipboard, IconMapPin, IconMeal, IconPlane, IconSparkle } from '../components/icons/Icons';
import { TAB_ART } from '../components/icons/categoryArt';
import { TripTicket } from '../components/travel/TripTicket';
import { TripMap } from '../components/travel/TripMap';
import { hotelToClinic, tripPlaces, type Place } from '../lib/tripPlaces';
import { useSession } from '../hooks/useSession';
import { acceptInvite, addItem, addRequest, createInvite, createTrip, deleteItem, deleteTrip, inviteUrl, isMine, leaveTrip, linkBooking, listActivities, listMembers, loadShared, loadTrips, looseRequests, placeNewBookings, previewInvite, removeMember, setShare, shareUrl, updateItem, updateTrip, type ItemInput, type Member, type MyInquiry, type TripActivity, type TripsData } from '../lib/myTrips';
import { REQUEST_WORD, requestStage } from '../utils/tripRequests';
import { CITY, MANUAL_KINDS, addDays, bookingSpan, checkKey, daysBetween, nextUp, sortTrips, timeline, tripChecks, tripDays, tripName, type Check, type Entry, type ItemKind, type RegionId, type Trip, type TripItem } from '../utils/itinerary';
import type { Reservation } from '../utils/trips';
import { ReservationsPage } from './ReservationsPage';
import { PendingProposals, TripPlanner } from '../components/travel/TripPlanner';
import { TRIP_AI_ON, asProposal, pendingProposals, type PlanResult, type SavedProposal } from '../lib/tripPlanner';

const ICON: Record<ItemKind, (p: { size?: number }) => ReactNode> = {
    visit: IconClinic, hotel: IconBed, flight: IconPlane, crossing: IconBorder, ride: IconCar, activity: IconSparkle, meal: IconMeal, note: IconClipboard,
};
const today = () => new Date().toISOString().slice(0, 10);

function useDates() {
    const { i18n } = useTranslation();
    const locale = i18n.language.startsWith('es') ? 'es-MX' : 'en-US';
    return useMemo(() => {
        const f = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...o, timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
        return {
            day: (iso: string) => f(iso, { weekday: 'short', month: 'short', day: 'numeric' }),
            parts: (iso: string) => ({ wd: f(iso, { weekday: 'short' }).replace('.', ''), d: f(iso, { day: 'numeric' }), m: f(iso, { month: 'short' }).replace('.', '') }),
            long: (iso: string) => { const s = f(iso, { weekday: 'long', month: 'long', day: 'numeric' }); return s.charAt(0).toUpperCase() + s.slice(1); },
            range: (a: string, b: string) => (a === b ? f(a, { month: 'short', day: 'numeric', year: 'numeric' }) : `${f(a, { month: 'short', day: 'numeric' })} – ${f(b, { month: 'short', day: 'numeric', year: 'numeric' })}`),
            time: (hhmm: string) => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(`2000-01-01T${hhmm}:00Z`)),
        };
    }, [locale]);
}

/** Loads the trips, after putting any new reservation in its trip. */
async function fetchTrips(lang: string, fallback: string) {
    let data = await loadTrips();
    const placed = await placeNewBookings(data, lang, fallback);
    if (placed.changed) data = await loadTrips();
    return { data, ask: placed.ask };
}

function useTripsData(enabled: boolean) {
    const { t, i18n } = useTranslation();
    const [data, setData] = useState<TripsData | null>(null);
    const [asks, setAsks] = useState<{ booking: Reservation; tripIds: string[] }[]>([]);
    const [failed, setFailed] = useState(false);
    const fallback = t('mytrips.trip');
    const reload = useCallback(() => fetchTrips(i18n.language, fallback).then(
        (r) => { setData(r.data); setAsks(r.ask); setFailed(false); },
        () => setFailed(true),
    ), [i18n.language, fallback]);
    useEffect(() => { if (enabled) void reload(); }, [enabled, reload]);
    return { data, asks, failed, reload };
}

/** Pending AI proposals for a trip (or for new trips, with null), and the one to open from ?proposal=. */
function useProposals(enabled: boolean, tripId: string | null) {
    const [params, setParams] = useSearchParams();
    const [list, setList] = useState<SavedProposal[]>([]);
    const [open, setOpen] = useState<PlanResult | null>(null);
    const wanted = params.get('proposal');
    const asResult = (s: SavedProposal): PlanResult => ({ proposal_id: s.id, source: 'ai', trip_id: s.trip_id, proposal: asProposal(s) });
    const load = useCallback(() => pendingProposals(tripId).then((l) => {
        setList(l);
        // Opened from a link (?proposal=…, e.g. the review_url an AI assistant gave): show that one.
        const w = wanted ? l.find((x) => x.id === wanted) : undefined;
        if (w) {
            setOpen(asResult(w));
            const next = new URLSearchParams(window.location.search); next.delete('proposal'); setParams(next, { replace: true });
        }
    }, () => setList([])), [tripId, wanted, setParams]);
    useEffect(() => { if (enabled && TRIP_AI_ON) void load(); }, [enabled, load]);
    const review = useCallback((id: string) => {
        const s = list.find((x) => x.id === id);
        if (s) setOpen(asResult(s));
    }, [list]);
    return { list: open ? list.filter((x) => x.id !== open.proposal_id) : list, open, review, close: () => { setOpen(null); void load(); } };
}

function useTitle(title: string) {
    useEffect(() => {
        const prev = document.title;
        document.title = `${title} | MedSociety`;
        return () => { document.title = prev; };
    }, [title]);
}

/* ─── /trips ────────────────────────────────────────────────────────── */

export function TripsPage() {
    const { t } = useTranslation();
    const { user, loading } = useSession();
    const [params, setParams] = useSearchParams();
    const view = params.get('view') === 'bookings' ? 'bookings' : 'trips';
    const { data, asks, failed, reload } = useTripsData(Boolean(user) && view === 'trips');
    // false, or the new-trip form, maybe for a request to a clinic.
    const [creating, setCreating] = useState<false | { request?: MyInquiry }>(false);
    const [planning, setPlanning] = useState(false);
    const proposals = useProposals(Boolean(user) && view === 'trips', null);
    const navigate = useNavigate();
    const dates = useDates();
    useTitle(t('mytrips.title'));
    const plan = params.get('plan');
    const requests = data ? looseRequests(data) : [];
    const planned = plan ? requests.find((q) => q.provider_id === plan) : undefined;

    if (!loading && !user) return <Navigate to="/login?next=%2Ftrips" replace />;

    const lists = data ? sortTrips(data.trips, today()) : null;
    const tab = (id: 'trips' | 'bookings', label: string) => (
        <button type="button" role="tab" aria-selected={view === id} className={view === id ? 'is-on' : ''}
            onClick={() => setParams(id === 'trips' ? {} : { view: id }, { replace: true })}>{label}</button>
    );

    return (
        <main id="main-content" className="ms-book ms-mytrips">
            <header className="ms-mytrips-head">
                <div>
                    <h1>{t('mytrips.title')}</h1>
                    <p className="ms-book-sub">{t('mytrips.sub')}</p>
                </div>
                {view === 'trips' && data && (
                    <div className="ms-mytrips-headbtns">
                        {TRIP_AI_ON && <button type="button" className="ms-mytrips-ghost ms-planner-open" onClick={() => { setPlanning(true); setCreating(false); }}><IconSparkle size={16} /> {t('planner.open')}</button>}
                        <button type="button" className="ms-mytrips-new" onClick={() => { setCreating({}); setPlanning(false); }}>{t('mytrips.new')}</button>
                    </div>
                )}
            </header>
            <div className="ms-mytrips-tabs" role="tablist" aria-label={t('mytrips.title')}>
                {tab('trips', t('mytrips.tabTrips'))}
                {tab('bookings', t('mytrips.tabBookings'))}
            </div>

            {view === 'bookings' ? <ReservationsPage embedded /> : (
                <>
                    {failed && <p className="ms-book-error" role="alert">{t('mytrips.loadFailed')}</p>}
                    {!failed && !data && <div role="status"><span className="sr-only">{t('book.working')}</span>{[0, 1].map((i) => <div key={i} className="skeleton ms-book-skel" />)}</div>}
                    {creating && <NewTrip request={creating.request} onDone={(id) => { setCreating(false); if (id) void reload(); }} />}
                    {TRIP_AI_ON && data && !planning && !proposals.open && <PendingProposals list={proposals.list} onReview={proposals.review} />}
                    {TRIP_AI_ON && (planning || proposals.open) && (
                        <TripPlanner trip={null} initial={proposals.open ?? undefined}
                            doctors={requests.filter((q) => q.provider_id).map((q) => ({ provider_id: q.provider_id!, name: q.provider_name ?? '' }))}
                            onClose={() => { setPlanning(false); proposals.close(); }}
                            onApplied={(id) => navigate(`/trips/${id}`)} />
                    )}
                    {data && requests.length > 0 && !creating && (
                        <section className="ms-mytrips-requests" aria-label={t('mytrips.requestsTitle')}>
                            <h2>{t('mytrips.requestsTitle')}</h2>
                            <p className="ms-mytrips-note">{t('mytrips.requestsText')}</p>
                            <ul>
                                {(planned ? [planned, ...requests.filter((q) => q !== planned)] : requests).map((q) => (
                                    <li key={q.id}>
                                        <RequestCard request={q} highlight={q === planned} trips={lists?.upcoming ?? []} dates={dates}
                                            onNew={() => setCreating({ request: q })}
                                            onPlaced={(tripId) => { if (q === planned) setParams({}, { replace: true }); void reload(); void tripId; }} />
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}
                    {data && asks.map((a) => <AskTrip key={a.booking.id} ask={a} trips={data.trips} onDone={() => void reload()} />)}
                    {lists && !lists.upcoming.length && !lists.past.length && !creating && (
                        <div className="ms-mytrips-empty">
                            <img src={TAB_ART.flights} alt="" width={96} height={96} />
                            <h2>{t('mytrips.emptyTitle')}</h2>
                            <p>{t('mytrips.emptyText')}</p>
                            <button type="button" className="ms-book-go" onClick={() => setCreating({})}>{t('mytrips.new')}</button>
                            <p className="ms-mytrips-empty-links"><Link to="/">{t('mytrips.findDoctor')}</Link><Link to="/hotels">{t('ticket.findHotel')}</Link></p>
                        </div>
                    )}
                    {lists && (['upcoming', 'past'] as const).map((k) => lists[k].length > 0 && (
                        <section key={k} aria-label={t(`mytrips.${k}`)}>
                            <h2>{t(`mytrips.${k}`)}</h2>
                            <ul className="ms-mytrips-list">
                                {lists[k].map((trip) => <li key={trip.id}><TripCard trip={trip} shared={!isMine(trip, data!)} items={data!.items.filter((i) => i.trip_id === trip.id)} range={dates.range(trip.starts_on, trip.ends_on)} /></li>)}
                            </ul>
                        </section>
                    ))}
                </>
            )}
        </main>
    );
}

function TripCard({ trip, items, range, shared = false }: { trip: Trip; items: TripItem[]; range: string; shared?: boolean }) {
    const { t } = useTranslation();
    const now = today();
    const away = daysBetween(now, trip.starts_on);
    const when = trip.ends_on < now ? '' : away <= 0 ? t('mytrips.now') : t('mytrips.inDays', { count: away });
    const kinds = [...new Set(items.map((i) => i.kind))].sort((a, b) => MANUAL_KINDS.indexOf(a) - MANUAL_KINDS.indexOf(b));
    return (
        <Link to={`/trips/${trip.id}`} className="ms-mytrips-card press">
            <span className="ms-mytrips-card-top">
                <b>{trip.name}</b>
                {when && <em>{when}</em>}
            </span>
            <span className="ms-mytrips-card-when">{range} · {t('mytrips.days', { count: daysBetween(trip.starts_on, trip.ends_on) + 1 })}{shared ? ` · ${t('mytrips.sharedWithYou')}` : ''}</span>
            <span className="ms-mytrips-card-kinds">
                {kinds.length
                    ? kinds.map((k) => { const I = ICON[k]; return <i key={k} title={t(`mytrips.kind.${k}`)}><I size={16} /><span className="sr-only">{t(`mytrips.kind.${k}`)}</span></i>; })
                    : <small>{t('mytrips.nothingYet')}</small>}
                {!items.some((i) => i.kind === 'visit') && <small className="ms-mytrips-hint">{t('mytrips.noVisit')}</small>}
            </span>
        </Link>
    );
}

function NewTrip({ onDone, request }: { onDone: (id: string | null) => void; request?: MyInquiry }) {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const [region, setRegion] = useState<RegionId>('sandiego-tijuana');
    const [dates, setDates] = useState({ checkin: '', checkout: '' });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const save = async () => {
        if (!dates.checkin) { setError(t('mytrips.errDates')); return; }
        const ends = dates.checkout || dates.checkin;
        if (daysBetween(dates.checkin, ends) > 60) { setError(t('mytrips.errLong')); return; }
        setBusy(true);
        try {
            const trip = await createTrip({ region, starts_on: dates.checkin, ends_on: ends, name: tripName(region, dates.checkin, ends, i18n.language, t('mytrips.trip')) });
            if (request) await addRequest(trip.id, request);
            onDone(trip.id);
            navigate(`/trips/${trip.id}`);
        } catch {
            setError(t('mytrips.errSave'));
            setBusy(false);
        }
    };
    return (
        <div className="ms-mytrips-panel" role="group" aria-label={t('mytrips.new')}>
            <h2>{t('mytrips.new')}</h2>
            {request && <p className="ms-mytrips-note is-first">{t('mytrips.newForRequest', { clinic: request.provider_name ?? '' })}</p>}
            <div className="ms-book-fields">
                <label>{t('mytrips.city')}
                    <Select value={region} onChange={(v) => setRegion(v as RegionId)} aria-label={t('mytrips.city')}>
                        {(Object.keys(CITY) as RegionId[]).map((r) => <option key={r} value={r}>{CITY[r]}</option>)}
                    </Select>
                </label>
            </div>
            <div className="ms-mytrips-dates ms-hotels-datebar"><StayDates kind="plan" idPrefix="newtrip" checkin={dates.checkin} checkout={dates.checkout} onChange={setDates} /></div>
            <p className="ms-mytrips-note">{t('mytrips.newNote')}</p>
            {error && <p className="ms-book-error" role="alert">{error}</p>}
            <div className="ms-mytrips-actions">
                <button type="button" className="ms-mytrips-ghost" onClick={() => onDone(null)}>{t('mytrips.cancel')}</button>
                <button type="button" className="ms-mytrips-primary" disabled={busy} onClick={() => void save()}>{busy ? t('book.working') : t('mytrips.create')}</button>
            </div>
        </div>
    );
}

/** A question sent to a clinic, not in a trip yet: add it to one, or start one for it. */
function RequestCard({ request: q, trips, highlight, dates, onNew, onPlaced }: {
    request: MyInquiry; trips: Trip[]; highlight: boolean; dates: ReturnType<typeof useDates>;
    onNew: () => void; onPlaced: (tripId: string) => void;
}) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => { if (highlight) ref.current?.scrollIntoView({ block: 'center' }); }, [highlight]);
    const put = async (tripId: string) => {
        setBusy(true);
        setError(false);
        try { await addRequest(tripId, q); onPlaced(tripId); } catch { setError(true); } finally { setBusy(false); }
    };
    return (
        <div ref={ref} className={`ms-mytrips-request${highlight ? ' is-highlight' : ''}`}>
            <i aria-hidden="true"><IconClinic size={20} /></i>
            <div>
                <b>{q.provider_name || t('mytrips.kind.visit')}</b>
                <small>{t('mytrips.requestSent', { date: dates.day(q.created_at) })} · {q.appointment_on
                    ? t('mytrips.reqConfirmed', { when: `${dates.day(q.appointment_on)}${q.appointment_time ? `, ${dates.time(q.appointment_time.slice(0, 5))}` : ''}` })
                    : t(REQUEST_WORD[requestStage(q)])}</small>
                <div className="ms-mytrips-actions is-left">
                    {trips.slice(0, 3).map((tr) => (
                        <button key={tr.id} type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => void put(tr.id)}>{t('mytrips.addTo', { name: tr.name })}</button>
                    ))}
                    <button type="button" className={trips.length ? 'ms-mytrips-ghost' : 'ms-mytrips-primary'} disabled={busy} onClick={onNew}>{t('mytrips.newForThis')}</button>
                </div>
                {error && <p className="ms-book-error" role="alert">{t('mytrips.errSave')}</p>}
            </div>
        </div>
    );
}

/** A reservation that fits more than one trip: the traveller chooses. */
function AskTrip({ ask, trips, onDone }: { ask: { booking: Reservation; tripIds: string[] }; trips: Trip[]; onDone: () => void }) {
    const { t, i18n } = useTranslation();
    const [busy, setBusy] = useState(false);
    const b = ask.booking;
    const span = bookingSpan(b);
    const put = async (tripId: string | null) => {
        if (!span) return;
        setBusy(true);
        try {
            const id = tripId ?? (await createTrip({ region: null, starts_on: span.from, ends_on: span.to, name: tripName(null, span.from, span.to, i18n.language, b.details.title || t('mytrips.trip')) })).id;
            if (tripId) {
                const tr = trips.find((x) => x.id === tripId)!;
                const starts_on = span.from < tr.starts_on ? span.from : tr.starts_on;
                const ends_on = span.to > tr.ends_on ? span.to : tr.ends_on;
                if (daysBetween(starts_on, ends_on) <= 60 && (starts_on !== tr.starts_on || ends_on !== tr.ends_on)) await updateTrip(tripId, { starts_on, ends_on });
            }
            await linkBooking(id, b, span.from);
        } finally {
            setBusy(false);
            onDone();
        }
    };
    return (
        <div className="ms-mytrips-check" role="group" aria-label={t('mytrips.askTitle')}>
            <p><b>{t('mytrips.askTitle')}</b> {t('mytrips.askText', { title: b.details.title })}</p>
            <div className="ms-mytrips-actions">
                {ask.tripIds.map((id) => <button key={id} type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => void put(id)}>{trips.find((x) => x.id === id)?.name}</button>)}
                <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => void put(null)}>{t('mytrips.askNew')}</button>
            </div>
        </div>
    );
}

/* ─── /trips/:id ────────────────────────────────────────────────────── */

export function TripPage() {
    const { t, i18n } = useTranslation();
    const { id = '' } = useParams();
    const { user, loading } = useSession();
    const navigate = useNavigate();
    const { data, failed, reload } = useTripsData(Boolean(user));
    const dates = useDates();
    const trip = data?.trips.find((x) => x.id === id) ?? null;
    useTitle(trip?.name ?? t('mytrips.title'));
    const [editing, setEditing] = useState<{ item: TripItem | null; day: string; kind?: ItemKind; preset?: Partial<ItemInput> } | null>(null);
    const [people, setPeople] = useState(false);
    const [hidden, setHidden] = useState<string[]>(() => readHidden(id));
    const [open, setOpen] = useState('');
    const [renaming, setRenaming] = useState(false);
    const [redating, setRedating] = useState(false);
    const [sharing, setSharing] = useState(false);
    const [planning, setPlanning] = useState(false);
    const proposals = useProposals(Boolean(user) && Boolean(id), id);
    const [error, setError] = useState('');

    const items = useMemo(() => data?.items.filter((i) => i.trip_id === id) ?? [], [data, id]);
    const bookings = useMemo(() => new Map((data?.bookings ?? []).map((b) => [b.id, b])), [data]);
    const tl = useMemo(() => (trip ? timeline(trip, items, bookings) : null), [trip, items, bookings]);
    const checks = useMemo(() => (trip && tl ? tripChecks(trip, tl).filter((c) => !hidden.includes(checkKey(c))) : []), [trip, tl, hidden]);
    const hide = (c: Check) => { const next = [...hidden, checkKey(c)]; setHidden(next); writeHidden(id, next); };

    if (!loading && !user) return <Navigate to={`/login?next=${encodeURIComponent(`/trips/${id}`)}`} replace />;
    if (data && !trip) return <Navigate to="/trips" replace />;

    const act = async (fn: () => Promise<unknown>) => {
        setError('');
        try { await fn(); await reload(); } catch { setError(t('mytrips.errSave')); }
    };
    const mine = data && trip ? isMine(trip, data) : true;
    const leave = async () => {
        if (!trip || !data || !await confirmDialog(t('mytrips.leaveAsk'), { confirm: t('mytrips.leave'), cancel: t('book.cancelNo'), danger: true })) return;
        try { await leaveTrip(trip.id, data.me); navigate('/trips'); } catch { setError(t('mytrips.errSave')); }
    };
    const remove = async () => {
        if (!trip || !await confirmDialog(t('mytrips.deleteAsk'), { confirm: t('mytrips.deleteYes'), cancel: t('book.cancelNo'), danger: true })) return;
        try { await deleteTrip(trip.id); navigate('/trips'); } catch { setError(t('mytrips.errSave')); }
    };
    const next = tl ? nextUp(tl, new Date()) : null;
    const outsideSpan = tl?.outside.length ? {
        starts_on: [trip!.starts_on, ...tl.outside.map((e) => e.day)].sort()[0],
        ends_on: [trip!.ends_on, ...tl.outside.map((e) => e.day)].sort().at(-1)!,
    } : null;

    const rel = (day: string) => {
        const n = daysBetween(today(), day);
        return n === 0 ? t('mytrips.today') : n === 1 ? t('mytrips.tomorrow') : n > 1 ? t('mytrips.inDays', { count: n }) : '';
    };
    const status = trip ? (trip.ends_on < today() ? t('mytrips.ended') : trip.starts_on <= today() ? t('mytrips.now') : rel(trip.starts_on)) : '';
    const unlink = (e: Entry) => void (async () => {
        if (await confirmDialog(t('mytrips.unlinkAsk'), { confirm: t('mytrips.unlinkYes'), cancel: t('book.cancelNo') })) await act(() => deleteItem(e.item.id));
    })();
    const actionsFor = (e: Entry) => (
        <>
            {e.source === 'booked' && e.booking && (
                <button type="button" onClick={() => setOpen(open === e.key ? '' : e.key)} aria-expanded={open === e.key}>{open === e.key ? t('mytrips.hideTicket') : t('mytrips.ticket')}</button>
            )}
            {e.source !== 'booked' && <button type="button" onClick={() => setEditing({ item: e.item, day: e.item.on_day ?? trip!.starts_on })}>{t('mytrips.edit')}</button>}
            {e.source === 'booked' && <button type="button" className="is-quiet" onClick={() => unlink(e)}>{t('mytrips.unlink')}</button>}
        </>
    );

    return (
        <main id="main-content" className="ms-book ms-mytrips">
            <Link to="/trips" className="ms-mytrips-back"><IconChevronLeft size={16} /> {t('mytrips.title')}</Link>
            {failed && <p className="ms-book-error" role="alert">{t('mytrips.loadFailed')}</p>}
            {!trip && !failed && <div role="status"><span className="sr-only">{t('book.working')}</span>{[0, 1, 2].map((i) => <div key={i} className="skeleton ms-book-skel" />)}</div>}
            {trip && tl && (
                <>
                    <header className="ms-mytrip-hero">
                        {status && <span className="ms-mytrip-status">{status}</span>}
                        {!mine && <span className="ms-mytrip-status is-shared">{t('mytrips.sharedWithYou')}</span>}
                        {renaming && mine ? (
                            <RenameTrip trip={trip} onDone={(name) => { setRenaming(false); if (name) void act(() => updateTrip(trip.id, { name })); }} />
                        ) : (
                            <h1>{mine ? <button type="button" onClick={() => setRenaming(true)} title={t('mytrips.rename')}>{trip.name}</button> : trip.name}</h1>
                        )}
                        <ul className="ms-mytrip-facts">
                            <li>{dates.range(trip.starts_on, trip.ends_on)}</li>
                            <li>{t('mytrips.days', { count: tripDays(trip).length })}</li>
                            {trip.region && <li><IconMapPin size={15} /> {CITY[trip.region]}</li>}
                        </ul>
                        <div className="ms-mytrips-actions is-left">
                            <button type="button" className="ms-mytrips-primary" onClick={() => setEditing({ item: null, day: tl.days.find((d) => d.day >= today())?.day ?? trip.starts_on })}>+ {t('mytrips.add')}</button>
                            {TRIP_AI_ON && <button type="button" className={`ms-mytrips-ghost ms-planner-open${planning ? ' is-on' : ''}`} onClick={() => setPlanning((v) => !v)} aria-expanded={planning}><IconSparkle size={16} /> {t('planner.openTrip')}</button>}
                            {mine && <button type="button" className="ms-mytrips-ghost" onClick={() => setRedating((v) => !v)} aria-expanded={redating}>{t('mytrips.changeDates')}</button>}
                            {mine && <button type="button" className="ms-mytrips-ghost" onClick={() => setPeople((v) => !v)} aria-expanded={people}>{t('mytrips.people')}</button>}
                            {mine && <button type="button" className={`ms-mytrips-ghost${trip.share_token ? ' is-on' : ''}`} onClick={() => setSharing((v) => !v)} aria-expanded={sharing}>{trip.share_token ? t('mytrips.shareOn') : t('mytrips.share')}</button>}
                        </div>
                        {mine && redating && <Redate trip={trip} onDone={(v) => { setRedating(false); if (v) void act(() => updateTrip(trip.id, v)); }} />}
                        {mine && people && <PeoplePanel trip={trip} />}
                        {mine && sharing && <SharePanel trip={trip} dates={dates} onChanged={() => void reload()} />}
                    </header>
                    {error && <p className="ms-book-error" role="alert">{error}</p>}
                    {TRIP_AI_ON && !planning && !proposals.open && <PendingProposals list={proposals.list} onReview={proposals.review} />}
                    {TRIP_AI_ON && (planning || proposals.open) && (
                        <TripPlanner trip={trip} items={items} bookings={bookings} initial={proposals.open ?? undefined}
                            onClose={() => { setPlanning(false); proposals.close(); }}
                            onApplied={() => { setPlanning(false); proposals.close(); void reload(); }} />
                    )}

                    {next && <NextUp entry={next} dates={dates} when={rel(next.day)} />}
                    {tl.undated.length > 0 && (
                        <section className="ms-mytrip-waiting" aria-label={t('mytrips.waitingTitle')}>
                            <h2>{t('mytrips.waitingTitle')}</h2>
                            <ul>
                                {tl.undated.map((it) => (
                                    <li key={it.id} className="ms-mytrip-entry is-visit is-waiting">
                                        <i aria-hidden="true"><IconClinic size={20} /></i>
                                        <div className="ms-mytrip-what">
                                            <span className="ms-mytrip-eyebrow">{t('mytrips.kind.visit')}<span className="ms-mytrip-time">{t('mytrips.noDateYet')}</span></span>
                                            <b>{it.title}</b>
                                            <small>{t('mytrips.waitingText')}</small>
                                            <span className="ms-mytrip-tags"><em className="is-requested">{t('mytrips.srcRequested')}</em></span>
                                        </div>
                                        <div className="ms-mytrip-do">
                                            <button type="button" onClick={() => setEditing({ item: it, day: trip.starts_on })}>{t('mytrips.setDate')}</button>
                                            {it.provider_id && <Link to={`/providers/${it.provider_id}`} className="ms-mytrip-do-link">{t('mytrips.seeClinic')}</Link>}
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}
                    {checks.map((c) => (
                        <CheckCard key={checkKey(c)} check={c} trip={trip} dates={dates} onHide={() => hide(c)}
                            onEdit={(it) => setEditing({ item: it, day: it.on_day ?? trip.starts_on })}
                            onAdd={(kind, day) => setEditing({ item: null, day, kind })}
                            onUnlink={(e) => unlink(e)} />
                    ))}
                    {!items.some((i) => i.kind === 'visit') && (
                        <div className="ms-mytrips-check">
                            <p><b>{t('mytrips.noVisitTitle')}</b> {t('mytrips.noVisitText')}</p>
                            <div className="ms-mytrips-actions is-left">
                                <button type="button" className="ms-mytrips-ghost" onClick={() => setEditing({ item: null, day: trip.starts_on })}>{t('mytrips.addVisit')}</button>
                                <Link className="ms-mytrips-ghost" to={trip.region ? `/?region=${trip.region}` : '/'}>{t('mytrips.findDoctor')}</Link>
                            </div>
                        </div>
                    )}
                    {outsideSpan && (
                        <div className="ms-mytrips-check">
                            <p><b>{t('mytrips.outsideTitle', { count: tl.outside.length })}</b> {tl.outside.map((e) => `${e.title || t(`mytrips.kind.${e.kind}`)} (${dates.day(e.day)})`).join(', ')}</p>
                            {daysBetween(outsideSpan.starts_on, outsideSpan.ends_on) <= 60 && (
                                <div className="ms-mytrips-actions is-left">
                                    <button type="button" className="ms-mytrips-ghost" onClick={() => void act(() => updateTrip(trip.id, outsideSpan))}>
                                        {t('mytrips.stretch', { range: dates.range(outsideSpan.starts_on, outsideSpan.ends_on) })}
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    <ol className="ms-mytrip-days">
                        {tl.days.map(({ day, entries }, n) => {
                            const stays = entries.filter((e) => e.phase === 'stay');
                            const rows = entries.filter((e) => e.phase !== 'stay');
                            return (
                                <li key={day} className={day === today() ? 'is-today' : day < today() ? 'is-past' : ''}>
                                    <h2>
                                        <span className="ms-mytrip-daytile" aria-hidden="true"><b>{dates.parts(day).d}</b><small>{dates.parts(day).m}</small></span>
                                        <span><small>{t('mytrips.dayN', { n: n + 1 })}{day === today() ? ` · ${t('mytrips.today')}` : ''}</small>{dates.long(day)}</span>
                                    </h2>
                                    <ul>
                                        {rows.map((e) => (
                                            <li key={e.key}>
                                                <EntryCard entry={e} dates={dates} clinicNote={e.item.inquiry_id ? data?.inquiries.find((q) => q.id === e.item.inquiry_id)?.appointment_note : null}>{actionsFor(e)}</EntryCard>
                                                {open === e.key && e.booking && (
                                                    <div className="ms-mytrip-ticket">
                                                        <TripTicket kind={e.booking.kind} reference={e.booking.reference} status={e.booking.status} test={e.booking.is_test} details={e.booking.details}
                                                            paid={(e.booking as Reservation).total === null ? null : Number((e.booking as Reservation).total)}>
                                                            <Link to="/trips?view=bookings">{t('mytrips.manageBooking')}</Link>
                                                        </TripTicket>
                                                    </div>
                                                )}
                                            </li>
                                        ))}
                                        {stays.map((e) => (
                                            <li key={e.key} className="ms-mytrip-staynote"><IconBed size={16} /> {t('mytrips.staying')} <b>{e.title}</b></li>
                                        ))}
                                        {rows.length === 0 && (
                                            <li><button type="button" className="ms-mytrip-free" onClick={() => setEditing({ item: null, day })}>+ {t('mytrips.free')}</button></li>
                                        )}
                                    </ul>
                                </li>
                            );
                        })}
                    </ol>
                    {trip.region && <ThingsToDo region={trip.region} onAdd={(a) => setEditing({ item: null, day: tl.days.find((d) => d.day >= today())?.day ?? trip.starts_on, kind: a.kind, preset: { title: a.name, place: a.place } })} />}
                    {trip.region && <TripMapSection region={trip.region} entries={tl.days.flatMap((d) => d.entries)} />}
                    <div className="ms-mytrip-foot">
                        {mine
                            ? <button type="button" className="ms-mytrip-delete" onClick={() => void remove()}>{t('mytrips.delete')}</button>
                            : <button type="button" className="ms-mytrip-delete" onClick={() => void leave()}>{t('mytrips.leave')}</button>}
                    </div>
                    {editing && (
                        <ItemDialog trip={trip} item={editing.item} day={editing.day} kind={editing.kind} preset={editing.preset} lang={i18n.language}
                            onClose={() => setEditing(null)}
                            onSave={(v) => act(() => (editing.item ? updateItem(editing.item.id, v) : addItem(trip.id, v))).then(() => setEditing(null))}
                            onDelete={editing.item ? () => act(() => deleteItem(editing.item!.id)).then(() => setEditing(null)) : undefined} />
                    )}
                </>
            )}
        </main>
    );
}

/** Who else can edit the trip: invite links the owner sends themself (no e-mail goes out). */
function PeoplePanel({ trip }: { trip: Trip }) {
    const { t } = useTranslation();
    const dates = useDates();
    const [list, setList] = useState<Member[] | null>(null);
    const [label, setLabel] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const [copied, setCopied] = useState('');
    const load = useCallback(() => listMembers(trip.id).then(setList, () => setError(true)), [trip.id]);
    useEffect(() => { void load(); }, [load]);
    const invite = async () => {
        setBusy(true);
        setError(false);
        try { await createInvite(trip.id, label.trim()); setLabel(''); await load(); } catch { setError(true); } finally { setBusy(false); }
    };
    const drop = async (m: Member) => {
        if (!await confirmDialog(m.accepted_at ? t('mytrips.peopleRemoveAsk', { name: m.label || t('mytrips.peopleSomeone') }) : t('mytrips.peopleRevokeAsk'), { confirm: m.accepted_at ? t('mytrips.peopleRemove') : t('mytrips.peopleRevoke'), cancel: t('book.cancelNo'), danger: true })) return;
        try { await removeMember(m.id); await load(); } catch { setError(true); }
    };
    const copy = async (token: string) => {
        try { await navigator.clipboard.writeText(inviteUrl(token)); setCopied(token); setTimeout(() => setCopied(''), 1800); } catch { setError(true); }
    };
    return (
        <div className="ms-mytrips-panel ms-mytrip-people" role="group" aria-label={t('mytrips.people')}>
            <h2>{t('mytrips.peopleTitle')}</h2>
            <p className="ms-mytrips-note is-first">{t('mytrips.peopleText')}</p>
            {list && list.length > 0 && (
                <ul>
                    {list.map((m) => (
                        <li key={m.id}>
                            <div>
                                <b>{m.label || t('mytrips.peopleSomeone')}</b>
                                <small>{m.accepted_at ? t('mytrips.peopleJoined', { date: dates.day(m.accepted_at) }) : t('mytrips.peoplePending')}</small>
                            </div>
                            <div className="ms-mytrips-actions">
                                {m.invite_token && <button type="button" className="ms-mytrips-ghost" onClick={() => void copy(m.invite_token!)}>{copied === m.invite_token ? t('ticket.copied') : t('mytrips.peopleCopy')}</button>}
                                {m.invite_token && 'share' in navigator && <button type="button" className="ms-mytrips-ghost" onClick={() => void navigator.share({ title: trip.name, url: inviteUrl(m.invite_token!) }).catch(() => undefined)}>{t('mytrips.shareSend')}</button>}
                                <button type="button" className="ms-mytrips-ghost is-danger" onClick={() => void drop(m)}>{m.accepted_at ? t('mytrips.peopleRemove') : t('mytrips.peopleRevoke')}</button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            <div className="ms-mytrip-sharelink">
                <input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder={t('mytrips.peopleLabel')} aria-label={t('mytrips.peopleLabel')} />
                <button type="button" className="ms-mytrips-primary" disabled={busy} onClick={() => void invite()}>{busy ? t('book.working') : t('mytrips.peopleInvite')}</button>
            </div>
            {error && <p className="ms-book-error" role="alert">{t('mytrips.errSave')}</p>}
        </div>
    );
}

/** The team's picks for the city, one tap to add to a day. */
function ThingsToDo({ region, onAdd }: { region: RegionId; onAdd: (a: TripActivity) => void }) {
    const { t, i18n } = useTranslation();
    const [list, setList] = useState<TripActivity[]>([]);
    useEffect(() => { listActivities(region).then(setList, () => setList([])); }, [region]);
    if (!list.length) return null;
    const es = i18n.language.startsWith('es');
    return (
        <section className="ms-mytrip-todo" aria-label={t('mytrips.todoTitle', { city: CITY[region] })}>
            <h2>{t('mytrips.todoTitle', { city: CITY[region] })}</h2>
            <p className="ms-mytrips-note">{t('mytrips.todoText')}</p>
            <ul>
                {list.map((a) => {
                    const I = ICON[a.kind];
                    return (
                        <li key={a.id} className={`is-${a.kind}`}>
                            <i aria-hidden="true"><I size={18} /></i>
                            <div>
                                <b>{a.name}</b>
                                <small>{(es ? a.blurb_es : a.blurb_en) || a.place}</small>
                                <span className="ms-mytrip-tags">
                                    <em>{t(`mytrips.kind.${a.kind}`)}</em>
                                    {a.family && <em className="is-booked">{t('mytrips.todoFamily')}</em>}
                                </span>
                            </div>
                            <button type="button" className="ms-mytrips-ghost" onClick={() => onAdd(a)} aria-label={t('mytrips.todoAddAria', { name: a.name })}>+ {t('mytrips.todoAdd')}</button>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

/* ─── /trips/join/:token ────────────────────────────────────────────── */

/** Accepting an invite to edit someone's trip. */
export function JoinTripPage() {
    const { t } = useTranslation();
    const { token = '' } = useParams();
    const { user, loading } = useSession();
    const navigate = useNavigate();
    const dates = useDates();
    const [trip, setTrip] = useState<{ name: string; region: string | null; starts_on: string; ends_on: string } | null | 'loading' | 'failed'>('loading');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    useEffect(() => { previewInvite(token).then(setTrip, () => setTrip('failed')); }, [token]);
    useTitle(t('mytrips.joinTitle'));
    const join = async () => {
        setBusy(true);
        setError(false);
        try { navigate(`/trips/${await acceptInvite(token)}`); } catch { setError(true); setBusy(false); }
    };
    const info = typeof trip === 'object' ? trip : null;
    return (
        <main id="main-content" className="ms-book ms-mytrips">
            {trip === 'loading' && <div className="skeleton ms-book-skel" role="status" />}
            {(trip === null || trip === 'failed') && (
                <div className="ms-mytrips-empty">
                    <img src={TAB_ART.flights} alt="" width={96} height={96} />
                    <h2>{t('mytrips.joinGone')}</h2>
                    <p>{t('mytrips.joinGoneText')}</p>
                </div>
            )}
            {info && (
                <div className="ms-mytrips-empty ms-mytrip-join">
                    <img src={TAB_ART.flights} alt="" width={96} height={96} />
                    <span className="ms-mytrip-status">{t('mytrips.joinTitle')}</span>
                    <h2>{info.name}</h2>
                    <p>{dates.range(info.starts_on, info.ends_on)}</p>
                    <p>{t('mytrips.joinText')}</p>
                    {!loading && !user
                        ? <Link className="ms-book-go" to={`/login?next=${encodeURIComponent(`/trips/join/${token}`)}`}>{t('mytrips.joinSignIn')}</Link>
                        : <button type="button" className="ms-book-go" disabled={busy || loading} onClick={() => void join()}>{busy ? t('book.working') : t('mytrips.joinYes')}</button>}
                    {error && <p className="ms-book-error" role="alert">{t('mytrips.joinFailed')}</p>}
                </div>
            )}
        </main>
    );
}

/** The trip's places on a map, loaded only when asked for (Google bills per map load). */
function TripMapSection({ region, entries }: { region: RegionId; entries: Entry[] }) {
    const { t, i18n } = useTranslation();
    const [places, setPlaces] = useState<Place[] | null>(null);
    const [busy, setBusy] = useState(false);
    const lang = i18n.language.startsWith('es') ? 'es' : 'en';
    const show = async () => {
        setBusy(true);
        try { setPlaces(await tripPlaces(region, entries, lang)); } finally { setBusy(false); }
    };
    const near = places ? hotelToClinic(places)[0] : undefined;
    const km = (n: number) => new Intl.NumberFormat(lang === 'es' ? 'es-MX' : 'en-US', { maximumFractionDigits: 1 }).format(n);
    return (
        <section className="ms-mytrip-mapbox" aria-label={t('mytrips.mapTitle')}>
            {!places ? (
                <button type="button" className="ms-mytrip-mapbtn" disabled={busy} onClick={() => void show()}>
                    <IconMapPin size={18} /> {busy ? t('book.working') : t('mytrips.mapShow')}
                </button>
            ) : (
                <>
                    <TripMap places={places} label={t('mytrips.mapTitle')} />
                    <ul className="ms-mytrip-legend">
                        {(['visit', 'hotel', 'airport', 'border'] as const).filter((k) => places.some((p) => p.kind === k)).map((k) => (
                            <li key={k} className={`is-${k}`}>{t(`mytrips.mapKind.${k}`)}</li>
                        ))}
                    </ul>
                    {near && <p className="ms-mytrips-note">{t('mytrips.mapNear', { hotel: near.hotel, clinic: near.clinic, km: km(near.km) })}</p>}
                    <p className="ms-mytrips-note">{t('mytrips.mapNote')}</p>
                </>
            )}
        </section>
    );
}

/** The read-only link for family: on or off, and whether the doctor's visit shows in full. */
function SharePanel({ trip, dates, onChanged }: { trip: Trip; dates: ReturnType<typeof useDates>; onChanged: () => void }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const [copied, setCopied] = useState(false);
    const [medical, setMedical] = useState(Boolean(trip.share_medical));
    const link = trip.share_token ? shareUrl(trip.share_token) : '';
    const run = async (on: boolean, med: boolean) => {
        setBusy(true);
        setError(false);
        try { await setShare(trip.id, on, med); onChanged(); } catch { setError(true); } finally { setBusy(false); }
    };
    const copy = async () => {
        try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { setError(true); }
    };
    const nativeShare = typeof navigator !== 'undefined' && 'share' in navigator;
    return (
        <div className="ms-mytrips-panel ms-mytrip-share" role="group" aria-label={t('mytrips.share')}>
            <h2>{t('mytrips.shareTitle')}</h2>
            <p className="ms-mytrips-note is-first">{t('mytrips.shareText', { until: dates.day(addDays(trip.ends_on, 7)) })}</p>
            <label className="ms-mytrip-check">
                <input type="checkbox" checked={medical} disabled={busy} onChange={(e) => { setMedical(e.target.checked); if (link) void run(true, e.target.checked); }} />
                <span><b>{t('mytrips.shareMedical')}</b><small>{t('mytrips.shareMedicalHint')}</small></span>
            </label>
            {link ? (
                <>
                    <div className="ms-mytrip-sharelink">
                        <input readOnly value={link} aria-label={t('mytrips.shareLink')} onFocus={(e) => e.target.select()} />
                        <button type="button" className="ms-mytrips-primary" onClick={() => void copy()}>{copied ? t('ticket.copied') : t('mytrips.shareCopy')}</button>
                    </div>
                    <div className="ms-mytrips-actions is-left">
                        {nativeShare && <button type="button" className="ms-mytrips-ghost" onClick={() => void navigator.share({ title: trip.name, url: link }).catch(() => undefined)}>{t('mytrips.shareSend')}</button>}
                        <a className="ms-mytrips-ghost" href={link} target="_blank" rel="noopener noreferrer">{t('mytrips.sharePreview')}</a>
                        <button type="button" className="ms-mytrips-ghost is-danger" disabled={busy} onClick={() => void run(false, medical)}>{t('mytrips.shareStop')}</button>
                    </div>
                </>
            ) : (
                <div className="ms-mytrips-actions is-left">
                    <button type="button" className="ms-mytrips-primary" disabled={busy} onClick={() => void run(true, medical)}>{busy ? t('book.working') : t('mytrips.shareMake')}</button>
                </div>
            )}
            {error && <p className="ms-book-error" role="alert">{t('mytrips.errSave')}</p>}
        </div>
    );
}

/* ─── /share/:token ─────────────────────────────────────────────────── */

/** A trip someone shared: read only, no account, the medical part hidden unless they chose to show it. */
export function SharedTripPage() {
    const { t } = useTranslation();
    const { token = '' } = useParams();
    const dates = useDates();
    const [state, setState] = useState<{ trip: Trip; items: TripItem[]; bookings: Reservation[] } | null | 'loading' | 'failed'>('loading');
    useEffect(() => { loadShared(token).then(setState, () => setState('failed')); }, [token]);
    useEffect(() => {
        // A private link: keep it out of search engines.
        const m = document.createElement('meta');
        m.name = 'robots';
        m.content = 'noindex, nofollow';
        document.head.appendChild(m);
        return () => m.remove();
    }, []);
    const data = typeof state === 'object' ? state : null;
    const tl = useMemo(() => (data ? timeline(data.trip, data.items, new Map(data.bookings.map((b) => [b.id, b]))) : null), [data]);
    useTitle(data?.trip.name ?? t('mytrips.sharedTitle'));
    const next = tl ? nextUp(tl, new Date()) : null;

    return (
        <main id="main-content" className="ms-book ms-mytrips">
            {state === 'loading' && <div role="status"><span className="sr-only">{t('book.working')}</span>{[0, 1, 2].map((i) => <div key={i} className="skeleton ms-book-skel" />)}</div>}
            {(state === null || state === 'failed') && (
                <div className="ms-mytrips-empty">
                    <img src={TAB_ART.flights} alt="" width={96} height={96} />
                    <h2>{state === null ? t('mytrips.sharedGone') : t('mytrips.loadFailed')}</h2>
                    <p>{t('mytrips.sharedGoneText')}</p>
                </div>
            )}
            {data && tl && (
                <>
                    <header className="ms-mytrip-hero">
                        <span className="ms-mytrip-status">{t('mytrips.sharedTitle')}</span>
                        <h1>{data.trip.name}</h1>
                        <ul className="ms-mytrip-facts">
                            <li>{dates.range(data.trip.starts_on, data.trip.ends_on)}</li>
                            <li>{t('mytrips.days', { count: tripDays(data.trip).length })}</li>
                            {data.trip.region && <li><IconMapPin size={15} /> {CITY[data.trip.region]}</li>}
                        </ul>
                    </header>
                    {!data.trip.share_medical && <p className="ms-mytrips-check ms-mytrip-private">{t('mytrips.sharedPrivate')}</p>}
                    {next && <NextUp entry={next} dates={dates} when="" tags={false} />}
                    <ol className="ms-mytrip-days">
                        {tl.days.map(({ day, entries }, n) => {
                            const rows = entries.filter((e) => e.phase !== 'stay');
                            const stays = entries.filter((e) => e.phase === 'stay');
                            return (
                                <li key={day} className={day === today() ? 'is-today' : day < today() ? 'is-past' : ''}>
                                    <h2>
                                        <span className="ms-mytrip-daytile" aria-hidden="true"><b>{dates.parts(day).d}</b><small>{dates.parts(day).m}</small></span>
                                        <span><small>{t('mytrips.dayN', { n: n + 1 })}</small>{dates.long(day)}</span>
                                    </h2>
                                    <ul>
                                        {rows.map((e) => <li key={e.key}><EntryCard entry={e} dates={dates} /></li>)}
                                        {stays.map((e) => <li key={e.key} className="ms-mytrip-staynote"><IconBed size={16} /> {t('mytrips.staying')} <b>{e.title}</b></li>)}
                                        {!rows.length && !stays.length && <li className="ms-mytrip-staynote">{t('mytrips.sharedFree')}</li>}
                                    </ul>
                                </li>
                            );
                        })}
                    </ol>
                    {data.trip.region && <TripMapSection region={data.trip.region} entries={tl.days.flatMap((d) => d.entries)} />}
                    <div className="ms-mytrip-foot ms-mytrip-cta">
                        <p>{t('mytrips.sharedCta')}</p>
                        <Link className="ms-mytrips-primary" to="/">{t('mytrips.findDoctor')}</Link>
                    </div>
                </>
            )}
        </main>
    );
}

const HIDDEN = (id: string) => `ms-trip-hidden:${id}`;
function readHidden(id: string): string[] {
    try { return JSON.parse(localStorage.getItem(HIDDEN(id)) ?? '[]') as string[]; } catch { return []; }
}
function writeHidden(id: string, keys: string[]) {
    try { localStorage.setItem(HIDDEN(id), JSON.stringify(keys.slice(-40))); } catch { /* private window: it just comes back */ }
}

/** One way the trip doesn't fit together, with the fix. A suggestion, never a block. */
function CheckCard({ check: c, trip, dates, onHide, onEdit, onAdd, onUnlink }: {
    check: Check; trip: Trip; dates: ReturnType<typeof useDates>;
    onHide: () => void; onEdit: (item: TripItem) => void; onAdd: (kind: ItemKind, day: string) => void; onUnlink: (e: Entry) => void;
}) {
    const { t } = useTranslation();
    const region = trip.region ?? '';
    const hotels = (from: string, to: string) => `/hotels?${new URLSearchParams({ ...(region ? { region } : {}), checkin: from, checkout: to })}`;
    const flights = `/?tab=flights${region ? `&region=${region}` : ''}`;
    const when = (e: Entry) => `${dates.day(e.day)}${e.time ? `, ${dates.time(e.time)}` : ''}`;
    let title = ''; let text = ''; let actions: ReactNode = null;
    switch (c.id) {
        case 'lateArrival':
            title = t('mytrips.chkLateTitle');
            text = t('mytrips.chkLateText', { lands: `${dates.day(c.leg.leg!.arrive)}, ${dates.time(c.leg.leg!.arrive.slice(11, 16))}`, airport: c.leg.leg!.to, visit: when(c.visit), mins: ['TIJ', 'CJS'].includes(c.leg.leg!.to) ? 60 : 150 });
            actions = <><button type="button" className="ms-mytrips-ghost" onClick={() => onEdit(c.visit.item)}>{t('mytrips.chkMoveVisit')}</button><Link className="ms-mytrips-ghost" to={flights}>{t('mytrips.chkOtherFlight')}</Link></>;
            break;
        case 'leavesEarly':
            title = t('mytrips.chkEarlyTitle');
            text = t('mytrips.chkEarlyText', { leaves: `${dates.day(c.leg.leg!.depart)}, ${dates.time(c.leg.leg!.depart.slice(11, 16))}`, visit: when(c.visit) });
            actions = <><button type="button" className="ms-mytrips-ghost" onClick={() => onEdit(c.visit.item)}>{t('mytrips.chkMoveVisit')}</button><Link className="ms-mytrips-ghost" to={flights}>{t('mytrips.chkOtherFlight')}</Link></>;
            break;
        case 'cancelled':
            title = t('mytrips.chkCancelledTitle', { title: c.entry.title || t(`mytrips.kind.${c.entry.kind}`) });
            text = t('mytrips.chkCancelledText');
            actions = <>
                <Link className="ms-mytrips-ghost" to={c.entry.kind === 'hotel' ? hotels(trip.starts_on, trip.ends_on) : flights}>{c.entry.kind === 'hotel' ? t('ticket.findHotel') : t('mytrips.chkFindFlight')}</Link>
                <button type="button" className="ms-mytrips-ghost" onClick={() => onUnlink(c.entry)}>{t('mytrips.unlink')}</button>
            </>;
            break;
        case 'noHotel':
            title = t('mytrips.chkNoHotelTitle', { count: daysBetween(c.from, c.to) });
            text = t('mytrips.chkNoHotelText', { count: daysBetween(c.from, c.to) });
            actions = <><Link className="ms-mytrips-ghost" to={hotels(c.from, c.to)}>{t('ticket.findHotel')}</Link><button type="button" className="ms-mytrips-ghost" onClick={() => onAdd('hotel', c.from)}>{t('mytrips.chkStayingElsewhere')}</button></>;
            break;
        case 'nights':
            title = t('mytrips.chkNightsTitle', { count: c.count });
            text = t('mytrips.chkNightsText', { from: dates.day(c.from), to: dates.day(c.to) });
            actions = <><Link className="ms-mytrips-ghost" to={hotels(c.from, c.to)}>{t('mytrips.chkFindForNights')}</Link><button type="button" className="ms-mytrips-ghost" onClick={() => onAdd('hotel', c.from)}>{t('mytrips.chkStayingElsewhere')}</button></>;
            break;
        case 'noReturn':
            title = t('mytrips.chkNoReturnTitle');
            text = t('mytrips.chkNoReturnText', { airport: c.leg.leg!.to });
            actions = <><Link className="ms-mytrips-ghost" to={flights}>{t('mytrips.chkFindFlight')}</Link><button type="button" className="ms-mytrips-ghost" onClick={() => onAdd('flight', trip.ends_on)}>{t('mytrips.chkBookedElsewhere')}</button></>;
            break;
    }
    const serious = c.id === 'lateArrival' || c.id === 'leavesEarly' || c.id === 'cancelled';
    return (
        <div className={`ms-mytrips-check${serious ? ' is-serious' : ''}`} role={serious ? 'alert' : undefined}>
            <button type="button" className="ms-mytrips-check-hide" onClick={onHide} aria-label={t('mytrips.chkHide')} title={t('mytrips.chkHide')}>×</button>
            <p><b>{title}</b> {text}</p>
            <div className="ms-mytrips-actions is-left">{actions}</div>
        </div>
    );
}

function useEntryText(e: Entry) {
    const { t } = useTranslation();
    const label = e.phase === 'in' ? t('mytrips.checkIn') : e.phase === 'out' ? t('mytrips.checkOut') : t(`mytrips.kind.${e.kind}`);
    const source = e.source === 'booked' ? t('mytrips.srcBooked') : e.source === 'requested' ? t('mytrips.srcRequested') : e.source === 'confirmed' ? t('mytrips.srcConfirmed') : t('mytrips.srcManual');
    return { label, source, title: e.title || t(`mytrips.kind.${e.kind}`), t };
}

function Tags({ entry: e, source }: { entry: Entry; source: string }) {
    const { t } = useTranslation();
    return (
        <span className="ms-mytrip-tags">
            <em className={`is-${e.source}`}>{source}</em>
            {e.item.proposal_id && <em className="is-ai">{t('planner.fromPlan')}</em>}
            {e.cancelled && <em className="is-cancelled">{t('ticket.cancelled')}</em>}
            {e.test && <em>{t('ticket.test')}</em>}
        </span>
    );
}

/** The next thing to do, as the page's hero card: a date tile, what, when and where. */
function NextUp({ entry: e, dates, when, tags = true }: { entry: Entry; dates: ReturnType<typeof useDates>; when: string; tags?: boolean }) {
    const { label, source, title, t } = useEntryText(e);
    const I = ICON[e.kind];
    const p = dates.parts(e.day);
    return (
        <section className={`ms-mytrip-next is-${e.kind}`} aria-label={t('mytrips.nextUp')}>
            <span className="ms-mytrip-next-date" aria-hidden="true"><small>{p.wd}</small><b>{p.d}</b><small>{p.m}</small></span>
            <div className="ms-mytrip-next-body">
                <span className="ms-mytrip-next-eyebrow">{[t('mytrips.nextUp'), when].filter(Boolean).join(' · ')}</span>
                <b>{title}</b>
                <small>{[label, e.time ? dates.time(e.time) : '', e.place].filter(Boolean).join(' · ')}</small>
                {tags && <Tags entry={e} source={source} />}
            </div>
            <i aria-hidden="true"><I size={30} /></i>
        </section>
    );
}

/** One thing on a day: a card with its kind, time, title, place and what can be done. */
function EntryCard({ entry: e, dates, children, clinicNote }: { entry: Entry; dates: ReturnType<typeof useDates>; children?: ReactNode; clinicNote?: string | null }) {
    const { label, source, title } = useEntryText(e);
    const I = ICON[e.kind];
    return (
        <div className={`ms-mytrip-entry is-${e.kind}${e.cancelled ? ' is-cancelled' : ''}`}>
            <i aria-hidden="true"><I size={20} /></i>
            <div className="ms-mytrip-what">
                <span className="ms-mytrip-eyebrow">{label}{e.time && <span className="ms-mytrip-time">{dates.time(e.time)}</span>}</span>
                <b>{title}</b>
                {(e.place || e.confirmation) && <small>{[e.place, e.confirmation && `#${e.confirmation}`].filter(Boolean).join(' · ')}</small>}
                {e.notes && <small className="ms-mytrip-notes">{e.notes}</small>}
                {clinicNote && <small className="ms-mytrip-clinicnote">{clinicNote}</small>}
                {children !== undefined && <Tags entry={e} source={source} />}
            </div>
            {children && <div className="ms-mytrip-do">{children}</div>}
        </div>
    );
}

function RenameTrip({ trip, onDone }: { trip: Trip; onDone: (name: string | null) => void }) {
    const { t } = useTranslation();
    const [name, setName] = useState(trip.name);
    const ref = useRef<HTMLInputElement>(null);
    useEffect(() => { ref.current?.select(); }, []);
    const done = () => onDone(name.trim() && name.trim() !== trip.name ? name.trim().slice(0, 80) : null);
    return (
        <form className="ms-mytrip-rename" onSubmit={(e) => { e.preventDefault(); done(); }}>
            <input ref={ref} value={name} maxLength={80} aria-label={t('mytrips.rename')} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') onDone(null); }} />
            <button type="submit" className="ms-mytrips-primary">{t('mytrips.save')}</button>
        </form>
    );
}

function Redate({ trip, onDone }: { trip: Trip; onDone: (v: { starts_on: string; ends_on: string } | null) => void }) {
    const { t } = useTranslation();
    const [d, setD] = useState({ checkin: trip.starts_on, checkout: trip.ends_on });
    const [error, setError] = useState('');
    const save = () => {
        const ends = d.checkout || d.checkin;
        if (!d.checkin) { setError(t('mytrips.errDates')); return; }
        if (daysBetween(d.checkin, ends) > 60) { setError(t('mytrips.errLong')); return; }
        onDone({ starts_on: d.checkin, ends_on: ends });
    };
    return (
        <div className="ms-mytrips-panel">
            <div className="ms-mytrips-dates ms-hotels-datebar"><StayDates kind="plan" idPrefix="redate" checkin={d.checkin} checkout={d.checkout} onChange={setD} /></div>
            <p className="ms-mytrips-note">{t('mytrips.redateNote')}</p>
            {error && <p className="ms-book-error" role="alert">{error}</p>}
            <div className="ms-mytrips-actions">
                <button type="button" className="ms-mytrips-ghost" onClick={() => onDone(null)}>{t('mytrips.cancel')}</button>
                <button type="button" className="ms-mytrips-primary" onClick={save}>{t('mytrips.save')}</button>
            </div>
        </div>
    );
}

const TIMES = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`);

/** Adding or changing a typed-in item, in a dialog. */
function ItemDialog({ trip, item, day, kind, preset, lang, onClose, onSave, onDelete }: {
    trip: Trip; item: TripItem | null; day: string; kind?: ItemKind; preset?: Partial<ItemInput>; lang: string;
    onClose: () => void; onSave: (v: ItemInput) => Promise<void>; onDelete?: () => Promise<void>;
}) {
    const { t } = useTranslation();
    const ref = useRef<HTMLDialogElement>(null);
    const dates = useDates();
    const [v, setV] = useState<ItemInput>(() => ({
        kind: item?.kind ?? kind ?? 'visit', on_day: item ? item.on_day : day, at_time: item?.at_time?.slice(0, 5) ?? null,
        until_day: item?.until_day ?? null, until_time: item?.until_time?.slice(0, 5) ?? null,
        title: item?.title ?? '', place: item?.place ?? '', confirmation: item?.confirmation ?? '', notes: item?.notes ?? '',
        ...(item ? {} : preset),
    }));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => { ref.current?.showModal(); }, []);
    // A day either side of the trip, so the night before or the way home fits.
    const days = tripDays({ starts_on: addDays(trip.starts_on, -1), ends_on: addDays(trip.ends_on, 1) });
    const set = (patch: Partial<ItemInput>) => setV((x) => ({ ...x, ...patch }));
    // A request to a clinic keeps its kind and may stay without a date; anything else needs a day.
    const requested = item?.source === 'requested';
    // A date the clinic confirmed is the clinic's: it can't be moved here (the database would put it back anyway).
    const confirmed = item?.source === 'confirmed';
    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!v.title.trim()) { setError(t('mytrips.errTitle')); return; }
        if (!v.on_day && !requested) { setError(t('mytrips.errDay')); return; }
        if (v.until_day && v.on_day && v.until_day < v.on_day) { setError(t('mytrips.errUntil')); return; }
        setBusy(true);
        await onSave({ ...v, title: v.title.trim(), place: v.place.trim(), confirmation: v.confirmation.trim(), notes: v.notes.trim(), until_day: v.kind === 'hotel' ? v.until_day : null, until_time: v.kind === 'hotel' ? v.until_time : null });
        setBusy(false);
    };
    const daySelect = (value: string, onChange: (d: string) => void, label: string, empty?: string) => (
        <label>{label}
            <Select value={value} onChange={onChange} aria-label={label}>
                {empty !== undefined && <option value="">{empty}</option>}
                {days.map((d) => <option key={d} value={d}>{dates.day(d)}</option>)}
            </Select>
        </label>
    );
    const timeSelect = (value: string | null, onChange: (x: string | null) => void, label: string) => (
        <label>{label}
            <Select value={value ?? ''} onChange={(x) => onChange(x || null)} aria-label={label}>
                <option value="">{t('mytrips.noTime')}</option>
                {TIMES.map((x) => <option key={x} value={x}>{dates.time(x)}</option>)}
            </Select>
        </label>
    );
    return (
        <dialog ref={ref} className="ms-mytrip-dialog" onClose={onClose} lang={lang}>
            <form onSubmit={(e) => void submit(e)}>
                <h2>{item ? t('mytrips.editTitle') : t('mytrips.addTitle')}</h2>
                {!requested && !confirmed && <fieldset className="ms-mytrip-kinds">
                    <legend className="sr-only">{t('mytrips.whatKind')}</legend>
                    {MANUAL_KINDS.map((k) => {
                        const I = ICON[k];
                        return (
                            <label key={k} className={v.kind === k ? 'is-on' : ''}>
                                <input type="radio" name="kind" value={k} checked={v.kind === k} onChange={() => set({ kind: k })} className="sr-only" />
                                <I size={18} /><span>{t(`mytrips.kind.${k}`)}</span>
                            </label>
                        );
                    })}
                </fieldset>}
                <div className="ms-book-fields">
                    <label className="is-wide">{t(`mytrips.titleFor.${v.kind}`)}
                        <input value={v.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} placeholder={t(`mytrips.titleHint.${v.kind}`)} aria-invalid={Boolean(error && !v.title.trim())} />
                    </label>
                    {confirmed ? (
                        <p className="ms-mytrip-locked is-wide"><b>{t('mytrips.srcConfirmed')}:</b> {v.on_day ? dates.day(v.on_day) : ''}{v.at_time ? `, ${dates.time(v.at_time)}` : ''}</p>
                    ) : (
                        <>
                            {daySelect(v.on_day ?? '', (d) => set({ on_day: d || null }), v.kind === 'hotel' ? t('mytrips.checkIn') : t('mytrips.day'), requested ? t('mytrips.noDateYet') : undefined)}
                            {timeSelect(v.at_time, (x) => set({ at_time: x }), t('mytrips.time'))}
                        </>
                    )}
                    {v.kind === 'hotel' && daySelect(v.until_day ?? '', (d) => set({ until_day: d || null }), t('mytrips.checkOut'), t('mytrips.noDay'))}
                    <label className="is-wide">{t('mytrips.place')}
                        <input value={v.place} maxLength={200} onChange={(e) => set({ place: e.target.value })} placeholder={t('mytrips.placeHint')} />
                    </label>
                    <label>{t('mytrips.confirmation')}
                        <input value={v.confirmation} maxLength={60} onChange={(e) => set({ confirmation: e.target.value })} />
                    </label>
                    <label className="is-wide">{t('mytrips.notes')}
                        <textarea value={v.notes} maxLength={1000} rows={3} onChange={(e) => set({ notes: e.target.value })} />
                    </label>
                </div>
                {v.kind === 'visit' && <p className="ms-mytrips-note">{confirmed ? t('mytrips.confirmedNote') : requested ? t('mytrips.requestNote') : t('mytrips.visitNote')}</p>}
                {error && <p className="ms-book-error" role="alert">{error}</p>}
                <div className="ms-mytrips-actions">
                    {onDelete && <button type="button" className="ms-mytrips-ghost is-danger is-start" disabled={busy} onClick={() => void onDelete()}>{t('mytrips.remove')}</button>}
                    <button type="button" className="ms-mytrips-ghost" onClick={() => ref.current?.close()}>{t('mytrips.cancel')}</button>
                    <button type="submit" className="ms-mytrips-primary" disabled={busy}>{busy ? t('book.working') : t('mytrips.save')}</button>
                </div>
            </form>
        </dialog>
    );
}
