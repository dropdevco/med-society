import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessagingError, messagingApi } from '../../lib/messaging';
import { errorKey, whenLabel, type ClinicAppointment } from '../../lib/appointments';
import { confirmDialog } from '../form/confirm';

/**
 * The clinic cancels a booked appointment, asked first. `onDone`: what to say once it is; `onStale`: it was
 * refused, so what is on screen may be out of date. `error`: why, in words.
 */
export function useCancelBooked(a: ClinicAppointment, onDone: (said: string) => void, onStale: () => void) {
    const { t, i18n } = useTranslation();
    const [error, setError] = useState<string | null>(null);
    async function cancel() {
        setError(null);
        const ok = await confirmDialog(t('appointments.clinic.cancelAsk', { name: a.patient.name, when: whenLabel(a.startsAt!, a.timeZone, i18n.language) }),
            { confirm: t('appointments.clinic.cancelYes'), cancel: t('appointments.keep'), danger: true });
        if (!ok) return;
        try {
            await messagingApi('POST', `/appointments/${a.id}/cancel`, {});
        } catch (err) {
            setError(t(errorKey(err instanceof MessagingError ? err.code : undefined)));
            onStale();
            return;
        }
        onDone(t('appointments.clinic.saidCancelled', { name: a.patient.name }));
    }
    return { cancel, error };
}
