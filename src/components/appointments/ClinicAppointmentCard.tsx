import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MessagingError } from '../../lib/messaging';
import { clinicStatus, errorKey, isLate, statusTone, whenLabel, type AppointmentRequest, type ClinicAppointment } from '../../lib/appointments';
import { IconArrowRight } from '../icons/Icons';
import { RequestAnswer } from './RequestAnswer';
import { cancelBooked } from './cancelBooked';
import { useAppointmentWords } from './words';
import './appointments.css';

/**
 * A patient's appointment, inside the clinic's conversation with them: how it stands, and answering or
 * cancelling it right there, for the front desk and the clinic's doctors. `request`: it waits for an answer.
 */
export function ClinicAppointmentCard({ a, request, now, onDone, onStale }: {
    a: ClinicAppointment; request: AppointmentRequest | null; now: number; onDone: (said: string) => void; onStale: () => void;
}) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const people = [...(a.with ? [a.with] : []), ...(request?.choices ?? [])];
    const words = useAppointmentWords(people.filter((c) => c.kind === 'doctor').map((c) => c.ref));
    const [error, setError] = useState<string | null>(null);
    const status = clinicStatus(a, now);
    const what = t('appointments.chat.tag', { what: words.typeName(a.type) });

    async function cancel() {
        setError(null);
        try {
            if (await cancelBooked(a, t, lang)) onDone(t('appointments.clinic.saidCancelled', { name: a.patient.name }));
        } catch (err) {
            setError(t(errorKey(err instanceof MessagingError ? err.code : undefined)));
            onStale();
        }
    }

    return (
        <article className={`ap-chat${request || status === 'upcoming' ? '' : ' is-over'}`} aria-label={what}>
            <div className="ap-card-top">
                <strong>{what}</strong>
                {request
                    ? <span className="msg-pill is-warn">{t(isLate(a, now) ? 'appointments.clinic.late' : 'appointments.chat.toAnswer')}</span>
                    : <span className={`msg-pill${statusTone(status)}`}>{t(`appointments.status.${status}`)}</span>}
            </div>
            {!request && <p className="ap-chat-when">{whenLabel(a.startsAt ?? a.times[0]!, a.timeZone, lang, now)}</p>}
            <small>
                {words.length(a.minutes)}
                {a.with ? a.with.kind !== 'clinic' && <> · {t('appointments.with', { who: words.withName(a.with) })}</> : request && <> · {t('appointments.noPreference')}</>}
            </small>
            {request?.moves?.status === 'confirmed' && <p className="ap-note">{t('appointments.clinic.moves', { when: whenLabel(request.moves.startsAt, a.timeZone, lang, now) })}</p>}
            {a.moveAsked && status === 'upcoming' && <p className="ap-note">{t('appointments.chat.moveAsked')}</p>}
            {request && <RequestAnswer r={request} words={words} onDone={onDone} onStale={onStale} />}
            {error && <p className="acct-msg acct-msg--error" role="alert">{error}</p>}
            {status === 'upcoming' && <div className="ap-actions"><button type="button" className="ms-mytrips-ghost is-danger" onClick={() => void cancel()}>{t('appointments.cancel')}</button></div>}
            <Link className="inq-link inq-link-inline" to={`/appointments/clinic?at=${a.listingId}`}>{t('appointments.chat.openClinic')} <IconArrowRight size={14} /></Link>
        </article>
    );
}
