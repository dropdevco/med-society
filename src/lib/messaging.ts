/**
 * Patient–clinic messaging: the client for messaging/api (see its README.md).
 *
 * Messages live in their own database, not Supabase; this module only talks to
 * that API: through the dev proxy at /messaging-api locally, and at the API's own
 * address on AWS (VITE_MESSAGING_API_URL, ADR 0023). Every call carries the
 * person's Supabase sign-in, or in the local demo the invented person picked in
 * the "Sign in as" bar. Nothing here sends message text anywhere else, and
 * nothing here may be tracked (PostHog events carry no message text either).
 *
 *   VITE_MESSAGING=on        turns messaging on (the listing page's box writes here, /messages exists)
 *                            Turning it off needs a new deploy. To stop messaging for a while without
 *                            one, pause the API (messaging/infra/pause.sh): the site then says messages
 *                            are temporarily unavailable, as it does when AWS is stopped or not answering.
 *   VITE_MESSAGING_DEMO=on   LOCAL ONLY: invented people instead of Supabase sign-ins
 *   VITE_MESSAGING_DEV=on    LOCAL ONLY: a "Dev" label (npm run messaging:dev, this computer's database)
 *   VITE_MESSAGING_API_URL   the API's https address (e.g. https://messaging-api.medsociety.one);
 *                            unset: the same-origin /messaging-api (the dev proxy). The site's
 *                            CSP connect-src in vercel.json must name it.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { supabase } from './supabase';
import { messagingApiBase } from './messagingApiBase';
import { createLiveUpdates, type News } from './liveUpdates';
import { NOTICE, type Consent } from './messagingNotice';

export const MESSAGING_ON = import.meta.env.VITE_MESSAGING === 'on';
/** The second version of a clinic's appointments (docs/appointments-architecture-plan.md), while it is being built. Its own tables: nothing set in it shows in the first. */
export const NEW_APPOINTMENTS = MESSAGING_ON && import.meta.env.VITE_NEW_APPOINTMENTS === 'on';
export const MESSAGING_DEMO = MESSAGING_ON && import.meta.env.VITE_MESSAGING_DEMO === 'on';
/** LOCAL ONLY (npm run messaging:dev): this computer's messaging database with real sign-ins; shows a label so nobody takes it for the real site. */
export const MESSAGING_DEV = MESSAGING_ON && !MESSAGING_DEMO && import.meta.env.VITE_MESSAGING_DEV === 'on';

/** Where the API is; null when VITE_MESSAGING_API_URL is mistyped (messaging is then unavailable). */
const BASE = messagingApiBase(import.meta.env.VITE_MESSAGING_API_URL, MESSAGING_DEMO);
if (MESSAGING_ON && BASE === null) console.error('VITE_MESSAGING_API_URL must be an https origin; messaging is unavailable.');
const DEMO_KEY = 'ms-messaging-demo-person';
const DEMO_EVENT = 'ms-messaging-demo-change';

// ---------------------------------------------------------------- shapes (messaging/api/README.md)

export type ThreadRole = 'patient' | 'doctor' | 'front_desk' | 'observer';
export type ThreadStatus = 'open' | 'closed';
export type CloseReason = 'finished' | 'not_a_fit';
/** Why a conversation is closed: the clinic's reasons, or no response (closed by itself after 30 days). */
export type ClosedBecause = CloseReason | 'no_response';

/** A doctor on the patient's care team (their own listing); removedAt: taken off or stepped off (every doctor at the clinic still reads, ADR 0022). */
export interface CareTeamMember { doctorId: string; addedAt: string; removedAt: string | null }

/** One conversation: a patient and a listing, with the front desk and the care team in it (ADR 0020). */
export interface Thread {
    id: string;
    listingId: string;
    patient: { userId: string; name: string };
    status: ThreadStatus;
    /** Clinic side: why it was closed. */
    closeReason: ClosedBecause | null;
    /** Clinic side, while open: every reason in the patient summary is marked done (closing as care finished is suggested). */
    careDone: boolean;
    /** Clinic side: the patient has been quiet since the clinic last wrote; followUp after 3 days, noResponse after 7. */
    quiet: { since: string; days: number; followUp: boolean; noResponse: boolean } | null;
    /** Clinic side: colleagues asked in a message, not yet marked done (byDoctorId null: the front desk asked; byMe: you asked). */
    askedOf: { listingId: string; since: string; byDoctorId: string | null; byMe: boolean }[];
    /** Clinic side: a patient message here is flagged urgent. */
    urgent: boolean;
    needsReply: boolean;
    /** Clinic side, in lists only: the patient waits for an answer about an appointment (ADR 0025). */
    appointmentToAnswer?: boolean;
    /** Since when the patient has waited: their first message the clinic hasn't answered. null when nothing is owed. */
    waitingSince: string | null;
    /** Clinic side: whom the patient waits on, as listing ids (the listing itself is its front desk). */
    waitingOn: string[];
    careTeam: CareTeamMember[];
    createdAt: string;
    lastMessageAt: string;
    lastPatientMessageAt: string | null;
    lastClinicMessageAt: string | null;
    /** doctorId: the doctor this person writes as (null for the front desk and the patient); onCareTeam: that doctor is on the patient's care team now. */
    me: { role: ThreadRole; canRead: boolean; canReply: boolean; doctorId: string | null; onCareTeam: boolean };
    unread: number | null;
    lastMessage: {
        seq: number; side: 'patient' | 'clinic'; mine: boolean; preview: string | null; at: string;
        takenBack: boolean; teamOnly: boolean; senderDoctorId: string | null;
        /** On the clinic side only: which colleague wrote it. */
        senderName?: string | null;
    } | null;
}

