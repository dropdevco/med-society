import { useCallback, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MessagingError, messagingApi, refreshUnread, useConsent, useMessagingGet, useVisibleInterval, type Me } from '../lib/messaging';
import { appointmentFile, errorKey, isLate, mineStatus, shelfOf, statusTone, whenLabel, type Appointment, type Shelf } from '../lib/appointments';
import { REGION_TIME_ZONE } from '../lib/workingHours';
import { REGIONS } from '../utils/region';
import { confirmDialog } from '../components/form/confirm';
import { ConsentUpdate } from '../components/messages/ConsentUpdate';
import { AppointmentPage } from '../components/appointments/AppointmentPage';
import { Fold } from '../components/appointments/Fold';
import { useAppointmentWords } from '../components/appointments/words';

const REFRESH_MS = 30_000;
const SHELVES: Shelf[] = ['upcoming', 'waiting', 'past'];
/** Past ones in sight before "Show all". */
const FIRST_PAST = 5;

/** /appointments: everything a patient has asked for, at every clinic: what is booked, what waits for an answer, what is over. */
export function MyAppointmentsPage() {
    const { t } = useTranslation();
    return (
        <AppointmentPage title={t('appointments.mine.title')} why={t('appointments.mine.signIn')}>
            {(me) => <Mine key={me.userId} me={me} />}
        </AppointmentPage>
    );
}

function Mine({ me }: { me: Me }) {
    const { t } = useTranslation();
    const asked = Boolean((useLocation().state as { asked?: boolean } | null)?.asked);
    const consent = useConsent(true);
    const list = useMessagingGet<{ appointments: Appointment[] }>(`/me/appointments?u=${me.userId}`);
    const reload = list.reload;
    const [now, setNow] = useState(() => Date.now());
    useVisibleInterval(useCallback(() => { reload(); setNow(Date.now()); }, [reload]), REFRESH_MS);
    const [open, setOpen] = useState<string | null>(null);
    const [allPast, setAllPast] = useState(false);
    const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);

    // One that was moved is told by the one that took its place.
    const all = (list.data?.appointments ?? []).filter((a) => a.status !== 'replaced');
    const words = useAppointmentWords([...new Set(all.flatMap((a) => [a.listingId, ...(a.with?.kind === 'doctor' ? [a.with.ref] : [])]))]);

    async function cancel(a: Appointment) {
        const ok = await confirmDialog(t(a.status === 'confirmed' ? 'appointments.mine.cancelAsk' : 'appointments.mine.withdrawAsk', { clinic: words.clinicName(a.listingId) }),
            { confirm: t('appointments.mine.cancelYes'), cancel: t('appointments.keep'), danger: true });
        if (!ok) return;
        setProblem(null);
        try {
            await messagingApi('POST', `/appointments/${a.id}/cancel`, {});
        } catch (err) {
            setProblem({ id: a.id, text: t(errorKey(err instanceof MessagingError ? err.code : undefined)) });
        }
        reload();
        refreshUnread();
    }

    const at = (a: Appointment) => Date.parse(a.startsAt ?? a.times[0]!);
    const shelves = SHELVES.map((shelf) => ({
        shelf,
        items: all.filter((a) => shelfOf(a, now) === shelf).sort((a, b) => (shelf === 'past' ? at(b) - at(a) : at(a) - at(b))),
    }));

    const about = (a: Appointment, shelf: Shelf): OneOfMine => ({ a, shelf, now, words, problem: problem?.id === a.id ? problem.text : null, onCancel: () => void cancel(a) });
    // The next one (or, with none confirmed, the first still waiting) in full; every other a line that opens.
    const first = (shelves[0]!.items[0] ?? shelves[1]!.items[0])?.id;

    return (
        <>
            <header className="ap-head">
                <h1>{t('appointments.mine.title')}</h1>
            </header>
            <ConsentUpdate consent={consent} />
            {asked && <p className="ap-note is-good" role="status">{t('appointments.mine.asked')}</p>}
            {list.error && !list.data && <p className="ap-note">{t(errorKey(list.error.code))}</p>}
            {!list.data && !list.error && <p className="msg-empty">{t('messaging.loading')}</p>}
            {list.data && all.length === 0 && (
                <div className="ap-empty">
                    <p>{t('appointments.mine.none')}</p>
                    <Link className="ms-mytrips-primary msg-signin" to="/">{t('appointments.mine.find')}</Link>
                </div>
            )}
            {shelves.filter((s) => s.items.length > 0).map(({ shelf, items }) => (
                <section key={shelf} className="ap-shelf">
                    <h2>{t(`appointments.mine.${shelf}`)}</h2>
                    {shelf === 'waiting' && <p className="ap-warn"><strong>{t('appointments.noTravel')}</strong></p>}
                    {items[0]!.id === first && <MyCard {...about(items[0]!, shelf)} />}
                    <ul className="ap-folds">
                        {items.filter((a) => a.id !== first).map((a, i) => (
                            <MyRow key={a.id} {...about(a, shelf)} off={shelf === 'past' && !allPast && i >= FIRST_PAST} open={open === a.id} onToggle={() => setOpen((s) => (s === a.id ? null : a.id))} />
                        ))}
                    </ul>
                    {shelf === 'past' && !allPast && items.length > FIRST_PAST && (
                        <button type="button" className="inq-link ap-more-rows" onClick={() => setAllPast(true)}>{t('appointments.showAll', { count: items.length })}</button>
                    )}
                </section>
            ))}
        </>
    );
}

