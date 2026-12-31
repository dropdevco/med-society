import { useCallback, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ago, clinicsOf, myDoctorIds, refreshUnread, useMessagingGet, useVisibleInterval, type Me } from '../lib/messaging';
import { clinicStatus, dayIn, dayLabel, errorKey, foundBy, groupByDay, isLate, timeLabel, whenLabel, type ClinicAppointment, type ClinicAppointments, type FoundAppointments, type OpenedRequest } from '../lib/appointments';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { BookedList } from '../components/appointments/BookedList';
import { ClinicAppointmentTabs } from '../components/appointments/ClinicAppointmentTabs';
import { ClinicCalendar } from '../components/appointments/ClinicCalendar';
import { ConfirmationNumber } from '../components/appointments/ConfirmationNumber';
import { DayPlan } from '../components/appointments/DayPlan';
import { Fold } from '../components/appointments/Fold';
import { RequestAnswer } from '../components/appointments/RequestAnswer';
import { useCancelBooked } from '../components/appointments/useCancelBooked';
import { FindBox } from '../components/appointments/FindBox';
import { Select } from '../components/form/Select';
import { useAppointmentWords, type AppointmentWords } from '../components/appointments/words';

const REFRESH_MS = 30_000;
/** Requests in sight before "Show all". */
const FIRST_REQUESTS = 5;

/** List or calendar, as they left it on this device. */
type View = 'list' | 'calendar';
const VIEW_KEY = 'ms-appointments-view';
const readView = (): View => { try { return localStorage.getItem(VIEW_KEY) === 'calendar' ? 'calendar' : 'list'; } catch { return 'list'; } };
const keepView = (v: View) => { try { localStorage.setItem(VIEW_KEY, v); } catch { /* it opens as a list next time */ } };

/** /appointments/clinic: a clinic's requests to answer, what is booked (as a list or a calendar), and what is over. Its messages are elsewhere. */
export function ClinicAppointmentsPage() {
    const { t } = useTranslation();
    return (
        <AppointmentPage wide title={t('appointments.clinic.title')} why={t('appointments.clinic.signIn')}>
            {(me) => <Clinic key={me.userId} me={me} />}
        </AppointmentPage>
    );
}

function Clinic({ me }: { me: Me }) {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const listings = clinicsOf(me);
    const listingId = listings.find((id) => id === params.get('at')) ?? listings[0] ?? null;
    if (!listingId) {
        return (
            <>
                <h1>{t('appointments.clinic.title')}</h1>
                <p className="ap-sub">{t('appointments.clinic.teamOnly')}</p>
                <Link className="ms-mytrips-primary msg-signin" to="/appointments">{t('appointments.mine.title')}</Link>
            </>
        );
    }
    return <Board key={listingId} me={me} listingId={listingId} listings={listings} onListing={(id) => setParams({ at: id })} />;
}

