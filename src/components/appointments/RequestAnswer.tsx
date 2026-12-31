import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MessagingError, messagingApi } from '../../lib/messaging';
import { dayIn, dayLabel, errorKey, whenLabel, type AppointmentRequest } from '../../lib/appointments';
import { Select } from '../form/Select';
import type { useAppointmentWords } from './words';

/**
 * The clinic's answer to one request: which of the patient's times, with whom, or none of them. The
 * same on the clinic's appointments page and in its conversation with the patient (`more`: other buttons).
 * `bookedOn`: how many somebody has booked on the day of a time, where that is known.
 */
export function RequestAnswer({ r, words, onDone, onStale, more, bookedOn }: { r: AppointmentRequest; words: ReturnType<typeof useAppointmentWords>; onDone: (said: string, confirmed?: string) => void; onStale: () => void; more?: ReactNode; bookedOn?: (ref: string, at: string) => number | null }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const label = (iso: string) => whenLabel(iso, r.timeZone, lang);
    const [pickedTime, setPickedTime] = useState<string | null>(null);
    const [pickedWho, setPickedWho] = useState<string | null>(null);
    const [declining, setDeclining] = useState(false);
    const [closeDays, setCloseDays] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Who is in and has room then. The list is read again while this is open, so a choice may no longer stand.
    // What was chosen by hand is never swapped for something else without saying so.
    const choices = words.inOrder(r.choices);
    const freeAt = (x: string) => choices.filter((c) => r.free[x]?.includes(c.ref));
    /** Busy then in Google Calendar, their own or the clinic's. It may be for this very patient, so it is said, not refused. */
    const isBusy = (c: { ref: string }, x: string) => r.googleBusy[x]?.includes(c.ref) ?? false;
    // The first time somebody can take, unless they chose another; one where nothing is in Google Calendar before one where there is.
    const time = (pickedTime ? (freeAt(pickedTime).length ? pickedTime : null) : r.times.find((x) => freeAt(x).some((c) => !isBusy(c, x))) ?? r.times.find((x) => freeAt(x).length)) ?? null;
    const people = time ? freeAt(time) : [];
    const notThen = pickedWho && time && !people.some((c) => c.ref === pickedWho) ? choices.find((c) => c.ref === pickedWho) ?? null : null;
    const who = people.find((c) => c.ref === pickedWho) ?? (notThen && people.length > 1 ? null : people.find((c) => !isBusy(c, time!)) ?? people[0] ?? null);
    const days = [...new Set(r.times.map((x) => dayIn(Date.parse(x), r.timeZone)))];

    async function answer(path: 'confirm' | 'decline', body: object, said: string, confirmed?: string) {
        setBusy(true);
        setError(null);
        try {
            await messagingApi('POST', `/appointments/${r.id}/${path}`, body);
            onDone(said, confirmed);
        } catch (err) {
            setError(t(errorKey(err instanceof MessagingError ? err.code : undefined)));
            onStale();
        } finally { setBusy(false); }
    }

    return (
        <>
            <div className="ap-pick" role="radiogroup" aria-label={t('appointments.clinic.pickTime')}>
                {r.times.map((x, i) => {
                    const full = freeAt(x).length === 0;
                    const whose = r.with ?? who;
                    const busy = !full && (x === time && who ? isBusy(who, x) : freeAt(x).every((c) => isBusy(c, x)));
                    const n = !full && !busy && whose && (r.with || r.free[x]?.includes(whose.ref)) ? bookedOn?.(whose.ref, x) ?? null : null;
                    return (
                        <label key={x} className={`ap-choice${x === time ? ' is-on' : ''}${full ? ' is-off' : ''}`}>
                            <input type="radio" name={`time-${r.id}`} checked={x === time} disabled={full} onChange={() => setPickedTime(x)} />
                            <span><strong>{label(x)}</strong><small>{full ? t(r.with ? 'appointments.clinic.full' : 'appointments.clinic.nobody') : t(i === 0 ? 'appointments.first' : 'appointments.backup')}{n !== null && <> · {t('appointments.clinic.dayHas', { who: words.withName(whose!), count: n })}</>}{busy && <> · {t('appointments.clinic.googleBusy')}</>}</small></span>
                        </label>
                    );
                })}
            </div>
            {notThen && <p className="ap-warn" role="status">{t('appointments.clinic.notThen', { who: words.withName(notThen) })}</p>}
            {!r.with && r.choices.length > 1 && people.length === 1 && <p className="ap-sub">{t('appointments.clinic.onlyOne', { who: words.withName(people[0]!) })}</p>}
            {!r.with && people.length > 1 && (
                <label className="ap-field">
                    <span>{t('appointments.clinic.withWhom')}</span>
                    <Select value={who?.ref ?? ''} onChange={setPickedWho} search={words.search}>
                        {!who && <option value="">{t('appointments.clinic.pickWho')}</option>}
                        {people.map((c) => <option key={c.ref} value={c.ref}>{words.withName(c)}{isBusy(c, time!) && ` (${t('appointments.clinic.googleBusy')})`}</option>)}
                    </Select>
                </label>
            )}
            {time && who && isBusy(who, time) && <p className="ap-warn" role="status">{t('appointments.clinic.googleBusyWho', { who: words.withName(who) })}</p>}
            {error && <p className="acct-msg acct-msg--error" role="alert">{error}</p>}
            {declining ? (
                <div className="ap-decline">
                    <p>{t('appointments.clinic.declineBody')}</p>
                    <p className="ap-sub">{t('appointments.clinic.closeHint')}</p>
                    {days.map((d) => (
                        <label key={d} className="ap-check">
                            <input type="checkbox" checked={closeDays.includes(d)} onChange={() => setCloseDays((s) => (s.includes(d) ? s.filter((x) => x !== d) : [...s, d]))} />
                            {t('appointments.clinic.dayFull', { day: dayLabel(d, lang) })}
                        </label>
                    ))}
                    <div className="ap-actions">
                        <button type="button" className="ms-mytrips-primary" disabled={busy} onClick={() => void answer('decline', { closeDays }, t('appointments.clinic.saidDeclined', { name: r.patient.name }))}>{t('appointments.clinic.tellPatient')}</button>
                        <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => { setDeclining(false); setCloseDays([]); }}>{t('appointments.back')}</button>
                    </div>
                </div>
            ) : (
                <div className="ap-actions">
                    <button type="button" className="ms-mytrips-primary" disabled={busy || !time || !who}
                        onClick={() => void answer('confirm', { time, calendar: who!.ref }, t('appointments.clinic.saidConfirmed', { name: r.patient.name, when: label(time!) }), time!)}>
                        {t('appointments.clinic.confirm')}
                    </button>
                    <button type="button" className="ms-mytrips-ghost" disabled={busy} onClick={() => setDeclining(true)}>{t('appointments.clinic.decline')}</button>
                    {more}
                </div>
            )}
        </>
    );
}
