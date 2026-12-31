import { useTranslation } from 'react-i18next';
import type { Consent } from '../../lib/messagingNotice';
import { ensureConsent } from './consent';
import './messages.css';

/**
 * On a patient's Messages and My appointments, once the privacy notice has changed since they
 * agreed: says so, and opens what changed for them to review and agree to again. They can go
 * on reading without it; writing or asking for an appointment asks for it anyway.
 */
export function ConsentUpdate({ consent }: { consent: Consent | null }) {
    const { t } = useTranslation();
    if (consent?.state !== 'outdated') return null;
    return (
        <div className="msg-consent-update" role="status">
            <p><strong>{t('messaging.consent.ui.updatedTitle')}</strong> {t('messaging.consent.ui.updatedWhy')}</p>
            <button type="button" className="ms-mytrips-primary" onClick={() => void ensureConsent({ sending: false })}>{t('messaging.consent.ui.review')}</button>
        </div>
    );
}
