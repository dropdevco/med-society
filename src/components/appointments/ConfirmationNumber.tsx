import { useTranslation } from 'react-i18next';
import type { Appointment } from '../../lib/appointments';

/** What either side can read out to find a confirmed appointment; nothing until it has been confirmed. */
export function ConfirmationNumber({ a }: { a: Pick<Appointment, 'number'> }) {
    const { t } = useTranslation();
    return a.number ? <p className="ap-number">{t('appointments.number')} <strong>{a.number}</strong></p> : null;
}
