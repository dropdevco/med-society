import { useMemo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { track } from '../lib/posthog';
import { StayDates } from '../components/hotels/StayDates';
import { GuestsPicker } from '../components/hotels/GuestsPicker';
import { useTranslation } from 'react-i18next';
import { listHotels } from '../lib/hotelRead';
import { bookingHref, isAffiliateLink, validOccupancy, validStay } from '../utils/hotelLinks';
import { isRegionId, readLastRegion } from '../utils/region';
import { loadPaymentForm, PENDING_KEY, readPending, roomsQuery, savePending, type Pending } from '../utils/hotelBooking';
import type { Occupancy } from '../utils/hotelLinks';
import type { Hotel } from '../types/hotel';
import { PhotoViewer } from '../components/hotels/PhotoViewer';
import { TripSaved } from '../components/travel/TripSaved';
import { TripTicket } from '../components/travel/TripTicket';
import { recordBooking, type Recorded } from '../utils/trips';
import { AMENITY_GROUPS, amenitiesOf } from '../utils/hotelAmenities';
import { usd } from '../utils/money';
import { placePhotoProxyState, placePhotoUrl, subscribePlacePhotoProxy } from '../utils/placePhoto';

interface Room { offerId: string; name: string; board: string; payNow: number; atHotel: number; total: number; refundable: boolean; freeCancelUntil: string | null }
interface RoomType { key: string; name: string; photos: string[]; beds: string; sleeps: number | null; options: Room[] }
interface Prebook { prebookId: string; transactionId: string; secretKey: string; payNow: number; atHotel: number; total: number; refundable: boolean; freeCancelUntil: string | null; changed: boolean }

function useMoney() {
    const { i18n } = useTranslation();
    const lang = i18n.language.startsWith('es') ? 'es-US' : 'en-US';
    return {
        money: (n: number) => usd(n, lang),
        when: (iso: string) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)),
        day: (d: string) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`)),
    };
}

/** Nothing here should be indexed: it is a test checkout. */
function useBookingHead(title: string) {
    useEffect(() => {
        const prev = document.title;
        document.title = `${title} | MedSociety`;
        const meta = document.createElement('meta');
        meta.name = 'robots';
        meta.content = 'noindex';
        document.head.appendChild(meta);
        return () => { document.title = prev; meta.remove(); };
    }, [title]);
}

const post = (body: unknown) => fetch('/api/hotel-book', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json()) as Promise<Record<string, unknown> & { ok: boolean; error?: string }>;

/**
 * /hotels/book?hotel=&region=&side=&checkin=&checkout=&adults=&children=&rooms=
 * A test booking through LiteAPI's sandbox: choose a room, say who is staying,
 * pay with the test card. Only reachable when VITE_HOTEL_BOOKING=on.
 */
export function HotelBookPage() {
    const { t, i18n } = useTranslation();
    const { money, when, day } = useMoney();
    const [params, setParams] = useSearchParams();
    const id = params.get('hotel') ?? '';
    const fromUrl = params.get('region');
    const region = isRegionId(fromUrl) ? fromUrl : readLastRegion();
    const side = params.get('side') === 'us' ? 'us' : 'mx';
    const stay = validStay(params.get('checkin'), params.get('checkout'));
    const guests = validOccupancy(params.get('adults'), params.get('children'), params.get('rooms'));
    useBookingHead(t('book.title'));

    const [hotel, setHotel] = useState<Hotel | null>(null);
    const [found, setFound] = useState<{ query: string; rooms: RoomType[]; unmatched: boolean } | null>(null);
    const [photos, setPhotos] = useState<string[]>([]);
    const [noPhotos, setNoPhotos] = useState('');
    const [viewing, setViewing] = useState<{ title: string; photos: string[] } | null>(null);
    const [room, setRoom] = useState<Room | null>(null);
    const [holder, setHolder] = useState({ firstName: '', lastName: '', email: '', phone: '' });
    const [prebook, setPrebook] = useState<Prebook | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const query = stay ? roomsQuery({ hotel: id, ...stay, ...guests }) : '';
    // Rooms for another stay are never shown beside this one's.
    const rooms = found?.query === query ? found.rooms : null;
    const unmatched = found?.query === query && found.unmatched;

    const [draft, setDraft] = useState({ checkin: stay?.checkin ?? '', checkout: stay?.checkout ?? '' });
    const setStay = (next: { checkin: string; checkout: string }) => {
        setDraft(next);
        const ok = validStay(next.checkin, next.checkout);
        const p = new URLSearchParams(params);
        if (ok) { p.set('checkin', ok.checkin); p.set('checkout', ok.checkout); } else { p.delete('checkin'); p.delete('checkout'); }
        setParams(p, { replace: true });
    };
    const setGuests = (g: Occupancy) => {
        const p = new URLSearchParams(params);
        p.set('adults', String(g.adults)); p.set('children', String(g.children)); p.set('rooms', String(g.rooms));
        setParams(p, { replace: true });
    };

    useEffect(() => {
        let live = true;
        listHotels(region, side === 'us' ? 'US' : 'MX')
            .then((rows) => { if (live) setHotel(rows.find((h) => h.id === id) ?? null); })
            .catch(() => { /* the name is missing; the rooms still work */ });
        return () => { live = false; };
    }, [id, region, side]);

    // Photos do not depend on the stay: asked once, shared at the edge for a day.
    useEffect(() => {
        if (!id) return;
        const abort = new AbortController();
        fetch(`/api/hotel-book?${new URLSearchParams({ photos: id })}`, { signal: abort.signal })
            .then((r) => r.json())
            .then((b: { photos?: string[] }) => { setPhotos(b.photos ?? []); if (!b.photos?.length) setNoPhotos(id); })
            .catch(() => { /* the page works without photos */ });
        return () => abort.abort();
    }, [id]);

    // Rooms are only asked for once there are dates. A short wait, so picking dates does not fire twice.
    useEffect(() => {
        if (!query) return;
        const abort = new AbortController();
        const wait = setTimeout(() => {
            fetch(`/api/hotel-book?${query}`, { signal: abort.signal })
                .then((r) => r.json())
                .then((b: { ok: boolean; rooms?: RoomType[]; unmatched?: boolean }) => setFound({ query, rooms: b.ok ? b.rooms ?? [] : [], unmatched: Boolean(b.unmatched) }))
                .catch(() => { if (!abort.signal.aborted) setFound({ query, rooms: [], unmatched: false }); });
        }, 300);
        return () => { clearTimeout(wait); abort.abort(); };
    }, [query]);

    // No room to sell is a lead (docs/travel-booking.md): recorded once per stay asked.
    const noted = useRef('');
    useEffect(() => {
        if (!rooms || rooms.length > 0 || noted.current === query) return;
        noted.current = query;
        track('hotel_no_rooms', { hotel_id: id, region, reason: unmatched ? 'not_in_liteapi' : 'no_rates', nights: stay ? Math.round((Date.parse(stay.checkout) - Date.parse(stay.checkin)) / 864e5) : 0 });
    }, [rooms, unmatched, query, id, region, stay]);

    // The payment form is drawn into #ms-pay by LiteAPI's script, once.
    const mounted = useRef('');
    useEffect(() => {
        if (!prebook || mounted.current === prebook.prebookId) return;
        mounted.current = prebook.prebookId;
        loadPaymentForm({
            secretKey: prebook.secretKey,
            target: '#ms-pay',
            returnUrl: `${window.location.origin}/hotels/book/done?prebookId=${encodeURIComponent(prebook.prebookId)}`,
        }).catch(() => setError(t('book.errPay')));
    }, [prebook, t]);

    const toPayment = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!room || !stay || busy) return;
        setBusy(true);
        setError('');
        try {
            const b = await post({ action: 'prebook', hotel: id, offerId: room.offerId });
            if (!b.ok) { setError(t(b.error === 'room_gone' ? 'book.errRoomGone' : 'book.errGeneric')); return; }
            const p = b as unknown as Prebook;
            const pending: Pending = {
                prebookId: p.prebookId, transactionId: p.transactionId, rooms: guests.rooms, holder,
                hotelName: hotel?.name ?? '', roomName: room.name, checkin: stay.checkin, checkout: stay.checkout,
                payNow: p.payNow, atHotel: p.atHotel, freeCancelUntil: p.freeCancelUntil,
                back: `/hotels?region=${region}${side === 'us' ? '&side=us' : ''}`,
                email: holder.email,
                address: hotel?.address ?? undefined,
                board: room ? board(room.board) : undefined,
                photo: photos[0],
                guests: guests.adults + guests.children,
            };
            // Kept in this tab only: the payment step leaves the page and comes back.
            if (!savePending(pending)) { setError(t('book.errStorage')); return; }
            setPrebook(p);
        } catch {
            setError(t('book.errGeneric'));
        } finally {
            setBusy(false);
        }
    };

    const field = (name: keyof typeof holder, type: string, auto: string) => (
        <label>
            <span>{t(`book.${name}`)}</span>
            <input type={type} autoComplete={auto} required maxLength={name === 'email' ? 120 : 60} value={holder[name]} disabled={Boolean(prebook)}
                onChange={(e) => setHolder({ ...holder, [name]: e.target.value })} />
        </label>
    );

    const has = new Set(hotel ? amenitiesOf(hotel) : []);
    const external = hotel ? bookingHref(hotel, { lang: i18n.language, checkin: stay?.checkin, checkout: stay?.checkout, guests }) : null;
    // A hotel the supplier does not have still gets its Google cover photo (licensed, through our proxy, nothing stored).
    const proxyReady = useSyncExternalStore(subscribePlacePhotoProxy, placePhotoProxyState, placePhotoProxyState);
    const [coverFailed, setCoverFailed] = useState(false);
    const cover = noPhotos === id && proxyReady && hotel?.google_place_id && !coverFailed ? placePhotoUrl(hotel.google_place_id, 800) : null;
    const onBooking = () => track('hotel_outbound_click', { hotel_id: id, hotel_name: hotel?.name, region, surface: 'book_page', side, affiliate: isAffiliateLink(external), dated: Boolean(stay) });
    const back = `/hotels?region=${region}${side === 'us' ? '&side=us' : ''}${query ? `&${new URLSearchParams([...new URLSearchParams(query)].filter(([k]) => k !== 'hotel'))}` : ''}`;
    const shown = prebook ?? room;
    const nights = stay ? Math.round((Date.parse(stay.checkout) - Date.parse(stay.checkin)) / 864e5) : 0;
    const step = prebook ? 3 : room ? 2 : 1;
    const board = (b: string) => (b === 'Room Only' ? t('book.roomOnly') : b);
    const cancelLine = (r: { freeCancelUntil: string | null }) => (r.freeCancelUntil
        ? <span className="ms-book-free">{t('book.freeUntil', { when: when(r.freeCancelUntil) })}</span>
        : <span>{t('book.nonRefundable')}</span>);
    // Choosing moves on a step; bring the new step into view.
    const choose = (r: Room | null) => { setRoom(r); setError(''); window.scrollTo({ top: 0, behavior: 'smooth' }); };

    return (
        <main id="main-content" className="ms-book">
            <p className="ms-book-test">{t('book.testBanner')}</p>
            <p><Link to={back}>{t('book.back')}</Link></p>
            <h1>{hotel?.name ?? t('book.title')}</h1>
            {stay && <p className="ms-book-sub">{day(stay.checkin)} – {day(stay.checkout)} · {t('hotels.adults', { count: guests.adults })}{guests.children ? ` · ${t('hotels.children', { count: guests.children })}` : ''} · {t('hotels.rooms', { count: guests.rooms })}</p>}

            {step === 1 && photos.length > 0 && (
                <div className={`ms-book-mosaic${photos.length < 5 ? ' ms-book-mosaic--one' : ''}`}>
                    {photos.slice(0, photos.length < 5 ? 1 : 5).map((src, i) => (
                        <button key={src} type="button" onClick={() => setViewing({ title: hotel?.name ?? '', photos: [...photos.slice(i), ...photos.slice(0, i)] })}
                            aria-label={t('book.photoOf', { n: i + 1, name: hotel?.name ?? '' })}>
                            <img src={src} alt="" decoding="async" />
                        </button>
                    ))}
                    <button type="button" className="ms-book-allphotos" onClick={() => setViewing({ title: hotel?.name ?? '', photos })}>
                        {t('book.seePhotos', { count: photos.length })}
                    </button>
                </div>
            )}
            {step === 1 && cover && (
                <figure className="ms-book-cover">
                    <img src={cover} alt={t('book.photoOf', { n: 1, name: hotel?.name ?? '' })} decoding="async" onError={() => setCoverFailed(true)} />
                    <figcaption>{t('book.googlePhoto')}</figcaption>
                </figure>
            )}
            {viewing && <PhotoViewer title={viewing.title} photos={viewing.photos} onClose={() => setViewing(null)} />}

            {step === 1 && has.size > 0 && (
                <details className="ms-book-has">
                    <summary>
                        <b>{t('book.hotelHas')}</b>
                        <span>{[...has].slice(0, 5).map((a) => t(`hotels.amenity.${a}`)).join(' · ')}</span>
                    </summary>
                    <div>
                        {AMENITY_GROUPS.map((g) => ({ id: g.id, keys: g.keys.filter((k) => has.has(k)) })).filter((g) => g.keys.length > 0).map((g) => (
                            <section key={g.id}>
                                <h2>{t(`book.group_${g.id}`)}</h2>
                                <ul>{g.keys.map((k) => <li key={k}>{t(`hotels.amenity.${k}`)}</li>)}</ul>
                            </section>
                        ))}
                    </div>
                    <p>{t('hotels.amenityNote')}</p>
                </details>
            )}

            {step === 1 && (
                <div className="ms-book-when">
                    {!stay && <p><b>{t('book.pickDates')}</b></p>}
                    <div className="ms-book-whenrow">
                        <div className="ms-hotels-datebar"><StayDates idPrefix="book" checkin={draft.checkin} checkout={draft.checkout} onChange={setStay} /></div>
                        <GuestsPicker value={guests} onChange={setGuests} />
                    </div>
                    {/* The empty-rooms notice below has its own button, so this one steps aside. */}
                    {external && hotel?.booking_url && rooms?.length !== 0 && (
                        <a className="ms-book-also" href={external} onClick={onBooking} target="_blank" rel={isAffiliateLink(external) ? 'sponsored noopener noreferrer' : 'noopener noreferrer'}>
                            <span>{t('book.alsoOnBooking')}</span>
                            <span aria-hidden="true">↗</span>
                        </a>
                    )}
                </div>
            )}

            {stay && (
                <ol className="ms-book-steps">
                    {(['stepRoom', 'stepDetails', 'stepPay'] as const).map((k, i) => (
                        <li key={k} className={step === i + 1 ? 'on' : step > i + 1 ? 'done' : ''} aria-current={step === i + 1 ? 'step' : undefined}>
                            <b>{i + 1}</b> {t(`book.${k}`)}
                        </li>
                    ))}
                </ol>
            )}

            {stay && !room && (
                <section aria-labelledby="book-rooms">
                    <h2 id="book-rooms">{t('book.chooseRoom')}</h2>
                    {rooms === null && (
                        <div role="status">
                            <span className="sr-only">{t('book.loadingRooms')}</span>
                            {[0, 1, 2].map((i) => <div key={i} className="skeleton ms-book-skel" />)}
                        </div>
                    )}
                    {rooms?.length === 0 && (
                        <div className="ms-book-none" role="status">
                            <p>{t(unmatched ? 'book.notHere' : 'book.noRooms')}</p>
                            {external && (
                                <a className="ms-book-go" href={external} onClick={onBooking} target="_blank" rel={isAffiliateLink(external) ? 'sponsored noopener noreferrer' : 'noopener noreferrer'}>
                                    {t('book.onBookingButton')}
                                </a>
                            )}
                        </div>
                    )}
                    <ul className="ms-book-rooms">
                        {rooms?.map((type) => (
                            <li key={type.key} className="ms-book-room">
                                <div className="ms-book-roomhead">
                                    {type.photos.length > 0 && (
                                        <button type="button" className="ms-book-thumb" onClick={() => setViewing({ title: type.name, photos: type.photos })}
                                            aria-label={`${t('book.seePhotos', { count: type.photos.length })}: ${type.name}`}>
                                            <img src={type.photos[0]} alt="" loading="lazy" decoding="async" />
                                            <span>{t('book.photoCount', { count: type.photos.length })}</span>
                                        </button>
                                    )}
                                    <div>
                                        <h3>{type.name}</h3>
                                        <p>{[type.beds, type.sleeps ? t('book.sleeps', { count: type.sleeps }) : ''].filter(Boolean).join(' · ')}</p>
                                    </div>
                                </div>
                                <ul>
                                    {type.options.map((r) => (
                                        <li key={r.offerId}>
                                            <p>
                                                <b>{board(r.board)}</b>
                                                {cancelLine(r)}
                                            </p>
                                            <p className="ms-book-amount">
                                                <b>{money(r.total)}</b>
                                                <span>{t('book.forNights', { count: nights })}</span>
                                            </p>
                                            <button type="button" onClick={() => choose(r)} aria-label={`${t('book.select')}: ${type.name}, ${board(r.board)}, ${money(r.total)}`}>
                                                {t('book.select')}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {room && shown && (
                <section className="ms-book-summary" aria-label={t('book.yourRoom')}>
                    <div>
                        <h2>{room.name}</h2>
                        <p>{board(room.board)} · {cancelLine(shown)}</p>
                        {!prebook && <button type="button" className="ms-book-change" onClick={() => choose(null)}>{t('book.changeRoom')}</button>}
                    </div>
                    <div className="ms-book-amount">
                        <b>{money(shown.total)}</b>
                        <span>{t('book.forNights', { count: nights })}</span>
                        <span>{t('book.payNow', { amount: money(shown.payNow) })}</span>
                        {shown.atHotel > 0 && <span>{t('book.atHotel', { amount: money(shown.atHotel) })}</span>}
                    </div>
                    {prebook?.changed && <p role="alert" className="ms-book-error">{t('book.changed')}</p>}
                </section>
            )}

            {room && (
                <form className="ms-book-form" onSubmit={toPayment}>
                    <h2>{t('book.whoIsStaying')}</h2>
                    <div className="ms-book-fields">
                        {field('firstName', 'text', 'given-name')}
                        {field('lastName', 'text', 'family-name')}
                        {field('email', 'email', 'email')}
                        {field('phone', 'tel', 'tel')}
                    </div>
                    {!prebook && <button type="submit" className="ms-book-go" disabled={busy}>{busy ? t('book.working') : t('book.toPayment')}</button>}
                </form>
            )}

            {error && <p className="ms-book-error" role="alert">{error}</p>}

            {prebook && (
                <section aria-labelledby="book-pay">
                    <h2 id="book-pay">{t('book.payment')}</h2>
                    <p>{t('book.testCard')}</p>
                    <div id="ms-pay" />
                </section>
            )}

        </main>
    );
}

interface Done { bookingId: string; status: string; confirmation?: string | null; paid: number; cancelToken: string }
interface Cancelled { status: string; refund: number; fee: number }

/**
 * /hotels/book/done: where the payment form sends the guest back. Books once for
 * the pending prebook, shows the confirmation, and lets it be cancelled.
 */
export function HotelBookDonePage() {
    const { t, i18n } = useTranslation();
    const { money, when } = useMoney();
    const [params] = useSearchParams();
    useBookingHead(t('book.doneTitle'));
    // The payment step comes back to wherever the page was scrolled: start at the top.
    useEffect(() => { window.scrollTo(0, 0); }, []);

    const [pending, setPending] = useState<Pending | null>(() => {
        const p = readPending();
        return p && p.prebookId === params.get('prebookId') ? p : null;
    });
    const [done, setDone] = useState<Done | null>(() => (pending?.done as Done | undefined) ?? null);
    const [cancelled, setCancelled] = useState<Cancelled | null>(() => (pending?.cancelled as Cancelled | undefined) ?? null);
    const [error, setError] = useState('');
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState(false);

    // The payment step comes back with its own secrets in the address: take them out, so they are not kept in history or read by analytics.
    useEffect(() => {
        const url = new URL(window.location.href);
        const extra = [...url.searchParams.keys()].filter((k) => k !== 'prebookId');
        if (!extra.length) return;
        extra.forEach((k) => url.searchParams.delete(k));
        window.history.replaceState(window.history.state, '', url);
    }, []);

    /** Once booked, the guest's details are dropped from the tab. */
    const keep = (next: Pending) => { savePending(next); setPending(next); };

    const sent = useRef(false);
    useEffect(() => {
        if (!pending || done || sent.current || !pending.holder) return;
        sent.current = true;
        post({ action: 'book', prebookId: pending.prebookId, transactionId: pending.transactionId, rooms: pending.rooms, holder: pending.holder })
            .then((b) => {
                if (!b.ok) { setError(t(b.error === 'already_sent' ? 'book.errAlready' : 'book.errNotBooked')); return; }
                const result = b as unknown as Done;
                setDone(result);
                keep({ ...pending, holder: undefined, done: result });
            })
            .catch(() => setError(t('book.errNotBooked')));
    }, [pending, done, t]);

    const details = useMemo(() => (pending ? {
        title: pending.hotelName, room: pending.roomName, board: pending.board, address: pending.address, photo: pending.photo,
        checkin: pending.checkin, checkout: pending.checkout, travellers: pending.guests,
        atHotel: pending.atHotel || undefined, freeCancelUntil: pending.freeCancelUntil ?? undefined,
    } : null), [pending]);

    // Keeps it under "My reservations" and sends the e-mail; again after a cancellation to refresh the status.
    const [record, setRecord] = useState<Recorded | null>(null);
    const noted = useRef('');
    useEffect(() => {
        if (!done || !pending || !details) return;
        const state = `${done.bookingId}:${cancelled ? 'cancelled' : ''}`;
        if (noted.current === state) return;
        noted.current = state;
        void recordBooking({ kind: 'hotel', bookingId: done.bookingId, token: done.cancelToken, email: pending.email, lang: i18n.language, details }).then(setRecord);
    }, [done, pending, cancelled, details, i18n.language]);

    const cancel = async () => {
        if (!done || !pending || busy) return;
        setBusy(true);
        setError('');
        try {
            const b = await post({ action: 'cancel', bookingId: done.bookingId, cancelToken: done.cancelToken });
            if (!b.ok) { setError(t('book.errCancel')); return; }
            const result = b as unknown as Cancelled;
            setCancelled(result);
            keep({ ...pending, cancelled: result });
            setAsking(false);
        } catch {
            setError(t('book.errCancel'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <main id="main-content" className="ms-book">
            <p className="ms-book-test">{t('book.testBanner')}</p>
            {!pending && <p>{t('book.nothingPending')} <Link to="/hotels">{t('book.back')}</Link></p>}
            {pending && !done && !error && <p role="status">{t('book.working')}</p>}
            {pending && done && details && (
                <>
                    <h1 className="ms-ticket-title">{cancelled ? t('book.cancelledTitle') : t('book.confirmedTitle')}</h1>
                    <TripSaved record={record} email={pending.email} />
                    <TripTicket kind="hotel" test reference={done.confirmation || done.bookingId} status={cancelled ? 'CANCELLED' : done.status} details={details} paid={done.paid}>
                        {!cancelled && !asking && <button type="button" className="is-danger" onClick={() => setAsking(true)}>{t('book.cancel')}</button>}
                    </TripTicket>
                    {cancelled ? (
                        <p role="status">{t('book.refund', { refund: money(cancelled.refund), fee: money(cancelled.fee) })}</p>
                    ) : (
                        <>
                            <p>{pending.freeCancelUntil ? t('book.freeUntil', { when: when(pending.freeCancelUntil) }) : t('book.nonRefundable')}</p>
                            {asking && (
                                <p className="ms-book-confirm">
                                    <span>{t('book.cancelAsk')}</span>
                                    <button type="button" className="ms-book-cancel" onClick={cancel} disabled={busy}>{busy ? t('book.working') : t('book.cancelYes')}</button>
                                    <button type="button" onClick={() => setAsking(false)} disabled={busy}>{t('book.cancelNo')}</button>
                                </p>
                            )}
                        </>
                    )}
                    <p><Link to={pending.back} onClick={() => sessionStorage.removeItem(PENDING_KEY)}>{t('book.back')}</Link></p>
                </>
            )}
            {error && <p className="ms-book-error" role="alert">{error}</p>}
        </main>
    );
}
