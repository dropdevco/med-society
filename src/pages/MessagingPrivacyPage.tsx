import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { NOTICE, PRIVACY_POLICY_URL } from '../lib/messagingNotice';
import '../components/messages/messages.css';

const SECTIONS = ['s1', 's2', 's3', 's4', 's5', 's6'] as const;
/** The parts of "Your rights", each with its name in bold. */
const RIGHTS = ['copy', 'erase', 'message', 'withdraw'] as const;

/**
 * /messages/privacy: the privacy notice for messages and appointments, in the reader's language. It is
 * what a patient agrees to before their first message or request (the dialog links here), and it
 * stays readable afterwards from the Messages page. Open to anyone, signed in or not.
 */
export function MessagingPrivacyPage() {
    const { t, i18n } = useTranslation();
    const title = t('messaging.consent.notice.title');
    useEffect(() => {
        const prev = document.title;
        document.title = `${title} | MedSociety`;
        return () => { document.title = prev; };
    }, [title]);

    // The notice is named by its date; shown as a date, not as a code.
    const date = new Date(`${NOTICE.version}T12:00:00Z`).toLocaleDateString(i18n.language, { dateStyle: 'long', timeZone: 'UTC' });

    return (
        <main id="main-content" className="ms-book msg-notice">
            <h1>{title}</h1>
            <p className="ms-book-sub">{t('messaging.consent.ui.version', { date })}</p>
            {(NOTICE.updates as readonly string[]).includes(NOTICE.version) && (
                <section className="msg-notice-changes">
                    <h2>{t('messaging.consent.ui.whatChanged')}</h2>
                    <ul>{(t(`messaging.consent.updates.${NOTICE.version}`, { returnObjects: true }) as string[]).map((c) => <li key={c}>{c}</li>)}</ul>
                </section>
            )}
            {SECTIONS.map((s) => (
                <section key={s}>
                    <h2>{t(`messaging.consent.notice.${s}.title`)}</h2>
                    <p>{t(`messaging.consent.notice.${s}.body`)}</p>
                    {s === 's4' && <p>{t('messaging.consent.notice.s4.companies')}</p>}
                    {s === 's5' && RIGHTS.map((r) => (
                        <p key={r}><strong>{t(`messaging.consent.notice.s5.${r}.title`)}</strong> {t(`messaging.consent.notice.s5.${r}.body`)}</p>
                    ))}
                </section>
            ))}
            <p className="msg-notice-links">
                <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">{t('messaging.consent.ui.policy')}</a>
                <Link to="/messages">{t('messaging.consent.ui.backToMessages')}</Link>
            </p>
        </main>
    );
}