function Board({ me, listingId, listings, onListing }: { me: Me; listingId: string; listings: string[]; onListing: (id: string) => void }) {
    const { t, i18n } = useTranslation();
    const list = useMessagingGet<ClinicAppointments>(`/listings/${listingId}/appointments?u=${me.userId}`);
    const reload = list.reload;
    const [now, setNow] = useState(() => Date.now());
    useVisibleInterval(useCallback(() => { reload(); setNow(Date.now()); }, [reload]), REFRESH_MS);
    const [said, setSaid] = useState<string | null>(null);
    const [find, setFind] = useState('');
    // Asked a moment after the typing stops. The name goes in a header, not in the address (see messagingApi).
    const q = find.trim();
    const [query, setQuery] = useState('');
    useEffect(() => {
        const timer = window.setTimeout(() => setQuery(q), 250);
        return () => window.clearTimeout(timer);
    }, [q]);
    const findPath = (name: string) => `/listings/${listingId}/appointments/find?u=${me.userId}&q=${encodeURIComponent(name)}`;
    const search = useMessagingGet<FoundAppointments>(query ? findPath(query) : null, { keepWhileLoading: true });
    const [view, setView] = useState(readView);
    /** The doctor, department or clinic looked at; '' for everyone. Null until they choose: a doctor starts on their own. */
    const [whose, setWhose] = useState<string | null>(null);
    const [openRequest, setOpenRequest] = useState<string | null>(null);
    const [openBooked, setOpenBooked] = useState<string | null>(null);
    const [allRequests, setAllRequests] = useState(false);
    /** How many times something was answered or cancelled here: what is booked is asked for again. */
    const [changes, setChanges] = useState(0);
    /** The day of the calendar, once they chose one or confirmed something on it. */
    const [day, setDay] = useState<string | null>(null);

    const data = list.data;
    const own = me.listings.includes(listingId) ? undefined : myDoctorIds(me, listingId)[0];
    const found = q ? search.data : null;
    const named = [...(data?.people ?? []), ...[data, found].flatMap((x) => (x ? [...x.requests, ...x.over] : [])).flatMap((a) => (a.with ? [a.with] : [])), ...(found?.booked ?? []).flatMap((a) => (a.with ? [a.with] : []))];
    const words = useAppointmentWords([...new Set([...listings, ...named.filter((c) => c.kind === 'doctor').map((c) => c.ref)])]);
    const again = () => { reload(); search.reload(); setChanges((n) => n + 1); };
    const answered = (text: string) => { setSaid(text); again(); refreshUnread(); };

    const top = (
        <>
            <ClinicAppointmentTabs me={me} listingId={listingId} listings={listings} nameOf={words.clinicName} onListing={onListing} />
            <header className="ap-head">
                <h1>{t('appointments.clinic.title')}</h1>
                <p className="ap-sub">{words.clinicName(listingId)}</p>
            </header>
            <p className={`ap-note is-good is-stuck${said ? '' : ' is-empty'}`} role="status">{said}</p>
        </>
    );
    if (!data) return <>{top}{list.error ? <p className="ap-note">{t(errorKey(list.error.code))}</p> : <p className="msg-empty">{t('messaging.loading')}</p>}</>;

    const closed = !data.accepting && (
        <>
            <p className="ap-note">{t(data.canSet ? 'appointments.clinic.closed' : 'appointments.clinic.closedTeam')}</p>
            {data.canSet && <Link className="ms-mytrips-primary msg-signin" to={`/appointments/clinic/settings?at=${listingId}`}>{t('appointments.clinic.setUp')}</Link>}
        </>
    );
    // Not set up yet: there is nothing else to show.
    if (closed && data.requests.length + data.booked + data.over.length === 0) return <>{top}{closed}</>;

    const zone = data.timeZone;
    const today = dayIn(now, zone);
    const headOf = (d: string) => (d === today ? t('appointments.clinic.today', { day: dayLabel(d, i18n.language, now) }) : dayLabel(d, i18n.language, now));

    // A search looks through everything there is, whoever is chosen, and is answered as a list. Until its answer comes, what is here already is narrowed.
    const matches = (a: ClinicAppointment) => foundBy(a, q);
    const waiting = found ? [...data.requests, ...found.requests.filter((r) => !data.requests.some((x) => x.id === r.id))] : data.requests;
    const inSight = (r: ClinicAppointment) => (q ? matches(r) : allRequests || r.id === openRequest || data.requests.indexOf(r) < FIRST_REQUESTS);
    const requests = waiting.filter(inSight);
    const late = data.requests.filter((r) => isLate(r, now)).length;
    const booked = (found?.booked ?? []).filter(matches);
    const over = q ? (found?.over ?? data.over).filter(matches) : data.over;
    const searched = q === query && search.dataPath === findPath(q);

    const people = words.inOrder(data.people);
    const chosen = people.find((c) => c.ref === (whose ?? own)) ?? (people.length === 1 ? people[0]! : null);

    const toggle = (id: string) => { setSaid(null); setOpenRequest((s) => (s === id ? null : id)); };
    const row = (a: ClinicAppointment) => (
        <BookedRow key={a.id} a={a} now={now} named={!chosen || Boolean(q)} words={words} open={openBooked === a.id} onToggle={() => { setSaid(null); setOpenBooked((s) => (s === a.id ? null : a.id)); }} onDone={answered} onStale={again} />
    );
    /** One person's day in full; everyone's is only what is booked. */
    const plan = (d: string, items: ClinicAppointment[]) => chosen && <DayPlan key={`${chosen.ref}${d}`} listingId={listingId} userId={me.userId} who={chosen} day={d} items={items} row={row} words={words} />;
    /** From the calendar to the request, up in the list of them. */
    const answer = (id: string) => {
        // Drawn at once, so there is a line to go to.
        flushSync(() => { setAllRequests(true); setOpenRequest(id); });
        const line = document.getElementById(`request-${id}`);
        line?.scrollIntoView({ block: 'center' });
        line?.querySelector('button')?.focus({ preventScroll: true });
    };

    return (
        <>
            {top}
            {closed}
            {/* Even in a short list: a patient on the phone reads out a number, and the rows don't show it until opened. */}
            {data.requests.length + data.booked + data.over.length > 1 && <FindBox value={find} onChange={setFind} label={t('appointments.find.patient')} />}
            {q && (searched ? requests.length + booked.length + over.length === 0 : true) && (
                <p className="ap-sub" role="status">{searched ? t('appointments.find.none', { q }) : t(search.error ? errorKey(search.error.code) : 'messaging.loading')}</p>
            )}
            {q && searched && found?.more && <p className="ap-sub">{t('appointments.clinic.findMore')}</p>}

            {data.googleCalendar === 'unchecked' && (
                <p className="ap-note">{t('appointments.clinic.googleUnchecked')}{data.canSet && <> <Link to={`/appointments/clinic/settings?at=${listingId}#google-calendar`}>{t('appointments.clinic.googleSettings')}</Link></>}</p>
            )}
            {waiting.length === 0 ? !q && <p className="ap-sub">{t('appointments.clinic.noRequests')}</p> : (
                <section className="ap-ask" hidden={requests.length === 0}>
                    <h2>{t('appointments.clinic.requests')}<span className="ap-count">{data.requests.length}</span></h2>
                    {late > 0 && <p className="ap-warn">{t('appointments.clinic.lateNote', { count: late })}</p>}
                    <ul className="ap-folds">
                        {waiting.map((r) => (
                            <RequestRow key={r.id} r={r} userId={me.userId} now={now} off={!inSight(r)} open={openRequest === r.id} onToggle={() => toggle(r.id)} words={words}
                                onDone={(text, at) => { if (at) setDay(dayIn(Date.parse(at), zone)); answered(text); }} onStale={again} />
                        ))}
                    </ul>
                    {!q && !allRequests && data.requests.length > FIRST_REQUESTS && (
                        <button type="button" className="inq-link ap-more-rows" onClick={() => setAllRequests(true)}>{t('appointments.showAll', { count: data.requests.length })}</button>
                    )}
                </section>
            )}

            {q ? booked.length > 0 && (
                <section className="ap-shelf">
                    <h2>{t('appointments.clinic.booked')}</h2>
                    {[...groupByDay(booked)].map(([d, items]) => <div key={d} className="ap-day"><h3>{headOf(d)}</h3><ul className="ap-folds">{items.map(row)}</ul></div>)}
                </section>
            ) : (
                <section className="ap-shelf">
                    <div className="ap-tools">
                        <h2>{t('appointments.clinic.booked')}</h2>
                        {people.length > 1 && (
                            <Select value={chosen?.ref ?? ''} onChange={(ref) => { setWhose(ref); setOpenBooked(null); }} aria-label={t('appointments.clinic.withWhom')} search={words.search}>
                                <option value="">{t('appointments.clinic.everyone')}</option>
                                {people.map((c) => <option key={c.ref} value={c.ref}>{words.withName(c)}</option>)}
                            </Select>
                        )}
                        {(data.booked > 0 || people.length > 0) && (
                            <div className="ms-mytrips-tabs msg-switch" role="group" aria-label={t('appointments.clinic.view')}>
                                {(['list', 'calendar'] as const).map((v) => (
                                    <button key={v} type="button" className={view === v ? 'is-on' : ''} aria-pressed={view === v} onClick={() => { setView(v); keepView(v); }}>{t(`appointments.clinic.${v}`)}</button>
                                ))}
                            </div>
                        )}
                    </div>
                    {data.booked === 0 && !chosen ? <p className="ap-sub">{t('appointments.clinic.noBooked')}</p>
                        : view === 'calendar' ? (
                            <ClinicCalendar listingId={listingId} userId={me.userId} who={chosen} changes={changes} requests={data.requests.filter((r) => !chosen || !r.with || r.with.ref === chosen.ref)}
                                today={today} day={day ?? today} onDay={(d) => { setDay(d); setOpenBooked(null); }} headOf={headOf} row={row} onAnswer={answer} words={words} plan={chosen ? plan : undefined} />
                        ) : (
                            <BookedList key={chosen?.ref ?? 'all'} listingId={listingId} userId={me.userId} who={chosen} changes={changes} today={today} headOf={headOf} row={row} plan={chosen ? plan : undefined} words={words} />
                        )}
                </section>
            )}

            {over.length > 0 && (
                <details key={q ? 'found' : 'all'} className="ap-shelf ap-over" open={q ? true : undefined}>
                    <summary>{t('appointments.clinic.over')}</summary>
                    <ul className="ap-rows">
                        {over.map((a) => <OverRow key={a.id} a={a} now={now} words={words} />)}
                    </ul>
                </details>
            )}
        </>
    );
}

