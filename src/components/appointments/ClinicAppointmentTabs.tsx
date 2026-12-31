import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ownDoctorIds, type Me } from '../../lib/messaging';
import { Select } from '../form/Select';

/** Appointments | Settings for a clinic, and which clinic when the person answers for several. A doctor also has My calendar, the same at every clinic. */
export function ClinicAppointmentTabs({ me, listingId, listings, canSet, nameOf, onListing }: {
    me: Me; listingId: string; listings: string[]; canSet: boolean; nameOf: (id: string) => string; /** Not on My calendar: it isn't one clinic's. */ onListing?: (id: string) => void;
}) {
    const { t } = useTranslation();
    const { pathname } = useLocation();
    const onSettings = pathname.startsWith('/appointments/clinic/settings');
    const onCalendar = pathname.startsWith('/appointments/calendar');
    const onList = !onSettings && !onCalendar;
    const at = listings.length > 1 ? `?at=${listingId}` : '';
    return (
        <div className="ap-bar">
            <nav className="ms-mytrips-tabs msg-switch" aria-label={t('appointments.clinic.title')}>
                <Link to={`/appointments/clinic${at}`} className={onList ? 'is-on' : ''} aria-current={onList ? 'page' : undefined}>{t('appointments.clinic.tab')}</Link>
                {canSet && <Link to={`/appointments/clinic/settings${at}`} className={onSettings ? 'is-on' : ''} aria-current={onSettings ? 'page' : undefined}>{t('appointments.settings.tab')}</Link>}
                {me.googleCalendar && ownDoctorIds(me).length > 0 && <Link to="/appointments/calendar" className={onCalendar ? 'is-on' : ''} aria-current={onCalendar ? 'page' : undefined}>{t('appointments.myCalendar.title')}</Link>}
            </nav>
            {onListing && listings.length > 1 && (
                <Select value={listingId} aria-label={t('appointments.clinic.which')} onChange={onListing}>
                    {listings.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}
                </Select>
            )}
        </div>
    );
}