export interface Message {
    id: string;
    seq: number;
    side: 'patient' | 'clinic';
    mine: boolean;
    /** null once taken back. */
    body: string | null;
    takenBack: boolean;
    /** A note for the clinic team: the patient never sees it. */
    teamOnly: boolean;
    /** Clinic side: the doctor who wrote it (their listing), or null for the front desk. */
    senderDoctorId: string | null;
    /** Who was asked: the listing itself (its front desk) or doctors on the care team. */
    mentions: string[];
    aboutDoctorId: string | null;
    /** On the clinic side only: which colleague wrote it (null for the patient, and for patients). */
    senderName: string | null;
    clientId: string | null;
    createdAt: string;
    /** Your own, not yet taken back: until when you can take it back. */
    takeBackUntil: string | null;
    /** Clinic side: when this patient message was flagged urgent. */
    flaggedAt: string | null;
    /** Only on a message still being sent from this screen. */
    pending?: boolean;
}

export interface ThreadEvent {
    /** In the order things happened; absent on one the screen added itself until the server's copy arrives. */
    id?: number;
    kind: 'connected' | 'disconnected' | 'reconnected' | 'closed' | 'reopened' | 'flagged' | 'unflagged' | 'ask_done';
    at: string; byMe: boolean; doctorId: string | null; byDoctor?: boolean;
    /** closed: why. */
    reason?: ClosedBecause;
    /** flagged, unflagged: which message. */
    messageId?: string;
}

export interface Me {
    userId: string;
    source: 'supabase' | 'demo';
    listings: string[];
    doctorAt: { clinicId: string; doctorId: string }[];
    /** Whether this server can connect a Google Calendar (an older one doesn't say). */
    googleCalendar?: boolean;
    demo?: { name: string; role: string };
}

/** A list's scope for a doctor: the patients on their care team, or everyone at the clinic (ADR 0022). */
export type Scope = 'mine' | 'all';

/**
 * Whether this person is a doctor at a clinic other than their own listing (for one listing, or any):
 * they read every patient there, so their lists offer My patients and All patients.
 */
export const doctorAtClinic = (me: Me, listingId?: string) =>
    me.doctorAt.some((d) => d.clinicId !== d.doctorId && (listingId === undefined || d.clinicId === listingId));

export type Stage = 'awaiting_first_reply' | 'waiting_on_clinic' | 'waiting_on_doctor' | 'waiting_on_patient' | 'no_response' | 'closed';

/** One thing that happened with a patient: who and when, never what was said. */
export interface Activity {
    at: string;
    kind: 'patient_wrote' | 'clinic_wrote' | 'summary_added' | ThreadEvent['kind'];
    threadId: string | null;
    doctorId: string | null;
    byMe: boolean;
    /** "disconnected" only: the doctor stepped off themself, rather than being taken off. */
    byDoctor?: boolean;
    /** "closed" only: why. */
    reason?: ClosedBecause | null;
    sections?: Section[];
    authorRole?: 'front_desk' | 'doctor';
}

/** GET /listings/:id/patients/:userId */
export interface PatientOverview {
    listingId: string;
    patient: { userId: string; name: string };
    standing: Standing;
    firstContact: { at: string; aboutDoctorId: string | null };
    thread: Thread;
    activity: Activity[];
}

export const PATIENT_FILTERS = ['all', 'needs_reply', 'urgent', 'to_check', 'with_doctor', 'no_doctor', 'no_response', 'closed'] as const;
export type PatientFilter = (typeof PATIENT_FILTERS)[number];
export type PatientSort = 'recent' | 'waiting' | 'name';

/** Where one patient stands with the clinic: what is owed, by whom, since when. */
export interface Standing {
    stage: Stage;
    /** waiting_on_doctor: the doctor the patient asked for. */
    doctorId: string | null;
    since: string | null;
    /** closed: why. */
    reason?: ClosedBecause | null;
    /** waiting_on_patient: long enough to follow up (3 days). */
    followUp?: boolean;
}

/** One row of GET /listings/:id/patients */
export interface PatientRow {
    patient: { userId: string; name: string };
    reason: string | null;
    standing: Standing;
    /** Something waits on the person asking: the patient, or a colleague's ask (askedMe). */
    waitingOnMe: boolean;
    /** A colleague asked the person asking and hasn't heard back: who (a doctor, or null for the front desk) and since when. */
    askedMe: { since: string; byDoctorId: string | null } | null;
    /** A patient message here is flagged urgent. */
    urgent: boolean;
    doctors: { doctorId: string; removed: boolean }[];
    /** For a doctor: entries the front desk wrote in this patient's summary that they haven't checked. null for the clinic team, who don't check. */
    toCheck: number | null;
    lastContactAt: string;
}

