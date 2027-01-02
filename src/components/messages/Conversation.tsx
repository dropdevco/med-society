import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    MessagingError, SUMMARY_EVENT, hoursSince, initials, messagingApi, newClientId, watchThread,
    type CloseReason, type Me, type Message, type Thread, type ThreadEvent,
} from '../../lib/messaging';
import { confirmDialog } from '../form/confirm';
import { IconChevronLeft, IconLock } from '../icons/Icons';
import { threadTitle } from './threadTitle';
import { Menu, type MenuItem } from './Menu';
import { NoAnswerNote } from './NoAnswer';
import { ensureConsent } from './consent';
import { changeStatus, statusItems } from './status';
import { messageAnchor } from './cite';
import { cardAnchor, type ThreadCard } from '../appointments/useThreadCards';

/** Asked again after this long while a colleague types (it fades by itself), or when an answer was lost. */
const AGAIN_MS = 4_000;
/** How long a history line the screen added itself waits for the saved one. */
const OWN_LINE_MS = 30_000;

interface Loaded { threadId: string; thread: Thread; events: ThreadEvent[]; messages: Message[] }
type Failed = Message & { failed?: boolean };

function SendIcon() {
    return (
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 3 10.4 13.6" /><path d="M21 3l-6.7 18-3.9-7.4L3 9.7 21 3z" />
        </svg>
    );
}

/**
 * One conversation between a patient and a clinic, with the front desk and the doctors on
 * the patient's care team in it (ADR 0020). Each reply says who wrote it. The clinic side can
 * write a team note the patient never sees, and anyone can ask a particular person (a
 * mention), who is then the one alerted. A writer can take a message back for 10 minutes.
 * New messages arrive by asking every few seconds for anything past the last seq.
 */
