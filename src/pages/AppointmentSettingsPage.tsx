import { useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MessagingError, clinicsOf, doctorPlaces, messagingApi, useMessagingGet, type Me } from '../lib/messaging';
import { errorKey, type BookingSettings, type HoursChange } from '../lib/appointments';
import { bodyOf, draftOf, problemsOf, type BookingDraft } from '../lib/bookingDraft';
import { Select } from '../components/form/Select';
import { confirmDialog } from '../components/form/confirm';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { ClinicAppointmentTabs } from '../components/appointments/ClinicAppointmentTabs';
import { GoogleCalendarBox } from '../components/appointments/GoogleCalendarBox';
import { CalendarsSection } from '../components/appointments/settings/CalendarsSection';
import { DaysOffSection, ExtraDaysSection } from '../components/appointments/settings/DaysSections';
import { TypesSection } from '../components/appointments/settings/TypesSection';
import { hoursId, plus, type HoursAt } from '../components/appointments/settings/parts';
import { useAppointmentWords } from '../components/appointments/words';
import { useLeaveGuard } from '../hooks/useLeaveGuard';

const NOTICE = [0, 1, 2, 3, 5, 7, 14, 30, 60];
const AHEAD = [1, 2, 3, 6, 9, 12];

/**
 * /appointments/clinic/settings: what a clinic takes appointments for, which need none, with
 * whom (doctors, departments or the clinic as a whole), whose hours, extra open days and days
 * off. Everything is saved together, and patients see it at once. Until the first save, patients
 * can't ask for anything: that save is what opens it.
 */
export function AppointmentSettingsPage() {
    const { t } = useTranslation();
    return (
        <AppointmentPage wide title={t('appointments.settings.title')} why={t('appointments.clinic.signIn')}>
            {(me) => <Settings key={me.userId} me={me} />}
        </AppointmentPage>
    );
}

