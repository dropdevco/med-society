import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { Provider } from '../../types/provider';
import { sendInquiry } from '../../lib/inquiries';
import { createDraftAutosave, loadDraft, saveDraft } from '../../lib/inquiryDraft';
import { createInquiryFunnel } from '../../lib/inquiryFunnel';
import { useSession } from '../../hooks/useSession';
import { emailUnconfirmed } from '../../lib/auth';
import { track } from '../../lib/posthog';
import { providerProps } from '../../utils/analytics';
import { hueOf, portraitUrlSized } from '../../utils/images';
import { IconCheck, IconPhone } from '../icons/Icons';
import { Select } from '../form/Select';
import { TRIPS_ON } from '../../utils/trips';
import { CITY } from '../../utils/itinerary';
import {
    MESSAGING_DEMO, MESSAGING_ON, MessagingError, messagingApi, newClientId, openDemoPicker, useMessagingAvailability, useMessagingMe, type Thread,
} from '../../lib/messaging';
import { NO_CAPTURE } from '../../lib/analyticsPrivacy';
import { ensureConsent } from '../messages/consent';
import { INQUIRY_STATUS_ON, InquiryStatusNote } from './InquiryStatusNote';

const MAX_MESSAGE = 1000;
/** The character count only appears when the limit is in sight; until then it is noise. */
const COUNT_FROM = MAX_MESSAGE * 0.8;
type Status = 'idle' | 'sending' | 'sent' | 'error';
type ErrorKind = 'server' | 'network' | 'too_many' | 'auth' | 'unconfirmed';

/**
 * One-tap openers, like the suggested replies in a messaging app. Each drops a
 * ready-made sentence into the message, so the most common questions cost a
 * tap and a blank box is never the first thing a patient has to fill.
 */
const STARTERS = [
    { id: 'prices', label: 'inquiry.starterPrices', text: 'inquiry.starterPricesText' },
    { id: 'availability', label: 'inquiry.starterAvailability', text: 'inquiry.starterAvailabilityText' },
    { id: 'insurance', label: 'inquiry.starterInsurance', text: 'inquiry.starterInsuranceText' },
    { id: 'english', label: 'inquiry.starterEnglish', text: 'inquiry.starterEnglishText' },
] as const;

/** 'email' | 'phone' | null while the field is empty or still ambiguous. */
function detectKind(value: string): 'email' | 'phone' | null {
    const v = value.trim();
    if (!v) return null;
    if (v.includes('@')) return 'email';
    return /^[\d\s+().-]+$/.test(v) ? 'phone' : null;
}

