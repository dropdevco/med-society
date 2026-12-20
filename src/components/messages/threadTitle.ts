import { hoursSince, type Standing, type Thread } from '../../lib/messaging';

type T = (k: string, o?: Record<string, unknown>) => string;

/** Where a patient stands with the clinic, in one line, and whether it asks something of the person looking. */
export function standingText(s: Standing, patient: string, names: Record<string, string>, t: T, mine: string[] = []): { text: string; tone: '' | ' is-warn' | ' is-info' } {
    const hours = hoursSince(s.since);
    if (s.stage === 'waiting_on_doctor' && mine.includes(s.doctorId ?? '')) return { text: t('messaging.patients.waitingOnYou', { hours }), tone: ' is-warn' };
    switch (s.stage) {
        case 'awaiting_first_reply': return { text: t('messaging.needsFirstReply'), tone: ' is-warn' };
        case 'waiting_on_clinic': return { text: t('messaging.patients.needsReplyFor', { hours }), tone: ' is-warn' };
        case 'waiting_on_doctor': return { text: t('messaging.waitingOn', { who: names[s.doctorId ?? ''] ?? t('messaging.aDoctor'), hours }), tone: ' is-info' };
        case 'waiting_on_patient': return s.followUp
            ? { text: t('messaging.quick.followUpDue', { patient }), tone: ' is-info' }
            : { text: t('messaging.stage.waiting_on_patient', { patient }), tone: '' };
        case 'no_response': return { text: t('messaging.quick.noResponse', { count: Math.floor(hours / 24) }), tone: '' };
        case 'closed': return { text: t(`messaging.close.status.${s.reason ?? 'finished'}`), tone: '' };
    }
}

/** The name a conversation goes by, for the person looking: the patient sees the clinic, the clinic sees the patient. */
export function threadTitle(th: Thread, names: Record<string, string>, t: (k: string) => string): string {
    return th.me.role === 'patient' ? names[th.listingId] ?? t('messaging.aClinic') : th.patient.name;
}
