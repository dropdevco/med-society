import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../hooks/useSession';
import type { Recorded } from '../../utils/trips';

/** One line under "Booking confirmed": where to find it again. Says only what really happened. */
export function TripSaved({ record, email }: { record: Recorded | null; email?: string }) {
    const { t } = useTranslation();
    const { user } = useSession();
    if (!record?.saved) return null;
    return (
        <p className="ms-ticket-saved" role="status">
            {record.emailed && email ? t('ticket.savedEmailed', { email }) : t('ticket.saved')}
            {user
                ? <Link to="/reservations">{t('ticket.see')}</Link>
                : email && <Link to="/login?mode=signup&next=%2Freservations">{t('ticket.signInToSee', { email })}</Link>}
        </p>
    );
}