export interface PatientList {
    listingId: string;
    counts: Record<PatientFilter, number>;
    total: number;
    offset: number;
    patients: PatientRow[];
}

export const SECTIONS = ['reason', 'symptom', 'history', 'medication', 'allergy', 'assessment', 'logistics'] as const;
export type Section = (typeof SECTIONS)[number];

export interface SummaryEntry {
    id: string;
    section: Section;
    kind: 'entry' | 'none_reported' | 'retraction' | 'ended';
    body: string | null;
    /** When it started, if someone said: YYYY-MM-DD, or YYYY-MM when only the month is known. */
    onset: string | null;
    /** "ended" entries: the month it ended, YYYY-MM. */
    endedOn: string | null;
    /** Newest of: when it was written, a doctor's latest check. */
    lastCheckedAt: string;
    /** The clinic writes the summary: its front desk or one of the patient's doctors. */
    author: { role: 'front_desk' | 'doctor'; mine: boolean };
    replacesId: string | null;
    /** The message in the conversation this entry rests on; body null once taken back or when it can't be read. */
    message: { id: string; seq: number | null; side: 'patient' | 'clinic' | null; at: string | null; body: string | null; takenBack: boolean; senderDoctorId: string | null } | null;
    createdAt: string;
    /** Doctors' checks: how many doctors have checked it, and whether you have (when last: lastCheckedAt). */
    checks: { count: number; byMe: boolean };
}

export interface Summary {
    patient: { userId: string; name: string | null };
    me: { role: 'patient' | 'front_desk' | 'doctor'; canAdd: boolean; canSeeAssessments: boolean; canCheck: boolean };
    sections: Partial<Record<Section, SummaryEntry[]>>;
}

/** Sections whose entries can end; allergies, history and assessments are corrected instead. */
export const ENDABLE: readonly Section[] = ['reason', 'symptom', 'medication', 'logistics'];

export type AlertChannel = 'phone' | 'email';

/** GET /listings/:id/alerts: where a listing's alerts go, and its latest ones. */
export interface AlertSettings {
    /** false while alerts are only recorded (sending is switched on later). */
    sending: boolean;
    /** What is sent goes to the test recipient, not to the numbers and addresses listed. */
    testing: boolean;
    /** MedSociety's team is told in the clinic's place, not the contacts listed. */
    toTeam: boolean;
    /** urgent: told when a patient message is flagged urgent (with none marked, all are). */
    contacts: { id: string; channel: AlertChannel; value: string; label: string | null; urgent: boolean }[];
    /** The phone and e-mail on the listing's public page: where alerts go while it keeps no contacts. */
    onListing: { channel: AlertChannel; value: string }[];
    recent: {
        id: string; at: string; reason: 'patient_wrote' | 'mentioned' | 'connected' | 'clinic_wrote' | 'urgent' | 'appointment_patient' | 'appointment_clinic' | 'appointment_doctor'; channel: AlertChannel;
        /** Where it went; null for a doctor's alert that went to the clinic's list (the doctor isn't shown the clinic's numbers), or to MedSociety's team. */
        to: string | null;
        source: 'settings' | 'listing' | 'clinic' | 'account' | 'team';
        /** Set when the clinic was told for one of its doctors, who has no contact of their own. */
        forDoctorId: string | null; /** null: about an appointment. */ threadId: string | null; clearedAt: string | null; sentAt: string | null;
        /** Sent to the test recipient instead of `to`. */
        sentTest: boolean;
        /** A short reason it was not sent (e.g. no_whatsapp_template), or null. */
        sendError: string | null;
    }[];
}

export type TeamAlertView = 'all' | 'problems' | 'unopened';
export interface TeamAlert {
    id: string; at: string; clinicId: string; to: 'patient' | 'team' | 'clinic';
    reason: AlertSettings['recent'][number]['reason']; channel: AlertChannel;
    /** none: no result recorded (being sent right now, or sending was off). */
    result: 'sent' | 'test' | 'skipped' | 'failed' | 'none'; error: string | null; openedAt: string | null;
}
/** GET /team/alerts, for MedSociety's admins: every alert and its result; no patient, conversation or address. */
export interface TeamAlerts {
    sending: boolean; testing: boolean; toTeam: boolean;
    /** The last 7 days by result; unopened: of all that are kept (30 days). */
    counts: { sent: number; test: number; skipped: number; failed: number; unrecorded: number; unopened: number };
    alerts: TeamAlert[]; more: boolean;
}
/** `before`: the last alert of the page before. */
export const fetchTeamAlerts = (show: TeamAlertView = 'all', before?: string) =>
    messagingApi<TeamAlerts>('GET', `/team/alerts?show=${show}${before ? `&before=${before}` : ''}`);

/** The listings whose alert contacts this person keeps: a clinic's as its team, their own as a doctor (`own`). */
export function alertListingsOf(me: Me): { id: string; own: boolean }[] {
    const mine = new Set(me.doctorAt.map((d) => d.doctorId));
    return [
        ...me.listings.filter((id) => !mine.has(id)).map((id) => ({ id, own: false })),
        ...[...mine].map((id) => ({ id, own: true })),
    ];
}

