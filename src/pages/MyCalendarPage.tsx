import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MessagingError, clinicsOf, clinicsWith, messagingApi, ownDoctorIds, useMessagingGet, type Me } from '../lib/messaging';
import { errorKey, isGoogleAddress, type OwnGoogleCalendar } from '../lib/appointments';
import { compareNames, LONG_LIST, nameMatches } from '../utils/nameSearch';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { ClinicAppointmentTabs } from '../components/appointments/ClinicAppointmentTabs';
import { FindBox } from '../components/appointments/FindBox';
import { Select } from '../components/form/Select';
import { confirmDialog } from '../components/form/confirm';
import { useAppointmentWords } from '../components/appointments/words';

/**
 * /appointments/calendar: a doctor's own Google Calendar (ADR 0026), connected once and used at every
 * clinic they take appointments at. Only the doctor sees it; a clinic sees when they are busy.
 */
export function MyCalendarPage() {
    const { t } = useTranslation();
    return (
        <AppointmentPage title={t('appointments.myCalendar.title')} why={t('appointments.myCalendar.signIn')}>
            {(me) => <Mine key={me.userId} me={me} />}
        </AppointmentPage>
    );
}

function Mine({ me }: { me: Me }) {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const doctors = ownDoctorIds(me);
    const listings = clinicsOf(me);
    const words = useAppointmentWords([...new Set([...doctors, ...listings])]);
    const ownId = doctors.find((id) => id === params.get('at')) ?? doctors[0];
    const clinics = (ownId ? clinicsWith(me, ownId) : []).map(words.clinicName).sort(compareNames);
    return (
        <>
            {listings[0] && <ClinicAppointmentTabs me={me} listingId={listings[0]} listings={listings} canSet={me.listings.length > 0} nameOf={words.clinicName} />}
            <header className="ap-head">
                <h1>{t('appointments.myCalendar.title')}</h1>
                <p className="ap-sub">{t(ownId ? 'appointments.myCalendar.why' : 'appointments.myCalendar.doctorsOnly')}</p>
            </header>
            {ownId && (
                <>
                    {doctors.length > 1 && (
                        <Select value={ownId} aria-label={t('appointments.myCalendar.which')} onChange={(id) => setParams({ at: id })}>
                            {doctors.map((id) => <option key={id} value={id}>{words.clinicName(id)}</option>)}
                        </Select>
                    )}
                    <Connection key={ownId} ownId={ownId} userId={me.userId} />
                    <ul className="ap-facts">
                        <li>{t('appointments.myCalendar.private')}</li>
                        {clinics.length > 0 && <li>{t('appointments.myCalendar.usedAt', { names: clinics.join(', ') })}</li>}
                        <li>{t('appointments.myCalendar.alerts')} <Link to="/messages/alerts">{t('appointments.myCalendar.alertsLink')}</Link></li>
                    </ul>
                </>
            )}
        </>
    );
}

