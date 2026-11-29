import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { confirmDialog } from '../components/form/confirm';
import { TripTicket } from '../components/travel/TripTicket';
import { useSession } from '../hooks/useSession';
import { usd } from '../utils/money';
import { isCancelled, myReservations, recordBooking, type Reservation } from '../utils/trips';

const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json()) as Promise<Record<string, unknown> & { ok: boolean }>;

/** When the trip is over: its last day is before today. */
function isPast(r: Reservation, today: string) {
    const last = r.details.checkout ?? r.details.legs?.[r.details.legs.length - 1]?.arrive.slice(0, 10);
    return Boolean(last && last < today);
}

/** /reservations: every hotel and flight booked by this account, as tickets. `embedded`: the All bookings tab of My trips. */
export function ReservationsPage({ embedded = false }: { embedded?: boolean }) {
    const { t, i18n } = useTranslation();
    const { user, loading } = useSession();
    const [list, setList] = useState<Reservation[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [open, setOpen] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    const load = useCallback(() => {
        myReservations().then((r) => { setList(r); setFailed(false); }).catch(() => setFailed(true));
    }, []);
    useEffect(() => { if (user) load(); }, [user, load]);
    useEffect(() => {
        if (embedded) return undefined;
        const prev = document.title;
        document.title = `${t('ticket.mine')} | MedSociety`;
        return () => { document.title = prev; };
    }, [t, embedded]);

    if (!loading && !user) return <Navigate to={embedded ? '/login?next=%2Ftrips' : '/login?next=%2Freservations'} replace />;

    const cancel = async (r: Reservation) => {
        setError('');
        setBusy(true);
        try {
            let question = t('book.cancelAsk');
            if (r.kind === 'flight') {
                const quote = await post('/api/flight-book', { action: 'quote', bookingId: r.supplier_booking_id, token: r.manage_token });
                if (!quote.ok) { setError(t('book.errCancel')); return; }
                question = t('fly.quoteRefund', { refund: usd(Number(quote.refund), i18n.language) });
            }
            if (!await confirmDialog(question, { confirm: t('book.cancelYes'), cancel: t('book.cancelNo'), danger: true })) return;
            const done = r.kind === 'flight'
                ? await post('/api/flight-book', { action: 'cancel', bookingId: r.supplier_booking_id, token: r.manage_token })
                : await post('/api/hotel-book', { action: 'cancel', bookingId: r.supplier_booking_id, cancelToken: r.manage_token });
            if (!done.ok) { setError(t('book.errCancel')); return; }
            await recordBooking({ kind: r.kind, bookingId: r.supplier_booking_id, token: r.manage_token, lang: i18n.language });
            load();
        } catch {
            setError(t('book.errCancel'));
        } finally {
            setBusy(false);
        }
    };

    const today = new Date().toISOString().slice(0, 10);
    const groups = [
        { key: 'upcoming', items: (list ?? []).filter((r) => !isCancelled(r.status) && !isPast(r, today)) },
        { key: 'past', items: (list ?? []).filter((r) => !isCancelled(r.status) && isPast(r, today)) },
        { key: 'cancelledList', items: (list ?? []).filter((r) => isCancelled(r.status)) },
    ].filter((g) => g.items.length > 0);
    const when = (d: string) => new Intl.DateTimeFormat(i18n.language.startsWith('es') ? 'es-US' : 'en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T00:00:00Z`));

    const Wrap = embedded ? 'div' : 'main';
    return (
        <Wrap {...(embedded ? {} : { id: 'main-content' })} className={embedded ? 'ms-trips' : 'ms-book ms-trips'}>
            {!embedded && <h1>{t('ticket.mine')}</h1>}
            {!embedded && <p className="ms-book-sub">{user?.email}</p>}
            {failed && <p className="ms-book-error" role="alert">{t('ticket.loadFailed')}</p>}
            {!failed && list === null && <div role="status"><span className="sr-only">{t('book.working')}</span>{[0, 1].map((i) => <div key={i} className="skeleton ms-book-skel" />)}</div>}
            {list?.length === 0 && (
                <div className="ms-book-none">
                    <p>{t('ticket.none')}</p>
                    <Link className="ms-book-go" to="/hotels">{t('ticket.findHotel')}</Link>
                </div>
            )}
            {error && <p className="ms-book-error" role="alert">{error}</p>}
            {groups.map((g) => (
                <section key={g.key} aria-label={t(`ticket.${g.key}`)}>
                    <h2>{t(`ticket.${g.key}`)}</h2>
                    <ul>
                        {g.items.map((r) => {
                            const shown = open === r.id;
                            const first = r.details.checkin ?? r.details.legs?.[0]?.depart;
                            return (
                                <li key={r.id}>
                                    <button type="button" className="ms-trips-row" aria-expanded={shown} onClick={() => setOpen(shown ? '' : r.id)}>
                                        <i aria-hidden="true">{r.kind === 'flight' ? '✈' : '⌂'}</i>
                                        <span><b>{r.details.title}</b><small>{[first ? when(first) : '', r.reference].filter(Boolean).join(' · ')}</small></span>
                                        <span>{r.total !== null && <b>{usd(Number(r.total), i18n.language)}</b>}{r.is_test && <small>{t('ticket.test')}</small>}</span>
                                    </button>
                                    {shown && (
                                        <TripTicket kind={r.kind} reference={r.reference} status={r.status} test={r.is_test} details={r.details} paid={r.total === null ? null : Number(r.total)}>
                                            {g.key === 'upcoming' && <button type="button" className="is-danger" disabled={busy} onClick={() => void cancel(r)}>{busy ? t('book.working') : t('book.cancel')}</button>}
                                        </TripTicket>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                </section>
            ))}
        </Wrap>
    );
}
