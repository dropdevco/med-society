import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { consentChanged, messagingApi } from '../../lib/messaging';
import type { Consent } from '../../lib/messagingNotice';
import { confirmDialog } from '../form/confirm';
import { ensureConsent } from './consent';

/**
 * Under a patient's conversations: where they stand with the privacy notice for
 * messages, a link to read it, and the way to take their agreement back (or give it
 * again). Taking it back stops new messages; nothing already sent is touched. That the notice
 * has changed is said above the list (ConsentUpdate), not here.
 */
export function ConsentLine({ consent }: { consent: Consent | null }) {
    const { t, i18n } = useTranslation();
    const [failed, setFailed] = useState(false);
    if (!consent) return null;

    const date = consent.since ? new Date(consent.since).toLocaleDateString(i18n.language, { dateStyle: 'long' }) : '';

    async function withdraw() {
        const ok = await confirmDialog(t('messaging.consent.ui.confirmWithdraw'), { confirm: t('messaging.consent.ui.withdraw'), danger: true });
        if (!ok) return;
        setFailed(false);
        try {
            await messagingApi('POST', '/consent/withdraw');
            consentChanged();
        } catch { setFailed(true); }
    }

    return (
        <p className="msg-consent-line">
            {consent.state === 'agreed' && <span>{t('messaging.consent.ui.lineAgreed', { date })}</span>}
            {consent.state === 'withdrawn' && <span>{t('messaging.consent.ui.lineWithdrawn', { date })}</span>}
            <span className="msg-consent-links">
                <Link to="/messages/privacy">{t(consent.since ? 'messaging.consent.ui.readShort' : 'messaging.consent.ui.read')}</Link>
                {consent.state === 'agreed' && (
                    <button type="button" className="inq-link inq-link-inline" onClick={() => void withdraw()}>{t('messaging.consent.ui.withdraw')}</button>
                )}
                {consent.state === 'withdrawn' && (
                    <button type="button" className="inq-link inq-link-inline" onClick={() => void ensureConsent({ sending: false })}>{t('messaging.consent.ui.agreeAgain')}</button>
                )}
            </span>
            {failed && <span className="ms-book-error" role="alert">{t('messaging.consent.ui.withdrawFailed')}</span>}
        </p>
    );
}