function Connection({ ownId, userId }: { ownId: string; userId: string }) {
    const { t } = useTranslation();
    const justOn = (useLocation().state as { connected?: boolean } | null)?.connected === true;
    const read = useMessagingGet<OwnGoogleCalendar>(`/doctors/${ownId}/google-calendar?u=${userId}`);
    const [changed, setChanged] = useState<OwnGoogleCalendar | null>(null);
    const [busy, setBusy] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [note, setNote] = useState<{ good: boolean; text: string } | null>(null);
    const [find, setFind] = useState('');
    const google = changed ?? read.data;
    if (!google) return <p className={read.error ? 'ap-note' : 'msg-empty'}>{read.error ? t(errorKey(read.error.code)) : t('messaging.loading')}</p>;

    const failed = (err: unknown) => setNote({ good: false, text: t(errorKey(err instanceof MessagingError ? err.code : undefined)) });
    async function send(path: string, body: object, said: string) {
        setBusy(true);
        setNote(null);
        try {
            setChanged(await messagingApi<OwnGoogleCalendar>('POST', `/doctors/${ownId}/google-calendar/${path}`, body));
            setNote({ good: true, text: said });
        } catch (err) { failed(err); } finally { setBusy(false); }
    }
    async function connect() {
        setLeaving(true);
        setNote(null);
        try {
            const { url } = await messagingApi<{ url: string }>('POST', `/doctors/${ownId}/google-calendar/connect`, {});
            if (!isGoogleAddress(url, window.location.origin)) throw new MessagingError(0, 'network');
            window.location.assign(url);
        } catch (err) { setLeaving(false); failed(err); }
    }
    const disconnect = async () => {
        if (await confirmDialog(t('appointments.myCalendar.disconnectAsk'), { confirm: t('appointments.settings.google.disconnect'), danger: true })) await send('disconnect', {}, t('appointments.settings.google.disconnected'));
    };

    const { status, mine, chosen } = google;
    // Their main one first; one that is ticked but no longer there can still be unticked.
    const calendars = [...(google.calendars ?? [])].sort((a, b) => Number(b.main ?? false) - Number(a.main ?? false) || compareNames(a.name, b.name));
    const gone = google.calendars ? chosen.filter((id) => !calendars.some((c) => c.id === id)) : [];
    const nameOf = (c: { id: string; name: string }) => (calendars.some((o) => o.id !== c.id && o.name === c.name) ? `${c.name} (${c.id})` : c.name);
    const rows = [...gone.map((id) => ({ id, label: t('appointments.settings.google.gone') })), ...calendars.map((c) => ({ id: c.id, label: nameOf(c) }))].filter((c) => nameMatches(c.label, find.trim()));

    return (
        <section className="ap-set">
            <h2>{t('appointments.settings.google.title')}{status === 'on' && <span className="msg-pill is-info ap-google-on">{t('appointments.settings.google.on')}</span>}</h2>
            {google.invented && <p className="ap-sub">{t('appointments.settings.google.invented')}</p>}
            {status === 'broken' && <p className="ap-note" role="status">{t('appointments.settings.google.broken')}</p>}
            {status === 'away' && <p className="ap-note" role="status">{t('appointments.settings.google.away')}</p>}
            {status !== 'off' && !mine && <p className="ap-note">{t('appointments.myCalendar.notYours')}</p>}
            {status === 'on' && mine && (
                <>
                    {justOn && !note && <p className="ap-note is-good" role="status">{t('appointments.myCalendar.justOn')}</p>}
                    <fieldset className="ap-ticks">
                        <legend>{t('appointments.myCalendar.tickWhich')}</legend>
                        {calendars.length >= LONG_LIST && <FindBox value={find} onChange={setFind} label={t('appointments.find.name')} />}
                        {rows.length === 0 && find.trim() && <p className="ap-sub">{t('appointments.find.none', { q: find.trim() })}</p>}
                        {rows.map((c) => (
                            <label key={c.id} className="ap-check">
                                <input type="checkbox" checked={chosen.includes(c.id)} disabled={busy}
                                    onChange={() => void send('choose', { googleId: c.id, on: !chosen.includes(c.id) }, t('appointments.settings.google.saved'))} />
                                <span>{c.label}</span>
                            </label>
                        ))}
                    </fieldset>
                    {chosen.length === 0 && <p className="ap-note">{t('appointments.myCalendar.noneTicked')}</p>}
                    <p className="ap-sub">{t('appointments.settings.google.allDay')}</p>
                </>
            )}
            <p className={note && !note.good ? 'acct-msg acct-msg--error' : 'ap-sub'} role="status" hidden={!note}>{note?.text}</p>
            <div className="ap-actions">
                {(status === 'off' || status === 'broken' || !mine) && (
                    <button type="button" className="ms-mytrips-primary" disabled={busy || leaving} onClick={() => void connect()}>
                        {t(leaving ? 'appointments.settings.google.going' : status === 'broken' && mine ? 'appointments.settings.google.again' : 'appointments.settings.google.connect')}
                    </button>
                )}
                {status === 'away' && <button type="button" className="ms-mytrips-ghost" disabled={busy || read.loading} onClick={() => { setChanged(null); setNote(null); read.reload(); }}>{t('appointments.settings.google.retry')}</button>}
                {status !== 'off' && <button type="button" className="inq-link ap-remove" disabled={busy || leaving} onClick={() => void disconnect()}>{t('appointments.settings.google.disconnect')}</button>}
            </div>
        </section>
    );
}
