import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { NEW_APPOINTMENTS, doctorPlaces, ownDoctorIds, setsAppointments, type Me } from '../../lib/messaging';
import { Select } from '../form/Select';

/** Appointments | Settings for a clinic, and which clinic when the person answers for several. A doctor also has My hours, at each clinic they work at, and My calendar, the same at all of them. */
export function ClinicAppointmentTabs({ me, listingId, listings, nameOf, onListing }: {
    me: Me; listingId: string; listings: string[]; nameOf: (id: string) => string; /** Not on a doctor's own pages: My calendar isn't one clinic's, and My hours has its own choice. */ onListing?: (id: string) => void;
}) {
    const { t } = useTranslation();
    const { pathname, search } = useLocation();
    const onSettings = pathname.startsWith('/appointments/clinic/settings');
    const onCalendar = pathname.startsWith('/appointments/calendar');
    const onHours = pathname.startsWith('/appointments/hours');
    const onNew = pathname.startsWith('/appointments/clinic/hours') ? 'hours' : pathname.startsWith('/appointments/clinic/services') ? 'services' : null;
    const onList = !onSettings && !onCalendar && !onHours && !onNew;
    const at = listings.length > 1 ? `?at=${listingId}` : '';
    return (
        <div className="ap-bar">
            <nav className="ms-mytrips-tabs msg-switch" aria-label={t('appointments.clinic.title')}>
                <Link to={`/appointments/clinic${at}`} className={onList ? 'is-on' : ''} aria-current={onList ? 'page' : undefined}>{t('appointments.clinic.tab')}</Link>
                {NEW_APPOINTMENTS && <Link to={`/appointments/clinic/hours${at}`} className={onNew === 'hours' ? 'is-on' : ''} aria-current={onNew === 'hours' ? 'page' : undefined}>{t('appointments.setup.hoursTab')}</Link>}
                {NEW_APPOINTMENTS && setsAppointments(me, listingId) && <Link to={`/appointments/clinic/services${at}`} className={onNew === 'services' ? 'is-on' : ''} aria-current={onNew === 'services' ? 'page' : undefined}>{t('appointments.setup.servicesTab')}</Link>}
                {!NEW_APPOINTMENTS && setsAppointments(me, listingId) && <Link to={`/appointments/clinic/settings${at}`} className={onSettings ? 'is-on' : ''} aria-current={onSettings ? 'page' : undefined}>{t('appointments.settings.tab')}</Link>}
                {/* On My hours it leads to what is open: somebody can be two doctors at one clinic, and what they typed stays. */}
                {!NEW_APPOINTMENTS && doctorPlaces(me).length > 0 && <Link to={`/appointments/hours${onHours ? search : at}`} className={onHours ? 'is-on' : ''} aria-current={onHours ? 'page' : undefined}>{t('appointments.hours.title')}</Link>}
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
