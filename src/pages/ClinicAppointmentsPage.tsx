import { useCallback, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MessagingError, ago, clinicsOf, myDoctorIds, refreshUnread, useMessagingGet, useVisibleInterval, type Me } from '../lib/messaging';
import { clinicStatus, dayIn, dayLabel, errorKey, firstDays, groupByDay, isLate, timeLabel, whenLabel, type AppointmentRequest, type ClinicAppointment, type ClinicAppointments } from '../lib/appointments';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { ClinicAppointmentTabs } from '../components/appointments/ClinicAppointmentTabs';
import { ClinicCalendar } from '../components/appointments/ClinicCalendar';
import { DayPlan } from '../components/appointments/DayPlan';
import { Fold } from '../components/appointments/Fold';
import { RequestAnswer } from '../components/appointments/RequestAnswer';
import { cancelBooked } from '../components/appointments/cancelBooked';
import { FindBox } from '../components/appointments/FindBox';
import { Select } from '../components/form/Select';
import { LONG_LIST, nameMatches } from '../utils/nameSearch';
import { useAppointmentWords } from '../components/appointments/words';

const REFRESH_MS = 30_000;
/** Requests in sight before "Show all", and booked ones before "Show later days". */
const FIRST_REQUESTS = 5;
const FIRST_BOOKED = 30;
type Words = ReturnType<typeof useAppointmentWords>;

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
    const [view, setView] = useState(readView);
    /** The doctor, department or clinic looked at; '' for everyone. Null until they choose: a doctor starts on their own. */
    const [whose, setWhose] = useState<string | null>(null);
    const [openRequest, setOpenRequest] = useState<string | null>(null);
    const [openBooked, setOpenBooked] = useState<string | null>(null);
    const [allRequests, setAllRequests] = useState(false);
    const [showing, setShowing] = useState(FIRST_BOOKED);
    /** The day of the calendar, once they chose one or confirmed something on it. */
    const [day, setDay] = useState<string | null>(null);

    const data = list.data;
    const own = me.listings.includes(listingId) ? undefined : myDoctorIds(me, listingId)[0];
    const rows = data ? [...data.requests, ...data.booked, ...data.over] : [];
    const doctors = [...rows.flatMap((a) => (a.with?.kind === 'doctor' ? [a.with.ref] : [])), ...(data?.people ?? []).filter((c) => c.kind === 'doctor').map((c) => c.ref), ...(data?.requests ?? []).flatMap((r) => r.choices.filter((c) => c.kind === 'doctor').map((c) => c.ref))];
    const words = useAppointmentWords([...new Set([...listings, ...doctors])]);
    const answered = (text: string) => { setSaid(text); reload(); refreshUnread(); };

    const top = (
        <>
            <ClinicAppointmentTabs me={me} listingId={listingId} listings={listings} canSet={data?.canSet ?? false} nameOf={words.clinicName} onListing={onListing} />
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
    if (closed && rows.length === 0) return <>{top}{closed}</>;

    const zone = data.timeZone;
    const today = dayIn(now, zone);
    const headOf = (d: string) => (d === today ? t('appointments.clinic.today', { day: dayLabel(d, i18n.language, now) }) : dayLabel(d, i18n.language, now));

    // A search looks through everything, whoever is chosen, and is answered as a list.
    const q = find.trim();
    const found = (a: ClinicAppointment) => nameMatches(a.patient.name, q);
    const requests = data.requests.filter(found);
    const inSight = (r: AppointmentRequest) => (q ? found(r) : allRequests || r.id === openRequest || data.requests.indexOf(r) < FIRST_REQUESTS);
    const late = data.requests.filter((r) => isLate(r, now)).length;

    const people = words.inOrder([...new Map([...data.people, ...[...data.booked, ...data.requests].flatMap((a) => (a.with ? [a.with] : []))].map((c) => [c.ref, c] as const)).values()]);
    const chosen = people.find((c) => c.ref === (whose ?? own)) ?? (people.length === 1 ? people[0]! : null);
    const booked = data.booked.filter((a) => (q ? found(a) : !chosen || a.with?.ref === chosen.ref));
    const everyDay = groupByDay(data.booked);
    const bookedOn = (ref: string, at: string) => (data.bookedTo && dayIn(Date.parse(at), zone) >= dayIn(Date.parse(data.bookedTo), zone) ? null
        : (everyDay.get(dayIn(Date.parse(at), zone)) ?? []).filter((a) => a.with?.ref === ref).length);
    const over = data.over.filter(found);

    const days = groupByDay(booked);
    const days1 = q || days.has(today) || (booked.length === 0 && !chosen) ? days : new Map([[today, [] as ClinicAppointment[]], ...days]);
    const shown = firstDays(days1, showing);

    const toggle = (id: string) => { setSaid(null); setOpenRequest((s) => (s === id ? null : id)); };
    const row = (a: ClinicAppointment) => (
        <BookedRow key={a.id} a={a} now={now} named={!chosen || Boolean(q)} words={words} open={openBooked === a.id} onToggle={() => { setSaid(null); setOpenBooked((s) => (s === a.id ? null : a.id)); }} onDone={answered} onStale={reload} />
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
            {data.requests.length + data.booked.length >= LONG_LIST && <FindBox value={find} onChange={setFind} label={t('appointments.find.patient')} />}
            {q && requests.length + booked.length + over.length === 0 && <p className="ap-sub" role="status">{t('appointments.find.none', { q })}</p>}

            {data.googleCalendar === 'unchecked' && (
                <p className="ap-note">{t('appointments.clinic.googleUnchecked')}{data.canSet && <> <Link to={`/appointments/clinic/settings?at=${listingId}#google-calendar`}>{t('appointments.clinic.googleSettings')}</Link></>}</p>
            )}
            {data.requests.length === 0 ? <p className="ap-sub">{t('appointments.clinic.noRequests')}</p> : (
                <section className="ap-ask" hidden={requests.length === 0}>
                    <h2>{t('appointments.clinic.requests')}<span className="ap-count">{data.requests.length}</span></h2>
                    {late > 0 && <p className="ap-warn">{t('appointments.clinic.lateNote', { count: late })}</p>}
                    <ul className="ap-folds">
                        {data.requests.map((r) => (
                            <RequestRow key={r.id} r={r} now={now} off={!inSight(r)} open={openRequest === r.id} onToggle={() => toggle(r.id)} words={words} bookedOn={bookedOn}
                                onDone={(text, at) => { if (at) setDay(dayIn(Date.parse(at), zone)); answered(text); }} onStale={reload} />
                        ))}
                    </ul>
                    {!q && !allRequests && data.requests.length > FIRST_REQUESTS && (
                        <button type="button" className="inq-link ap-more-rows" onClick={() => setAllRequests(true)}>{t('appointments.showAll', { count: data.requests.length })}</button>
                    )}
                </section>
            )}

            <section className="ap-shelf" hidden={Boolean(q) && booked.length === 0}>
                <div className="ap-tools">
                    <h2>{t('appointments.clinic.booked')}</h2>
                    {!q && (data.booked.length > 0 || people.length > 0) && (
                        <>
                            {people.length > 1 && (
                                <Select value={chosen?.ref ?? ''} onChange={(ref) => { setWhose(ref); setOpenBooked(null); setShowing(FIRST_BOOKED); }} aria-label={t('appointments.clinic.withWhom')} search={words.search}>
                                    <option value="">{t('appointments.clinic.everyone')}</option>
                                    {people.map((c) => <option key={c.ref} value={c.ref}>{words.withName(c)}</option>)}
                                </Select>
                            )}
                            <div className="ms-mytrips-tabs msg-switch" role="group" aria-label={t('appointments.clinic.view')}>
                                {(['list', 'calendar'] as const).map((v) => (
                                    <button key={v} type="button" className={view === v ? 'is-on' : ''} aria-pressed={view === v} onClick={() => { setView(v); keepView(v); }}>{t(`appointments.clinic.${v}`)}</button>
                                ))}
                            </div>
                        </>
                    )}
                </div>
                {!q && data.bookedTo && <p className="ap-sub">{t('appointments.clinic.upTo', { count: data.booked.length, day: dayLabel(dayIn(Date.parse(data.bookedTo), zone), i18n.language, now) })}</p>}
                {data.booked.length === 0 && !chosen ? <p className="ap-sub">{t('appointments.clinic.noBooked')}</p>
                    : view === 'calendar' && !q ? (
                        <ClinicCalendar days={days} last={data.bookedTo ? dayIn(Date.parse(data.bookedTo), zone) : null} requests={data.requests.filter((r) => !chosen || !r.with || r.with.ref === chosen.ref)}
                            today={today} day={day ?? today} onDay={(d) => { setDay(d); setOpenBooked(null); }} headOf={headOf} row={row} onAnswer={answer} words={words} plan={chosen ? plan : undefined} />
                    ) : (
                        <>
                            {shown.map(([d, items]) => (
                                <div key={d} className="ap-day">
                                    <h3>{headOf(d)}</h3>
                                    {d === today && chosen && !q ? plan(d, items) : items.length > 0 ? <ul className="ap-folds">{items.map(row)}</ul> : <p className="ap-sub">{t('appointments.clinic.dayEmpty')}</p>}
                                </div>
                            ))}
                            {days1.size === 1 && chosen && !q && <p className="ap-sub">{t('appointments.clinic.nothingWith', { who: words.withName(chosen) })}</p>}
                            {shown.length < days1.size && <button type="button" className="inq-link ap-more-rows" onClick={() => setShowing((n) => n + FIRST_BOOKED)}>{t('appointments.clinic.showLater')}</button>}
                        </>
                    )}
            </section>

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
function RequestRow({ r, now, off, open, onToggle, words, bookedOn, onDone, onStale }: {
    r: AppointmentRequest; now: number; off: boolean; open: boolean; onToggle: () => void; words: Words;
    bookedOn: (ref: string, at: string) => number | null; onDone: (said: string, confirmed?: string) => void; onStale: () => void;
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
            <RequestAnswer r={r} words={words} bookedOn={bookedOn} onDone={onDone} onStale={onStale}
                more={r.threadId && <Link className="ms-mytrips-ghost" to={`/messages/${r.threadId}`}>{t('appointments.clinic.thread')}</Link>} />
        </Fold>
    );
}

/** One booked appointment: a line, and opened, what can be done about it. */
function BookedRow({ a, now, named, words, open, onToggle, onDone, onStale }: { a: ClinicAppointment; now: number; /** Says with whom: not when one person's are listed. */ named: boolean; words: Words; open: boolean; onToggle: () => void; onDone: (said: string) => void; onStale: () => void }) {
    const { t, i18n } = useTranslation();
    const [error, setError] = useState<string | null>(null);

    async function cancel() {
        setError(null);
        try {
            if (await cancelBooked(a, t, i18n.language)) onDone(t('appointments.clinic.saidCancelled', { name: a.patient.name }));
        } catch (err) {
            setError(t(errorKey(err instanceof MessagingError ? err.code : undefined)));
            onStale();
        }
    }

    return (
        <Fold open={open} onToggle={onToggle} lead={<time dateTime={a.startsAt!}>{timeLabel(a.startsAt!, a.timeZone, i18n.language)}</time>} title={a.patient.name}
            mark={Date.parse(a.startsAt!) <= now && <span className="msg-pill is-info">{t('appointments.clinic.plan.now')}</span>}
            sub={<>{words.typeName(a.type)}{named && a.with && a.with.kind !== 'clinic' && <> · {words.withName(a.with)}</>}{a.moveAsked && <> · {t('appointments.clinic.moveAsked')}</>}</>}>
            <p className="ap-card-where">{words.length(a.minutes)} · {words.clock(a.timeZone)}</p>
            {error && <p className="acct-msg acct-msg--error" role="alert">{error}</p>}
            <div className="ap-actions">
                {a.threadId && <Link className="ms-mytrips-ghost" to={`/messages/${a.threadId}`} aria-label={t('appointments.clinic.threadWith', { name: a.patient.name })}>{t('appointments.clinic.thread')}</Link>}
                <button type="button" className="ms-mytrips-ghost is-danger" aria-label={t('appointments.clinic.cancelWith', { name: a.patient.name })} onClick={() => void cancel()}>{t('appointments.cancel')}</button>
            </div>
        </Fold>
    );
}

function OverRow({ a, now, words }: { a: ClinicAppointment; now: number; words: Words }) {
    const { t, i18n } = useTranslation();
    return (
        <li>
            <span className="ap-row-main">
                <strong>{a.patient.name}</strong>
                <small>{words.typeName(a.type)} · {whenLabel(a.startsAt ?? a.times[0]!, a.timeZone, i18n.language)}</small>
            </span>
            <span className="msg-pill">{t(`appointments.status.${clinicStatus(a, now)}`)}</span>
        </li>
    );
}
