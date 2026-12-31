import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { mineStatus, statusTone, whenLabel, type Appointment } from '../../lib/appointments';
import { IconArrowRight } from '../icons/Icons';
import { ConfirmationNumber } from './ConfirmationNumber';
import type { AppointmentWords } from './words';
import './appointments.css';

/**
 * One of the patient's own appointments, inside their conversation with that clinic: what it is, when,
 * and how it stands now. It is only shown there: it isn't a message, and changing it is done in My
 * appointments. The clinic side never gets this card (its appointments have their own page).
 */
export function AppointmentCard({ a, now, words }: { a: Appointment; now: number; words: AppointmentWords }) {
    const { t, i18n } = useTranslation();
    const status = mineStatus(a, now);
    const open = status === 'upcoming' || status === 'waiting';
    const when = (iso: string) => whenLabel(iso, a.timeZone, i18n.language, now);
    const what = words.typeName(a.type);
    return (
        <article className={`ap-chat${open ? '' : ' is-over'}`} aria-label={t('appointments.chat.tag', { what })}>
            <div className="ap-card-top">
                <strong>{t('appointments.chat.tag', { what })}</strong>
                <span className={`msg-pill${statusTone(status)}`}>{t(`appointments.status.${status}`)}</span>
            </div>
            {a.startsAt ? <p className="ap-chat-when">{when(a.startsAt)}</p> : (
                <ol className="ap-asked">
                    {a.times.map((x, i) => <li key={x}>{a.times.length > 1 && <small>{t(i === 0 ? 'appointments.first' : 'appointments.backup')}</small>}{when(x)}</li>)}
                </ol>
            )}
            <small>
                {words.length(a.minutes)}
                {a.with && a.with.kind !== 'clinic' && <> · {t('appointments.with', { who: words.withName(a.with) })}</>}
                {open && <> · {words.clock(a.timeZone)}</>}
            </small>
            <ConfirmationNumber a={a} />
            {status === 'waiting' && <p>{t('appointments.noTravel')}</p>}
            {status === 'upcoming' && a.note && <p>{a.note}</p>}
            <Link className="inq-link inq-link-inline" to="/appointments">{t('appointments.chat.open')} <IconArrowRight size={14} /></Link>
        </article>
    );
}
