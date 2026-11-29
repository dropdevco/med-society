import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LogoMark } from '../brand/Logo';
import { usd } from '../../utils/money';
import { downloadCalendar, isCancelled, type TripDetails } from '../../utils/trips';

interface Props {
    kind: 'flight' | 'hotel';
    reference: string;
    status: string;
    test: boolean;
    details: TripDetails;
    paid: number | null;
    /** Actions below the ticket, such as cancelling. */
    children?: ReactNode;
}

/**
 * A reservation as a ticket: what and when on top, the booking number on the
 * stub under the tear line. Used right after booking and in "My reservations".
 * It is a reservation, not a boarding pass, and says so.
 */
export function TripTicket({ kind, reference, status, test, details: d, paid, children }: Props) {
    const { t, i18n } = useTranslation();
    const locale = i18n.language.startsWith('es') ? 'es-US' : 'en-US';
    const fmt = (iso: string, opts: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...opts }).format(new Date(iso.length > 10 ? `${iso.slice(0, 16)}:00Z` : `${iso}T00:00:00Z`));
    const date = (iso: string) => fmt(iso, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    const time = (iso: string) => fmt(iso, { hour: 'numeric', minute: '2-digit' });
    const [copied, setCopied] = useState(false);
    const off = isCancelled(status);
    const state = off ? 'cancelled' : /confirm/i.test(status) && !/pending/i.test(status) ? 'confirmed' : 'received';
    const nights = d.checkin && d.checkout ? Math.round((Date.parse(d.checkout) - Date.parse(d.checkin)) / 86400000) : 0;

    const copy = () => {
        void navigator.clipboard?.writeText(reference).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
    };
    const fact = (label: string, value: ReactNode) => (
        <div><dt>{label}</dt><dd>{value}</dd></div>
    );

    return (
        <article className={`ms-ticket${off ? ' is-cancelled' : ''}`} aria-label={`${d.title}, ${reference}`}>
            <header className="ms-ticket-head">
                {d.photo && <img src={d.photo} alt="" />}
                <div className="ms-ticket-brand">
                    <span><LogoMark size={20} /> MedSociety · {t(kind === 'flight' ? 'ticket.flight' : 'ticket.stay')}</span>
                    <span className={`ms-ticket-state is-${state}`}>{t(`ticket.${state}`)}</span>
                </div>
                <h2>{d.title}</h2>
                {(d.city || d.address) && <p>{d.address ?? d.city}</p>}
            </header>

            <div className="ms-ticket-body">
                {d.legs?.map((l) => (
                    <div className="ms-ticket-leg" key={`${l.flight}${l.depart}`}>
                        <p><b>{l.from}</b><span>{time(l.depart)}</span></p>
                        <div>
                            <span>{[l.airline, l.flight].filter(Boolean).join(' · ')}</span>
                            <i aria-hidden="true">✈</i>
                            <span>{date(l.depart)}</span>
                        </div>
                        <p><b>{l.to}</b><span>{time(l.arrive)}{l.arrive.slice(0, 10) !== l.depart.slice(0, 10) && <sup>+1</sup>}</span></p>
                    </div>
                ))}
                {d.checkin && d.checkout && (
                    <div className="ms-ticket-stay">
                        <p><span>{t('hotels.checkin')}</span><b>{date(d.checkin)}</b></p>
                        <p className="ms-ticket-nights">{t('hotels.nights', { count: nights })}</p>
                        <p><span>{t('hotels.checkout')}</span><b>{date(d.checkout)}</b></p>
                    </div>
                )}
                <dl className="ms-ticket-facts">
                    {d.room && fact(t('book.room'), d.room)}
                    {d.fare && fact(t('fly.fare'), d.fare)}
                    {d.travellers ? fact(t(kind === 'flight' ? 'flights.travellers' : 'ticket.guests'), d.travellers) : null}
                    {paid !== null && fact(t('book.paid'), usd(paid, locale))}
                    {d.atHotel ? fact(t('book.dueAtHotel'), usd(d.atHotel, locale)) : null}
                    {d.airlineCodes?.map((a) => <div key={a.code}><dt>{t('fly.airlineCode', { airline: a.airline })}</dt><dd className="ms-ticket-code">{a.code}</dd></div>)}
                </dl>
            </div>

            <div className="ms-ticket-tear" aria-hidden="true" />

            <footer className="ms-ticket-stub">
                <span>{t('book.bookingId')}</span>
                <b>{reference}</b>
                <button type="button" onClick={copy}>{t(copied ? 'ticket.copied' : 'ticket.copy')}</button>
                <p>{test ? t('ticket.testNote') : t('ticket.notBoarding')}</p>
            </footer>

            <div className="ms-ticket-actions">
                {!off && <button type="button" onClick={() => downloadCalendar({ reference, details: d })}>{t('ticket.calendar')}</button>}
                <button type="button" onClick={() => window.print()}>{t('ticket.print')}</button>
                {children}
            </div>
        </article>
    );
}
