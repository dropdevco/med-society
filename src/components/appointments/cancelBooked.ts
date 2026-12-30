import { messagingApi } from '../../lib/messaging';
import { whenLabel, type ClinicAppointment } from '../../lib/appointments';
import { confirmDialog } from '../form/confirm';

/** The clinic cancels a booked appointment, asked first: true once done, false if they kept it. Throws what the API refused. */
export async function cancelBooked(a: ClinicAppointment, t: (k: string, o?: Record<string, unknown>) => string, lang: string): Promise<boolean> {
    const ok = await confirmDialog(t('appointments.clinic.cancelAsk', { name: a.patient.name, when: whenLabel(a.startsAt!, a.timeZone, lang) }),
        { confirm: t('appointments.clinic.cancelYes'), cancel: t('appointments.keep'), danger: true });
    if (!ok) return false;
    await messagingApi('POST', `/appointments/${a.id}/cancel`, {});
    return true;
}
