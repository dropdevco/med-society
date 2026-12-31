import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MESSAGING_ON, useMenuCounts } from '../../lib/messaging';
import { IconArrowRight, IconMail } from '../icons/Icons';
import '../forum/forum.css';

/**
 * From managing a listing to answering its patients: the inbox, the patients list and where
 * the alerts go. Shown to everyone who runs the listing (owner, front desk, or a clinic that
 * manages a doctor's profile), because messaging lets the same people answer. The count is the
 * account's, over every listing it runs: a number only, nothing about who wrote or what.
 */
export function InboxCard() {
    const { t } = useTranslation();
    const { threads: unread } = useMenuCounts(MESSAGING_ON);
    if (!MESSAGING_ON) return null;

    return (
        <section className="forum-banner" style={{ alignItems: 'flex-start' }} aria-label={t('messaging.title')}>
            <IconMail size={20} />
            <div>
                <strong>{unread > 0 ? t('messaging.unreadMenu', { count: unread }) : t('messaging.dash.title')}</strong>
                <p>{t('messaging.dash.body')}</p>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
                    <Link to="/messages" className="forum-btn press" style={{ textDecoration: 'none' }}>
                        {t('messaging.dash.open')} <IconArrowRight size={15} weight={2} />
                    </Link>
                    <Link to="/messages/patients" className="forum-btn-ghost press">{t('messaging.patients.title')}</Link>
                    <Link to="/messages/alerts" className="forum-btn-ghost press">{t('messaging.alerts.title')}</Link>
                </div>
            </div>
        </section>
    );
}