/** One request: a line, and opened, the times the patient can make, with whom, and the clinic's answer. */
function RequestRow({ r, userId, now, off, open, onToggle, words, onDone, onStale }: {
    r: ClinicAppointment; userId: string; now: number; off: boolean; open: boolean; onToggle: () => void; words: AppointmentWords; onDone: (said: string, confirmed?: string) => void; onStale: () => void;
}) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    return (
        <Fold id={`request-${r.id}`} open={open} off={off} onToggle={onToggle} title={r.patient.name}
            mark={isLate(r, now) && <span className="msg-pill is-warn">{t('appointments.clinic.late')}</span>}
            action={t(open ? 'appointments.clinic.close' : 'appointments.clinic.answer')}
            sub={<>{words.typeName(r.type)} · {whenLabel(r.times[0]!, r.timeZone, lang, now, 'short')}{r.times.length > 1 && <> {t('appointments.orMore', { count: r.times.length - 1 })}</>}</>}>
            <p className="ap-card-where">
                {words.length(r.minutes)} · {r.with ? t('appointments.with', { who: words.withName(r.with) }) : t('appointments.noPreference')} · {t('appointments.clinic.askedAgo', { ago: ago(r.createdAt, lang) })}
            </p>
            {r.moves?.status === 'confirmed' && <p className="ap-note">{t('appointments.clinic.moves', { when: whenLabel(r.moves.startsAt, r.timeZone, lang) })}</p>}
            <OpenedAnswer r={r} userId={userId} open={open} onDone={onDone} onStale={onStale} />
        </Fold>
    );
}

