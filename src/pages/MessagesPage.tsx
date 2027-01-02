import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    MESSAGING_DEMO, WIDE_DESKTOP, doctorAtClinic, isUuid, openDemoPicker, refreshUnread, summaryChanged, useListingNames, useMediaQuery, useMessagingGet, useMessagingMe, useMoreWaiting, useVisibleInterval,
    type Scope, type Thread,
} from '../lib/messaging';
import { useSession } from '../hooks/useSession';
import { emailUnconfirmed } from '../lib/auth';
import { ThreadList, type View } from '../components/messages/ThreadList';
import { Conversation } from '../components/messages/Conversation';
import { PatientPanel } from '../components/messages/PatientPanel';
import { useThreadCards } from '../components/appointments/useThreadCards';
import { appointmentNews, type Appointment } from '../lib/appointments';
import { noteBoxId, type CiteRequest } from '../components/messages/cite';
import '../components/messages/messages.css';

// The list is one of the heavier requests. With a conversation open, that one asks for its own news every few
// seconds and says so (`changed`), and the menu's count tells of the others, so the list itself asks seldom.
const LIST_REFRESH_MS = 10_000;
const LIST_BESIDE_MS = 30_000;
const APPOINTMENTS_REFRESH_MS = 60_000;
const CLOCK_MS = 30_000;
const NONE: Appointment[] = [];
/** Conversations shown at first, and added by each "Show more"; the API gives at most MAX at once. */
const PAGE = 50;
const MAX = 500;

/**
 * /messages and /messages/:threadId: the patient's conversations, or the
 * clinic's and doctor's inbox, with the open conversation beside it. On a
 * phone the list and the conversation are separate screens. On a wide desktop
 * the clinic's patient panel is always beside the conversation; on narrower
 * screens it opens from the conversation's "Patient" button.
 */
