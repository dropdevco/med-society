import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MESSAGING_DEMO, MessagingError, isUuid, messagingApi, newClientId, refreshUnread, useMessagingGet, type Me } from '../lib/messaging';
import {
    MAX_TIMES, dayIn, dayLabel, errorKey, shelfOf, timeLabel, toggleTime, whenLabel, type Appointment, type BookingInfo, type BookingType, type MonthTimes,
} from '../lib/appointments';
import { hoursText, spansText, type OpeningHours } from '../utils/openingHours';
import { isOff } from '../lib/bookingDraft';
import { monthStart } from '../utils/monthGrid';
import { emailUnconfirmed } from '../lib/auth';
import { useSession } from '../hooks/useSession';
import { Select } from '../components/form/Select';
import { ensureConsent } from '../components/messages/consent';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { MonthPicker } from '../components/appointments/MonthPicker';
import { FindBox } from '../components/appointments/FindBox';
import { useAppointmentWords } from '../components/appointments/words';
import { LONG_LIST, nameMatches } from '../utils/nameSearch';
import { NotFoundPage } from './NotFoundPage';

/** Up to this many people or departments are shown as buttons; more go in a dropdown. */
const FEW = 5;

/**
 * /appointments/book/:listingId: a patient picks what for, with whom, and any day and time the
 * clinic has open, up to a year ahead. No message is needed. `?with=` starts with a doctor
 * chosen; `?moves=` asks for another time for an appointment they already have.
 */
export function BookAppointmentPage() {
    const { t } = useTranslation();
    const { listingId } = useParams();
    if (!isUuid(listingId)) return <NotFoundPage />;
    return (
        <AppointmentPage title={t('appointments.book.title')} why={t('appointments.book.signIn')}>
            {(me) => <Booking key={`${me.userId}:${listingId}`} me={me} listingId={listingId.toLowerCase()} />}
        </AppointmentPage>
    );
}

function Booking({ me, listingId }: { me: Me; listingId: string }) {
    const { t } = useTranslation();
    const [params] = useSearchParams();
    const { user } = useSession();
    const [now] = useState(() => Date.now());
    const movesId = isUuid(params.get('moves')) ? params.get('moves')!.toLowerCase() : null;
    // `u` only keys the answer to the person asking (the API ignores it).
    const info = useMessagingGet<BookingInfo>(`/listings/${listingId}/booking?u=${me.userId}`);
    const mine = useMessagingGet<{ appointments: Appointment[] }>(movesId ? `/me/appointments?u=${me.userId}` : null);
    const words = useAppointmentWords([listingId]);

    const head = (
        <header className="ap-head">
            <Link className="ap-back" to={movesId ? '/appointments' : `/providers/${listingId}`}>← {movesId ? t('appointments.mine.title') : words.clinicName(listingId)}</Link>
            <h1>{t(movesId ? 'appointments.book.moveTitle' : 'appointments.book.title')}</h1>
            {movesId && <p className="ap-sub">{words.clinicName(listingId)}</p>}
        </header>
    );
    const say = (text: string) => <>{head}<p className="ap-note">{text}</p></>;

    if (!MESSAGING_DEMO && emailUnconfirmed(user)) return say(t('appointments.error.unconfirmed'));
    if (info.error && !info.data) return say(t(errorKey(info.error.code)));
    if (!info.data || (movesId && !mine.data && !mine.error)) return <>{head}<p className="msg-empty">{t('messaging.loading')}</p></>;
    if (info.data.own) return say(t('appointments.book.own'));
    if (info.data.deleting) return <>{say(t('appointments.error.deleting'))}<Link className="ms-mytrips-ghost msg-signin" to="/messages">{t('appointments.book.toMessages')}</Link></>;
    if (!info.data.accepting) return say(t('appointments.book.closed'));
    const moving = movesId ? mine.data?.appointments.find((a) => a.id === movesId && a.listingId === listingId) : undefined;
    // It passed, was cancelled, or was moved already: there is nothing left to move.
    if (movesId && (!moving || shelfOf(moving, now) !== 'upcoming')) return say(t('appointments.error.changed'));
    return <>{head}<BookingForm me={me} info={info.data} moving={moving ?? null} startWith={params.get('with')} /></>;
}