export function Conversation({ threadId, me, names, onChanged, onPanelChanged, onThread, panelOpen, onTogglePanel, onCite, onWriteNote, cards = [], said = '' }: {
    threadId: string;
    me: Me;
    names: Record<string, string>;
    /** Something changed that the inbox should show (a send, a status, a read). */
    onChanged: () => void;
    /** A step-off or a take-back: what the patient panel shows changes too. Defaults to onChanged. */
    onPanelChanged?: () => void;
    /** The conversation as last loaded, for a page that doesn't have it in its list. */
    onThread?: (thread: Thread) => void;
    /** Clinic side: whether the patient panel is open, and the button that opens it. */
    panelOpen?: boolean;
    onTogglePanel?: () => void;
    /** Clinic side: add this message to the patient summary (the entry then links to it). */
    onCite?: (m: { id: string; body: string }) => void;
    /** Clinic side: open the patient panel at its team-note box (notes aren't written in the reply box). */
    onWriteNote?: () => void;
    /** The patient's appointments here, among the messages (useThreadCards), and what was just done with one. */
    cards?: ThreadCard[];
    said?: string;
}) {
    const { t, i18n } = useTranslation();
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [failed, setFailed] = useState<{ threadId: string; code: string } | null>(null);
    const [draft, setDraft] = useState('');
    // The people asked in the next message (listing ids: the listing itself is its front desk).
    const [asking, setAsking] = useState<string[]>([]);
    const [pending, setPending] = useState<Failed[]>([]);
    const [busy, setBusy] = useState(false);
    // Colleagues typing a reply in this conversation right now (clinic side only; null: no name on their account).
    const [typing, setTyping] = useState<(string | null)[]>([]);
    const lastTyping = useRef(0);
    // A status change, take-off or take-back that the API refused: said on screen, never swallowed.
    const [actionError, setActionError] = useState<{ threadId: string; text: string } | null>(null);
    const canRead = useRef(true);
    const tell = useRef(onChanged);
    useEffect(() => { tell.current = onChanged; }, [onChanged]);
    const bottom = useRef<HTMLDivElement>(null);
    const view = loaded?.threadId === threadId ? loaded : null;
    const error = failed?.threadId === threadId ? failed.code : null;
    // The clock, for how long a message can still be taken back.
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => {
            setNow(Date.now());
            // A line the screen added itself for an action that changed nothing: no saved one will come.
            const stale = (e: ThreadEvent) => e.id === undefined && Date.now() - Date.parse(e.at) >= OWN_LINE_MS;
            setLoaded((cur) => (cur?.events.some(stale) ? { ...cur, events: cur.events.filter((e) => !stale(e)) } : cur));
        }, 15_000);
        return () => window.clearInterval(timer);
    }, []);

    // Load the conversation, then ask for what's new when there is news of it.
    useEffect(() => {
        let live = true;
        let again = 0;
        // Two questions can be answered out of order: an answer older than the one on screen is left out.
        let asked = 0;
        let shown = 0;
        // How far the API has told this screen, null until it has loaded. Not the newest message on screen: that can
        // be this person's own, sent before one of the other side's had come, which would then never be asked for.
        let told: { message: number; event: number } | null = null;
        const upTo = (messages: Message[], events: ThreadEvent[] = []) => {
            told = { message: messages.reduce((n, m) => Math.max(n, m.seq), told?.message ?? 0), event: events.reduce((n, e) => Math.max(n, e.id ?? 0), told?.event ?? 0) };
        };
        messagingApi<Omit<Loaded, 'threadId'>>('GET', `/threads/${threadId}?limit=200`)
            .then((d) => {
                if (!live) return;
                setLoaded({ threadId, ...d, messages: d.messages ?? [] });
                upTo(d.messages ?? [], d.events);
                // Whatever came while it loaded; and the API knows it is in view.
                again = window.setTimeout(poll);
            })
            .catch((e: unknown) => { if (live) setFailed({ threadId, code: e instanceof MessagingError ? e.code : 'network' }); });
        // Asking for new messages tells the server this person has the conversation open, which
        // holds back alerts. So it stops while the tab is hidden (a screen left on overnight is
        // nobody looking) and asks again the moment the tab is back.
        const poll = () => {
            window.clearTimeout(again);
            if (!told || !canRead.current || document.visibilityState !== 'visible') return;
            const before = told;
            const turn = asked += 1;
            messagingApi<{ thread: Thread; messages: Message[]; events?: ThreadEvent[]; typing?: { name: string | null }[] }>('GET', `/threads/${threadId}/messages?after=${before.message}&eventsAfter=${before.event}`)
                .then(({ thread, messages, events, typing: others }) => {
                    if (!live || turn < shown) return;
                    shown = turn;
                    upTo(messages, events);
                    setTyping((others ?? []).map((o) => o.name));
                    if (others?.length) { window.clearTimeout(again); again = window.setTimeout(poll, AGAIN_MS); }
                    // A colleague closed it, or changed who is on the patient: the inbox and the panel show it too.
                    if (events?.some((e) => !e.byMe && (e.id ?? 0) > before.event)) tell.current();
                    setLoaded((cur) => {
                        if (!cur || cur.threadId !== threadId) return cur;
                        // New messages are added; one taken back since replaces the copy on screen.
                        const byId = new Map(cur.messages.map((m) => [m.id, m]));
                        for (const m of messages) byId.set(m.id, m);
                        // What is new in the history comes, with the last few seconds again (a doctor added or
                        // taken off from the panel shows here too); what the screen has already is skipped.
                        // A line the screen added itself (no id) stays until the saved one arrives (see the clock above).
                        const incoming = (events ?? []).filter((e) => !cur.events.some((c) => c.id === e.id));
                        const saved = (e: ThreadEvent) => incoming.some((n) => n.byMe && n.kind === e.kind && (n.doctorId ?? null) === (e.doctorId ?? null));
                        const mine = cur.events.filter((e) => e.id === undefined);
                        const keep = mine.filter((e) => !saved(e));
                        const history = incoming.length || keep.length !== mine.length
                            ? [...cur.events.filter((e) => e.id !== undefined), ...incoming].sort((a, b) => a.id! - b.id!).concat(keep)
                            : cur.events;
                        return { ...cur, thread, events: history, messages: [...byId.values()].sort((a, b) => a.seq - b.seq) };
                    });
                })
                .catch(() => { if (live) { window.clearTimeout(again); again = window.setTimeout(poll, AGAIN_MS); } });
        };
        const leave = watchThread(threadId, poll);
        // A change to the summary can change a suggestion here: ask once now rather than at the next tick.
        window.addEventListener(SUMMARY_EVENT, poll);
        return () => {
            live = false;
            window.clearTimeout(again);
            leave();
            window.removeEventListener(SUMMARY_EVENT, poll);
        };
    }, [threadId]);

    const shown = view?.thread;
    useEffect(() => { if (shown) onThread?.(shown); }, [shown, onThread]);

    useEffect(() => {
        canRead.current = view?.thread.me.canRead ?? true;
    }, [view]);

    // Whether the tab is in view: a conversation open in a hidden tab has not been read.
    const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
    useEffect(() => {
        const on = () => setVisible(document.visibilityState === 'visible');
        document.addEventListener('visibilitychange', on);
        return () => document.removeEventListener('visibilitychange', on);
    }, []);

    // Read once it is on screen: unread goes to 0 for this person only. Said once on opening
    // even with nothing unread, because that is what clears an alert that asked for this
    // conversation ("you were added to a patient", "you were asked"), and again whenever
    // something unread arrives while it is in view.
    const unread = view?.thread.unread ?? 0;
    const readable = Boolean(view?.thread.me.canRead);
    const opened = useRef(false);
    useEffect(() => {
        if (!readable || !visible || (opened.current && !unread)) return;
        opened.current = true;
        let live = true;
        messagingApi<{ thread: Thread }>('POST', `/threads/${threadId}/read`)
            .then(({ thread }) => {
                if (!live) return;
                setLoaded((cur) => (cur && cur.threadId === threadId ? { ...cur, thread } : cur));
                onChanged();
            })
            .catch(() => undefined);
        return () => { live = false; };
    }, [threadId, unread, readable, visible, onChanged]);

    // The message they were taken to by a link, until a new one comes; `moved`: they have done something since.
    const linked = useRef<{ id: string; moved: boolean } | null>(null);
    useEffect(() => {
        const moved = () => { if (linked.current) linked.current.moved = true; };
        const acts = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
        for (const act of acts) window.addEventListener(act, moved, { capture: true, passive: true });
        return () => { for (const act of acts) window.removeEventListener(act, moved, { capture: true }); };
    }, []);
    const count = (view?.messages.length ?? 0) + pending.length;
    useLayoutEffect(() => {
        linked.current = null;
        bottom.current?.scrollIntoView({ block: 'end' });
    }, [count, threadId]);
    // Appointments come after the messages, and push them around: whoever followed a link stays at it.
    useLayoutEffect(() => {
        const at = linked.current;
        if (!at) bottom.current?.scrollIntoView({ block: 'end' });
        else if (!at.moved) document.getElementById(at.id)?.scrollIntoView({ block: 'center' });
    }, [cards.length]);
    // Opened from a summary entry (#msg-m-<id>): to that message, once it is on screen.
    const loadedOnce = Boolean(view);
    useEffect(() => {
        const id = window.location.hash.slice(1);
        if (!loadedOnce || !id.startsWith('msg-m-')) return;
        const el = document.getElementById(id);
        if (!el) return;
        linked.current = { id, moved: false };
        el.scrollIntoView({ block: 'center' });
        el.classList.add('is-flash');
    }, [loadedOnce]);

    if (error) {
        return (
            <section className="msg-chat is-empty">
                <p className="ms-book-error" role="alert">{error === 'not_found' ? t('messaging.notFound') : t('messaging.loadFailed')}</p>
                <Link to="/messages" className="ms-mytrips-ghost">{t('messaging.back')}</Link>
            </section>
        );
    }
    if (!view) return <section className="msg-chat is-empty" aria-busy="true"><p className="msg-empty">{t('messaging.loading')}</p></section>;

    const { thread, events } = view;
    const role = thread.me.role;
    const clinicSide = role !== 'patient';
    const listing = names[thread.listingId] ?? t('messaging.aClinic');
    const doctorName = (id: string | null) => (id ? names[id] ?? t('messaging.aDoctor') : t('messaging.aDoctor'));
    const isTeam = me.listings.includes(thread.listingId);
    const answers = thread.me.canReply && clinicSide;
    const current = thread.careTeam.filter((m) => !m.removedAt);
    /** What a listing id goes by when someone is asked: the front desk, or the doctor. */
    const askName = (id: string) => (id === thread.listingId ? t('messaging.frontDesk') : doctorName(id));

    const mySide = role === 'patient' ? 'patient' : 'clinic';
    // The patient sees "Front desk" or the doctor's name (a doctor on their own listing writes
    // under the listing's name); inside the clinic, which colleague at the front desk wrote too.
    // A colleague whose account has no name is "A colleague".
    const senderOf = (m: Message) => {
        if (m.side === 'patient') return thread.patient.name;
        if (m.senderDoctorId) return m.senderDoctorId === thread.listingId ? listing : doctorName(m.senderDoctorId);
        return clinicSide ? `${m.senderName ?? t('messaging.aColleague')} · ${t('messaging.frontDesk')}` : t('messaging.frontDesk');
    };

    const eventText = (e: ThreadEvent) => {
        const doctor = doctorName(e.doctorId);
        // A doctor who took the patient, or wrote to them, joined by themself.
        const self = e.byMe && e.doctorId !== null && e.doctorId === thread.me.doctorId;
        if (e.kind === 'connected') return self ? t('messaging.event.youJoined') : e.byMe ? t('messaging.event.addedByYou', { doctor }) : t('messaging.event.connected', { doctor });
        if (e.kind === 'reconnected' && e.byMe) return self ? t('messaging.event.youRejoined') : t('messaging.event.addedBackByYou', { doctor });
        if (e.kind === 'disconnected') {
            if (e.byMe && e.byDoctor) return t('messaging.event.youSteppedOff');
            return e.byMe ? t('messaging.event.takenOffByYou', { doctor }) : t('messaging.event.disconnected', { doctor });
        }
        if (e.kind === 'closed') return t(`messaging.event.closed_${e.reason ?? 'finished'}${e.byMe ? '_byYou' : ''}`);
        if (e.kind === 'flagged' || e.kind === 'unflagged' || e.kind === 'reopened') return t(`messaging.event.${e.kind}${e.byMe ? '_byYou' : ''}`);
        if (e.kind === 'ask_done') {
            // "the front desk" inside a sentence; a doctor by name.
            const who = !e.doctorId || e.doctorId === thread.listingId ? t('messaging.activity.theFrontDesk') : doctorName(e.doctorId);
            return t(`messaging.event.ask_done${e.byMe ? '_byYou' : ''}`, { who });
        }
        return t(`messaging.event.${e.kind}`, { doctor });
    };

    type Item = { at: string; key: string; event?: ThreadEvent; message?: Failed; card?: ThreadCard };
    const items: Item[] = [
        ...events.map((e, i) => ({ at: e.at, key: `e${i}`, event: e })),
        ...view.messages.map((m) => ({ at: m.createdAt, key: m.id, message: m as Failed })),
        // Where it last changed: a card moves down when the clinic answers, so the answer is where one looks.
        ...cards.map((c) => ({ at: c.at, key: cardAnchor(c.id), card: c })),
    ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    // A poll can bring the stored copy before the send returns: show it once.
    const stored = new Set(view.messages.map((m) => m.clientId).filter(Boolean));
    const allItems: Item[] = [...items, ...pending.filter((m) => !stored.has(m.clientId)).map((m) => ({ at: m.createdAt, key: m.id, message: m }))];
    const toAnswer = allItems.find((it) => it.card?.toAnswer);
    const dayOf = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { weekday: 'long', day: 'numeric', month: 'long' });
    const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' });

    // Who can be asked here: the front desk and the doctors on the care team, never yourself.
    // A patient with only the front desk to ask needs no choice: it goes there anyway.
    const mine = new Set([...(isTeam ? [thread.listingId] : []), ...(thread.me.doctorId ? [thread.me.doctorId] : [])]);
    const askable = [thread.listingId, ...current.map((m) => m.doctorId)].filter((id) => !mine.has(id));
    const offerAsk = clinicSide ? askable.length > 0 : askable.length > 1;
    const asked = asking.filter((id) => askable.includes(id));

    async function send(text: string, clientId: string, opts: { teamOnly: boolean; mentions: string[] }) {
        const optimistic: Failed = {
            id: clientId, seq: Number.MAX_SAFE_INTEGER, side: mySide, mine: true, body: text, takenBack: false, teamOnly: opts.teamOnly,
            senderDoctorId: thread.me.doctorId, mentions: opts.mentions, aboutDoctorId: null, senderName: null, clientId,
            createdAt: new Date().toISOString(), takeBackUntil: null, flaggedAt: null, pending: true,
        };
        setPending((p) => [...p.filter((m) => m.id !== clientId), optimistic]);
        try {
            const out = await messagingApi<{ message: Message; thread: Thread }>('POST', `/threads/${threadId}/messages`, { body: text, clientId, ...opts });
            setLoaded((cur) => (cur && cur.threadId === threadId
                ? { ...cur, thread: out.thread, messages: cur.messages.some((m) => m.id === out.message.id) ? cur.messages : [...cur.messages, out.message] }
                : cur));
            setPending((p) => p.filter((m) => m.id !== clientId));
            onChanged();
        } catch {
            setPending((p) => p.map((m) => (m.id === clientId ? { ...m, pending: false, failed: true } : m)));
        }
    }

    async function submit(e?: FormEvent) {
        e?.preventDefault();
        const text = draft.trim();
        if (!text) return;
        // A patient agrees to the privacy notice before their message goes; if they'd rather
        // not, what they wrote stays in the box.
        if (role === 'patient' && !(await ensureConsent())) return;
        setDraft('');
        setAsking([]);
        // This box only ever writes to the patient: team notes are written in the patient panel (M21).
        void send(text, newClientId(), { teamOnly: false, mentions: asked });
    }

    /** Try a message that didn't go again (a patient's may have been waiting on their agreement). */
    async function resend(m: Failed) {
        if (role === 'patient' && !(await ensureConsent())) return;
        void send(m.body ?? '', m.clientId ?? m.id, { teamOnly: m.teamOnly, mentions: m.mentions });
    }

    /** While someone on the clinic side types a reply, colleagues on this conversation are told (never the patient). */
    function typed(text: string) {
        setDraft(text);
        if (role === 'patient' || !text.trim() || Date.now() - lastTyping.current < 3000) return;
        lastTyping.current = Date.now();
        messagingApi('POST', `/threads/${threadId}/typing`).catch(() => undefined);
    }

    async function takeBack(m: Message) {
        const ok = await confirmDialog(t('messaging.takeBack.confirm'), { confirm: t('messaging.takeBack.do'), danger: true });
        if (!ok) return;
        setActionError(null);
        try {
            const out = await messagingApi<{ message: Message; thread: Thread }>('POST', `/messages/${m.id}/take-back`);
            setLoaded((cur) => (cur && cur.threadId === threadId
                ? { ...cur, thread: out.thread, messages: cur.messages.map((x) => (x.id === m.id ? out.message : x)) }
                : cur));
            (onPanelChanged ?? onChanged)();
        } catch (err) {
            setActionError({ threadId, text: err instanceof MessagingError && err.code === 'too_late' ? t('messaging.takeBack.tooLate')
                : err instanceof MessagingError && err.code === 'in_summary' ? t('messaging.takeBack.inSummary') : t('messaging.actionFailed') });
        }
    }

    /** Close with a reason (asked first) or reopen. The patient isn't told; their next message reopens it. */
    async function setStatus(to: 'open' | CloseReason) {
        if (busy) return;
        setBusy(true);
        setActionError(null);
        try {
            const next = await changeStatus(threadId, thread.patient.name, to, t);
            if (!next) return;
            setLoaded((cur) => (cur && cur.threadId === threadId
                ? { ...cur, thread: next, events: [...cur.events, to === 'open'
                    ? { kind: 'reopened', at: new Date().toISOString(), byMe: true, doctorId: null }
                    : { kind: 'closed', reason: to, at: new Date().toISOString(), byMe: true, doctorId: null }] }
                : cur));
            onChanged();
        } catch {
            setActionError({ threadId, text: t('messaging.actionFailed') });
        } finally { setBusy(false); }
    }

    /** Flag a patient's message as urgent (the clinic's urgent contacts are told at once), or clear it. */
    async function flag(m: Message, urgent: boolean) {
        if (urgent) {
            const ok = await confirmDialog(t('messaging.urgent.confirm', { patient: thread.patient.name }), { confirm: t('messaging.urgent.do'), danger: true });
            if (!ok) return;
        }
        setActionError(null);
        try {
            const out = await messagingApi<{ message: Message; thread: Thread }>('POST', `/messages/${m.id}/flag`, { urgent });
            setLoaded((cur) => (cur && cur.threadId === threadId
                ? { ...cur, thread: out.thread, messages: cur.messages.map((x) => (x.id === m.id ? out.message : x)) }
                : cur));
            onChanged();
        } catch {
            setActionError({ threadId, text: t('messaging.actionFailed') });
        }
    }

    /**
     * The urgent matter is handled: every urgent flag in the conversation comes off at once
     * (each is still in the history). The patient was never told it was urgent, nor is told now.
     */
    async function resolveUrgent() {
        const ok = await confirmDialog(t('messaging.urgent.resolveConfirm', { patient: thread.patient.name }), { confirm: t('messaging.urgent.resolve') });
        if (!ok) return;
        setActionError(null);
        try {
            const out = await messagingApi<{ cleared: string[]; thread: Thread }>('POST', `/threads/${threadId}/urgent/resolve`);
            const at = new Date().toISOString();
            setLoaded((cur) => (cur && cur.threadId === threadId
                ? {
                    ...cur,
                    thread: out.thread,
                    messages: cur.messages.map((x) => (out.cleared.includes(x.id) ? { ...x, flaggedAt: null } : x)),
                    events: [...cur.events, ...out.cleared.map((messageId) => ({ kind: 'unflagged' as const, at, byMe: true, doctorId: null, messageId }))],
                }
                : cur));
            onChanged();
        } catch {
            setActionError({ threadId, text: t('messaging.actionFailed') });
        }
    }

    /** Take the reader to a message in the conversation, and make it flash once. */
    function goToMessage(id: string) {
        const el = document.getElementById(messageAnchor(id));
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el?.classList.remove('is-flash');
        window.requestAnimationFrame(() => el?.classList.add('is-flash'));
    }

    /** Mark done what was asked of `listingId` here: the person asked, or whoever asked. */
    async function markDone(listingId: string) {
        setActionError(null);
        try {
            const out = await messagingApi<{ thread: Thread }>('POST', `/threads/${threadId}/asks/done`, { listingId });
            setLoaded((cur) => (cur && cur.threadId === threadId
                ? { ...cur, thread: out.thread, events: [...cur.events, { kind: 'ask_done', at: new Date().toISOString(), byMe: true, doctorId: listingId }] }
                : cur));
            onChanged();
        } catch {
            setActionError({ threadId, text: t('messaging.actionFailed') });
        }
    }

    /** "Follow up": a friendly draft to the patient, to edit before sending. */
    function followUp() {
        setDraft(t('messaging.quick.followUpDraft', { name: thread.patient.name.split(' ')[0] }));
        window.setTimeout(() => document.getElementById(`msg-${threadId}`)?.focus(), 0);
    }

    /** A doctor at the clinic takes this patient: they join the care team (writing to the patient does too). */
    async function take() {
        const doctorId = thread.me.doctorId;
        if (!doctorId || busy) return;
        setBusy(true);
        setActionError(null);
        try {
            const out = await messagingApi<{ result: 'added' | 'readded' | 'already'; thread: Thread }>('POST', `/threads/${threadId}/care-team`, { doctorId });
            const kind = out.result === 'added' ? 'connected' : out.result === 'readded' ? 'reconnected' : null;
            setLoaded((cur) => (cur && cur.threadId === threadId
                ? { ...cur, thread: out.thread, events: kind ? [...cur.events, { kind, at: new Date().toISOString(), byMe: true, doctorId }] : cur.events }
                : cur));
            (onPanelChanged ?? onChanged)();
        } catch {
            setActionError({ threadId, text: t('messaging.actionFailed') });
        } finally { setBusy(false); }
    }

    /** A doctor steps off this patient: it leaves their My patients; as a doctor at the clinic they still read and answer. */
    async function stepOff() {
        const doctorId = thread.me.doctorId;
        if (!doctorId) return;
        const ok = await confirmDialog(t('messaging.confirmStepOff', { patient: thread.patient.name }), { confirm: t('messaging.stepOff'), danger: true });
        if (!ok) return;
        setBusy(true);
        setActionError(null);
        try {
            const out = await messagingApi<{ thread: Thread }>('POST', `/threads/${threadId}/care-team/remove`, { doctorId });
            setLoaded((cur) => (cur && cur.threadId === threadId
                ? { ...cur, thread: out.thread, events: [...cur.events, { kind: 'disconnected', at: new Date().toISOString(), byMe: true, byDoctor: true, doctorId }] }
                : cur));
            (onPanelChanged ?? onChanged)();
        } catch {
            setActionError({ threadId, text: t('messaging.actionFailed') });
        } finally { setBusy(false); }
    }

    // Out of plain view: close (care finished, not a good fit) or reopen, and a doctor taking or
    // stepping off the patient (a doctor's own listing is always theirs).
    const ownListing = thread.me.doctorId === thread.listingId;
    const asClinicDoctor = role === 'doctor' && thread.me.doctorId !== null && !ownListing;
    const onCareTeam = asClinicDoctor && thread.me.onCareTeam;
    const menuItems: MenuItem[] = [
        ...(asClinicDoctor && !onCareTeam ? [{ label: t('messaging.take'), onSelect: () => void take() }] : []),
        ...(answers ? statusItems(thread, t, (to) => void setStatus(to)) : []),
        ...(onCareTeam ? [{ label: t('messaging.stepOff'), onSelect: () => void stepOff(), danger: true }] : []),
    ];
    // Clinic side: what a colleague asked of this person, and what this person asked of others,
    // until someone marks it done. Replies don't end an ask.
    const asksOfMe = thread.askedOf.filter((a) => mine.has(a.listingId)).sort((a, b) => a.since.localeCompare(b.since));
    const asksByMe = thread.askedOf.filter((a) => a.byMe && !mine.has(a.listingId));
    // Suggestions above the reply box, worked out from what happened: none are stored.
    const quiet = answers && thread.status === 'open' ? thread.quiet : null;
    // Clinic side: whom the patient waits on, once the wait is worth saying.
    const waited = hoursSince(thread.waitingSince);
    const waitingLong = answers && thread.needsReply && waited >= 3;
    const waitingOn = thread.waitingOn.map((id) => askName(id)).join(', ');
    const title = threadTitle(thread, names, t);
    // The patient's messages flagged urgent and not taken back, oldest first (the clinic side only ever has these).
    const flagged = view.messages.filter((m) => m.side === 'patient' && m.flaggedAt && !m.takenBack);
    const placeholder = role === 'patient' ? t('messaging.writeTo', { who: listing }) : t('messaging.replyTo', { who: thread.patient.name });

    let lastDay = '';
    return (
        <section className="msg-chat" aria-label={title}>
            <header className="msg-chat-head">
                <Link to="/messages" className="msg-back" aria-label={t('messaging.back')}><IconChevronLeft size={20} /></Link>
                <span className="msg-avatar" aria-hidden="true">{initials(title)}</span>
                <div className="msg-chat-title">
                    <h2>{title}</h2>
                    <span>
                        {role === 'patient'
                            // The doctors on their care team, besides the front desk.
                            ? current.length > 0 ? t('messaging.withDoctors', { names: current.map((m) => doctorName(m.doctorId)).join(', ') }) : t('messaging.frontDesk')
                            : listing}
                        {/* Closing is the clinic's filing: to the patient the conversation always reads as open. */}
                        {thread.status === 'closed' && ` · ${t(`messaging.close.status.${thread.closeReason ?? 'finished'}`)}`}
                        {thread.urgent && <b className="msg-urgent-tag"> · {t('messaging.urgent.tag')}</b>}
                        {quiet?.noResponse && <b className="msg-wait"> · {t('messaging.quick.noResponse', { count: quiet.days })}</b>}
                        {waitingLong && (
                            <b className="msg-wait"> · {thread.waitingOn.every((id) => mine.has(id))
                                ? t('messaging.patients.waitingOnYou', { hours: waited })
                                : t('messaging.waitingOn', { who: waitingOn, hours: waited })}</b>
                        )}
                    </span>
                </div>
                <div className="msg-chat-actions">
                    {onTogglePanel && (
                        <button type="button" className={`ms-mytrips-ghost${panelOpen ? ' is-on' : ''}`} aria-pressed={panelOpen} onClick={onTogglePanel}>
                            {t('messaging.patientButton')}
                        </button>
                    )}
                    <Menu label={t('messaging.moreActions')} items={menuItems} />
                </div>
            </header>
            {actionError?.threadId === threadId && <p className="ms-book-error msg-action-error" role="alert">{actionError.text}</p>}

            {/* Clinic side: what is urgent here, until someone marks it resolved. The patient never sees it. */}
            {answers && thread.urgent && flagged.length > 0 && (
                <div className="msg-urgent-bar" role="status">
                    <span className="msg-urgent-bar-text">
                        <b>{t('messaging.urgent.tag')}</b>{' '}
                        {t('messaging.urgent.bar', { count: flagged.length, patient: thread.patient.name, time: timeOf(flagged[0].createdAt) })}
                    </span>
                    <span className="msg-urgent-bar-actions">
                        <button type="button" className="inq-link inq-link-inline" onClick={() => goToMessage(flagged[flagged.length - 1].id)}>{t('messaging.urgent.goTo')}</button>
                        <button type="button" className="msg-urgent-resolve" onClick={() => void resolveUrgent()}>{t('messaging.urgent.resolve')}</button>
                    </span>
                </div>
            )}

            {/* Who reads it: said to the patient, because more than one person does. */}
            {role === 'patient' && <p className="msg-private"><IconLock size={13} /> {t('messaging.whoReads')}</p>}

            <div className="msg-timeline">
                {allItems.map((it) => {
                    const day = dayOf(it.at);
                    const dayLine = day !== lastDay ? <div className="msg-day" key={`d${it.key}`}>{day}</div> : null;
                    lastDay = day;
                    if (it.event) {
                        return [dayLine, <div className="msg-event" key={it.key}>{eventText(it.event)}</div>];
                    }
                    if (it.card) return [dayLine, <div key={it.key} id={it.key} className="ap-chat-line">{it.card.node}</div>];
                    const m = it.message!;
                    // Placed by side, not by who typed it: everything the clinic sent is on the
                    // clinic's side for the whole team, whichever colleague wrote it.
                    const ours = m.side === mySide;
                    const canTakeBack = m.mine && !m.takenBack && !m.pending && m.takeBackUntil !== null && Date.parse(m.takeBackUntil) > now;
                    // The clinic side can flag what a patient wrote as urgent, or clear it.
                    const canFlag = answers && m.side === 'patient' && !m.takenBack && !m.pending;
                    return [dayLine, (
                        <div key={it.key} id={m.pending ? undefined : messageAnchor(m.id)} className={`inq-line ${ours ? 'is-out' : 'is-in'} msg-line`}>
                            <div className="msg-bubble-wrap">
                                {m.aboutDoctorId && <span className="msg-about">{t('messaging.aboutDoctor', { doctor: doctorName(m.aboutDoctorId) })}</span>}
                                <div className={`inq-bubble ${ours ? 'is-out' : 'is-in'}${m.pending ? ' is-pending' : ''}${m.teamOnly ? ' is-note' : ''}${m.flaggedAt ? ' is-urgent' : ''}`}>
                                    {m.flaggedAt && <span className="msg-urgent-flag">{t('messaging.urgent.tag')}</span>}
                                    {/* Everyone but the patient's own messages to them: with several people
                                        writing for the clinic, your own carry "You" and the role you wrote in. */}
                                    {!m.mine ? <span className="inq-sender">{senderOf(m)}</span>
                                        : clinicSide && <span className="inq-sender">{`${t('messaging.you')} · ${m.senderDoctorId ? doctorName(m.senderDoctorId) : t('messaging.frontDesk')}`}</span>}
                                    {m.teamOnly && <span className="msg-note-tag"><IconLock size={11} /> {t('messaging.note.tag', { patient: thread.patient.name })}</span>}
                                    {m.mentions.length > 0 && (
                                        <span className="msg-mentions">{m.mentions.map((id) => `@${askName(id)}`).join(' ')}</span>
                                    )}
                                    {m.takenBack ? <p className="msg-removed">{t('messaging.removedMessage')}</p> : <p>{m.body}</p>}
                                </div>
                                {/* Time and actions as separate items: they wrap cleanly in either language, no stray dots. */}
                                <span className="msg-meta">
                                    {m.failed
                                        ? <span>{t('messaging.notSent')} <button type="button" className="inq-link inq-link-inline" onClick={() => void resend(m)}>{t('inquiry.retry')}</button></span>
                                        : <span>{m.pending ? t('messaging.sending') : timeOf(m.createdAt)}</span>}
                                    {canTakeBack && <button type="button" className="inq-link inq-link-inline" onClick={() => void takeBack(m)}>{t('messaging.takeBack.do')}</button>}
                                    {/* What the patient can read too can go into the summary, linked back here. */}
                                    {onCite && answers && !m.teamOnly && !m.takenBack && !m.pending && !m.failed && m.body && (
                                        <button type="button" className="inq-link inq-link-inline" onClick={() => onCite({ id: m.id, body: m.body! })}>{t('messaging.cite.add')}</button>
                                    )}
                                    {canFlag && (m.flaggedAt
                                        ? <button type="button" className="inq-link inq-link-inline" onClick={() => void flag(m, false)}>{t('messaging.urgent.clear')}</button>
                                        : <button type="button" className="inq-link inq-link-inline msg-flag-link" onClick={() => void flag(m, true)}>{t('messaging.urgent.do')}</button>)}
                                </span>
                            </div>
                        </div>
                    )];
                })}
                <div ref={bottom} />
            </div>

            {/* The patient has waited 8 working hours: their message is still waiting, and here are other doctors. */}
            <NoAnswerNote thread={thread} who={listing} />

            {/* So two colleagues don't answer the same patient at once. Only the clinic side is ever told. */}
            {clinicSide && typing.length > 0 && (
                <p className="msg-typing" role="status">
                    {t('messaging.typing', { count: typing.length, names: typing.map((n) => n ?? t('messaging.aColleague')).join(', ') })}
                </p>
            )}

            {/* What a colleague asked of you, and what you asked of others: until someone marks it done. */}
            {clinicSide && (asksOfMe.length > 0 || asksByMe.length > 0) && (
                <div className="msg-asked" role="status">
                    {asksOfMe.map((a) => (
                        <span key={`of:${a.listingId}`} className="msg-asked-row">
                            <span>{t(a.byDoctorId ? 'messaging.asked.byDoctor' : 'messaging.asked.byFrontDesk', { doctor: doctorName(a.byDoctorId), hours: hoursSince(a.since) })}</span>
                            <button type="button" className="ms-mytrips-ghost" onClick={() => void markDone(a.listingId)}>{t('messaging.asked.done')}</button>
                        </span>
                    ))}
                    {asksByMe.map((a) => (
                        <span key={`by:${a.listingId}`} className="msg-asked-row is-mine">
                            <span>{t('messaging.asked.youAsked', { who: askName(a.listingId), hours: hoursSince(a.since) })}</span>
                            <button type="button" className="inq-link inq-link-inline" onClick={() => void markDone(a.listingId)}>{t('messaging.asked.done')}</button>
                        </span>
                    ))}
                </div>
            )}

            {/* An appointment request further up, under newer messages, still waits for an answer. */}
            {toAnswer && toAnswer.key !== allItems.at(-1)?.key && (
                <div className="msg-asked">
                    <span className="msg-asked-row">
                        <span>{t('appointments.chat.waiting', { name: thread.patient.name })}</span>
                        <button type="button" className="ms-mytrips-ghost" onClick={() => document.getElementById(toAnswer.key)?.scrollIntoView({ block: 'center', behavior: 'smooth' })}>{t('appointments.chat.goTo')}</button>
                    </span>
                </div>
            )}
            <p className="inq-sr" role="status">{said}</p>

            {/* Suggestion worked out from the summary: every reason is marked done, so care looks finished. */}
            {answers && thread.careDone && (
                <div className="msg-quick" role="group" aria-label={t('messaging.quick.label')}>
                    <span className="msg-ask-label">{t('messaging.quick.careDone')}</span>
                    <button type="button" className="msg-ask-chip" onClick={() => void setStatus('finished')}>{t('messaging.close.do.finished')}</button>
                </div>
            )}

            {/* Suggestions worked out from what happened: the patient has gone quiet. */}
            {asClinicDoctor && !onCareTeam && answers && (
                <p className="msg-note msg-take">
                    {t('messaging.takeHint', { patient: thread.patient.name })}{' '}
                    <button type="button" className="inq-link inq-link-inline" disabled={busy} onClick={() => void take()}>{t('messaging.take')}</button>
                </p>
            )}
            {quiet?.followUp && thread.me.canReply && (
                <div className="msg-quick" role="group" aria-label={t('messaging.quick.label')}>
                    <span className="msg-ask-label">{t('messaging.quick.quiet', { count: quiet.days })}</span>
                    <button type="button" className="msg-ask-chip" onClick={followUp}>{t('messaging.quick.followUp')}</button>
                    <button type="button" className="msg-ask-chip" onClick={() => void setStatus('not_a_fit')}>{t('messaging.close.do.not_a_fit')}</button>
                </div>
            )}

            {thread.me.canReply ? (
                <form className="msg-compose" onSubmit={(e) => void submit(e)}>
                    {offerAsk && (
                        <div className="msg-ask" role="group" aria-label={t('messaging.ask.label')}>
                            <span className="msg-ask-label">{t('messaging.ask.label')}</span>
                            {askable.map((id) => {
                                const on = asked.includes(id);
                                return (
                                    <button key={id} type="button" aria-pressed={on} className={`msg-ask-chip${on ? ' is-on' : ''}`}
                                        onClick={() => setAsking((a) => (on ? a.filter((x) => x !== id) : [...a, id]))}>
                                        @{askName(id)}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                    <div className="msg-compose-row">
                        <div className="inq-compose">
                            <label className="inq-sr" htmlFor={`msg-${threadId}`}>{placeholder}</label>
                            <textarea
                                id={`msg-${threadId}`}
                                className="inq-textarea"
                                rows={2}
                                maxLength={4000}
                                placeholder={placeholder}
                                value={draft}
                                onChange={(e) => typed(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(); }}
                            />
                        </div>
                        <button type="submit" className="msg-send press" disabled={!draft.trim()} aria-label={t('messaging.send')}><SendIcon /></button>
                    </div>
                    {/* Every time a patient writes: this is not where emergencies go. */}
                    {role === 'patient' && <p className="msg-emergency">{t('messaging.emergency')}</p>}
                    <p className="inq-privacy msg-compose-note">
                        {role === 'patient' ? t('messaging.composeNotePatient') : t('messaging.composeNoteClinic', { patient: thread.patient.name })}
                        {asked.length > 0 && ` ${t('messaging.ask.alerted', { names: asked.map(askName).join(', ') })}`}
                        {/* Notes for colleagues have their own box in the patient panel, so one never goes to the patient by mistake. */}
                        {clinicSide && onWriteNote && (
                            <> <button type="button" className="inq-link inq-link-inline msg-note-link" onClick={onWriteNote}>
                                <IconLock size={11} /> {t('messaging.note.writeOne')}
                            </button></>
                        )}
                    </p>
                </form>
            ) : (
                <p className="msg-closed">{t('messaging.cannotReply')}</p>
            )}
        </section>
    );
}
