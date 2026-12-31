import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MessagingError, clinicsOf, doctorPlaces, messagingApi, ownDoctorIds, useMessagingGet, type Me } from '../lib/messaging';
import { errorKey, type DoctorHours } from '../lib/appointments';
import { hoursBodyOf, hoursDraftFrom, onlyExtra, problemsOf, typesOf, usualWeek, type BookingDraft, type CalendarDraft } from '../lib/bookingDraft';
import { compareNames, LONG_LIST } from '../utils/nameSearch';
import { Select } from '../components/form/Select';
import { confirmDialog } from '../components/form/confirm';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { ClinicAppointmentTabs } from '../components/appointments/ClinicAppointmentTabs';
import { DaysOffSection, ExtraDaysSection } from '../components/appointments/settings/DaysSections';
import { HoursChanges } from '../components/appointments/settings/HoursChanges';
import { KindHours } from '../components/appointments/settings/KindHours';
import { ServicesChoice } from '../components/appointments/settings/ServicesChoice';
import { WeekChoice } from '../components/appointments/settings/WeekChoice';
import { useAppointmentWords, type AppointmentWords } from '../components/appointments/words';
import { useLeaveGuard } from '../hooks/useLeaveGuard';

/**
 * /appointments/hours: which of the clinic's services a doctor does, their hours, days off and extra days, at
 * each clinic they work at, for them to change (ADR 0025). Patients see it at once, and the clinic sees what was changed. What is
 * booked stays. The clinic's team can still change them, in the clinic's settings.
 */
export function MyHoursPage() {
    const { t } = useTranslation();
    return (
        <AppointmentPage title={t('appointments.hours.title')} why={t('appointments.hours.signIn')}>
            {(me) => <Mine key={me.userId} me={me} />}
        </AppointmentPage>
    );
}