/** The clinics where this person has a Patients screen: their listings' teams, and where they are a doctor. */
export const clinicsOf = (me: Me): string[] => [...new Set([...me.listings, ...me.doctorAt.map((d) => d.clinicId)])];

/** Every listing this person is the doctor of (usually one). */
export const ownDoctorIds = (me: Me): string[] => [...new Set(me.doctorAt.map((d) => d.doctorId))];

/** The clinics one of those listings takes appointments and patients at, besides its own page. */
export const clinicsWith = (me: Me, ownId: string): string[] => me.doctorAt.filter((d) => d.doctorId === ownId && d.clinicId !== ownId).map((d) => d.clinicId);

/** Every clinic this person works at as a doctor, with the listing they are there: where they keep hours of their own. */
export const doctorPlaces = (me: Me): { clinicId: string; own: string }[] =>
    me.doctorAt.filter((d) => d.clinicId !== d.doctorId).map((d) => ({ clinicId: d.clinicId, own: d.doctorId }));

/** Whether they keep that listing's appointment settings: its team, or the doctor whose own listing it is. */
export const setsAppointments = (me: Me, listingId: string): boolean => me.listings.includes(listingId) || me.doctorAt.some((d) => d.clinicId === listingId && d.doctorId === listingId);

/** This person's doctor listings at a clinic (usually one), to say "you" instead of their name. */
export const myDoctorIds = (me: Me, clinicId: string): string[] =>
    me.doctorAt.filter((d) => d.clinicId === clinicId).map((d) => d.doctorId);

export interface DemoPerson { token: string; userId: string; name: string; role: string }

// ---------------------------------------------------------------- calls

export class MessagingError extends Error {
    readonly status: number;
    readonly code: string;
    readonly field?: string;
    /** time_not_open: which of the times asked for (appointments). */
    readonly times?: string[];
    constructor(status: number, code: string, field?: string, times?: string[]) {
        super(code);
        this.times = times;
        this.status = status;
        this.code = code;
        this.field = field;
    }
}

/** LOCAL DEMO ONLY: the invented person picked in the "Sign in as" bar. */
export function demoToken(): string | null {
    try { return localStorage.getItem(DEMO_KEY); } catch { return null; }
}

export function setDemoToken(token: string | null): void {
    try {
        if (token) localStorage.setItem(DEMO_KEY, token);
        else localStorage.removeItem(DEMO_KEY);
    } catch { /* private mode: the pick lasts this page only */ }
    window.dispatchEvent(new Event(DEMO_EVENT));
}

async function authHeader(): Promise<string | null> {
    if (MESSAGING_DEMO) {
        const t = demoToken();
        return t ? `Bearer ${t}` : null;
    }
    // Asked at call time, so an expired token is refreshed first.
    const token = supabase ? (await supabase.auth.getSession()).data.session?.access_token : undefined;
    return token ? `Bearer ${token}` : null;
}

// ---------------------------------------------------------------- availability

/**
 * Whether messaging answers right now. "unavailable" when the API is paused (pause.sh), when
 * AWS is stopped, or when it doesn't answer in time: the site then says messages are
 * temporarily unavailable instead of failing screen by screen. Asked at /health when a
 * messaging screen opens (at most once every 30 s), every 30 s while unavailable, and when a
 * call fails the way an outage does. Any call that is answered marks it available again.
 */
export type Availability = 'checking' | 'up' | 'unavailable';
const HEALTH_TIMEOUT_MS = 6_000;
const RECHECK_MS = 30_000;
/** A call with no answer after this long counts as an outage (a stopped server can leave it hanging). */
const CALL_TIMEOUT_MS = 30_000;
let availability: Availability = 'checking';
let checkedAt = 0;
let checking: Promise<void> | null = null;
const availabilityListeners = new Set<() => void>();

function setAvailability(next: Availability): void {
    checkedAt = Date.now();
    if (next === availability) return;
    availability = next;
    for (const l of availabilityListeners) l();
}

