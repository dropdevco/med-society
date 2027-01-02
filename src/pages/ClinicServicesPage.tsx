import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { messagingApi, newClientId, setsAppointments, type Me } from '../lib/messaging';
import { errorKey } from '../lib/appointments';
import { colourOf, type ClinicSetup, type SetupService } from '../lib/setup';
import { nameMatches } from '../utils/nameSearch';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { ClinicAppointmentTabs } from '../components/appointments/ClinicAppointmentTabs';
import { FindBox } from '../components/appointments/FindBox';
import { Said, type Saying } from '../components/appointments/setup/Said';
import { OnlineDialog, ServiceDialog, type ServiceBody } from '../components/appointments/setup/ServiceDialog';
import { useClinicAt, useClinicSetup } from '../components/appointments/setup/useClinicSetup';
import { refusal, useSetupWords } from '../components/appointments/setup/usePeople';
import '../components/appointments/setup/setup.css';

/** /appointments/clinic/services: what patients can come to a clinic for, and who offers it. For its team; behind VITE_NEW_APPOINTMENTS, as Hours is. */
export function ClinicServicesPage() {
    const { t } = useTranslation();
    return <AppointmentPage title={t('appointments.setup.servicesTab')} why={t('appointments.setup.signIn')} wide>{(me) => <Clinic key={me.userId} me={me} />}</AppointmentPage>;
}

function Clinic({ me }: { me: Me }) {
    const { t } = useTranslation();
    const { at, listings, names, setParams } = useClinicAt(me);
    if (!at) return <><h1>{t('appointments.setup.servicesTab')}</h1><p className="ap-sub">{t('appointments.setup.clinicsOnly')}</p></>;
    return (
        <>
            <ClinicAppointmentTabs me={me} listingId={at} listings={listings} nameOf={(id) => names[id] ?? t('messaging.aClinic')} onListing={(id) => setParams({ at: id })} />
            {setsAppointments(me, at) ? <Services key={at} me={me} listingId={at} /> : <><h1>{t('appointments.setup.servicesTab')}</h1><p className="ap-sub">{t('appointments.setup.teamOnly')}</p></>}
        </>
    );
}

function Services({ me, listingId }: { me: Me; listingId: string }) {
    const { t } = useTranslation();
    const { setup, error: failed, changed } = useClinicSetup(listingId, me.userId);
    const words = useSetupWords(setup);
    const [find, setFind] = useState('');
    const [open, setOpen] = useState<{ service: SetupService | null; newId: string } | 'online' | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [said, setSaid] = useState<Saying | null>(null);
    const hush = useCallback(() => setSaid(null), []);
    if (!setup) return <p className="msg-empty">{failed ? t(errorKey(failed.code)) : t('messaging.loading')}</p>;

    const show = (next: typeof open) => { setError(null); setSaid(null); setOpen(next); };
    async function save(path: string, body: unknown, text: string) {
        setBusy(true);
        setError(null);
        try {
            changed(await messagingApi<ClinicSetup>('POST', `/listings/${listingId}/setup/${path}`, body));
            setOpen(null);
            setSaid({ text });
        } catch (err) {
            const key = refusal(err);
            if (key === 'appointments.setup.changedSince') { changed(null); setOpen(null); setSaid({ text: t(key), bad: true }); } else setError(t(key));
        } finally { setBusy(false); }
    }
    const solo = setup.people.length === 1 && setup.people[0]!.id === listingId;
    const doing = (s: SetupService) => setup.does.filter((d) => d.service === s.id).map((d) => d.calendar);
    const named = (id: string) => `${words.personName(id)} ${words.specialty(id)}`;
    const q = find.trim();
    const shown = setup.services.filter((s) => nameMatches(words.serviceName(s), q) || (!solo && s.needsAppointment && doing(s).some((id) => nameMatches(named(id), q))));
    /** Two names, those searched for first, and how many more. */
    function who(s: SetupService): string {
        if (!s.needsAppointment) return t('appointments.setup.justWalkIn');
        const ids = doing(s).sort((a, b) => (q ? Number(nameMatches(named(b), q)) - Number(nameMatches(named(a), q)) : 0));
        if (solo) return words.week(setup!.does.find((d) => d.service === s.id)?.week ?? []);
        if (ids.length === 0) return t('appointments.setup.noDoctor');
        const two = ids.slice(0, 2).map(words.personName).join(', ');
        return ids.length > 2 ? t('appointments.setup.andMore', { names: two, count: ids.length - 2 }) : two;
    }
    const bookable = (s: SetupService) => !s.needsAppointment || setup.does.some((d) => d.service === s.id && d.week.length > 0);
    const from = setup.noticeDays === 0 ? t('appointments.setup.sameDay') : t('appointments.setup.days', { count: setup.noticeDays });
    const at = `/appointments/clinic/hours${me.listings.length + me.doctorAt.length > 1 ? `?at=${listingId}` : ''}`;
    return (
        <>
            <header className="su-head">
                <div><h1>{t('appointments.setup.servicesTab')}</h1><p className="ap-sub">{t(solo ? 'appointments.setup.servicesSubSolo' : 'appointments.setup.servicesSub')}</p></div>
                <button type="button" className="ms-mytrips-primary" onClick={() => show({ service: null, newId: newClientId() })}>{t('appointments.setup.newService')}</button>
            </header>
            <p className="su-online">
                <span><strong>{t(setup.taking ? 'appointments.setup.onlineOn' : 'appointments.setup.onlineOff')}</strong>{setup.taking && <small>{t('appointments.setup.onlineHow', { from, months: t('appointments.setup.months', { count: setup.monthsAhead }) })}</small>}</span>
                <button type="button" className="inq-link" aria-label={t('appointments.setup.online')} onClick={() => show('online')}>{t('appointments.setup.edit')}</button>
            </p>
            {setup.services.length > 0 && <FindBox value={find} onChange={setFind} label={t(solo ? 'appointments.setup.findService' : 'appointments.setup.findEither')} />}
            {setup.services.length === 0 ? <p className="ap-sub">{t('appointments.setup.noneYet')}</p> : (
                <ul className="su-services">{shown.map((s) => (
                    <li key={s.id}><button type="button" onClick={() => show({ service: s, newId: '' })}>
                        <span aria-hidden="true" className={`su-dot ${colourOf(s)}`} />
                        <span><strong>{words.serviceName(s)}</strong><small>{s.needsAppointment ? words.length(s.minutes) : t('appointments.setup.noAppointment')}</small></span>
                        <span>{who(s)}{!bookable(s) && <em>{t('appointments.setup.notYet')}</em>}</span>
                        <b>{t('appointments.setup.edit')}</b>
                    </button></li>
                ))}</ul>
            )}
            {setup.services.length > 0 && shown.length === 0 && <p className="ap-sub">{t('appointments.find.none', { q })}</p>}
            {open === 'online' && <OnlineDialog setup={setup} busy={busy} error={error} onClose={() => setOpen(null)} onSave={(o) => void save('online', o, t('appointments.setup.savedOnline'))} />}
            {open !== null && open !== 'online' && (
                <ServiceDialog setup={setup} service={open.service} newId={open.newId} hoursLink={at} words={words} busy={busy} error={error} onClose={() => setOpen(null)}
                    onSave={(b: ServiceBody) => void save('services', b, t('appointments.setup.savedService'))} onRemove={() => void save(`services/${open.service!.id}/remove`, { stamp: open.service!.stamp }, t('appointments.setup.removedService', { service: words.serviceName(open.service!) }))} />
            )}
            <Said said={said} onDone={hush} />
        </>
    );
}