function Settings({ me }: { me: Me }) {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const listings = clinicsOf(me);
    const listingId = listings.find((id) => id === params.get('at')) ?? listings[0] ?? null;
    const saved = useMessagingGet<BookingSettings>(listingId ? `/listings/${listingId}/booking/settings?u=${me.userId}` : null);
    const [draft, setDraft] = useState<{ of: string; d: BookingDraft; from: BookingDraft; changes: HoursChange[] } | null>(null);
    /** The form as these settings are. */
    const start = (s: BookingSettings) => { const d = draftOf(s); setDraft({ of: s.listingId, d, from: d, changes: s.changes ?? [] }); };
    const [checked, setChecked] = useState(false);
    const [busy, setBusy] = useState(false);
    const [at, setAt] = useState<HoursAt | null>(null);
    const [note, setNote] = useState<{ good: boolean; text: string; stale?: boolean } | null>(null);
    const words = useAppointmentWords([...new Set([...listings, ...(saved.data?.doctors ?? []).map((d) => d.ref)])]);

    // The form starts from the first answer, and from a new one only when asked: a refresh never takes what someone typed.
    if (saved.data && draft?.of !== saved.data.listingId) start(saved.data);
    const dirty = useMemo(() => Boolean(draft) && JSON.stringify(bodyOf(draft!.d)) !== JSON.stringify(bodyOf(draft!.from)), [draft]);
    useLeaveGuard(dirty, t('appointments.settings.leave'), t('appointments.settings.discard'));

    const tabs = listingId && (
        <ClinicAppointmentTabs me={me} listingId={listingId} listings={listings} nameOf={words.clinicName}
            onListing={(id) => { void (async () => {
                if (dirty && !(await confirmDialog(t('appointments.settings.leave'), { confirm: t('appointments.settings.discard'), danger: true }))) return;
                setNote(null);
                setChecked(false);
                setParams({ at: id });
            })(); }} />
    );
    if (!listingId || saved.error?.code === 'not_yours') {
        const doctor = doctorPlaces(me).length > 0;
        return <>{tabs}<h1>{t('appointments.settings.title')}</h1><p className="ap-sub">{t(doctor ? 'appointments.settings.doctorOnly' : 'appointments.settings.teamOnly')}</p><Link className="ms-mytrips-primary msg-signin" to={doctor ? '/appointments/hours' : '/appointments/clinic'}>{t(doctor ? 'appointments.hours.title' : 'appointments.clinic.title')}</Link></>;
    }
    if (!draft || draft.of !== listingId || !saved.data) {
        return <>{tabs}<h1>{t('appointments.settings.title')}</h1><p className="msg-empty">{saved.error ? t(errorKey(saved.error.code)) : t('messaging.loading')}</p></>;
    }

    const d = draft.d;
    /** Never set up: saving is what lets patients ask. */
    const starting = d.version === 0;
    const problems = checked ? problemsOf(d) : [];
    const change = (next: Partial<BookingDraft>) => { setDraft({ ...draft, d: { ...d, ...next } }); setNote(null); };

    /** From one thing patients can come for, to somebody's hours for it. Whoever does only that one has their usual week there. */
    function seeHours(ref: string, type: string) {
        flushSync(() => setAt({ ref, type }));
        const there = document.getElementById(hoursId(ref, type)) ?? document.getElementById(hoursId(ref));
        there?.scrollIntoView();
        there?.querySelector('button')?.focus({ preventScroll: true });
    }

    /** `later`: a clinic still setting up keeps what it has so far, and stays closed. */
    async function save(later = false) {
        setChecked(true);
        if (problemsOf(d).length > 0) { setNote({ good: false, text: t('appointments.settings.fix') }); return; }
        setBusy(true);
        setNote(null);
        try {
            const next = await messagingApi<BookingSettings>('POST', `/listings/${listingId}/booking/settings`, { ...bodyOf(d), accepting: d.accepting && !later });
            start(next);
            setChecked(false);
            setNote({ good: true, text: t(starting && next.accepting ? 'appointments.settings.started' : next.accepting ? 'appointments.settings.saved' : 'appointments.settings.savedClosed') });
        } catch (err) {
            const code = err instanceof MessagingError ? err.code : undefined;
            setNote({ good: false, text: t(errorKey(code)), stale: code === 'settings_changed' });
        } finally { setBusy(false); }
    }
    async function loadLatest() {
        try {
            start(await messagingApi<BookingSettings>('GET', `/listings/${listingId}/booking/settings`));
            setNote(null);
        } catch (err) { setNote({ good: false, text: t(errorKey(err instanceof MessagingError ? err.code : undefined)), stale: true }); }
    }

    return (
        <>
            {tabs}
            <header className="ap-head">
                <h1>{t('appointments.settings.title')}</h1>
                <p className="ap-sub">{words.clinicName(listingId)}</p>
            </header>

            {starting && <p className="ap-note">{t('appointments.settings.notYet')}</p>}

            <section className="ap-set">
                {!starting && (
                    <label className="ap-check is-strong">
                        <input type="checkbox" checked={d.accepting} onChange={() => change({ accepting: !d.accepting })} />
                        {t('appointments.settings.accepting')}
                    </label>
                )}
                {!d.accepting && <p className="ap-sub">{t('appointments.settings.acceptingOff')}</p>}
                <div className="ap-pair">
                    <label className="ap-field">
                        <span>{t('appointments.settings.notice')}</span>
                        <Select value={d.noticeDays} onChange={(v) => change({ noticeDays: Number(v) })}>
                            {plus(NOTICE, d.noticeDays).map((n) => <option key={n} value={n}>{n === 0 ? t('appointments.settings.sameDay') : t('appointments.settings.days', { count: n })}</option>)}
                        </Select>
                    </label>
                    <label className="ap-field">
                        <span>{t('appointments.settings.ahead')}</span>
                        <Select value={d.monthsAhead} onChange={(v) => change({ monthsAhead: Number(v) })}>
                            {plus(AHEAD, d.monthsAhead).map((n) => <option key={n} value={n}>{t('appointments.settings.months', { count: n })}</option>)}
                        </Select>
                    </label>
                </div>
            </section>

            <TypesSection d={d} listingHours={saved.data.listingHours} seeHours={seeHours} words={words} problems={problems} change={change} />
            <CalendarsSection d={d} settings={saved.data} changes={draft.changes} at={at} setAt={setAt} words={words} problems={problems} change={change} />
            <GoogleCalendarBox key={listingId} listingId={listingId} userId={me.userId} dirty={dirty} words={words}
                people={draft.from.calendars.filter((c) => draft.from.types.some((x) => x.needsAppointment && x.calendars.includes(c.ref)))} />
            <ExtraDaysSection d={d} zone={saved.data.timeZone} words={words} change={change} />
            <DaysOffSection d={d} zone={saved.data.timeZone} words={words} change={change} />

            <div className="ap-savebar">
                <span role="status" className={note && !note.good ? 'acct-msg--error' : ''}>{note?.text ?? (dirty ? t('appointments.settings.unsaved') : '')}</span>
                {note?.stale && <button type="button" className="ms-mytrips-ghost" onClick={() => void loadLatest()}>{t('appointments.settings.loadLatest')}</button>}
                {dirty && !note?.stale && <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => { setDraft({ ...draft, d: draft.from }); setChecked(false); setNote(null); }}>{t('appointments.settings.discard')}</button>}
                {starting && dirty && !note?.stale && <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => void save(true)}>{t('appointments.settings.saveLater')}</button>}
                <button type="button" className="ms-mytrips-primary" disabled={busy || (starting ? d.types.length === 0 : !dirty)} onClick={() => void save()}>{t(busy ? 'appointments.settings.saving' : starting ? 'appointments.settings.start' : 'appointments.settings.save')}</button>
            </div>
        </>
    );
}