function BookingForm({ me, info, moving, startWith }: { me: Me; info: BookingInfo; moving: Appointment | null; startWith: string | null }) {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const { user } = useSession();
    const lang = i18n.language;
    const words = useAppointmentWords(info.calendars.filter((c) => c.kind === 'doctor').map((c) => c.ref));

    const bookable = info.types.filter((x) => x.needsAppointment);
    const walkIn = info.types.filter((x) => !x.needsAppointment);
    // Coming from a doctor's page: only what that doctor does, unless they do nothing here.
    const doctorDoes = startWith ? bookable.filter((x) => x.calendars.includes(startWith)) : [];
    const [typeId, setTypeId] = useState<string | null>(() => {
        if (moving && bookable.some((x) => x.id === moving.typeId)) return moving.typeId;
        return bookable.length === 1 ? bookable[0]!.id : doctorDoes.length === 1 ? doctorDoes[0]!.id : null;
    });
    const type = bookable.find((x) => x.id === typeId) ?? null;
    /** The person or department chosen, by hand or by the page they came from. */
    const [wanted, setWanted] = useState<string>(moving?.with?.ref ?? startWith ?? '');
    const options = type ? words.inOrder(choicesFor(type, info)) : [];
    const chosen = options.length === 1 ? options[0]!.ref : options.some((c) => c.ref === wanted) ? wanted : '';
    /** Whom they chose, when that person doesn't do what they chose after. */
    const notThis = type && wanted && !options.some((c) => c.ref === wanted) ? info.calendars.find((c) => c.ref === wanted && c.kind !== 'clinic') : undefined;
    const [findType, setFindType] = useState('');

    const [month, setMonth] = useState(() => monthStart(info.from));
    const [day, setDay] = useState<string | null>(null);
    const [picked, setPicked] = useState<string[]>([]);
    const [name, setName] = useState(() => me.demo?.name ?? String(user?.user_metadata?.full_name ?? ''));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const timesPath = (m: string | undefined) => (type && m
        ? `/listings/${info.listingId}/booking/times?type=${type.id}${chosen ? `&calendar=${chosen}` : ''}&month=${m}${moving ? `&moves=${moving.id}` : ''}&u=${me.userId}` : null);
    const times = useMessagingGet<MonthTimes>(timesPath(month.slice(0, 7)));
    const days = useMemo(() => new Map((times.data?.days ?? []).map((d) => [d.day, d.times])), [times.data]);

    // Another doctor or another kind of appointment keeps the times picked. Those not open with it
    // are pointed out, wherever in the calendar they are, and stay until the patient decides.
    const monthOf = (at: string) => dayIn(Date.parse(at), info.timeZone).slice(0, 7);
    const others = [...new Set(picked.map(monthOf))].filter((m) => m !== month.slice(0, 7));
    const elsewhere = [useMessagingGet<MonthTimes>(timesPath(others[0])), useMessagingGet<MonthTimes>(timesPath(others[1])), useMessagingGet<MonthTimes>(timesPath(others[2]))];
    /** null: not known yet. */
    const isOpen = (at: string): boolean | null => {
        const data = (others.includes(monthOf(at)) ? elsewhere[others.indexOf(monthOf(at))]! : times).data;
        return data ? data.days.some((d) => d.times.includes(at)) : null;
    };
    const shut = picked.filter((x) => isOpen(x) === false);
    /** The choice the times were picked with, to go back to. */
    const [before, setBefore] = useState<{ typeId: string | null; wanted: string } | null>(null);
    const choose = (next: { typeId?: string; wanted?: string }) => {
        if (picked.length > 0 && (!before || picked.every(isOpen))) setBefore({ typeId, wanted });
        if (next.typeId !== undefined) setTypeId(next.typeId);
        if (next.wanted !== undefined) setWanted(next.wanted);
        setError(null);
    };

    // The same request sent twice (a lost answer) is stored once; a different one is a new request.
    const sent = useRef<{ key: string; id: string } | null>(null);

    async function submit(e: FormEvent) {
        e.preventDefault();
        if (!type || busy) return;
        if (picked.length === 0) { setError(t('appointments.book.pickFirst')); return; }
        if (shut.length > 0) { setError(t('appointments.book.shutFirst')); return; }
        if (!name.trim()) { setError(t('appointments.book.needName')); return; }
        setBusy(true);
        setError(null);
        try {
            if (!(await ensureConsent({ sending: true }))) return;
            const body = { typeId: type.id, calendar: chosen || null, times: picked, movesId: moving?.id ?? null, displayName: name.trim() };
            const key = JSON.stringify(body);
            if (sent.current?.key !== key) sent.current = { key, id: newClientId() };
            await messagingApi('POST', `/listings/${info.listingId}/appointments`, { ...body, clientId: sent.current.id });
            refreshUnread();
            navigate('/appointments', { state: { asked: true } });
        } catch (err) {
            const gone = err instanceof MessagingError ? err.times : undefined;
            if (gone) { setPicked((p) => p.filter((x) => !gone.includes(x))); times.reload(); }
            setError(t(errorKey(err instanceof MessagingError ? err.code : undefined)));
        } finally { setBusy(false); }
    }

    const open = day ? days.get(day) ?? [] : [];
    const label = (at: string) => whenLabel(at, info.timeZone, lang);

    return (
        <form className="ap-form" onSubmit={submit} noValidate>
            {moving?.startsAt && <p className="ap-note">{t('appointments.book.moving', { when: label(moving.startsAt) })}</p>}

            {/* Another time for the same thing: what for was settled the first time. */}
            {!(moving && type?.id === moving.typeId) && (
                <section>
                    <h2>{t('appointments.book.what')}</h2>
                    {bookable.length === 0 && <p className="ap-sub">{t('appointments.book.nothing')}</p>}
                    {bookable.length >= LONG_LIST && <FindBox value={findType} onChange={setFindType} label={t('appointments.find.what')} />}
                    <div className="ap-choices" role="radiogroup" aria-label={t('appointments.book.what')}>
                        {bookable.filter((x) => x.id === typeId || nameMatches(words.typeName(x), findType.trim())).map((x) => (
                            <label key={x.id} className={`ap-choice${x.id === typeId ? ' is-on' : ''}`}>
                                <input type="radio" name="type" checked={x.id === typeId} onChange={() => choose({ typeId: x.id })} />
                                <span><strong>{words.typeName(x)}</strong><small>{words.length(x.minutes)}</small></span>
                            </label>
                        ))}
                    </div>
                    {walkIn.length > 0 && (
                        <div className="ap-walkin">
                            <h3>{t('appointments.book.walkIn')}</h3>
                            <ul>
                                {walkIn.map((x) => (
                                    <li key={x.id}>
                                        <strong>{words.typeName(x)}</strong>
                                        <WalkInHours of={words.inOrder(info.calendars.filter((c) => x.calendars.includes(c.ref)))} own={x.hours ?? {}} info={info} nameOf={words.withName} />
                                        {x.note && <small>{x.note}</small>}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </section>
            )}

            {type && options.length > 1 && (
                <section>
                    <h2>{t('appointments.book.who')}</h2>
                    {options.length > FEW ? (
                        <Select value={chosen} aria-label={t('appointments.book.who')} onChange={(v) => choose({ wanted: v })} search={words.search}>
                            <option value="">{t('appointments.noPreference')}</option>
                            {options.map((c) => <option key={c.ref} value={c.ref}>{words.withName(c)}</option>)}
                        </Select>
                    ) : (
                        <div className="ap-choices" role="radiogroup" aria-label={t('appointments.book.who')}>
                            {[null, ...options].map((c) => (
                                <label key={c?.ref ?? ''} className={`ap-choice${chosen === (c?.ref ?? '') ? ' is-on' : ''}`}>
                                    <input type="radio" name="with" checked={chosen === (c?.ref ?? '')} onChange={() => choose({ wanted: c?.ref ?? '' })} />
                                    <span><strong>{c ? words.withName(c) : t('appointments.noPreference')}</strong></span>
                                </label>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {notThis && <p className="ap-note">{t('appointments.book.notThis', { who: words.withName(notThis), what: words.typeName(type!) })} {options.length > 1 ? t('appointments.book.notThisPick') : options[0] && options[0].kind !== 'clinic' && t('appointments.book.notThisWith', { who: words.withName(options[0]) })}</p>}
            {shut.length > 0 && (
                <div className="ap-note ap-shut" role="status">
                    <p>{t('appointments.book.shut', { count: shut.length, when: shut.map(label).join(' · ') })}</p>
                    <div className="ap-actions">
                        {before && <button type="button" className="ms-mytrips-ghost" onClick={() => { setTypeId(before.typeId); setWanted(before.wanted); setBefore(null); setError(null); }}>{t('appointments.book.shutBack')}</button>}
                        <button type="button" className="ms-mytrips-ghost" onClick={() => { setPicked(picked.filter((x) => !shut.includes(x))); setBefore(null); setError(null); }}>{t('appointments.book.shutRemove', { count: shut.length })}</button>
                    </div>
                </div>
            )}

            {type && (
                <section>
                    <h2>{t('appointments.book.when')}</h2>
                    <p className="ap-sub">
                        {times.data?.hoursKnown === false ? t('appointments.book.anyDay') : t('appointments.book.whenHint')} {words.clock(info.timeZone)}
                    </p>
                    {type.note && <p className="ap-note">{type.note}</p>}
                    <div className="ap-when">
                        <MonthPicker
                            month={month} min={info.from} max={info.to} busy={times.loading}
                            onMonth={(m) => { setMonth(m); setDay(null); }}
                            isOpen={(d) => days.has(d)} picked={(d) => d === day}
                            marked={(d) => picked.some((x) => dayIn(Date.parse(x), info.timeZone) === d)}
                            onPick={setDay}
                        />
                        <div className="ap-times" aria-live="polite">
                            {day && open.length > 0 ? (
                                <>
                                    <h3>{dayLabel(day, lang)}</h3>
                                    <div className="ap-slots" role="group" aria-label={dayLabel(day, lang)}>
                                        {open.map((x) => (
                                            <button key={x} type="button" className="ap-slot" aria-pressed={picked.includes(x)} disabled={!picked.includes(x) && picked.length >= MAX_TIMES}
                                                onClick={() => { setPicked(toggleTime(picked, x)); setError(null); }}>
                                                {timeLabel(x, info.timeZone, lang)}
                                            </button>
                                        ))}
                                    </div>
                                </>
                            ) : (
                                <p className="ap-sub">
                                    {times.error ? t(errorKey(times.error.code)) : times.data && days.size === 0 ? t('appointments.book.noneThisMonth') : !times.data ? t('messaging.loading') : t(day ? 'appointments.book.noneThisDay' : 'appointments.book.pickDay')}
                                </p>
                            )}
                        </div>
                    </div>
                </section>
            )}

            {type && picked.length > 0 && (
                <section>
                    <h2>{t('appointments.book.yours')}</h2>
                    <ol className="ap-picked">
                        {picked.map((x, i) => (
                            <li key={x}>
                                <span><small>{t(i === 0 ? 'appointments.first' : 'appointments.backup')}</small>{label(x)}{shut.includes(x) && <em className="msg-pill is-warn">{t('appointments.book.shutTag')}</em>}</span>
                                <button type="button" className="inq-link" aria-label={t('appointments.book.removeTime', { when: label(x) })} onClick={() => setPicked(toggleTime(picked, x))}>{t('appointments.remove')}</button>
                            </li>
                        ))}
                    </ol>
                    {picked.length < MAX_TIMES && <p className="ap-sub">{t('appointments.book.backupHint')}</p>}
                    <label className="ap-field">
                        <span>{t('appointments.book.name')}</span>
                        <input type="text" value={name} maxLength={120} autoComplete="name" onChange={(e) => setName(e.target.value)} />
                    </label>
                </section>
            )}

            {error && <p className="acct-msg acct-msg--error acct-msg--block" role="alert">{error}</p>}
            {type && (
                <div className="ap-send">
                    <p className="ap-warn"><strong>{t('appointments.noTravel')}</strong> {t('appointments.book.next')}</p>
                    <button type="submit" className="ms-mytrips-primary" disabled={busy}>{t(busy ? 'appointments.sending' : 'appointments.book.send')}</button>
                </div>
            )}
        </form>
    );
}

/** Whom a patient can choose: with others to pick from, "the clinic" itself is what no preference means. */
function choicesFor(type: BookingType, info: BookingInfo) {
    const all = info.calendars.filter((c) => type.calendars.includes(c.ref));
    return all.length > 1 ? all.filter((c) => c.kind !== 'clinic') : all;
}

type Hours = BookingInfo['calendars'][number]['hours'];
/** The days ahead somebody has other hours. A day off wins over an extra day; one's own extra day over everyone's. */
const extraDays = (info: BookingInfo, ref: string) => info.openings.filter((o) => (o.ref === ref || (o.ref === null && !info.openings.some((p) => p.ref === ref && p.day === o.day))) && !isOff(info.closures, ref, o.day));
/** Not when they are in on no day at all. Null is another thing: nobody has said, so it is worth asking. */
const isOffered = (info: BookingInfo, ref: string, hours: Hours) => hours === null || Object.values(hours).some((spans) => spans.length > 0) || extraDays(info, ref).length > 0;

/** When to come for what needs no appointment: the first few it is offered with, the rest a tap away. */
function WalkInHours({ of, own, info, nameOf }: { of: BookingInfo['calendars']; /** Whose hours for this aren't all of theirs. */ own: Record<string, OpeningHours>; info: BookingInfo; nameOf: (c: BookingInfo['calendars'][number]) => string }) {
    const { t } = useTranslation();
    const offered = of.map((c) => ({ ...c, hours: own[c.ref] ?? c.hours })).filter((c) => isOffered(info, c.ref, c.hours));
    if (offered.length === 0) return <small>{t('appointments.book.notNow')}</small>;
    const line = (c: (typeof offered)[number]) => <WeekHours key={c.ref} who={of.length > 1 || c.kind === 'department' ? nameOf(c) : null} of={c} info={info} />;
    return (
        <>
            {offered.slice(0, FEW).map(line)}
            {offered.length > FEW && <details className="ap-more"><summary>{t('appointments.book.more', { count: offered.length - FEW })}</summary>{offered.slice(FEW).map(line)}</details>}
        </>
    );
}

/** How many of the next days that aren't as usual are named. */
const NEXT_DAYS = 6;

/** "Mon–Sat 7:00 AM – 12:00 PM" for what needs no appointment, with the next days that aren't as usual. */
function WeekHours({ who, of: { ref, hours }, info }: { who: string | null; of: { ref: string; hours: Hours }; info: BookingInfo }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    const usual = hoursText(hours, lang);
    const off = info.closures.filter((c) => c.ref === null || c.ref === ref);
    const extra = extraDays(info, ref);
    return (
        <small>
            {who && `${who}: `}
            {usual || (extra.length === 0 && t('appointments.book.askHours'))}
            {extra.length > 0 && <span className="ap-other-days">{t('appointments.book.alsoOpen', { days: extra.slice(0, NEXT_DAYS).map((o) => `${dayLabel(o.day, lang, undefined, 'short')}, ${spansText(o.spans, lang)}`).join(' · ') })}</span>}
            {off.length > 0 && <span className="ap-other-days">{t('appointments.book.closedOn', { days: off.slice(0, NEXT_DAYS).map((c) => (c.from === c.to ? dayLabel(c.from, lang, undefined, 'short')
                : t('appointments.settings.fromTo', { from: dayLabel(c.from, lang, undefined, 'short'), to: dayLabel(c.to, lang, undefined, 'short') }))).join(' · ') })}</span>}
        </small>
    );
}