interface OneOfMine { a: Appointment; shelf: Shelf; now: number; words: ReturnType<typeof useAppointmentWords>; problem: string | null; onCancel: () => void }

/** The next one, in full. */
function MyCard(p: OneOfMine) {
    const { t, i18n } = useTranslation();
    const { a, shelf, words } = p;
    const status = mineStatus(a, p.now);
    return (
        <article className={`ap-card is-${shelf} is-next`}>
            <div className="ap-card-top">
                <span className={`msg-pill${statusTone(status)}`}>{t(`appointments.status.${status}`)}</span>
                <span className="ap-card-what">{words.typeName(a.type)} · {words.length(a.minutes)}</span>
            </div>
            {a.startsAt && <h3>{whenLabel(a.startsAt, a.timeZone, i18n.language)}</h3>}
            <MyDetails {...p} />
        </article>
    );
}

/** Any other: when, what and where; of those that are over, how it ended (the heading says it of the rest). */
function MyRow({ off, open, onToggle, ...p }: OneOfMine & { off: boolean; open: boolean; onToggle: () => void }) {
    const { t, i18n } = useTranslation();
    const { a, words } = p;
    const status = mineStatus(a, p.now);
    return (
        <Fold open={open} off={off} onToggle={onToggle}
            title={whenLabel(a.startsAt ?? a.times[0]!, a.timeZone, i18n.language, p.now, 'short')}
            sub={<>{!a.startsAt && a.times.length > 1 && <>{t('appointments.orMore', { count: a.times.length - 1 })} · </>}{words.typeName(a.type)} · {words.clinicName(a.listingId)}</>}
            mark={p.shelf === 'past' && <span className={`msg-pill${statusTone(status)}`}>{t(`appointments.status.${status}`)}</span>}>
            <MyDetails {...p} />
        </Fold>
    );
}

/** Where it is, what to know, and what can be done about it. */
function MyDetails({ a, shelf, now, words, problem, onCancel }: OneOfMine) {
    const { t, i18n } = useTranslation();
    const label = (iso: string) => whenLabel(iso, a.timeZone, i18n.language);
    const clinic = words.clinicName(a.listingId);
    const region = a.timeZone === REGION_TIME_ZONE['sandiego-tijuana'] ? 'sandiego-tijuana' : 'elpaso-juarez';
    const status = mineStatus(a, now);

    function download() {
        const file = appointmentFile({ id: a.id, startsAt: a.startsAt!, minutes: a.minutes }, t('appointments.mine.fileTitle', { type: words.typeName(a.type), clinic }));
        const url = URL.createObjectURL(new Blob([file], { type: 'text/calendar' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'appointment.ics';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    return (
        <>
            {!a.startsAt && (
                <ol className="ap-asked">
                    {a.times.map((x, i) => <li key={x}><small>{t(i === 0 ? 'appointments.first' : 'appointments.backup')}</small>{label(x)}</li>)}
                </ol>
            )}
            <p className="ap-card-where">
                <Link to={`/providers/${a.listingId}`}>{clinic}</Link>
                {a.with && a.with.kind !== 'clinic' && <> · {t('appointments.with', { who: words.withName(a.with) })}</>}
                {shelf !== 'past' && <small>{words.clock(a.timeZone)}</small>}
            </p>
            {shelf !== 'past' && a.note && <p className="ap-note">{a.note}</p>}
            {shelf === 'upcoming' && a.moveAsked && <p className="ap-note">{t('appointments.mine.moveAsked')}</p>}
            {shelf === 'waiting' && a.moves?.status === 'confirmed' && <p className="ap-note">{t('appointments.mine.moves', { when: label(a.moves.startsAt) })}</p>}
            {shelf === 'waiting' && isLate(a, now) && (
                <p className="ap-note">
                    {t('appointments.mine.late')}{' '}
                    <Link to={`/?region=${region}`}>{t('messaging.noAnswer.others', { city: REGIONS[region].name })}</Link>
                </p>
            )}
            {problem && <p className="acct-msg acct-msg--error" role="alert">{problem}</p>}
            <div className="ap-actions">
                {shelf === 'upcoming' && <button type="button" className="ms-mytrips-ghost" onClick={download}>{t('appointments.mine.calendar')}</button>}
                {shelf === 'upcoming' && !a.moveAsked && <Link className="ms-mytrips-ghost" to={`/appointments/book/${a.listingId}?moves=${a.id}`}>{t('appointments.mine.move')}</Link>}
                {(a.status === 'declined' || status === 'cancelledClinic' || status === 'expired') && (
                    <Link className="ms-mytrips-ghost" to={`/appointments/book/${a.listingId}${a.with?.kind === 'doctor' ? `?with=${a.with.ref}` : ''}`}>{t('appointments.mine.again')}</Link>
                )}
                {shelf !== 'past' && <Link className="ms-mytrips-ghost" to={a.threadId ? `/messages/${a.threadId}` : `/providers/${a.listingId}`}>{t('appointments.mine.question')}</Link>}
                {shelf !== 'past' && <button type="button" className="ms-mytrips-ghost is-danger" onClick={onCancel}>{t(a.status === 'confirmed' ? 'appointments.cancel' : 'appointments.mine.withdraw')}</button>}
            </div>
        </>
    );
}
