import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { myDoctorIds, useMediaQuery, type Me } from '../lib/messaging';
import { errorKey } from '../lib/appointments';
import type { ClinicSetup } from '../lib/setup';
import { compareNames, nameMatches } from '../utils/nameSearch';
import { confirmDialog } from '../components/form/confirm';
import { Select } from '../components/form/Select';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { ClinicAppointmentTabs } from '../components/appointments/ClinicAppointmentTabs';
import { FindBox } from '../components/appointments/FindBox';
import { HoursBoard } from '../components/appointments/setup/HoursBoard';
import { useClinicAt, useClinicSetup } from '../components/appointments/setup/useClinicSetup';
import { useSetupWords } from '../components/appointments/setup/usePeople';
import { useLeaveGuard } from '../hooks/useLeaveGuard';
import '../components/appointments/setup/setup.css';

/**
 * /appointments/clinic/hours: when each doctor can be booked, for each service. The clinic's team sees and changes
 * everyone's; a doctor their own. The second version of Settings and My hours, behind VITE_NEW_APPOINTMENTS until
 * it takes over (docs/appointments-architecture-plan.md).
 */
export function ClinicHoursPage() {
    const { t } = useTranslation();
    return <AppointmentPage title={t('appointments.setup.hoursTab')} why={t('appointments.setup.signIn')} wide="full">{(me) => <Clinic key={me.userId} me={me} />}</AppointmentPage>;
}

function Clinic({ me }: { me: Me }) {
    const { t } = useTranslation();
    const { at, listings, names, setParams } = useClinicAt(me);
    const [touched, setTouched] = useState(false);
    useLeaveGuard(touched, t('appointments.settings.leave'), t('appointments.settings.discard'));
    if (!at) return <><h1>{t('appointments.setup.hoursTab')}</h1><p className="ap-sub">{t('appointments.setup.clinicsOnly')}</p></>;
    async function choose(id: string) {
        if (touched && !(await confirmDialog(t('appointments.settings.leave'), { confirm: t('appointments.settings.discard'), danger: true }))) return;
        setTouched(false);
        setParams({ at: id });
    }
    return (
        <>
            <ClinicAppointmentTabs me={me} listingId={at} listings={listings} nameOf={(id) => names[id] ?? t('messaging.aClinic')} onListing={(id) => void choose(id)} />
            <Hours key={at} me={me} listingId={at} touched={touched} onTouched={setTouched} />
        </>
    );
}

function Hours({ me, listingId, touched, onTouched }: { me: Me; listingId: string; touched: boolean; onTouched: (on: boolean) => void }) {
    const { t } = useTranslation();
    const { params, setParams } = useClinicAt(me);
    const { setup, error, changed } = useClinicSetup(listingId, me.userId);
    const words = useSetupWords(setup);
    const narrow = useMediaQuery('(max-width: 860px)');
    const [find, setFind] = useState('');
    if (!setup) return <p className="msg-empty">{error ? t(errorKey(error.code)) : t('messaging.loading')}</p>;

    const isMine = (id: string) => myDoctorIds(me, listingId).includes(id);
    const people = [...setup.people].sort((a, b) => compareNames(words.personName(a.id), words.personName(b.id)));
    // Somebody who works there opens on their own hours.
    const who = people.find((p) => p.id === params.get('who')) ?? people.find((p) => isMine(p.id)) ?? people[0];
    if (!who) return <p className="ap-note">{t('appointments.setup.nobody')}</p>;
    const solo = setup.people.length === 1 && who.id === listingId;
    async function choose(id: string) {
        if (id === who!.id || (touched && !(await confirmDialog(t('appointments.settings.leave'), { confirm: t('appointments.settings.discard'), danger: true })))) return;
        onTouched(false);
        // Replaces this entry: Back leaves the page, rather than going through every doctor looked at.
        setParams({ ...(params.get('at') ? { at: params.get('at')! } : {}), who: id }, { replace: true });
    }
    const offers = (s: ClinicSetup, id: string) => s.services.filter((v) => v.needsAppointment && s.does.some((d) => d.service === v.id && d.calendar === id)).map(words.serviceName).join(', ');
    const found = people.filter((p) => nameMatches(`${words.personName(p.id)} ${words.specialty(p.id)}`, find));
    return (
        <div className={`su-page${people.length > 1 && !narrow ? ' has-people' : ''}`}>
            {people.length > 1 && (narrow ? (
                <Select value={who.id} aria-label={t('appointments.setup.doctorsTitle')} onChange={(id) => void choose(id)} search={{ label: t('appointments.setup.findDoctor'), none: (q) => t('appointments.find.none', { q }) }}>
                    {people.map((p) => <option key={p.id} value={p.id}>{words.personName(p.id)}</option>)}
                </Select>
            ) : (
                <aside>
                    <h2>{t('appointments.setup.doctorsTitle')}</h2>
                    <FindBox value={find} onChange={setFind} label={t('appointments.setup.findDoctor')} />
                    <ul>{found.map((p) => (
                        <li key={p.id}><button type="button" aria-pressed={p.id === who.id} onClick={() => void choose(p.id)}><strong>{words.personName(p.id)}</strong><small>{offers(setup, p.id) || t('appointments.setup.offersNothing')}</small></button></li>
                    ))}</ul>
                    {found.length === 0 && <p className="ap-sub">{t('appointments.find.none', { q: find.trim() })}</p>}
                </aside>
            ))}
            <HoursBoard key={who.id} setup={setup} calendar={who.id} mine={isMine(who.id)} solo={solo} userId={me.userId} narrow={narrow} words={words} onSetup={changed} onTouched={onTouched} />
        </div>
    );
}
