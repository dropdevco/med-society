import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FlightSearchBox } from '../components/flights/FlightSearchBox';
import { track } from '../lib/posthog';
import { earnsFlightCommission, FLIGHT_DESTINATIONS, flightHref } from '../utils/flightLinks';
import {
    ageFits, arrange, FLIGHT_BOOKING_ON, flightQuery, forgetFlights, passengerTypes, PENDING_KEY, readPending, savePending,
    tripFrom, useFlights, type Fare, type Journey, type Leg, type Pending, type Sort, type Trip,
} from '../utils/flightSearch';
import { loadPaymentForm } from '../utils/hotelBooking';
import { TripSaved } from '../components/travel/TripSaved';
import { TripTicket } from '../components/travel/TripTicket';
import { recordBooking, type Recorded } from '../utils/trips';
import { readLastRegion } from '../utils/region';
import { Select } from '../components/form/Select';
import { BirthDateField } from '../components/form/BirthDateField';
import { usd } from '../utils/money';

const NATIONALITIES = ['US', 'MX', 'CA', 'AR', 'BR', 'CL', 'CO', 'CR', 'DE', 'DO', 'EC', 'ES', 'FR', 'GB', 'GT', 'HN', 'IT', 'NI', 'PA', 'PE', 'SV', 'VE'];

function useFormat() {
    const { i18n } = useTranslation();
    const lang = i18n.language.startsWith('es') ? 'es-US' : 'en-US';
    return {
        money: (n: number) => usd(n, lang),
        day: (d: string) => new Intl.DateTimeFormat(lang, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T00:00:00Z`)),
        // Times are the airport's own: formatted as written, never moved to the visitor's zone.
        time: (d: string) => new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 16)}:00Z`)),
        country: (code: string) => new Intl.DisplayNames([lang], { type: 'region' }).of(code) ?? code,
        hours: (m: number) => `${Math.floor(m / 60)} h ${m % 60} min`,
    };
}

