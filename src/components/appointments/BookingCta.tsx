import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useBookableListings } from '../../hooks/useListingHasTeam';
import { NO_CAPTURE } from '../../lib/analyticsPrivacy';
import './appointments.css';

/**
 * "Book an appointment" on a clinic's or doctor's page, above the message box: no message is
 * needed. Only where somebody has claimed the listing and set its appointments up, since nobody
 * would answer elsewhere: a doctor is booked at the clinics they work at, or, when none of those
 * takes appointments, at their own listing if it does. Otherwise there is no button.
 * Clicks on it aren't recorded: they say who is about to become whose patient.
 */
export function BookingCta({ listingId, clinics }: { listingId: string; clinics: { id: string; name: string }[] }) {
    const { t } = useTranslation();
    const open = useBookableListings([listingId, ...clinics.map((c) => c.id)]) ?? [];
    const at = clinics.filter((c) => open.includes(c.id));
    if (at.length === 0 && !open.includes(listingId)) return null;
    return (
        <div className={`ap-cta ${NO_CAPTURE}`}>
            <p><strong>{t('appointments.cta.title')}</strong>{t('appointments.cta.body')}</p>
            {at.length === 0
                ? <Link className="ms-mytrips-primary msg-signin" to={`/appointments/book/${listingId}`}>{t('appointments.book.title')}</Link>
                : at.map((c) => (
                    <Link key={c.id} className="ms-mytrips-primary msg-signin ap-cta-link" to={`/appointments/book/${c.id}?with=${listingId}`}>
                        {at.length === 1 ? t('appointments.book.title') : t('appointments.cta.at', { clinic: c.name })}
                    </Link>
                ))}
        </div>
    );
}