function contactValid(value: string): boolean {
    const v = value.trim();
    const kind = detectKind(v);
    if (kind === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
    if (kind === 'phone') {
        const digits = v.replace(/\D/g, '').length;
        return digits >= 8 && digits <= 15;
    }
    return false;
}

const TITLES = /^(dr|dra|drs|lic|mtro|mtra|c\.?d|md|dds|dmd)\.?$/i;

/** "Dra. Ana López" → "AL"; the title is not part of the name. */
function initialsOf(name: string): string {
    const words = name.split(/\s+/).filter((w) => w && !TITLES.test(w));
    const letters = (words.length ? words : name.split(/\s+/)).slice(0, 2).map((w) => w.charAt(0).toUpperCase());
    return letters.join('') || '?';
}

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

function UserIcon() {
    return (
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" {...stroke}>
            <circle cx="12" cy="8" r="3.6" />
            <path d="M4.5 20c.9-3.6 3.9-5.6 7.5-5.6s6.6 2 7.5 5.6" />
        </svg>
    );
}

function UserPlusIcon() {
    return (
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" {...stroke}>
            <circle cx="10" cy="8" r="3.5" />
            <path d="M3.5 20c.8-3.5 3.4-5.5 6.5-5.5 1.1 0 2.2.3 3.1.8" />
            <path d="M19 8.5v6M16 11.5h6" />
        </svg>
    );
}

function MailIcon() {
    return (
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" {...stroke}>
            <rect x="3" y="5" width="18" height="14" rx="2.5" />
            <path d="m4 7 8 6 8-6" />
        </svg>
    );
}

function SendIcon() {
    return (
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" {...stroke}>
            <path d="M21 3 10.4 13.6" />
            <path d="M21 3l-6.7 18-3.9-7.4L3 9.7 21 3z" />
        </svg>
    );
}

/** The clinic's portrait when there is a real one, else its monogram (as on the cards). */
function ClinicAvatar({ provider }: { provider: Provider }) {
    const photo = portraitUrlSized(provider.imageUrl, 'thumb');
    return (
        <span
            className={`inq-avatar${photo ? '' : ' ms-mono'}`}
            style={{ ['--mono-h' as string]: `${hueOf(provider.id)}deg` } as React.CSSProperties}
            aria-hidden="true"
        >
            {photo ? <img src={photo} alt="" width={34} height={34} loading="lazy" decoding="async" /> : initialsOf(provider.name)}
        </span>
    );
}

/**
 * A patient's message to a clinic, written as a message rather than filled in
 * as a form — and sent from an account.
 *
 * The clinic speaks first (a greeting bubble), the patient answers in one
 * compose card, and what they sent comes back as a conversation.
 *
 * Sending needs an account (api/inquiry.ts enforces it; this only explains it).
 * A visitor who is signed out can still write: the message is the part worth
 * not losing, so it is kept while they create an account and is waiting,
 * with their email already filled in as the way to reach them, when they come
 * back. Asking for the account at the moment of sending — after the question is
 * written — rather than in front of an empty box.
 *
 * With messaging on (VITE_MESSAGING=on) the same box opens or continues the
 * patient's conversation with the clinic's front desk (messaging/api) instead
 * of e-mailing the team: no reply address is asked for, nothing is tracked,
 * and the message text stays in the messaging database. On a doctor's page the
 * message goes to the doctor's clinic, marked as about the doctor.
 */
export function InquiryForm({ provider, onSent, doctors = [], clinics = [] }: {
    provider: Provider;
    onSent?: () => void;
    /** On a clinic page: its doctors, so the patient can say who they want to see. */
    doctors?: { id: string; name: string }[];
    /** On a doctor's page: the clinics they work at (messaging writes to the clinic). */
    clinics?: { id: string; name: string }[];
}) {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const uid = useId();
    const { user: sessionUser, loading: sessionLoading } = useSession();
    const messaging = MESSAGING_ON;
    // With messaging on, this box shows the conversation: keep analytics' click capture off it.
    const noCapture = messaging ? ` ${NO_CAPTURE}` : '';
    const msg = useMessagingMe();
    // Messaging paused, stopped or not answering: the box stays, with what they wrote, and can't send.
    const availability = useMessagingAvailability();
    const unavailable = messaging && availability === 'unavailable';
    // In the local demo, the person picked in the "Sign in as" bar is the account.
    const demoName = msg.me ? msg.me.demo?.name ?? '' : null;
    const demoId = msg.me?.userId ?? '';
    const demoUser = useMemo(
        () => (demoName === null ? null : { id: demoId, email: '', user_metadata: { full_name: demoName } }),
        [demoName, demoId],
    );
    const user = MESSAGING_DEMO ? demoUser : sessionUser;
    const checkingSession = MESSAGING_DEMO ? msg.loading : sessionLoading;
    // Signed in but not confirmed: a 401 then means "confirm your email", not "sign in again".
    const unconfirmed = !MESSAGING_DEMO && emailUnconfirmed(sessionUser);
    const refused: ErrorKind = unconfirmed ? 'unconfirmed' : 'auth';

    // Messaging: who receives it. A doctor who works at a clinic is reached through its front desk.
    const [chosenClinic, setChosenClinic] = useState('');
    const viaClinic = messaging && clinics.length > 0;
    const target = viaClinic ? clinics.find((c) => c.id === chosenClinic) ?? clinics[0]! : { id: provider.id, name: provider.name };
    const clientId = useRef<string | null>(null);
    const [threadId, setThreadId] = useState<string | null>(null);
    const [existing, setExisting] = useState<{ listing: string; thread: string } | null>(null);
    const signedInForMessaging = messaging && Boolean(msg.me);
    useEffect(() => {
        if (!signedInForMessaging) return;
        let live = true;
        messagingApi<{ threads: Thread[] }>('GET', `/threads?listing=${target.id}&view=all`)
            .then(({ threads }) => {
                const mine = threads.find((th) => th.me.role === 'patient');
                if (live) setExisting(mine ? { listing: target.id, thread: mine.id } : null);
            })
            .catch(() => { /* the box still works without the shortcut */ });
        return () => { live = false; };
    }, [signedInForMessaging, target.id]);

    // A kept message is only ever shown to a signed-in account (see
    // lib/inquiryDraft.ts), so it is looked for once the session says which
    // account that is, not when the page opens.
    const userId = user?.id ?? null;
    // Started vs sent, counted without the message (lib/inquiryFunnel.ts).
    // Messaging has its own rules for analytics, so only the plain form counts.
    const counting = !messaging;
    const [funnel] = useState(() => createInquiryFunnel(() => i18n.language, () => window.location.search));
    const [autosave] = useState(() => createDraftAutosave(provider.id, '', 500, () => (counting ? funnel.visit : undefined)));
    const [message, setMessage] = useState('');
    // Only a draft kept across the account round trip says "welcome back";
    // one kept by the autosave below just comes back in the box.
    const [restored, setRestored] = useState(false);
    const [seenUser, setSeenUser] = useState<string | null>(null);
    if (userId !== seenUser) {
        setSeenUser(userId);
        // Before a kept draft is adopted below: a changed account ends the
        // previous account's visit (the same rule as the branch just below).
        if (counting) funnel.accountIs(userId);
        if (seenUser) {
            // Signed out, or a different account signed in on this page: what is
            // in the box was the previous account's, so it does not carry over.
            setMessage('');
            setRestored(false);
            autosave.restored('');
        }
        const draft = userId ? loadDraft(provider.id, userId) : null;
        // Whatever was typed since the page opened wins over what was kept.
        if (draft && (seenUser || !message.trim())) {
            setMessage(draft.message);
            autosave.restored(draft.message);
            setRestored(draft.fromAuth === true);
            // The same question, back from the account page: the same visit.
            if (counting) funnel.adopt(draft.visit);
        }
    }

    useEffect(() => {
        if (counting && !checkingSession) funnel.shown();
    }, [counting, checkingSession, funnel]);
    useEffect(() => {
        if (counting) funnel.typed(message);
    }, [counting, funnel, message]);

    // null = untouched, so the account's own details fill in until the patient
    // types something else (derived, not copied into state by an effect).
    const [nameInput, setNameInput] = useState<string | null>(null);
    const [contactInput, setContactInput] = useState<string | null>(null);
    const meta = (user?.user_metadata ?? {}) as Record<string, unknown>;
    const accountName = typeof meta.full_name === 'string' ? meta.full_name : typeof meta.name === 'string' ? meta.name : '';
    const name = nameInput ?? accountName;
    const contact = contactInput ?? user?.email ?? '';

    const [honeypot, setHoneypot] = useState('');
    const [chosenPractitioner, setChosenPractitioner] = useState('');
    const [touched, setTouched] = useState({ name: false, contact: false, message: false });
    const [status, setStatus] = useState<Status>('idle');
    const [errorKind, setErrorKind] = useState<ErrorKind>('server');
    // Blocks a second submit in the same tick, before state has re-rendered.
    const inFlight = useRef(false);
    const textRef = useRef<HTMLTextAreaElement>(null);
    const formRef = useRef<HTMLFormElement>(null);

    const kind = detectKind(contact);
    const errors = {
        name: name.trim().length < 2 ? t('inquiry.errName') : '',
        // Messaging answers inside MedSociety: no reply address is asked for.
        contact: messaging || contactValid(contact) ? '' : t('inquiry.errContact'),
        message:
            message.trim().length < 5
                ? t('inquiry.errMessage')
                : message.length > MAX_MESSAGE
                  ? t('inquiry.errTooLong', { max: MAX_MESSAGE })
                  : '',
    };
    const show = (k: keyof typeof errors) => touched[k] && errors[k];

    // The message box grows with what is written, up to a cap, then scrolls.
    useLayoutEffect(() => {
        const el = textRef.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
    }, [message, status, user]);

    // Back from signing up with a message waiting: bring it into view, so the
    // patient lands on the thing they came to do rather than the top of the page.
    const signedIn = Boolean(user);
    useEffect(() => {
        if (restored && signedIn) formRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, [restored, signedIn]);

    // A signed-in patient's message is kept a moment after each change, so a
    // reload or a dropped connection does not lose it; the rules (stored only
    // when signed in, not while sending, emptying the box removes it even when
    // signed out) live in
    // createDraftAutosave, where scripts/inquiry-draft-selftest.ts checks them.
    useEffect(() => {
        autosave.change(message, { userId, status });
        return autosave.cancel;
    }, [autosave, message, userId, status]);

    const reset = () => {
        setMessage('');
        setNameInput(null);
        setContactInput(null);
        setRestored(false);
        setTouched({ name: false, contact: false, message: false });
        setStatus('idle');
    };

    const addStarter = (text: string) => {
        setMessage((m) => {
            const base = m.trimEnd();
            if (base.includes(text)) return m;
            return base ? `${base} ${text}` : text;
        });
        // Back into the box with the caret at the end, ready to add to it.
        requestAnimationFrame(() => {
            const el = textRef.current;
            if (!el) return;
            el.focus();
            el.setSelectionRange(el.value.length, el.value.length);
        });
    };

    /**
     * To the account page and back. The draft is saved first so the message is
     * still here on return; `next` is this provider, so a confirmation link
     * opened in another tab lands on the same clinic.
     */
    const goAuth = (mode: 'up' | 'in') => {
        if (mode === 'up' && errors.message) {
            // Nothing worth saving yet — and nothing to come back to.
            setTouched((s) => ({ ...s, message: true }));
            textRef.current?.focus();
            return;
        }
        saveDraft(provider.id, { message, fromAuth: true, ...(counting ? { visit: funnel.visit } : {}) }, null);
        if (counting) funnel.toAccount();
        // Local demo: "signing in" is picking an invented person in the demo bar.
        if (MESSAGING_DEMO) return openDemoPicker();
        if (!messaging) track('inquiry_login_prompt', { provider_id: provider.id, mode });
        const next = encodeURIComponent(`/providers/${provider.id}`);
        navigate(`/login?${mode === 'up' ? 'mode=signup&' : ''}next=${next}`);
    };

    async function submit(e?: FormEvent) {
        e?.preventDefault();
        if (!user) return goAuth('up');
        if (inFlight.current || status === 'sending' || unavailable) return;
        setTouched({ name: true, contact: true, message: true });
        if (errors.name || errors.contact || errors.message) return;

        inFlight.current = true;
        // Messaging: a patient agrees to the privacy notice before their first message goes.
        // If they'd rather not, the message stays written and nothing is sent.
        if (messaging && !(await ensureConsent())) {
            inFlight.current = false;
            return;
        }
        setStatus('sending');

        if (messaging) {
            // One id per message, kept across retries, so a retried send is stored once.
            clientId.current ??= newClientId();
            try {
                const out = await messagingApi<{ thread: Thread }>('POST', '/threads', {
                    listingId: target.id,
                    displayName: name.trim(),
                    body: message.trim(),
                    clientId: clientId.current,
                    // On a doctor's page: about that doctor. On a clinic's page: the doctor picked, if any.
                    ...(viaClinic ? { aboutDoctorId: provider.id } : chosenPractitioner ? { aboutDoctorId: chosenPractitioner } : {}),
                });
                clientId.current = null;
                setThreadId(out.thread.id);
                autosave.clear(userId);
                setStatus('sent');
                onSent?.();
            } catch (err) {
                const e = err instanceof MessagingError ? err : new MessagingError(0, 'network');
                setErrorKind(e.status === 0 ? 'network' : e.status === 401 ? refused : e.status === 429 ? 'too_many' : 'server');
                setStatus('error');
            } finally {
                inFlight.current = false;
            }
            return;
        }

        const result = await sendInquiry({
            providerId: provider.id,
            providerName: provider.name,
            ...(chosenPractitioner ? { practitionerId: chosenPractitioner } : {}),
            name: name.trim(),
            contact: contact.trim(),
            message: message.trim(),
            language: i18n.language?.startsWith('en') ? 'en' : 'es',
            sourceUrl: window.location.href,
            website: honeypot,
        });
        inFlight.current = false;

        if (result.ok) {
            track('inquiry_sent', providerProps(provider, { message_length: message.trim().length }));
            autosave.clear(user.id);
            funnel.sent();
            setStatus('sent');
            onSent?.();
        } else {
            track('inquiry_failed', { provider_id: provider.id, reason: result.error });
            funnel.failed();
            setErrorKind(
                result.error === 'network' ? 'network' : result.error === 'too_many' ? 'too_many' : result.error === 'auth' ? refused : 'server',
            );
            setStatus('error');
        }
    }

    if (status === 'sent') {
        // What the patient wrote, sent as their own bubble, then our answer —
        // so "sent" looks like a message that went, not a form that cleared.
        // Always out of click capture, messaging on or off: this view shows the patient's own words.
        return (
            <div className={`inq inq-sent ${NO_CAPTURE}`} role="status">
                <span className="inq-sr">{t('inquiry.successTitle')}</span>
                <div className="inq-line is-out">
                    <div className="inq-bubble is-out">{message.trim()}</div>
                </div>
                <p className="inq-delivered">
                    <IconCheck size={13} weight={2.6} /> {t('inquiry.delivered')}
                </p>
                <div className="inq-line is-in is-late">
                    <span className="inq-avatar is-brand" aria-hidden="true"><IconCheck size={16} weight={2.4} /></span>
                    <div className="inq-bubble is-in">
                        <span className="inq-sender">MedSociety</span>
                        <p>
                            {messaging
                                ? t('messaging.sentReply', { name: name.trim().split(/\s+/)[0], clinic: target.name })
                                : t('inquiry.successReply', {
                                    name: name.trim().split(/\s+/)[0],
                                    clinic: provider.name,
                                    contact: contact.trim(),
                                })}
                        </p>
                    </div>
                </div>
                {messaging && threadId && (
                    <Link className="inq-plan" to={`/messages/${threadId}`}>{t('messaging.continue')} →</Link>
                )}
                {/* My trips (T2): the question can sit in a trip until the clinic gives a date. */}
                {TRIPS_ON && (
                    <Link className="inq-plan" to={`/trips?plan=${encodeURIComponent(provider.id)}`}>
                        {t('mytrips.planFromInquiry', { city: provider.region ? CITY[provider.region] : t('mytrips.trip') })} →
                    </Link>
                )}
                <button type="button" className="inq-link" onClick={reset}>
                    {t('inquiry.sendAnother')}
                </button>
            </div>
        );
    }

    const sending = status === 'sending';
    const hint =
        kind === 'email' ? t('inquiry.hintEmail') : kind === 'phone' ? t('inquiry.hintPhone') : t('inquiry.hintIdle');
    const errorText =
        errorKind === 'network'
            ? t('inquiry.errorNetwork')
            : errorKind === 'too_many'
              ? t('inquiry.errorTooMany')
              : errorKind === 'auth'
                ? t('inquiry.errorAuth')
                : errorKind === 'unconfirmed'
                  ? t('inquiry.errorUnconfirmed')
                  : t('inquiry.errorGeneric');

    return (
        <form ref={formRef} className={`inq${noCapture}`} onSubmit={submit} noValidate aria-busy={sending}>
            <h3 className="inq-sr">{t('inquiry.messageTitle', { clinic: provider.name })}</h3>

            {messaging && user && existing?.listing === target.id && (
                <p className="inq-existing">
                    <span>{t('messaging.existing')}</span>
                    <Link to={`/messages/${existing.thread}`}>{t('messaging.open')}</Link>
                </p>
            )}

            {/* The clinic speaks first. With messaging on a doctor's page, it is the doctor's clinic. */}
            <div className="inq-line is-in">
                {viaClinic
                    ? <span className="inq-avatar ms-mono" style={{ ['--mono-h' as string]: `${hueOf(target.id)}deg` } as React.CSSProperties} aria-hidden="true">{initialsOf(target.name)}</span>
                    : <ClinicAvatar provider={provider} />}
                <div className="inq-bubble is-in">
                    <span className="inq-sender">{target.name}</span>
                    <p>{!messaging ? t('inquiry.greeting') : viaClinic ? t('messaging.greetingDoctor', { doctor: provider.name }) : t('messaging.greeting')}</p>
                </div>
            </div>

            {/* Already asked this listing (messaging off): where that question stands. Off unless VITE_INQUIRY_STATUS=on. */}
            {INQUIRY_STATUS_ON && !messaging && sessionUser && <InquiryStatusNote providerId={provider.id} userId={sessionUser.id} />}

            {/* Back from creating an account, with the message still here. */}
            {user && restored && (
                <div className="inq-line is-in">
                    <span className="inq-avatar is-brand" aria-hidden="true"><IconCheck size={16} weight={2.4} /></span>
                    <div className="inq-bubble is-in">
                        <span className="inq-sender">MedSociety</span>
                        <p>{t('inquiry.welcomeBack', { email: user.email })}</p>
                    </div>
                </div>
            )}

            {/* Honeypot: off-screen, unfocusable, ignored by people. */}
            <div className="inq-hp" aria-hidden="true">
                <label>
                    Website
                    <input type="text" name="website" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
                </label>
            </div>

            {doctors.length > 0 && (
                <div className="inq-doctor">
                    <label htmlFor={`${uid}-doctor`}>{t('inquiry.doctorLabel')}</label>
                    <Select id={`${uid}-doctor`} value={chosenPractitioner} disabled={sending} onChange={(v) => setChosenPractitioner(v)}>
                        <option value="">{t('inquiry.doctorAny')}</option>
                        {doctors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </Select>
                    {messaging && <span className="inq-doctor-hint">{t('messaging.doctorHint')}</span>}
                </div>
            )}

            {/* Messaging, on the page of a doctor who works at more than one clinic: which front desk. */}
            {viaClinic && clinics.length > 1 && (
                <div className="inq-doctor">
                    <label htmlFor={`${uid}-clinic`}>{t('messaging.sendTo')}</label>
                    <Select id={`${uid}-clinic`} value={target.id} disabled={sending} onChange={(v) => setChosenClinic(v)}>
                        {clinics.map((c) => <option key={c.id} value={c.id}>{t('messaging.sendToFrontDesk', { clinic: c.name })}</option>)}
                    </Select>
                </div>
            )}

            <div className="inq-starters" role="group" aria-label={t('inquiry.startersLabel')}>
                {STARTERS.map((s) => {
                    const text = t(s.text);
                    const used = message.includes(text);
                    return (
                        <button
                            key={s.id}
                            type="button"
                            className={`inq-starter${used ? ' is-used' : ''}`}
                            disabled={sending}
                            aria-pressed={used}
                            onClick={() => addStarter(text)}
                        >
                            {t(s.label)}
                        </button>
                    );
                })}
            </div>

            {/* One compose card: the message, then — once signed in — who to reply to. */}
            <div className="inq-compose">
                <label className="inq-sr" htmlFor={`${uid}-message`}>{t('inquiry.messageLabel')}</label>
                <textarea
                    ref={textRef}
                    id={`${uid}-message`}
                    className="inq-textarea"
                    rows={3}
                    placeholder={t('inquiry.messagePlaceholder')}
                    value={message}
                    disabled={sending}
                    aria-invalid={Boolean(show('message'))}
                    aria-describedby={`${uid}-message-msg`}
                    onChange={(e) => setMessage(e.target.value)}
                    onBlur={() => setTouched((s) => ({ ...s, message: true }))}
                    onKeyDown={(e) => {
                        // Enter writes a new line (it is a medical question, not a one-liner);
                        // Ctrl/⌘ + Enter sends, as in most messaging apps on a keyboard.
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit();
                    }}
                />
                <div className="inq-compose-meta">
                    <p id={`${uid}-message-msg`} className="inq-msg is-error" aria-live="polite">{show('message')}</p>
                    {(message.length >= COUNT_FROM || message.length > MAX_MESSAGE) && (
                        <span className={`inq-count${message.length > MAX_MESSAGE ? ' is-over' : ''}`}>
                            {t('inquiry.counter', { count: message.length, max: MAX_MESSAGE })}
                        </span>
                    )}
                </div>

                {user && (
                    <>
                        <div className={`inq-field${show('name') ? ' is-invalid' : ''}`}>
                            <div className="inq-field-row">
                                <UserIcon />
                                <label className="inq-sr" htmlFor={`${uid}-name`}>{t('inquiry.nameLabel')}</label>
                                <input
                                    id={`${uid}-name`}
                                    className="inq-input"
                                    type="text"
                                    name="name"
                                    autoComplete="name"
                                    maxLength={120}
                                    placeholder={t('inquiry.namePlaceholder')}
                                    value={name}
                                    disabled={sending}
                                    aria-invalid={Boolean(show('name'))}
                                    aria-describedby={`${uid}-name-msg`}
                                    onChange={(e) => setNameInput(e.target.value)}
                                    onBlur={() => setTouched((s) => ({ ...s, name: true }))}
                                />
                            </div>
                            <p id={`${uid}-name-msg`} className="inq-msg is-error" aria-live="polite">{show('name')}</p>
                        </div>

                        {!messaging && (
                        <div className={`inq-field${show('contact') ? ' is-invalid' : ''}`}>
                            <div className="inq-field-row">
                                {kind === 'email' ? <MailIcon /> : <IconPhone size={18} weight={1.9} />}
                                <label className="inq-sr" htmlFor={`${uid}-contact`}>{t('inquiry.contactLabel')}</label>
                                <input
                                    id={`${uid}-contact`}
                                    className="inq-input"
                                    type="text"
                                    name="contact"
                                    inputMode={kind === 'phone' ? 'tel' : 'text'}
                                    autoComplete="email tel"
                                    autoCapitalize="none"
                                    maxLength={200}
                                    placeholder={t('inquiry.contactPlaceholder')}
                                    value={contact}
                                    disabled={sending}
                                    aria-invalid={Boolean(show('contact'))}
                                    aria-describedby={`${uid}-contact-msg`}
                                    onChange={(e) => setContactInput(e.target.value)}
                                    onBlur={() => setTouched((s) => ({ ...s, contact: true }))}
                                />
                            </div>
                            <p id={`${uid}-contact-msg`} className={`inq-msg${show('contact') ? ' is-error' : ''}`} aria-live="polite">
                                {show('contact') || hint}
                            </p>
                        </div>
                        )}
                    </>
                )}
            </div>

            {unavailable && (
                <div className="inq-error" role="status">
                    <div>
                        <strong>{t('messaging.unavailable.title')}</strong>
                        <span>{t('messaging.unavailable.box')}</span>
                    </div>
                </div>
            )}

            {status === 'error' && !unavailable && (
                <div className="inq-error" role="alert">
                    <div>
                        <strong>{t('inquiry.errorTitle')}</strong>
                        <span>{errorText}</span>
                    </div>
                    {errorKind === 'auth' ? (
                        <button type="button" className="inq-link" onClick={() => goAuth('in')}>{t('inquiry.gateSignIn')}</button>
                    ) : (
                        <button type="submit" className="inq-link">{t('inquiry.retry')}</button>
                    )}
                </div>
            )}

            {user || checkingSession ? (
                // While the session is still being restored this is the same button,
                // inert, so a signed-in patient never sees the sign-up prompt flash by.
                <button type="submit" className="inq-submit" disabled={sending || checkingSession || unavailable}>
                    {sending ? <span className="inq-spinner" aria-hidden="true" /> : <SendIcon />}
                    {sending ? t('inquiry.sending') : t('inquiry.submit')}
                </button>
            ) : (
                <div className="inq-gate">
                    <button type="button" className="inq-submit" onClick={() => goAuth('up')}>
                        <UserPlusIcon />
                        {t('inquiry.gateCta')}
                    </button>
                    <p className="inq-gate-alt">
                        {t('inquiry.gateHave')}{' '}
                        <button type="button" className="inq-link inq-link-inline" onClick={() => goAuth('in')}>
                            {t('inquiry.gateSignIn')}
                        </button>
                    </p>
                    <p className="inq-privacy">{t('inquiry.gateNote')}</p>
                </div>
            )}

            {/* Where a patient writes to a clinic: this is not where emergencies go. */}
            {messaging && <p className="msg-emergency inq-emergency">{t('messaging.emergency')}</p>}
            <p className="inq-privacy">{messaging ? t('messaging.privacy') : t('inquiry.privacy')}</p>
        </form>
    );
}