/** Nothing here should be indexed: live prices and a test checkout. */
function useFlightHead(title: string) {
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

type Answer = Record<string, unknown> & { ok: boolean; error?: string };
const post = (body: unknown) => fetch('/api/flight-book', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json()) as Promise<Answer>;

/** One direction: times, airports, how long and where it stops. */
function LegRow({ leg }: { leg: Leg }) {
    const { t } = useTranslation();
    const { time, hours, day } = useFormat();
    const first = leg.segments[0];
    const last = leg.segments[leg.segments.length - 1];
    const airlines = [...new Set(leg.segments.map((s) => s.airlineName))].join(', ');
    const via = leg.segments.slice(0, -1).map((s) => s.to);
    const overnight = last.arrive.slice(0, 10) !== first.depart.slice(0, 10);
    return (
        <div className="ms-fl-leg">
            <span className="ms-fl-logo" aria-hidden="true">
                {first.logo ? <img src={first.logo} alt="" loading="lazy" decoding="async" /> : first.airline}
            </span>
            <p className="ms-fl-times">
                <b>{time(first.depart)} – {time(last.arrive)}{overnight && <sup title={day(last.arrive)}>+1</sup>}</b>
                <span>{first.from} → {last.to} · {airlines} · {leg.segments.map((s) => s.flight).join(', ')}</span>
            </p>
            <p className="ms-fl-len">
                <b>{hours(leg.minutes)}</b>
                <span>{via.length ? t('fly.stops', { count: via.length, via: via.join(', ') }) : t('fly.nonstop')}</span>
            </p>
        </div>
    );
}

/** What a fare includes, in words. */
function FareTerms({ fare }: { fare: Fare }) {
    const { t } = useTranslation();
    const { money } = useFormat();
    const bag = (included: boolean, add: number | null, yes: string, from: string, no: string) => (
        <li className={included ? 'yes' : ''}>{included ? t(yes) : add ? t(from, { price: money(add) }) : t(no)}</li>
    );
    return (
        <ul className="ms-fl-terms">
            {bag(fare.carryOn, fare.addCarryOn, 'fly.carryOn', 'fly.carryOnFrom', 'fly.noCarryOn')}
            {bag(fare.checked, fare.addChecked, 'fly.checked', 'fly.checkedFrom', 'fly.noChecked')}
            <li className={fare.refundable ? 'yes' : ''}>{t(fare.refundable ? 'fly.refundable' : 'fly.nonRefundable')}</li>
            <li className={fare.changeable ? 'yes' : ''}>{t(fare.changeable ? 'fly.changeable' : 'fly.noChanges')}</li>
        </ul>
    );
}

function Results({ trip, journeys, onPick }: { trip: Trip; journeys: Journey[]; onPick: (j: Journey, f: Fare) => void }) {
    const { t } = useTranslation();
    const { money } = useFormat();
    const [sort, setSort] = useState<Sort>('price');
    const [nonstop, setNonstop] = useState(false);
    const [open, setOpen] = useState('');
    const [limit, setLimit] = useState(10);
    const shown = useMemo(() => arrange(journeys, sort, nonstop), [journeys, sort, nonstop]);
    const outbound = flightHref(trip);
    const rel = earnsFlightCommission(outbound) ? 'sponsored noopener noreferrer' : 'noopener noreferrer';
    const leave = () => track('flight_outbound_click', { from: trip.from, to: trip.to });

    return (
        <>
            <div className="ms-fl-controls">
                <div role="group" aria-label={t('fly.sortBy')}>
                    <button type="button" aria-pressed={sort === 'price'} onClick={() => setSort('price')}>{t('fly.cheapest')}</button>
                    <button type="button" aria-pressed={sort === 'time'} onClick={() => setSort('time')}>{t('fly.fastest')}</button>
                </div>
                <label><input type="checkbox" checked={nonstop} onChange={(e) => setNonstop(e.target.checked)} /> {t('fly.nonstopOnly')}</label>
                <p>{t('fly.priceNote', { count: trip.adults + trip.children + trip.infants })}</p>
            </div>
            {shown.length === 0 && <p className="ms-book-none" role="status">{t('fly.noNonstop')}</p>}
            <ul className="ms-fl-list">
                {shown.slice(0, limit).map((j) => {
                    const expanded = open === j.key;
                    return (
                        <li key={j.key} className="ms-fl-card">
                            <div className="ms-fl-main">
                                <div className="ms-fl-legs">{j.legs.map((l) => <LegRow key={`${l.segments[0].flight}${l.segments[0].depart}`} leg={l} />)}</div>
                                <div className="ms-fl-price">
                                    <b>{money(j.fares[0].total)}</b>
                                    <span>{t(trip.ret ? 'fly.roundTrip' : 'fly.oneWay')}</span>
                                    <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? '' : j.key)}>
                                        {t(expanded ? 'fly.hideFares' : 'fly.seeFares')}
                                        <span className="sr-only"> {j.legs[0].segments[0].flight} {money(j.fares[0].total)}</span>
                                    </button>
                                </div>
                            </div>
                            {expanded && (
                                <ul className="ms-fl-fares">
                                    {j.fares.map((f) => (
                                        <li key={f.offerId}>
                                            <div>
                                                <b>{f.family || t('fly.fare')}</b>
                                                <FareTerms fare={f} />
                                            </div>
                                            <b>{money(f.total)}</b>
                                            {FLIGHT_BOOKING_ON ? (
                                                <button type="button" onClick={() => onPick(j, f)} aria-label={`${t('book.select')}: ${f.family}, ${money(f.total)}`}>{t('book.select')}</button>
                                            ) : outbound && (
                                                <a href={outbound} target="_blank" rel={rel} onClick={leave}>{t('fly.onPartner')}</a>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </li>
                    );
                })}
            </ul>
            {shown.length > limit && <button type="button" className="ms-fl-more" onClick={() => setLimit(limit + 10)}>{t('fly.more', { count: shown.length - limit })}</button>}
        </>
    );
}

interface Person { firstName: string; lastName: string; birthday: string; gender: string; nationality: string }
const blank = (): Person => ({ firstName: '', lastName: '', birthday: '', gender: '', nationality: 'US' });
interface Prebook { prebookId: string; transactionId: string; secretKey: string; price: number }

/** Who is flying, then payment. Passenger details stay in this component: they are never stored. */
function Checkout({ trip, journey, fare, onBack, onExpired }: { trip: Trip; journey: Journey; fare: Fare; onBack: () => void; onExpired: () => void }) {
    const { t } = useTranslation();
    const { money, day, country } = useFormat();
    const types = passengerTypes(trip);
    const [people, setPeople] = useState<Person[]>(() => types.map(blank));
    const [contact, setContact] = useState({ email: '', phoneCountryCode: '1', phoneNumber: '' });
    const [prebook, setPrebook] = useState<Prebook | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [gone, setGone] = useState(false);
    const lastDay = trip.ret || trip.depart;

    // The payment form is drawn into #ms-pay by LiteAPI's script, once.
    const mounted = useRef('');
    useEffect(() => {
        if (!prebook || mounted.current === prebook.prebookId) return;
        mounted.current = prebook.prebookId;
        loadPaymentForm({
            secretKey: prebook.secretKey,
            target: '#ms-pay',
            returnUrl: `${window.location.origin}/flights/done?prebookId=${encodeURIComponent(prebook.prebookId)}`,
        }).catch(() => setError(t('book.errPay')));
    }, [prebook, t]);

    const set = (i: number, patch: Partial<Person>) => setPeople((all) => all.map((p, n) => (n === i ? { ...p, ...patch } : p)));

    const toPayment = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy) return;
        // The age on the day of the last flight decides the band the fare was priced for.
        const wrong = people.findIndex((p, i) => !ageFits(types[i], p.birthday, types[i] === 0 ? trip.depart : lastDay));
        if (wrong >= 0) { setError(t('fly.errAge', { n: wrong + 1 })); return; }
        setBusy(true);
        setError('');
        try {
            const b = await post({
                action: 'prebook',
                offerId: fare.offerId,
                contact: { firstName: people[0].firstName, lastName: people[0].lastName, ...contact },
                passengers: people.map((p, i) => ({ passengerType: types[i], ...p })),
            });
            if (!b.ok) {
                if (b.error === 'expired' || b.error === 'fare_changed' || b.error === 'sold_out') {
                    setGone(true);
                    setError(t(`fly.err_${b.error}`));
                } else setError(t(b.error === 'bad_details' ? 'fly.errDetails' : 'book.errGeneric'));
                return;
            }
            const p = b as unknown as Prebook;
            const pending: Pending = {
                prebookId: p.prebookId, transactionId: p.transactionId, route: `${trip.from} → ${trip.to}`,
                depart: trip.depart, ret: trip.ret, travellers: types.length, price: p.price,
                back: `/flights?${flightQuery(trip)}`,
                fare: fare.family,
                email: contact.email,
                legs: journey.legs.flatMap((l) => l.segments.map((s) => ({ from: s.from, to: s.to, depart: s.depart, arrive: s.arrive, airline: s.airlineName, flight: s.flight }))),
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

    const locked = Boolean(prebook);

    return (
        <>
            <ol className="ms-book-steps">
                {(['stepFlight', 'stepPassengers', 'stepPay'] as const).map((k, i) => (
                    <li key={k} className={(prebook ? 2 : 1) === i ? 'on' : (prebook ? 2 : 1) > i ? 'done' : ''} aria-current={(prebook ? 2 : 1) === i ? 'step' : undefined}>
                        <b>{i + 1}</b> {t(k === 'stepPay' ? 'book.stepPay' : `fly.${k}`)}
                    </li>
                ))}
            </ol>
            <section className="ms-fl-card ms-fl-chosen" aria-label={t('fly.yourFlight')}>
                <div className="ms-fl-main">
                    <div className="ms-fl-legs">{journey.legs.map((l) => <LegRow key={`${l.segments[0].flight}${l.segments[0].depart}`} leg={l} />)}</div>
                    <div className="ms-fl-price">
                        <b>{money(prebook?.price ?? fare.total)}</b>
                        <span>{day(trip.depart)}{trip.ret ? ` – ${day(trip.ret)}` : ''}</span>
                        {!locked && <button type="button" onClick={onBack}>{t('fly.change')}</button>}
                    </div>
                </div>
                <div className="ms-fl-chosenfare"><b>{fare.family || t('fly.fare')}</b><FareTerms fare={fare} /></div>
            </section>
            {prebook && Math.abs(prebook.price - fare.total) > 0.009 && <p role="alert" className="ms-book-error">{t('fly.priceNow', { price: money(prebook.price) })}</p>}

            <form className="ms-book-form" onSubmit={toPayment}>
                <h2>{t('fly.whoIsFlying')}</h2>
                <p className="ms-book-sub">{t('fly.nameAsPassport')}</p>
                {people.map((p, i) => (
                    <fieldset key={i} className="ms-fl-person" disabled={locked}>
                        <legend>{t('fly.passenger', { n: i + 1 })} · {t(`fly.type${types[i]}`)}</legend>
                        <div className="ms-book-fields">
                            <label><span>{t('book.firstName')}</span><input required maxLength={60} autoComplete={i ? 'off' : 'given-name'} value={p.firstName} onChange={(e) => set(i, { firstName: e.target.value })} /></label>
                            <label><span>{t('book.lastName')}</span><input required maxLength={60} autoComplete={i ? 'off' : 'family-name'} value={p.lastName} onChange={(e) => set(i, { lastName: e.target.value })} /></label>
                            <BirthDateField label={t('fly.birthday')} value={p.birthday} disabled={locked} onChange={(birthday) => set(i, { birthday })} />
                            <label><span>{t('fly.gender')}</span>
                                <Select required value={p.gender} onChange={(v) => set(i, { gender: v })}>
                                    <option value="">{t('fly.choose')}</option>
                                    <option value="F">{t('fly.female')}</option>
                                    <option value="M">{t('fly.male')}</option>
                                    <option value="X">{t('fly.unspecified')}</option>
                                </Select>
                            </label>
                            <label><span>{t('fly.nationality')}</span>
                                <Select required value={p.nationality} onChange={(v) => set(i, { nationality: v })}>
                                    {NATIONALITIES.map((c) => <option key={c} value={c}>{country(c)}</option>)}
                                </Select>
                            </label>
                        </div>
                    </fieldset>
                ))}
                <fieldset className="ms-fl-person" disabled={locked}>
                    <legend>{t('fly.contact')}</legend>
                    <div className="ms-book-fields">
                        <label><span>{t('book.email')}</span><input type="email" required maxLength={120} autoComplete="email" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} /></label>
                        <label><span>{t('fly.phoneCode')}</span><input inputMode="numeric" required maxLength={5} autoComplete="tel-country-code" value={contact.phoneCountryCode} onChange={(e) => setContact({ ...contact, phoneCountryCode: e.target.value })} /></label>
                        <label><span>{t('book.phone')}</span><input type="tel" required maxLength={30} autoComplete="tel-national" value={contact.phoneNumber} onChange={(e) => setContact({ ...contact, phoneNumber: e.target.value })} /></label>
                    </div>
                </fieldset>
                {!prebook && !gone && <button type="submit" className="ms-book-go" disabled={busy}>{busy ? t('book.working') : t('book.toPayment')}</button>}
            </form>
            {error && <p className="ms-book-error" role="alert">{error}</p>}
            {gone && <button type="button" className="ms-book-go" onClick={onExpired}>{t('fly.searchAgain')}</button>}

            {prebook && (
                <section aria-labelledby="book-pay">
                    <h2 id="book-pay">{t('book.payment')}</h2>
                    <p>{t('book.testCard')}</p>
                    <div id="ms-pay" />
                </section>
            )}
        </>
    );
}

/**
 * /flights?from=&to=&depart=&return=&adults=&children=&infants=
 * Live fares from LiteAPI, and with VITE_FLIGHT_BOOKING=on a test booking
 * through its sandbox. Only reachable when VITE_FLIGHT_LIVE=on.
 */
export function FlightsPage() {
    const { t, i18n } = useTranslation();
    const lang = i18n.language.startsWith('es') ? 'es' : 'en';
    const { day } = useFormat();
    const [params] = useSearchParams();
    const trip = tripFrom(params);
    const query = trip ? flightQuery(trip) : '';
    const dest = FLIGHT_DESTINATIONS.find((d) => d.code === trip?.to);
    useFlightHead(t('fly.title'));

    const [round, setRound] = useState(0);
    const { journeys, failed } = useFlights(query, round);
    // The choice belongs to one search: another search starts over.
    const [picked, setPicked] = useState<{ query: string; journey: Journey; fare: Fare } | null>(null);
    const chosen = picked?.query === query ? picked : null;

    // What a search found: a route with nothing, or an airline that never shows, is a lead (docs/travel-booking.md).
    const noted = useRef('');
    useEffect(() => {
        if (!trip || !journeys || failed || noted.current === query) return;
        noted.current = query;
        track('flight_search_result', {
            from: trip.from, to: trip.to, journeys: journeys.length,
            airlines: [...new Set(journeys.flatMap((j) => j.legs.flatMap((l) => l.segments.map((s) => s.airline))))],
        });
    }, [trip, journeys, failed, query]);

    const outbound = trip ? flightHref(trip) : null;
    const choose = (journey: Journey, fare: Fare) => {
        setPicked({ query, journey, fare });
        if (trip) track('flight_fare_selected', { from: trip.from, to: trip.to, price: fare.total });
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    const again = () => { forgetFlights(query); setPicked(null); setRound(round + 1); };

    return (
        <main id="main-content" className="ms-book ms-fl">
            {FLIGHT_BOOKING_ON && <p className="ms-book-test">{t('fly.testBanner')}</p>}
            <p><Link to="/?tab=flights">{t('fly.back')}</Link></p>
            <h1>{trip ? t('fly.heading', { from: trip.from, to: dest?.city[lang] ?? trip.to }) : t('fly.title')}</h1>
            {trip && <p className="ms-book-sub">{day(trip.depart)}{trip.ret ? ` – ${day(trip.ret)}` : ''} · {t('hotels.adults', { count: trip.adults })}{trip.children ? ` · ${t('hotels.children', { count: trip.children })}` : ''}{trip.infants ? ` · ${t('flights.infants', { count: trip.infants })}` : ''}</p>}

            {!chosen && <FlightSearchBox key={query} region={dest?.region ?? readLastRegion()} initial={trip} />}

            {trip && !chosen && (
                <section aria-label={t('fly.results')}>
                    {journeys === null && (
                        <div role="status">
                            <p className="ms-book-sub">{t('fly.searching')}</p>
                            {[0, 1, 2].map((i) => <div key={i} className="skeleton ms-book-skel" />)}
                        </div>
                    )}
                    {journeys?.length === 0 && (
                        <div className="ms-book-none" role="status">
                            <p>{t(failed ? 'fly.failed' : 'fly.none')}</p>
                            {failed && <button type="button" className="ms-book-go" onClick={again}>{t('fly.searchAgain')}</button>}
                        </div>
                    )}
                    {journeys && journeys.length > 0 && <Results key={query} trip={trip} journeys={journeys} onPick={choose} />}
                    {outbound && journeys !== null && (
                        <p><a className="ms-book-alt" href={outbound} target="_blank" rel={earnsFlightCommission(outbound) ? 'sponsored noopener noreferrer' : 'noopener noreferrer'}
                            onClick={() => track('flight_outbound_click', { from: trip.from, to: trip.to })}>{t('fly.compare')}</a></p>
                    )}
                </section>
            )}

            {trip && chosen && <Checkout trip={trip} journey={chosen.journey} fare={chosen.fare} onBack={() => setPicked(null)} onExpired={again} />}
        </main>
    );
}

interface Done { bookingId: string; reference: string; status: string; airlineCodes: { airline: string; code: string }[]; token: string }
interface Quote { refund: number; fee: number | null }
interface Cancelled { refund: number; fee: number }

/**
 * /flights/done: where the payment form sends the traveller back. Books once for
 * the pending prebook, shows the confirmation, and lets it be cancelled after
 * showing what that would refund.
 */
export function FlightBookDonePage() {
    const { t, i18n } = useTranslation();
    const { money } = useFormat();
    const [params] = useSearchParams();
    useFlightHead(t('fly.doneTitle'));
    // The payment step comes back to wherever the page was scrolled: start at the top.
    useEffect(() => { window.scrollTo(0, 0); }, []);

    const [pending, setPending] = useState<Pending | null>(() => {
        const p = readPending();
        return p && p.prebookId === params.get('prebookId') ? p : null;
    });
    const [done, setDone] = useState<Done | null>(() => (pending?.done as Done | undefined) ?? null);
    const [cancelled, setCancelled] = useState<Cancelled | null>(() => (pending?.cancelled as Cancelled | undefined) ?? null);
    const [quote, setQuote] = useState<Quote | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    // The payment step comes back with its own secrets in the address: take them out, so they are not kept in history or read by analytics.
    useEffect(() => {
        const url = new URL(window.location.href);
        const extra = [...url.searchParams.keys()].filter((k) => k !== 'prebookId');
        if (!extra.length) return;
        extra.forEach((k) => url.searchParams.delete(k));
        window.history.replaceState(window.history.state, '', url);
    }, []);

    const keep = (next: Pending) => { savePending(next); setPending(next); };

    const sent = useRef(false);
    useEffect(() => {
        if (!pending || done || sent.current) return;
        sent.current = true;
        post({ action: 'book', prebookId: pending.prebookId, transactionId: pending.transactionId })
            .then((b) => {
                if (!b.ok) { setError(t(b.error === 'already_sent' ? 'book.errAlready' : 'fly.errNotBooked')); return; }
                const result = b as unknown as Done;
                setDone(result);
                keep({ ...pending, done: result });
            })
            .catch(() => setError(t('fly.errNotBooked')));
    }, [pending, done, t]);

    // The airline confirms a moment after the booking is made: ask again, a few times.
    const checks = useRef(0);
    useEffect(() => {
        if (!done || !pending || cancelled || done.status !== 'PENDING_CONFIRMATION' || checks.current >= 3) return;
        const wait = setTimeout(() => {
            checks.current += 1;
            post({ action: 'status', bookingId: done.bookingId, token: done.token })
                .then((b) => {
                    if (!b.ok) return;
                    const result = { ...done, status: String(b.status), airlineCodes: b.airlineCodes as Done['airlineCodes'] };
                    setDone(result);
                    keep({ ...pending, done: result });
                })
                .catch(() => { /* the status stays as it was */ });
        }, 4000);
        return () => clearTimeout(wait);
    }, [done, pending, cancelled]);

    const details = useMemo(() => (pending ? {
        title: pending.route, legs: pending.legs, fare: pending.fare, travellers: pending.travellers,
        airlineCodes: done?.airlineCodes,
    } : null), [pending, done]);

    // Keeps it under "My reservations" and sends the e-mail; again after a cancellation to refresh the status.
    const [record, setRecord] = useState<Recorded | null>(null);
    const noted = useRef('');
    useEffect(() => {
        if (!done || !pending || !details) return;
        const state = `${done.bookingId}:${done.status}:${cancelled ? 'cancelled' : ''}`;
        if (noted.current === state) return;
        noted.current = state;
        void recordBooking({ kind: 'flight', bookingId: done.bookingId, token: done.token, email: pending.email, lang: i18n.language, details }).then(setRecord);
    }, [done, pending, cancelled, details, i18n.language]);

    const act = async (action: 'quote' | 'cancel') => {
        if (!done || !pending || busy) return;
        setBusy(true);
        setError('');
        try {
            const b = await post({ action, bookingId: done.bookingId, token: done.token });
            if (!b.ok) { setError(t('book.errCancel')); return; }
            if (action === 'quote') setQuote(b as unknown as Quote);
            else {
                const result = b as unknown as Cancelled;
                setCancelled(result);
                setQuote(null);
                keep({ ...pending, cancelled: result });
            }
        } catch {
            setError(t('book.errCancel'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <main id="main-content" className="ms-book ms-fl">
            <p className="ms-book-test">{t('fly.testBanner')}</p>
            {!pending && <p>{t('book.nothingPending')} <Link to="/?tab=flights">{t('fly.back')}</Link></p>}
            {pending && !done && !error && <p role="status">{t('book.working')}</p>}
            {pending && done && details && (
                <>
                    <h1 className="ms-ticket-title">{cancelled ? t('book.cancelledTitle') : t(done.status === 'CONFIRMED' ? 'book.confirmedTitle' : 'fly.receivedTitle')}</h1>
                    <TripSaved record={record} email={pending.email} />
                    <TripTicket kind="flight" test reference={done.reference || done.bookingId} status={cancelled ? 'CANCELLED' : done.status} details={details} paid={pending.price}>
                        {!cancelled && !quote && <button type="button" className="is-danger" onClick={() => act('quote')} disabled={busy}>{busy ? t('book.working') : t('book.cancel')}</button>}
                    </TripTicket>
                    {cancelled && <p role="status">{t('book.refund', { refund: money(cancelled.refund), fee: money(cancelled.fee) })}</p>}
                    {!cancelled && quote && (
                        <p className="ms-book-confirm">
                            <span>{quote.fee === null ? t('fly.quoteRefund', { refund: money(quote.refund) }) : t('fly.quote', { refund: money(quote.refund), fee: money(quote.fee) })}</span>
                            <button type="button" className="ms-book-cancel" onClick={() => act('cancel')} disabled={busy}>{busy ? t('book.working') : t('book.cancelYes')}</button>
                            <button type="button" onClick={() => setQuote(null)} disabled={busy}>{t('book.cancelNo')}</button>
                        </p>
                    )}
                    <p><Link to={pending.back} onClick={() => sessionStorage.removeItem(PENDING_KEY)}>{t('fly.back')}</Link></p>
                </>
            )}
            {error && <p className="ms-book-error" role="alert">{error}</p>}
        </main>
    );
}
