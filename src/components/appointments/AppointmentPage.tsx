import { useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MESSAGING_DEMO, openDemoPicker, useMessagingMe, type Me } from '../../lib/messaging';
import { useSession } from '../../hooks/useSession';
import '../messages/messages.css';
import './appointments.css';

/**
 * The frame of every appointments page: the tab's title, "loading", and, for someone signed
 * out, why an account is needed and a sign-in that comes back here.
 */
export function AppointmentPage({ title, why, wide = false, children }: { title: string; why: string; wide?: boolean; children: (me: Me) => ReactNode }) {
    const { t } = useTranslation();
    const { pathname, search } = useLocation();
    const { me, loading, error } = useMessagingMe();
    const { loading: sessionLoading } = useSession();

    useEffect(() => {
        const prev = document.title;
        document.title = `${title} | MedSociety`;
        return () => { document.title = prev; };
    }, [title]);

    const next = encodeURIComponent(`${pathname}${search}`);
    return (
        <main id="main-content" className={`ap-page${wide ? ' is-wide' : ''}`}>
            {me ? children(me) : loading || (!MESSAGING_DEMO && sessionLoading) ? <p className="msg-empty">{t('messaging.loading')}</p> : (
                <>
                    <h1>{title}</h1>
                    <p className="ap-sub">{error ? t('appointments.error.network') : why}</p>
                    {!error && (MESSAGING_DEMO
                        ? <button type="button" className="ms-mytrips-primary" onClick={openDemoPicker}>{t('messaging.demo.signInAs')}</button>
                        : (
                            <p className="ap-actions">
                                <Link className="ms-mytrips-primary msg-signin" to={`/login?mode=signup&next=${next}`}>{t('appointments.createAccount')}</Link>
                                <Link className="ms-mytrips-ghost" to={`/login?next=${next}`}>{t('appointments.signIn')}</Link>
                            </p>
                        ))}
                </>
            )}
        </main>
    );
}
