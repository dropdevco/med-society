import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Select } from '../form/Select';

/** Appointments | Settings for a clinic, and which clinic when the person answers for several. */
export function ClinicAppointmentTabs({ listingId, listings, canSet, nameOf, onListing }: {
    listingId: string; listings: string[]; canSet: boolean; nameOf: (id: string) => string; onListing: (id: string) => void;
}) {
    const { t } = useTranslation();
    const onSettings = useLocation().pathname.startsWith('/appointments/clinic/settings');
    const at = listings.length > 1 ? `?at=${listingId}` : '';
    return (
        <div className="ap-bar">
            <nav className="ms-mytrips-tabs msg-switch" aria-label={t('appointments.clinic.title')}>
                <Link to={`/appointments/clinic${at}`} className={onSettings ? '' : 'is-on'} aria-current={onSettings ? undefined : 'page'}>{t('appointments.clinic.tab')}</Link>
                {canSet && <Link to={`/appointments/clinic/settings${at}`} className={onSettings ? 'is-on' : ''} aria-current={onSettings ? 'page' : undefined}>{t('appointments.settings.tab')}</Link>}
            </nav>
            {listings.length > 1 && (
                <Select value={listingId} aria-label={t('appointments.clinic.which')} onChange={onListing}>
                    {listings.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}
                </Select>
            )}
        </div>
    );
}