/** Asks the API's health check; one at a time. */
export function checkAvailability(): Promise<void> {
    if (BASE === null) {
        setAvailability('unavailable');
        return Promise.resolve();
    }
    checking ??= fetch(`${BASE}/health`, { cache: 'no-store', signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
        // Only the API's own answer counts: a page from elsewhere (a site with no API behind
        // /messaging-api, such as a preview deployment) can answer 200 too.
        .then(async (res) => {
            const body = res.ok ? await res.json().catch(() => null) as { ok?: unknown } | null : null;
            setAvailability(body?.ok === true ? 'up' : 'unavailable');
        })
        .catch(() => setAvailability('unavailable'))
        .finally(() => { checking = null; });
    return checking;
}

function subscribeAvailability(listener: () => void): () => void {
    availabilityListeners.add(listener);
    return () => { availabilityListeners.delete(listener); };
}

/** Whether messaging answers; checks when first used, and keeps checking while it doesn't. */
export function useMessagingAvailability(): Availability {
    const state = useSyncExternalStore(subscribeAvailability, () => availability, () => availability);
    useEffect(() => {
        if (!MESSAGING_ON) return;
        if (availability === 'checking' || Date.now() - checkedAt > RECHECK_MS) void checkAvailability();
    }, []);
    useEffect(() => {
        if (!MESSAGING_ON || state !== 'unavailable') return;
        const recheck = () => { if (document.visibilityState === 'visible') void checkAvailability(); };
        const timer = window.setInterval(recheck, RECHECK_MS);
        document.addEventListener('visibilitychange', recheck);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', recheck);
        };
    }, [state]);
    return state;
}

/**
 * GET /booking/open: which of these clinics patients can ask for an appointment at. The one call
 * that sends no sign-in: it decides whether a public page shows the booking button. No answer throws.
 */
export async function openForBooking(ids: readonly string[]): Promise<string[]> {
    if (BASE === null) throw new MessagingError(0, 'network');
    const res = await fetch(`${BASE}/booking/open?ids=${ids.join(',')}`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    // A site with no API behind /messaging-api can answer 200 with a page of its own.
    const body = res.ok ? await res.json().catch(() => null) as { open?: unknown } | null : null;
    if (!Array.isArray(body?.open)) throw new MessagingError(res.status, 'unavailable');
    return body.open.filter((id): id is string => typeof id === 'string');
}

export async function messagingApi<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const auth = await authHeader();
    if (!auth && !path.startsWith('/demo/')) throw new MessagingError(401, 'unauthorized');
    // A search by patient name travels in a header, not in the address: addresses end up in
    // the logs of whatever sits between the browser and the API.
    const [route, query = ''] = path.split('?');
    const params = new URLSearchParams(query);
    const search = params.get('q');
    params.delete('q');
    const rest = params.toString();
    const address = rest ? `${route}?${rest}` : route;
    if (BASE === null) {
        setAvailability('unavailable');
        throw new MessagingError(0, 'network');
    }
    let res: Response;
    try {
        res = await fetch(`${BASE}${address}`, {
            method,
            headers: {
                ...(auth ? { Authorization: auth } : {}),
                ...(search ? { 'X-Search': encodeURIComponent(search) } : {}),
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        });
    } catch {
        // No answer: the API may be down, or this device offline. The health check decides.
        void checkAvailability();
        throw new MessagingError(0, 'network');
    }
    const json = (await res.json().catch(() => null)) as (T & { error?: string; field?: string; times?: string[] }) | null;
    if (!res.ok) {
        if (json?.error === 'paused') setAvailability('unavailable');
        else if (res.status === 502 || res.status === 503 || res.status === 504) void checkAvailability();
        else if (res.status < 500) setAvailability('up');
        throw new MessagingError(res.status, json?.error ?? 'server', json?.field, json?.times);
    }
    // Every answer from the API is JSON: anything else came from something that isn't it.
    if (json === null) {
        setAvailability('unavailable');
        throw new MessagingError(0, 'network');
    }
    setAvailability('up');
    return json as T;
}

/** A new id for a message, so a retried send is stored once. */
export const newClientId = () => crypto.randomUUID();

/** An id from the address bar is used in an API path only when it is one: anything else is not found. */
export const isUuid = (s: string | null | undefined): s is string =>
    typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/** LOCAL DEMO ONLY: asks the "Sign in as" bar to open (from a sign-in prompt). */
export const DEMO_OPEN_EVENT = 'ms-messaging-demo-open';
export const openDemoPicker = () => window.dispatchEvent(new Event(DEMO_OPEN_EVENT));

// ---------------------------------------------------------------- hooks

/** Who is signed in for messaging: the demo person, or the Supabase session. Re-reads when either changes. */
export function useMessagingMe() {
    const [state, setState] = useState<{ me: Me | null; loading: boolean; error: string | null }>({ me: null, loading: MESSAGING_ON, error: null });
    const [tick, setTick] = useState(0);

    useEffect(() => {
        if (!MESSAGING_ON) return;
        const bump = () => setTick((n) => n + 1);
        window.addEventListener(DEMO_EVENT, bump);
        // Another account signed in (in another tab, say): drop the last person at once, before
        // asking who this is, so nothing is shown or sent as them in between.
        const sub = !MESSAGING_DEMO && supabase ? supabase.auth.onAuthStateChange((_event, session) => {
            const id = session?.user?.id ?? null;
            setState((s) => (s.me && s.me.userId !== id ? { me: null, loading: true, error: null } : s));
            bump();
        }).data.subscription : null;
        return () => {
            window.removeEventListener(DEMO_EVENT, bump);
            sub?.unsubscribe();
        };
    }, []);

    useEffect(() => {
        if (!MESSAGING_ON) return;
        let live = true;
        messagingApi<Me>('GET', '/me')
            .then((me) => { if (live) setState({ me, loading: false, error: null }); })
            .catch((e: unknown) => {
                if (!live) return;
                const code = e instanceof MessagingError ? e.code : 'server';
                setState({ me: null, loading: false, error: code === 'unauthorized' ? null : code });
            });
        return () => { live = false; };
    }, [tick]);

    return state;
}

/** LOCAL DEMO ONLY: the invented people and the demo listings' names. */
export function useDemoPeople() {
    const [data, setData] = useState<{ people: DemoPerson[]; listings: Record<string, string> } | null>(null);
    // Asked again once the API answers after being stopped or paused.
    const up = useSyncExternalStore(subscribeAvailability, () => availability, () => availability) === 'up';
    useEffect(() => {
        if (!MESSAGING_DEMO || data) return;
        let live = true;
        messagingApi<{ people: DemoPerson[]; listings: Record<string, string> }>('GET', '/demo/people')
            .then((d) => { if (live) setData(d); })
            .catch(() => { /* API not running: the bar says so */ });
        return () => { live = false; };
    }, [up, data]);
    return data;
}

/** The demo person currently picked, kept in step with the bar. */
export function useDemoToken(): [string | null, (t: string | null) => void] {
    const [token, setToken] = useState(() => demoToken());
    useEffect(() => {
        const sync = () => setToken(demoToken());
        window.addEventListener(DEMO_EVENT, sync);
        window.addEventListener('storage', sync);
        return () => {
            window.removeEventListener(DEMO_EVENT, sync);
            window.removeEventListener('storage', sync);
        };
    }, []);
    return [token, useCallback((t: string | null) => setDemoToken(t), [])];
}

/**
 * GET an API path and keep the answer; `reload()` asks again. `null` path: nothing.
 * Loading is derived (the answer is for another path or tick), never set in the effect.
 */
/** Whose answer a path asks for: its `u=` (the person signed in), so one person's list is never shown to the next. */
const ownerOf = (path: string) => new URLSearchParams(path.split('?')[1] ?? '').get('u');

export function useMessagingGet<T>(path: string | null, opts: { keepWhileLoading?: boolean } = {}) {
    const [tick, setTick] = useState(0);
    const key = path ? `${path}#${tick}` : null;
    const [state, setState] = useState<{ key: string; data: T | null; error: MessagingError | null } | null>(null);
    useEffect(() => {
        // Nothing to ask (signed out, say): nothing is shown (see `fresh` below); an answer
        // kept from before only shows again for the same path or the same person.
        if (!path || !key) return;
        let live = true;
        messagingApi<T>('GET', path)
            .then((data) => { if (live) setState({ key, data, error: null }); })
            .catch((e: unknown) => {
                // A failed refresh keeps what this same path showed, never another path's answer.
                if (live) setState((s) => ({ key, data: s && s.key.split('#')[0] === path ? s.data : null, error: e instanceof MessagingError ? e : new MessagingError(0, 'network') }));
            });
        return () => { live = false; };
    }, [path, key]);
    const reload = useCallback(() => setTick((n) => n + 1), []);
    // keepWhileLoading: show the last answer (for another path of the same person) until the new
    // one comes, so a list doesn't empty and jump while switching filters or pages.
    const last = state?.key.split('#')[0];
    const fresh = state && key && path && (last === path || (opts.keepWhileLoading && ownerOf(last!) === ownerOf(path))) ? state : null;
    // dataPath: the path `data` answers, which with keepWhileLoading may still be the one before.
    return { data: fresh?.data ?? null, dataPath: fresh?.data ? fresh.key.split('#')[0]! : null, error: fresh?.error ?? null, loading: Boolean(key) && state?.key !== key, reload };
}

// ---------------------------------------------------------------- live updates

/** Calls back when somebody else has signed in here or in another tab; a renewed sign-in of the same person is no news. */
function watchPerson(other: (signedIn: boolean) => void): () => void {
    if (MESSAGING_DEMO) {
        const on = () => other(Boolean(demoToken()));
        window.addEventListener(DEMO_EVENT, on);
        return () => window.removeEventListener(DEMO_EVENT, on);
    }
    let person: string | null | undefined;
    const sub = supabase?.auth.onAuthStateChange((_event, session) => {
        const now = session?.user.id ?? null;
        const same = person === undefined || person === now;
        person = now;
        if (!same) other(Boolean(now));
    }).data.subscription;
    return () => sub?.unsubscribe();
}

const live = createLiveUpdates({
    connect: async (thread, signal) => {
        const auth = await authHeader();
        if (!auth || BASE === null) throw new MessagingError(401, 'unauthorized');
        const res = await fetch(`${BASE}/live${thread ? `?thread=${thread}` : ''}`, { headers: { Authorization: auth }, cache: 'no-store', signal })
            .catch((e: unknown) => { if (!signal.aborted) void checkAvailability(); throw e; });
        // Stopped or paused, as messagingApi() tells.
        if (res.status === 502 || res.status === 503 || res.status === 504) void checkAvailability();
        return res;
    },
    watchPerson,
});

/** News comes in bunches, and a list is a heavier question than a conversation: asked once for all of a second. */
const GATHER_MS = 1_000;

/** Anything a list of conversations or the menu's counts show. */
export const anyNews = (n: News) => n.kind !== 'typing';
export const ofAppointments = (n: News) => n.kind === 'appointment';

/**
 * Run `fn` when there is news it `wants`, when the tab comes back into view, and every 30 seconds while the
 * live connection can't be made. `fn` and `wants` must stay the same between renders. `failed`: the last
 * answer was lost; it is asked for again within 30 seconds, news or not.
 */
export function useNews(fn: () => void, wants: (news: News) => boolean, enabled: boolean, failed: unknown): void {
    useEffect(() => (enabled ? live.listen({ ask: fn, wants, gatherMs: GATHER_MS }) : undefined), [fn, wants, enabled]);
    useEffect(() => { if (enabled && failed) live.missed(); }, [enabled, failed]);
}

/** The same for the conversation open on screen, at once; the API is told that it is open. Returns how to leave it. */
export function watchThread(threadId: string, ask: () => void): () => void {
    const leave = live.listen({ ask, wants: (n) => (n.kind === 'thread' || n.kind === 'typing') && n.thread === threadId, gatherMs: 100 });
    live.show(threadId);
    return () => { leave(); live.show(null); };
}

const UNREAD_EVENT = 'ms-messaging-unread';

/** Ask for the menu's counts again now: after reading a conversation or answering an appointment, so the menu doesn't wait for its next turn. */
export const refreshUnread = () => window.dispatchEvent(new Event(UNREAD_EVENT));

/**
 * Run `fn` every `ms` while the tab is in view, and once when it comes back into view. A tab
 * nobody is looking at asks nothing (the lists it would refresh are the heaviest requests).
 */
export function useVisibleInterval(fn: () => void, ms: number, enabled = true) {
    useEffect(() => {
        if (!enabled) return;
        const tick = () => { if (document.visibilityState === 'visible') fn(); };
        const back = () => { if (document.visibilityState === 'visible') fn(); };
        const timer = window.setInterval(tick, ms);
        document.addEventListener('visibilitychange', back);
        return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', back); };
    }, [fn, ms, enabled]);
}

/**
 * The patient summary just changed: an open conversation asks for its state at once (its
 * usual small "anything new?" call, never the whole conversation), so a suggestion that
 * depends on the summary, like "Close: care finished", shows without waiting for the next one.
 */
export const SUMMARY_EVENT = 'ms-messaging-summary';
export const summaryChanged = () => window.dispatchEvent(new Event(SUMMARY_EVENT));

/** A team note was added from the patient panel: the open conversation shows it at once, the same way. */
export const noteAdded = () => window.dispatchEvent(new Event(SUMMARY_EVENT));

/** For the site menu: conversations with something unread, and appointments (ADR 0025). */
export interface MenuCounts {
    threads: number;
    /** clinic: they answer for a clinic; mine: they have asked for some themselves; toAnswer: requests waiting at their clinics. */
    appointments: { clinic: boolean; mine: boolean; toAnswer: number };
}
const NO_COUNTS: MenuCounts = { threads: 0, appointments: { clinic: false, mine: false, toAnswer: 0 } };

// One count for the whole site, however many places show it (the menu, the inbox's tabs, the dashboard):
// one request. `who` it belongs to, so it is never shown to the next person; `menuAsked`: only the latest request counts.
let menu: { who: string | null; counts: MenuCounts } = { who: null, counts: NO_COUNTS };
let menuAsked = 0;
let menuUsers = 0;
let stopMenu: () => void = () => undefined;
const menuListeners = new Set<() => void>();

function setMenu(next: typeof menu): void {
    menu = next;
    for (const l of menuListeners) l();
}

/** Nobody's count: whatever was asked for before is not shown when it comes. */
function forgetMenu(who: string | null): void {
    menuAsked += 1;
    setMenu({ who, counts: NO_COUNTS });
}

function askMenu(): void {
    // A tab nobody is looking at asks nothing; it asks when it comes back into view.
    if (document.visibilityState !== 'visible') return;
    const n = menuAsked += 1;
    const { who } = menu;
    messagingApi<Partial<MenuCounts>>('GET', '/unread')
        .then((d) => {
            if (n !== menuAsked) return;
            setMenu({ who, counts: { ...NO_COUNTS, ...d } });
        })
        .catch(() => {
            if (n !== menuAsked) return;
            setMenu({ who, counts: NO_COUNTS });
            live.missed();
        });
}

function startMenu(): () => void {
    const leave = live.listen({ ask: askMenu, wants: anyNews, gatherMs: GATHER_MS });
    window.addEventListener(UNREAD_EVENT, askMenu);
    const forget = watchPerson((signedIn) => {
        // The demo's picker has the menu joined again as the person picked.
        if (MESSAGING_DEMO) return;
        forgetMenu(menu.who);
        if (signedIn) askMenu();
    });
    return () => {
        leave();
        window.removeEventListener(UNREAD_EVENT, askMenu);
        forget();
    };
}

/** Someplace shows the count: asked for when it is the first, or for another person. Returns how to leave. */
function joinMenu(who: string): () => void {
    menuUsers += 1;
    const first = menuUsers === 1;
    if (first) stopMenu = startMenu();
    if (menu.who !== who) forgetMenu(who);
    else if (!first) return leaveMenu;
    askMenu();
    return leaveMenu;
}

function leaveMenu(): void {
    menuUsers -= 1;
    if (menuUsers > 0) return;
    stopMenu();
    forgetMenu(null);
}

function subscribeMenu(listener: () => void): () => void {
    menuListeners.add(listener);
    return () => { menuListeners.delete(listener); };
}

/**
 * What waits for this person, for the site menu: unread conversations and appointment requests.
 * Asked on load, when there is news, when the person comes back to the page, and when a
 * conversation is read; once, whoever shows it. Nothing while signed out or if the API is away.
 */
export function useMenuCounts(enabled: boolean): MenuCounts {
    const [token] = useDemoToken();
    const who = MESSAGING_DEMO ? token ?? '' : 'session';
    const now = useSyncExternalStore(subscribeMenu, () => menu, () => menu);
    useEffect(() => (enabled ? joinMenu(who) : undefined), [enabled, who]);
    return enabled && now.who === who ? now.counts : NO_COUNTS;
}

/** Where the person stands with the notice this page carries: while the wording changes, two count for a week. */
export const CONSENT_PATH = `/consent?notice=${NOTICE.version}`;

const CONSENT_EVENT = 'ms-messaging-consent';

/** Agreement to the privacy notice was given or taken back: everything showing it asks again. */
export const consentChanged = () => window.dispatchEvent(new Event(CONSENT_EVENT));

/**
 * Where the signed-in person stands with the privacy notice for messages (see
 * messagingNotice.ts). null while it is being asked, signed out, or if the API is away.
 */
export function useConsent(enabled: boolean): Consent | null {
    const [state, setState] = useState<{ who: string; consent: Consent | null } | null>(null);
    const [token] = useDemoToken();
    const [tick, setTick] = useState(0);
    // The answer belongs to whoever was signed in when it was asked: never shown to the next person.
    const who = MESSAGING_DEMO ? token ?? '' : 'session';

    useEffect(() => {
        if (!enabled) return;
        const bump = () => setTick((n) => n + 1);
        window.addEventListener(CONSENT_EVENT, bump);
        const sub = !MESSAGING_DEMO && supabase ? supabase.auth.onAuthStateChange(() => bump()).data.subscription : null;
        return () => {
            window.removeEventListener(CONSENT_EVENT, bump);
            sub?.unsubscribe();
        };
    }, [enabled]);

    useEffect(() => {
        if (!enabled) return;
        let live = true;
        messagingApi<Consent>('GET', CONSENT_PATH)
            .then((consent) => { if (live) setState({ who, consent }); })
            .catch(() => { if (live) setState({ who, consent: null }); });
        return () => { live = false; };
    }, [enabled, who, tick]);

    return enabled && state?.who === who ? state.consent : null;
}

/** Listing names for ids: from Supabase's public listing rows, or the demo's invented names. */
export function useListingNames(ids: readonly string[]): Record<string, string> {
    const demo = useDemoPeople();
    const [names, setNames] = useState<Record<string, string>>({});
    const wanted = [...new Set(ids)].filter((id) => !(id in names)).sort().join(',');
    useEffect(() => {
        if (!wanted || MESSAGING_DEMO || !supabase) return;
        let live = true;
        void supabase.from('providers').select('id,name').in('id', wanted.split(',')).then(({ data }) => {
            if (!live || !data) return;
            setNames((n) => ({ ...n, ...Object.fromEntries((data as { id: string; name: string }[]).map((r) => [r.id, r.name])) }));
        });
        return () => { live = false; };
    }, [wanted]);
    return MESSAGING_DEMO ? demo?.listings ?? {} : names;
}

/** Whether a media query matches now, kept current as the window changes. */
export function useMediaQuery(query: string): boolean {
    const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
    useEffect(() => {
        const mq = window.matchMedia(query);
        const on = () => setMatches(mq.matches);
        mq.addEventListener('change', on);
        return () => mq.removeEventListener('change', on);
    }, [query]);
    return matches;
}

/** Wide enough for list, conversation and patient panel side by side (messages.css agrees). */
export const WIDE_DESKTOP = '(min-width: 1181px)';

/** "2 min ago", "hace 3 h": short relative time in the site's language. */
export function ago(iso: string | null, lang: string): string {
    if (!iso) return '';
    const s = Math.round((Date.parse(iso) - Date.now()) / 1000);
    const rtf = new Intl.RelativeTimeFormat(lang.startsWith('es') ? 'es' : 'en', { numeric: 'auto', style: 'short' });
    const abs = Math.abs(s);
    if (abs < 60) return rtf.format(0, 'second');
    if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
    if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
    return rtf.format(Math.round(s / 86400), 'day');
}

/** Whole hours since a time, for "waiting 47 h". */
export const hoursSince = (iso: string | null) => (iso ? Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 3_600_000)) : 0);

/** "Ana Prueba" → "AP"; a title (Dr., Dra.) is not part of the name. */
export function initials(name: string): string {
    const words = name.split(/\s+/).filter((w) => w && !/^(dr|dra|drs|lic)\.?$/i.test(w));
    return (words.length ? words : name.split(/\s+/)).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join('') || '?';
}