function Mine({ me }: { me: Me }) {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const [dirty, setDirty] = useState(false);
    const listings = clinicsOf(me);
    const words = useAppointmentWords([...new Set([...listings, ...ownDoctorIds(me)])]);
    const several = ownDoctorIds(me).length > 1;
    const places = doctorPlaces(me)
        .map((p) => ({ ...p, key: `${p.clinicId}.${p.own}`, name: `${words.clinicName(p.clinicId)}${several ? ` · ${words.clinicName(p.own)}` : ''}` }))
        .sort((a, b) => compareNames(a.name, b.name));
    const at = places.find((p) => p.key === params.get('at')) ?? places.find((p) => p.clinicId === params.get('at')) ?? places[0];
    async function choose(key: string) {
        if (dirty && !(await confirmDialog(t('appointments.settings.leave'), { confirm: t('appointments.settings.discard'), danger: true }))) return;
        setDirty(false);
        setParams({ at: key });
    }
    const tabsAt = at?.clinicId ?? listings[0];
    return (
        <>
            {tabsAt && <ClinicAppointmentTabs me={me} listingId={tabsAt} listings={listings} nameOf={words.clinicName} />}
            <header className="ap-head">
                <h1>{t('appointments.hours.title')}</h1>
                <p className="ap-sub">{at ? places.length > 1 ? t('appointments.hours.each') : at.name : t('appointments.hours.doctorsOnly')}</p>
            </header>
            {places.length > 1 && (
                <Select value={at!.key} aria-label={t('appointments.clinic.which')} onChange={(key) => void choose(key)} search={places.length >= LONG_LIST ? words.search : undefined}>
                    {places.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
                </Select>
            )}
            {at && <Hours key={at.key} clinicId={at.clinicId} own={at.own} userId={me.userId} words={words} onDirty={setDirty} />}
        </>
    );
}

function Hours({ clinicId, own, userId, words, onDirty }: { clinicId: string; /** Their listing. */ own: string; userId: string; words: AppointmentWords; onDirty: (on: boolean) => void }) {
    const { t } = useTranslation();
    const path = `/doctors/${own}/hours?clinic=${clinicId}`;
    const first = useMessagingGet<DoctorHours>(`${path}&u=${userId}`);
    /** `saved`: as the clinic has them; `d`: with what was changed here since. */
    const [form, setForm] = useState<{ saved: DoctorHours; from: BookingDraft; d: BookingDraft } | null>(null);
    const [busy, setBusy] = useState(false);
    const [checked, setChecked] = useState(false);
    const [kind, setKind] = useState<string | null>(null);
    const [note, setNote] = useState<{ good: boolean; text: string; stale?: boolean } | null>(null);
    const start = (saved: DoctorHours) => { const d = hoursDraftFrom(saved); setForm({ saved, from: d, d }); setChecked(false); onDirty(false); };
    // The form starts from the first answer only: a refresh never takes what someone typed.
    if (first.data && !form) { const d = hoursDraftFrom(first.data); setForm({ saved: first.data, from: d, d }); }
    const dirty = useMemo(() => Boolean(form) && JSON.stringify(hoursBodyOf(form!.d, form!.saved)) !== JSON.stringify(hoursBodyOf(form!.from, form!.saved)), [form]);
    useLeaveGuard(dirty, t('appointments.settings.leave'), t('appointments.settings.discard'));

    if (!form) return <p className="msg-empty">{first.error ? t(errorKey(first.error.code)) : t('messaging.loading')}</p>;
    const { saved, d } = form;
    if (!saved.ready) return <p className="ap-note">{t('appointments.hours.notReady')}</p>;

    const me = d.calendars.find((c) => c.ref === own)!;
    const does = typesOf(d, own);
    const setMine = (next: Partial<CalendarDraft>) => change({ calendars: d.calendars.map((c) => (c.ref === own ? { ...c, ...next } : c)) });
    const problems = checked ? problemsOf(d) : [];
    const change = (next: Partial<BookingDraft>) => {
        const after = { ...d, ...next };
        setForm({ ...form, d: after });
        setNote(null);
        onDirty(JSON.stringify(hoursBodyOf(after, saved)) !== JSON.stringify(hoursBodyOf(form.from, saved)));
    };
    async function save() {
        setChecked(true);
        if (problemsOf(d).length > 0) { setNote({ good: false, text: t('appointments.settings.fix') }); return; }
        setBusy(true);
        setNote(null);
        try {
            const next = await messagingApi<DoctorHours>('POST', path, hoursBodyOf(d, saved));
            start(next);
            setNote({ good: true, text: t(next.does.length > 0 ? 'appointments.settings.saved' : 'appointments.hours.savedReady') });
        } catch (err) {
            const code = err instanceof MessagingError ? err.code : undefined;
            setNote({ good: false, text: t(code === 'settings_changed' ? 'appointments.hours.changedSince' : errorKey(code)), stale: code === 'settings_changed' });
        } finally { setBusy(false); }
    }
    async function loadLatest() {
        try { start(await messagingApi<DoctorHours>('GET', path)); setNote(null); }
        catch (err) { setNote({ good: false, text: t(errorKey(err instanceof MessagingError ? err.code : undefined)), stale: true }); }
    }

    return (
        <>
            <p className="ap-sub">{t('appointments.hours.why')}</p>
            {d.types.length > 0 && does.length === 0 && <p className="ap-note">{t('appointments.hours.notBookable')}</p>}
            <ServicesChoice types={d.types} own={own} words={words} onChange={(types) => change({ types })} />
            <section className="ap-set">
                <h2>{t('appointments.hours.week')}</h2>
                <WeekChoice c={me} name={words.withName(me)} inherited={saved.clinicHours} own bad={problems.some((p) => p.key === 'hours' && !p.type)} onChange={setMine} />
                {!onlyExtra(d, me) && <KindHours c={me} types={does} week={usualWeek(d, me, saved.clinicHours)} open={kind} setOpen={setKind} words={words} problems={problems} onChange={(byType) => setMine({ byType })} />}
            </section>
            <DaysOffSection d={d} zone={saved.timeZone} words={words} change={change} own={own} />
            <ExtraDaysSection d={d} zone={saved.timeZone} words={words} change={change} own={own} />
            <HoursChanges changes={saved.changes} zone={saved.timeZone} own />

            {note?.good && saved.bookedOutside > 0 && (
                <p className="ap-note" role="status">{t('appointments.hours.bookedOutside', { count: saved.bookedOutside })} <Link to={`/appointments/clinic?at=${clinicId}`}>{t('appointments.hours.seeBooked')}</Link></p>
            )}
            <div className="ap-savebar">
                <span role="status" className={note && !note.good ? 'acct-msg--error' : ''}>{note?.text ?? (dirty ? t('appointments.settings.unsaved') : '')}</span>
                {note?.stale && <button type="button" className="ms-mytrips-ghost" onClick={() => void loadLatest()}>{t('appointments.settings.loadLatest')}</button>}
                {dirty && !note?.stale && <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => { start(saved); setNote(null); }}>{t('appointments.settings.discard')}</button>}
                <button type="button" className="ms-mytrips-primary" disabled={busy || !dirty} onClick={() => void save()}>{t(busy ? 'appointments.settings.saving' : 'appointments.settings.save')}</button>
            </div>
        </>
    );
}
