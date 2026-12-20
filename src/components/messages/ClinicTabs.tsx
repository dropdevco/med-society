import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

/**
 * Inbox | Patients | Alerts, for the clinic side: the inbox is for replying, Patients for
 * managing each person (their doctors, summary and what has happened), Alerts for where
 * the "something is waiting" notices go.
 */
export function ClinicTabs() {
    const { t } = useTranslation();
    const { pathname } = useLocation();
    // Every /messages page is the inbox (an open conversation included) except the Patients and Alerts ones.
    const onPatients = pathname.startsWith('/messages/patients');
    const onAlerts = pathname.startsWith('/messages/alerts');
    const onInbox = !onPatients && !onAlerts;
    return (
        <nav className="ms-mytrips-tabs msg-switch" aria-label={t('messaging.patients.switchLabel')}>
            <Link to="/messages" className={onInbox ? 'is-on' : ''} aria-current={onInbox ? 'page' : undefined}>{t('messaging.inbox')}</Link>
            <Link to="/messages/patients" className={onPatients ? 'is-on' : ''} aria-current={onPatients ? 'page' : undefined}>{t('messaging.patients.title')}</Link>
            <Link to="/messages/alerts" className={onAlerts ? 'is-on' : ''} aria-current={onAlerts ? 'page' : undefined}>{t('messaging.alerts.title')}</Link>
        </nav>
    );
}
