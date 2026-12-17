import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { Me, Thread } from '../../lib/messaging';
import { IconArrowRight, IconClose } from '../icons/Icons';
import { CareTeam } from './CareTeam';
import { SummaryBlock } from './SummaryBlock';
import { TeamNote } from './TeamNote';
import type { CiteRequest } from './cite';

/**
 * Beside a conversation, for the clinic side: the patient's care team (adding a doctor at
 * the top), team notes, and the patient summary the front desk and the doctors keep together.
 */
export function PatientPanel({ me, thread, names, version, onChanged, onClose, cite = null, onCiteDone }: {
    me: Me;
    thread: Thread;
    names: Record<string, string>;
    /** Bumped when the care team changed, so the summary reads again. */
    version: number;
    onChanged: () => void;
    /** Absent on a wide desktop, where the panel is always open. */
    onClose?: () => void;
    /** A message to add to the summary, asked for from the conversation. */
    cite?: CiteRequest | null;
    onCiteDone?: () => void;
}) {
    const { t } = useTranslation();
    const listing = thread.listingId;
    const patient = thread.patient.userId;
    const isTeam = me.listings.includes(listing);

    return (
        <aside className="msg-panel" aria-label={t('messaging.patientPanel', { patient: thread.patient.name })}>
            <div className="msg-panel-top">
                <h2>{thread.patient.name}</h2>
                {onClose && <button type="button" className="msg-panel-close" aria-label={t('messaging.closePanel')} onClick={onClose}><IconClose size={18} /></button>}
            </div>
            {(isTeam || thread.me.role === 'doctor') && (
                <Link className="inq-link inq-link-inline msg-panel-page" to={`/messages/patients/${listing}/${patient}`}>
                    {t('messaging.patients.openPage')} <IconArrowRight size={14} />
                </Link>
            )}
            <section className="msg-panel-block">
                <h2 className="msg-panel-head">{t('messaging.patients.careTeam')}</h2>
                <CareTeam
                    me={me}
                    thread={thread}
                    patientName={thread.patient.name}
                    names={names}
                    onChanged={onChanged}
                />
            </section>

            {/* Notes for colleagues are written here, away from the reply to the patient (M21). */}
            <TeamNote me={me} thread={thread} names={names} onChanged={onChanged} />

            <SummaryBlock listing={listing} patient={patient} version={version} threadId={thread.id} cite={cite} onCiteDone={onCiteDone} beforeGoTo={onClose} />
        </aside>
    );
}
