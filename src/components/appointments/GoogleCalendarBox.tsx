import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MessagingError, messagingApi, useMessagingGet } from '../../lib/messaging';
import { errorKey, isGoogleAddress, personCalendar, type CalendarRef, type GoogleConnection } from '../../lib/appointments';
import { compareNames, LONG_LIST, nameMatches } from '../../utils/nameSearch';
import { Select } from '../form/Select';
import { confirmDialog } from '../form/confirm';
import { FindBox } from './FindBox';
import type { useAppointmentWords } from './words';

/** The rows shown before "Show all". */
const FIRST = 8;

/**
 * Appointment settings: whose Google Calendar is connected, and the clinic's own connection for departments and
 * doctors without an account, read only for when somebody is busy (ADR 0026). Only whoever connected it chooses in it.
 * Apart from the form around it: connecting leaves for Google, and each choice is saved at once.
 * `people`: whoever takes appointments, as last saved.
 */
export function GoogleCalendarBox({ listingId, userId, people, dirty, words }: {
    listingId: string; userId: string; people: readonly (CalendarRef & { capacity: number })[]; dirty: boolean; words: ReturnType<typeof useAppointmentWords>;
}) {
    const { t } = useTranslation();
    const { hash, state } = useLocation();
    const read = useMessagingGet<GoogleConnection>(`/listings/${listingId}/google-calendar?u=${userId}`);
    const [changed, setChanged] = useState<GoogleConnection | null>(null);
    const [busy, setBusy] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [note, setNote] = useState<{ good: boolean; text: string } | null>(null);
    const [find, setFind] = useState('');
    const [all, setAll] = useState(false);
    const [missing, setMissing] = useState(false);
    const box = useRef<HTMLElement>(null);
    const google = changed ?? read.data;
    const ready = google !== null;
    const came = hash === '#google-calendar';
    const justOn = came && (state as { connected?: boolean } | null)?.connected === true;
    // Back from Google: here, not at the top of a long page.
    useEffect(() => { if (came && ready) box.current?.scrollIntoView({ block: 'start' }); }, [came, ready]);

    if (!google) {
        // Not set up on this server: there is nothing to offer.
        return !read.error || read.error.code === 'google_off' ? null : (
            <section className="ap-set"><h2>{t('appointments.settings.google.title')}</h2><p className="ap-sub">{t(errorKey(read.error.code))}</p></section>
        );
    }

    async function send(path: string, body: object, said: string) {
        setBusy(true);
        setNote(null);
        try {
            setChanged(await messagingApi<GoogleConnection>('POST', `/listings/${listingId}/google-calendar/${path}`, body));
            setNote({ good: true, text: said });
        } catch (err) {
            setNote({ good: false, text: t(errorKey(err instanceof MessagingError ? err.code : undefined)) });
        } finally { setBusy(false); }
    }
    async function connect(inPlace: boolean) {
        if (dirty) { setNote({ good: false, text: t('appointments.settings.google.saveFirst') }); return; }
        if (inPlace && !(await confirmDialog(t('appointments.settings.google.insteadAsk'), { confirm: t('appointments.settings.google.instead') }))) return;
        setLeaving(true);
        setNote(null);
        try {
            const { url } = await messagingApi<{ url: string }>('POST', `/listings/${listingId}/google-calendar/connect`, {});
            if (!isGoogleAddress(url, window.location.origin)) throw new MessagingError(0, 'network');
            window.location.assign(url);
        } catch (err) {
            setLeaving(false);
            setNote({ good: false, text: t(errorKey(err instanceof MessagingError ? err.code : undefined)) });
        }
    }
    const disconnect = async () => {
        if (await confirmDialog(t('appointments.settings.google.disconnectAsk'), { confirm: t('appointments.settings.google.disconnect'), danger: true })) await send('disconnect', {}, t('appointments.settings.google.disconnected'));
    };

    const { status, mine } = google;
    const someoneElse = status !== 'off' && !mine;
    const one = words.inOrder(people.filter((c) => c.capacity === 1));
    const many = words.inOrder(people.filter((c) => c.capacity > 1)).map(words.withName);
    const q = find.trim();
    const without = one.filter((c) => personCalendar(google, c.ref) === 'none');
    const onlyMissing = missing && without.length > 0;
    const rows = (onlyMissing ? without : one).filter((c) => nameMatches(words.withName(c), q));
    const shown = all || q ? rows : rows.slice(0, FIRST);
    const calendars = [...(google.calendars ?? [])].sort((a, b) => compareNames(a.name, b.name));
    /** Two calendars can have the same name: then Google's own id tells them apart. */
    const nameOf = (c: { id: string; name: string }) => (calendars.some((o) => o.id !== c.id && o.name === c.name) ? `${c.name} (${c.id})` : c.name);

    return (
        <section className="ap-set" id="google-calendar" ref={box}>
            <h2>{t('appointments.settings.google.title')}{status === 'on' && <span className="msg-pill is-info ap-google-on">{t('appointments.settings.google.on')}</span>}</h2>
            <p className="ap-sub">{t('appointments.settings.google.why')}</p>
            <p className="ap-sub">{t('appointments.settings.google.who')}</p>
            {google.invented && <p className="ap-sub">{t('appointments.settings.google.invented')}</p>}
            {status === 'broken' && <p className="ap-note" role="status">{t('appointments.settings.google.broken')}</p>}
            {status === 'away' && <p className="ap-note" role="status">{t('appointments.settings.google.away')}</p>}

            {someoneElse && <p className="ap-note">{t('appointments.settings.google.someoneElse')}</p>}

            {one.length > 0 && (
                <>
                    {justOn && !note && status === 'on' && Object.keys(google.matches).length === 0 && <p className="ap-note is-good" role="status">{t('appointments.settings.google.justOn')}</p>}
                    <h3>{t('appointments.settings.google.whose')}</h3>
                    {status === 'on' && mine && <p className="ap-sub">{t('appointments.settings.google.whoseHint')}</p>}
                    {one.length >= LONG_LIST && (
                        <>
                            <FindBox value={find} onChange={setFind} label={words.search.label} />
                            {without.length > 0 && (
                                <label className="ap-check">
                                    <input type="checkbox" checked={missing} onChange={() => setMissing(!missing)} />
                                    <span>{t('appointments.settings.google.onlyMissing', { count: without.length })}</span>
                                </label>
                            )}
                        </>
                    )}
                    {rows.length === 0 && q && <p className="ap-sub">{words.search.none(q)}</p>}
                    <ul className="ap-google">
                        {shown.map((c) => {
                            const name = words.withName(c);
                            const now = google.matches[c.ref] ?? '';
                            const whose = personCalendar(google, c.ref);
                            const theirs = whose === 'own' || whose === 'ownBroken';
                            return (
                                <li key={c.ref}>
                                    <div>
                                        <b>{name}</b>
                                        <small className={`ap-google-is is-${whose}`}>{t(`appointments.settings.google.person.${whose}`)}</small>
                                        {theirs && google.chosen.includes(c.ref) && <small className="ap-google-is">{t('appointments.settings.google.person.paused')}</small>}
                                    </div>
                                    {status === 'on' && mine && !theirs && <Select value={now} disabled={busy} search={words.search} aria-label={t('appointments.settings.google.calendarOf', { name })}
                                        onChange={(id) => { if (id !== now) void send('match', { ref: c.ref, googleId: id || null }, t('appointments.settings.google.saved')); }}>
                                        <option value="">{t('appointments.settings.google.none')}</option>
                                        {now && !calendars.some((x) => x.id === now) && <option value={now}>{t('appointments.settings.google.gone')}</option>}
                                        {calendars.map((x) => <option key={x.id} value={x.id}>{nameOf(x)}</option>)}
                                    </Select>}
                                </li>
                            );
                        })}
                    </ul>
                    {shown.length < rows.length && <button type="button" className="ms-mytrips-ghost" onClick={() => setAll(true)}>{t('appointments.showAll', { count: rows.length })}</button>}
                    {many.length > 0 && <p className="ap-sub">{t('appointments.settings.google.many', { names: many.length > 4 ? `${many.slice(0, 4).join(', ')}…` : many.join(', ') })}</p>}
                    {status === 'on' && mine && <p className="ap-sub">{t('appointments.settings.google.allDay')}</p>}
                </>
            )}

            <p className={note && !note.good ? 'acct-msg acct-msg--error' : 'ap-sub'} role="status" hidden={!note}>{note?.text}</p>
            <div className="ap-actions">
                {(status === 'off' || status === 'broken' || someoneElse) && (
                    <button type="button" className="ms-mytrips-ghost" disabled={busy || leaving} onClick={() => void connect(someoneElse)}>
                        {t(leaving ? 'appointments.settings.google.going' : someoneElse ? 'appointments.settings.google.instead' : status === 'off' ? 'appointments.settings.google.connectClinic' : 'appointments.settings.google.again')}
                    </button>
                )}
                {status === 'away' && <button type="button" className="ms-mytrips-ghost" disabled={busy || read.loading} onClick={() => { setChanged(null); setNote(null); read.reload(); }}>{t('appointments.settings.google.retry')}</button>}
                {status !== 'off' && <button type="button" className="inq-link ap-remove" disabled={busy || leaving} onClick={() => void disconnect()}>{t('appointments.settings.google.disconnect')}</button>}
            </div>
        </section>
    );
}