export function MessagesPage() {
    const { t } = useTranslation();
    const { threadId: fromPath = null } = useParams();
    const threadId = isUuid(fromPath) ? fromPath : null;
    const { me, loading, error } = useMessagingMe();
    const { user: sessionUser, loading: sessionLoading } = useSession();
    // Signed in but not confirmed: messaging refuses the account, so "sign in" would only loop back here.
    const unconfirmed = !MESSAGING_DEMO && emailUnconfirmed(sessionUser);
    const [view, setView] = useState<View>('all');
    // A doctor at a clinic reads every patient there (ADR 0022): their inbox starts on their own.
    const [scope, setScope] = useState<Scope>('mine');
    const [version, setVersion] = useState(0);
    // Patient search (clinic side): asks the API a moment after typing stops.
    const [search, setSearch] = useState('');
    const [query, setQuery] = useState('');
    useEffect(() => {
        const timer = window.setTimeout(() => setQuery(search.trim()), 250);
        return () => window.clearTimeout(timer);
    }, [search]);

    // Always there on a wide desktop; on narrower screens it takes the conversation's place, so it starts closed.
    const wide = useMediaQuery(WIDE_DESKTOP);
    const [panelToggled, setPanelOpen] = useState(false);
    const panelOpen = wide || panelToggled;
    // A message to add to the patient summary, asked for from the conversation: opens the panel and its form,
    // once. It belongs to the person and conversation it was asked in, and is dropped when the form closes.
    const [cite, setCite] = useState<(CiteRequest & { userId: string; threadId: string }) | null>(null);

    // `u` only keys the answer to the person asking (the API ignores it), so switching people reloads.
    // A search looks through everyone this person may read, whatever the scope.
    const scoped = me && doctorAtClinic(me) ? scope : null;
    const base = me ? `/threads?view=${view}&u=${me.userId}${query ? `&q=${encodeURIComponent(query)}` : scoped ? `&scope=${scoped}` : ''}` : null;
    // "Show more" asks for a longer list, so every row on screen stays current as the list
    // refreshes. A new view, search or person starts again from the first page.
    const [more, setMore] = useState<{ base: string | null; limit: number }>({ base: null, limit: PAGE });
    const limit = more.base === base ? more.limit : PAGE;
    const list = useMessagingGet<{ threads: Thread[]; nextBefore: string | null }>(base ? `${base}&limit=${limit}` : null, { keepWhileLoading: true });
    const reloadList = list.reload;
    // The menu's unread count follows what happens here (a conversation read, a message sent).
    // A message read or sent, a status: the inbox and the menu's count follow.
    const changed = useCallback(() => { reloadList(); refreshUnread(); }, [reloadList]);
    // The care team changed, or a message was taken back (from the panel or the conversation):
    // the panel's summary reads again too (a doctor who stepped off loses it; a quote of a message
    // taken back goes). New messages don't touch the panel.
    const panelChanged = useCallback(() => { changed(); setVersion((v) => v + 1); summaryChanged(); }, [changed]);
    useVisibleInterval(reloadList, threadId ? LIST_BESIDE_MS : LIST_REFRESH_MS, Boolean(me));
    useMoreWaiting(reloadList, Boolean(me));

    // While a longer list loads, the shorter one stays; an answer for another view, search or person never shows.
    const answered = base !== null && list.dataPath?.startsWith(`${base}&`) ? list.data : null;
    const threads = answered?.threads ?? null;
    const hasMore = Boolean(answered?.nextBefore);
    const inList = threads?.find((th) => th.id === threadId) ?? null;
    // A thread opened from a link may not be in the current view: the conversation, which loads
    // it anyway, hands it up (no second request for it). The copy is the person's who opened it:
    // after switching people, nobody sees another person's copy.
    const userId = me?.userId ?? null;
    const [opened, setOpened] = useState<{ userId: string; thread: Thread } | null>(null);
    const keepOpened = useCallback((thread: Thread) => { if (userId) setOpened({ userId, thread }); }, [userId]);
    const selected = inList ?? (opened && opened.userId === userId && opened.thread.id === threadId ? opened.thread : null);
    // The patient's own appointments show beside their messages (ADR 0025): a card in the conversation with
    // that clinic, and a line in the list. Not asked for by someone who only answers for a clinic.
    const asPatient = Boolean(me && ((me.listings.length === 0 && me.doctorAt.length === 0) || selected?.me.role === 'patient' || threads?.some((th) => th.me.role === 'patient')));
    const booked = useMessagingGet<{ appointments: Appointment[] }>(me && asPatient ? `/me/appointments?u=${me.userId}` : null);
    const reloadBooked = booked.reload;
    const [now, setNow] = useState(() => Date.now());
    useVisibleInterval(reloadBooked, APPOINTMENTS_REFRESH_MS, asPatient);
    useVisibleInterval(useCallback(() => setNow(Date.now()), []), CLOCK_MS);
    const appointments = booked.data?.appointments ?? NONE;
    const news = useMemo(() => appointmentNews(appointments, now), [appointments, now]);
    // Inside the open conversation: the patient's own cards, or the clinic's, to answer there.
    const { cards, said } = useThreadCards(me, selected, appointments, now, changed);
    // Listings and the doctors on each care team, for their names.
    const ids = [...news.keys(), ...[...(threads ?? []), ...(selected ? [selected] : [])].flatMap((th) => [th.listingId, ...th.careTeam.map((m) => m.doctorId)])];
    const names = useListingNames(ids);
    const clinicSide = Boolean(selected && selected.me.role !== 'patient');

    // Same pattern as My trips: the tab says where you are, and gives the old title back on leaving.
    const title = t('messaging.title');
    useEffect(() => {
        const prev = document.title;
        document.title = `${title} | MedSociety`;
        return () => { document.title = prev; };
    }, [title]);

    if (loading || (!MESSAGING_DEMO && sessionLoading)) {
        return <main id="main-content" className="msg-page"><p className="msg-empty">{t('messaging.loading')}</p></main>;
    }
    if (!me) {
        return (
            <main id="main-content" className="ms-book">
                <h1>{t('messaging.title')}</h1>
                {error
                    ? <p className="ms-book-error" role="alert">{t('messaging.loadFailed')}</p>
                    : <p className="ms-book-sub">{t(unconfirmed ? 'messaging.confirmFirst' : 'messaging.signInFirst')}</p>}
                {MESSAGING_DEMO
                    ? <button type="button" className="ms-mytrips-primary" onClick={openDemoPicker}>{t('messaging.demo.signInAs')}</button>
                    : unconfirmed
                      ? null
                      : <Link className="ms-mytrips-primary msg-signin" to="/login?next=%2Fmessages">{t('nav.signIn')}</Link>}
            </main>
        );
    }

    return (
        <main id="main-content" className={`msg-page${threadId ? ' has-thread' : ''}${clinicSide && panelOpen ? ' has-panel' : ''}`}>
            <ThreadList
                me={me} threads={threads} names={names} view={view} onView={setView} selected={threadId} loading={list.loading} search={search} onSearch={setSearch}
                scope={scoped ?? undefined} onScope={scoped ? setScope : undefined}
                older={hasMore ? (limit < MAX ? 'offer' : 'full') : 'none'}
                news={news} now={now} onAppointments={reloadBooked}
                onOlder={() => setMore({ base, limit: Math.min(MAX, limit + PAGE) })}
            />

            {threadId ? (
                <div className="msg-detail">
                    <Conversation
                        key={`chat:${me.userId}:${threadId}`}
                        threadId={threadId}
                        me={me}
                        names={names}
                        onChanged={changed}
                        onPanelChanged={panelChanged}
                        cards={cards}
                        said={said}
                        onThread={inList ? undefined : keepOpened}
                        panelOpen={panelOpen}
                        onTogglePanel={clinicSide && !wide ? () => setPanelOpen((v) => !v) : undefined}
                        onCite={clinicSide ? (m) => { setPanelOpen(true); setCite({ nonce: Date.now(), messageId: m.id, body: m.body, userId: me.userId, threadId }); } : undefined}
                        // Team notes are written in the patient panel, never in the reply box (M21): open it at the note.
                        onWriteNote={clinicSide ? () => {
                            setPanelOpen(true);
                            window.setTimeout(() => {
                                const box = document.getElementById(noteBoxId(threadId));
                                box?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                                box?.focus({ preventScroll: true });
                            }, 50);
                        } : undefined}
                    />
                    {clinicSide && selected && panelOpen && (
                        <PatientPanel onClose={wide ? undefined : () => setPanelOpen(false)} key={`panel:${me.userId}:${selected.id}`} me={me} thread={selected} names={names} version={version} onChanged={panelChanged}
                            cite={cite && cite.userId === me.userId && cite.threadId === selected.id ? cite : null} onCiteDone={() => setCite(null)} />
                    )}
                </div>
            ) : (
                <div className="msg-detail msg-placeholder">
                    <p className="msg-empty">{t('messaging.pickOne')}</p>
                </div>
            )}
        </main>
    );
}
