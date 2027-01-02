import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { myDoctorIds, useMediaQuery, type Me } from '../lib/messaging';
import { errorKey } from '../lib/appointments';
import { isDayText } from '../lib/visits';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { ClinicAppointmentTabs } from '../components/appointments/ClinicAppointmentTabs';
import { CalendarBoard } from '../components/appointments/calendar/CalendarBoard';
import { isView, type Spot } from '../components/appointments/calendar/useCalendar';
import { useDesk } from '../components/appointments/calendar/useDesk';
import { useClinicAt } from '../components/appointments/setup/useClinicSetup';
import { confirmDialog } from '../components/form/confirm';
import { useLeaveGuard } from '../hooks/useLeaveGuard';
import '../components/appointments/setup/setup.css';
import '../components/appointments/calendar/calendar.css';

/**
 * /appointments/clinic with VITE_NEW_APPOINTMENTS: the clinic's calendar. Its team sees everyone's; a doctor, their
 * own. Takes the place of ClinicAppointmentsPage, which still shows while that is off
 * (docs/appointments-architecture-plan.md, step 4).
 */
export function ClinicCalendarPage() {
    const { t } = useTranslation();
    return <AppointmentPage title={t('appointments.calendar.tab')} why={t('appointments.calendar.signIn')} wide="full">{(me) => <Clinic key={me.userId} me={me} />}</AppointmentPage>;
}

function Clinic({ me }: { me: Me }) {
    const { t } = useTranslation();
    const { at, listings, names, setParams } = useClinicAt(me);
    const [touched, setTouched] = useState(false);
    useLeaveGuard(touched, t('appointments.calendar.leaveNew'), t('appointments.settings.discard'));
    if (!at) return <><h1>{t('appointments.calendar.tab')}</h1><p className="ap-sub">{t('appointments.setup.clinicsOnly')}</p></>;
    async function choose(id: string) {
        if (touched && !(await confirmDialog(t('appointments.calendar.leaveNew'), { confirm: t('appointments.settings.discard'), danger: true }))) return;
        setTouched(false);
        setParams({ at: id });
    }
    return (
        <>
            <ClinicAppointmentTabs me={me} listingId={at} listings={listings} nameOf={(id) => names[id] ?? t('messaging.aClinic')} onListing={(id) => void choose(id)} />
            <Calendar key={at} me={me} listingId={at} onTouched={setTouched} />
        </>
    );
}

function Calendar({ me, listingId, onTouched }: { me: Me; listingId: string; onTouched: (on: boolean) => void }) {
    const { t } = useTranslation();
    const { params, setParams } = useClinicAt(me);
    const narrow = useMediaQuery('(max-width: 860px)');
    const { desk, error } = useDesk(me, listingId, narrow);
    if (!desk) return <p className="msg-empty">{error ? t(errorKey(error.code)) : t('messaging.loading')}</p>;
    if (desk.people.length === 0) return <p className="ap-note">{t('appointments.setup.nobody')}</p>;
    const [view, day, who] = [params.get('view'), params.get('day'), params.get('who')];
    const spot: Spot = { view: isView(view) ? view : desk.alone && !narrow ? 'week' : 'day', day: isDayText(day) ? day : desk.setup.today, who: who && desk.people.includes(who) ? who : null };
    // Replaces this entry: Back leaves the page, rather than going through every day looked at.
    const go = (s: Spot) => setParams({ ...(params.get('at') ? { at: params.get('at')! } : {}), view: s.view, day: s.day, ...(s.who ? { who: s.who } : {}) }, { replace: true });
    return <CalendarBoard desk={desk} spot={spot} google={Boolean(me.googleCalendar) && myDoctorIds(me, listingId).length > 0} onSpot={go} onTouched={onTouched} />;
}
