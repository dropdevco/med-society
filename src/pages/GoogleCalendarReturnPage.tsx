import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MessagingError, messagingApi, ownDoctorIds, type Me } from '../lib/messaging';
import { errorKey } from '../lib/appointments';
import { AppointmentPage } from '../components/appointments/AppointmentPage';

/**
 * /appointments/google: where Google sends someone back after "Connect Google Calendar". Hands
 * its one-time code to our server and goes on to where they began: the clinic's settings, or a doctor's
 * own calendar. The code leaves the address bar
 * before anything else, so it isn't kept in the history.
 */
export function GoogleCalendarReturnPage() {
    const { t } = useTranslation();
    const [came] = useState(() => {
        const q = new URLSearchParams(window.location.search);
        return { state: q.get('state'), code: q.get('code'), declined: q.get('error') === 'access_denied' };
    });
    useEffect(() => { window.history.replaceState(window.history.state, '', window.location.pathname); }, []);
    return (
        <AppointmentPage title={t('appointments.settings.google.title')} why={t('appointments.clinic.signIn')}>
            {(me) => <Finish key={me.userId} me={me} came={came} />}
        </AppointmentPage>
    );
}

function Finish({ me, came }: { me: Me; came: { state: string | null; code: string | null; declined: boolean } }) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [wrong, setWrong] = useState<string | null>(came.declined ? 'appointments.settings.google.declined' : came.state && came.code ? null : 'appointments.settings.google.startOver');
    // The code works once: never sent twice.
    const sent = useRef(false);
    useEffect(() => {
        if (wrong || sent.current) return;
        sent.current = true;
        messagingApi<{ listingId: string; own: boolean }>('POST', '/google-calendar/finish', { state: came.state, code: came.code })
            .then(({ listingId, own }) => navigate(own ? `/appointments/calendar?at=${listingId}` : `/appointments/clinic/settings?at=${listingId}#google-calendar`, { replace: true, state: { connected: true } }))
            .catch((err: unknown) => {
                const code = err instanceof MessagingError ? err.code : undefined;
                // There is no form here to check: an address that isn't as Google wrote it means starting over.
                setWrong(errorKey(code === 'invalid_request' ? 'google_start_over' : code));
            });
    }, [came, wrong, navigate]);
    return (
        <>
            <h1>{t('appointments.settings.google.title')}</h1>
            {wrong ? <p className="ap-note" role="alert">{t(wrong)}</p> : <p className="ap-sub" role="status">{t('appointments.settings.google.finishing')}</p>}
            {wrong && (
                // Which of the two they began isn't known once it went wrong: a doctor with a listing of their own may have been at either.
                <p className="ap-actions">
                    {ownDoctorIds(me).length > 0 && <Link className="ms-mytrips-primary msg-signin" to="/appointments/calendar">{t('appointments.myCalendar.title')}</Link>}
                    {(me.listings.length > 0 || ownDoctorIds(me).length === 0) && <Link className="ms-mytrips-ghost" to="/appointments/clinic/settings">{t('appointments.settings.google.back')}</Link>}
                </p>
            )}
        </>
    );
}
