import { useTranslation } from 'react-i18next';

/**
 * LOCAL ONLY (npm run messaging:dev): says that messages here go to this computer's messaging
 * database, not to the real one, so a tester with a real account never mistakes it for the site.
 */
export function DevLabel() {
    const { t } = useTranslation();
    return (
        <div className="msg-demo">
            <span className="msg-demo-pill msg-dev-pill" role="note">
                <span className="msg-demo-tag">{t('messaging.dev.tag')}</span>
                {t('messaging.dev.note')}
            </span>
        </div>
    );
}