/** Who can take it is only asked for once it is opened, and asked again while it is. */
function OpenedAnswer({ r, userId, open, onDone, onStale }: { r: ClinicAppointment; userId: string; open: boolean; onDone: (said: string, confirmed?: string) => void; onStale: () => void }) {
    const { t } = useTranslation();
    const { data, error, reload } = useMessagingGet<OpenedRequest>(`/listings/${r.listingId}/appointments/request?id=${r.id}&u=${userId}`);
    useVisibleInterval(useCallback(() => reload(), [reload]), REFRESH_MS, open);
    const full = data?.request;
    const words = useAppointmentWords((full?.choices ?? []).filter((c) => c.kind === 'doctor').map((c) => c.ref));
    if (!full) return <p className="ap-sub" role="status">{t(data ? 'appointments.error.changed' : error ? errorKey(error.code) : 'messaging.loading')}</p>;
    return (
        <RequestAnswer r={full} words={words} bookedOn={(ref, at) => full.dayHas[at]?.[ref] ?? 0} onDone={onDone} onStale={() => { reload(); onStale(); }}
            more={r.threadId && <Link className="ms-mytrips-ghost" to={`/messages/${r.threadId}`}>{t('appointments.clinic.thread')}</Link>} />
    );
}

/** One booked appointment: a line, and opened, what can be done about it. */
function BookedRow({ a, now, named, words, open, onToggle, onDone, onStale }: { a: ClinicAppointment; now: number; /** Says with whom: not when one person's are listed. */ named: boolean; words: AppointmentWords; open: boolean; onToggle: () => void; onDone: (said: string) => void; onStale: () => void }) {
    const { t, i18n } = useTranslation();
    const { cancel, error } = useCancelBooked(a, onDone, onStale);

    return (
        <Fold open={open} onToggle={onToggle} lead={<time dateTime={a.startsAt!}>{timeLabel(a.startsAt!, a.timeZone, i18n.language)}</time>} title={a.patient.name}
            mark={Date.parse(a.startsAt!) <= now && <span className="msg-pill is-info">{t('appointments.clinic.plan.now')}</span>}
            sub={<>{words.typeName(a.type)}{named && a.with && a.with.kind !== 'clinic' && <> · {words.withName(a.with)}</>}{a.moveAsked && <> · {t('appointments.clinic.moveAsked')}</>}</>}>
            <p className="ap-card-where">{words.length(a.minutes)} · {words.clock(a.timeZone)}</p>
            <ConfirmationNumber a={a} />
            {error && <p className="acct-msg acct-msg--error" role="alert">{error}</p>}
            <div className="ap-actions">
                {a.threadId && <Link className="ms-mytrips-ghost" to={`/messages/${a.threadId}`} aria-label={t('appointments.clinic.threadWith', { name: a.patient.name })}>{t('appointments.clinic.thread')}</Link>}
                <button type="button" className="ms-mytrips-ghost is-danger" aria-label={t('appointments.clinic.cancelWith', { name: a.patient.name })} onClick={() => void cancel()}>{t('appointments.cancel')}</button>
            </div>
        </Fold>
    );
}

function OverRow({ a, now, words }: { a: ClinicAppointment; now: number; words: AppointmentWords }) {
    const { t, i18n } = useTranslation();
    return (
        <li>
            <span className="ap-row-main">
                <strong>{a.patient.name}</strong>
                <small>{words.typeName(a.type)} · {whenLabel(a.startsAt ?? a.times[0]!, a.timeZone, i18n.language)}{a.number && <> · {a.number}</>}</small>
            </span>
            <span className="msg-pill">{t(`appointments.status.${clinicStatus(a, now)}`)}</span>
        </li>
    );
}
