// Google Calendar, a clinic's or a doctor's own (ADR 0026), asked for two things only: the names of
// its calendars, so whoever connected it can say which count, and when they are busy. Google's free/busy answer
// holds start and end times and nothing else. Nothing of ours is ever sent: no patient, no
// appointment, no doctor; only which calendars, and between which dates.
//
// What is kept is the connection Google gives us (a refresh token), sealed here before it goes
// to the database. No error or log line from this file holds a token, a code, a calendar's id
// (often someone's e-mail address) or its name.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { addDays, dayIn, momentIn, type Day, weekdayOf } from './slots.js';

/** The least that does it: "see the availability on calendars you have access to" and "see the list of your calendars". */
export const GOOGLE_SCOPES = ['https://www.googleapis.com/auth/calendar.events.freebusy', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'] as const;

/** `refused`: Google no longer accepts this connection. `permission`: someone unticked part of what we asked for. `down`: no usable answer; try later. */
export class CalendarError extends Error {
    constructor(readonly kind: 'refused' | 'permission' | 'down', why: string) { super(`Google Calendar: ${why}`); }
}

export type Span = [from: number, to: number];
/** `main`: the one Google made with the account. */
export interface CalendarName { id: string; name: string; main?: boolean }
/** Whose connection it is: a clinic's, or (`own`) a doctor's, by their listing. */
export interface Holder { own: boolean; id: string }
/** What a connection is sealed for: one doctor's never opens as a clinic's, even for the same listing. */
export const sealedFor = (h: Holder): string => (h.own ? `doctor:${h.id}` : h.id);
/** Where busy times come from: Google, or the demo's invented calendars. */
export interface CalendarSource {
    /** The demo: made-up calendars, and nobody asked Google anything. */
    invented: boolean;
    /** Where to send the browser so its owner can agree. */
    connectUrl(state: string, challenge: string, own?: boolean): string;
    /** What Google gave back for the one-time code: the connection to keep. */
    connect(code: string, verifier: string): Promise<string>;
    calendars(token: string): Promise<CalendarName[]>;
    /** Each calendar's busy times between two moments; null for one that can't be read any more. */
    busy(token: string, ids: readonly string[], from: number, to: number): Promise<Map<string, Span[] | null>>;
    /** Tell Google we no longer need it. Best effort. */
    forget(token: string): Promise<void>;
}

// ---------------------------------------------------------------- sealing

/** Seals text with AES-256-GCM. `about` is bound to it: what was sealed for one clinic can't be opened as another's. */
export function seal(key: Buffer, text: string, about: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(about));
    return Buffer.concat([iv, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}
/** What was sealed, or null: changed, sealed for something else, or with another key. */
export function unseal(key: Buffer, sealed: string, about: string): string | null {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length < 29) return null;
    try {
        const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
        decipher.setAAD(Buffer.from(about));
        decipher.setAuthTag(raw.subarray(-16));
        return Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]).toString('utf8');
    } catch { return null; }
}

/**
 * A fingerprint of the Google account behind a connection, by its main calendar: enough to tell the same account from
 * another, and nothing without the key. Null when Google didn't say which calendar that is.
 */
export function accountOf(key: Buffer, names: readonly CalendarName[] | null): string | null {
    const main = names?.find((c) => c.main);
    return main ? createHmac('sha256', key).update(`google-account:${main.id}`).digest('hex') : null;
}

/** How long someone has to agree at Google before starting over. */
const CONNECT_MS = 15 * 60_000;
/**
 * What goes to Google and comes back with its answer: who started, for which clinic or doctor, and the
 * secret half of the one-time check (PKCE). Sealed, so only this server can read or make one.
 */
export function startState(key: Buffer, holder: Holder, userId: string, now = Date.now()): { state: string; challenge: string } {
    const verifier = randomBytes(48).toString('base64url');
    return {
        state: seal(key, JSON.stringify({ own: holder.own, id: holder.id, userId, verifier, until: now + CONNECT_MS }), 'google-connect'),
        challenge: createHash('sha256').update(verifier).digest('base64url'),
    };
}
/** Null unless this same person started it, not long ago. */
export function readState(key: Buffer, state: string, userId: string, now = Date.now()): { holder: Holder; verifier: string } | null {
    const text = unseal(key, state, 'google-connect');
    if (!text) return null;
    const s = JSON.parse(text) as Holder & { userId: string; verifier: string; until: number };
    return s.userId === userId && s.until > now ? { holder: { own: s.own, id: s.id }, verifier: s.verifier } : null;
}

// ---------------------------------------------------------------- Google

const TRY_MS = 4_000;
/** Google's own limit on calendars per question. */
const PER_QUESTION = 50;
const MAX_CALENDARS = 1_000;

export function googleCalendar(opts: { clientId: string; clientSecret: string; returnUrl: string; fetch?: typeof fetch }): CalendarSource {
    const doFetch = opts.fetch ?? fetch;
    /** The short-lived pass made from each connection, by a hash of it. */
    const passes = new Map<string, { pass: Promise<string>; until: number }>();
    const keyOf = (token: string) => createHash('sha256').update(token).digest('hex');

    async function ask(url: string, init: RequestInit, what: string): Promise<{ status: number; body: Record<string, unknown> }> {
        try {
            const res = await doFetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TRY_MS) });
            const body = await res.json().catch(() => null) as unknown;
            return { status: res.status, body: body && typeof body === 'object' ? body as Record<string, unknown> : {} };
        } catch (err) {
            throw new CalendarError('down', `${what}: ${err instanceof Error && err.name === 'TimeoutError' ? 'no answer in time' : 'no connection'}`);
        }
    }
    const tokens = (fields: Record<string, string>, what: string) => ask('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: opts.clientId, client_secret: opts.clientSecret, ...fields }),
    }, what);

    async function renew(token: string): Promise<{ pass: string; lasts: number }> {
        const { status, body } = await tokens({ grant_type: 'refresh_token', refresh_token: token }, 'renewing');
        if (body.error === 'invalid_grant') throw new CalendarError('refused', 'the connection is no longer accepted');
        if (status !== 200 || typeof body.access_token !== 'string') throw new CalendarError('down', `renewing answered ${status}`);
        return { pass: body.access_token, lasts: Math.max(0, Number(body.expires_in ?? 0) - 120) * 1000 };
    }
    /** One renewal at a time for each connection, whoever is waiting for it. A failure isn't kept. */
    function passFor(token: string): Promise<string> {
        const key = keyOf(token);
        const hit = passes.get(key);
        if (hit && hit.until > Date.now()) return hit.pass;
        const kept = { until: Infinity, pass: renew(token).then(({ pass, lasts }) => { kept.until = Date.now() + lasts; return pass; }) };
        kept.pass.catch(() => { if (passes.get(key) === kept) passes.delete(key); });
        if (passes.size > 5_000) passes.clear();
        passes.set(key, kept);
        return kept.pass;
    }
    async function api(token: string, path: string, what: string, json?: unknown): Promise<Record<string, unknown>> {
        for (let again = false; ; again = true) {
            const pass = await passFor(token);
            const { status, body } = await ask(`https://www.googleapis.com/calendar/v3${path}`, {
                method: json ? 'POST' : 'GET', headers: { authorization: `Bearer ${pass}`, ...(json ? { 'content-type': 'application/json' } : {}) },
                ...(json ? { body: JSON.stringify(json) } : {}),
            }, what);
            if (status === 200) return body;
            passes.delete(keyOf(token));
            // A pass can be withdrawn before its time: one new one, then the truth.
            if (status !== 401 || again) throw new CalendarError('down', `${what} answered ${status}`);
        }
    }

    return {
        invented: false,
        connectUrl: (state, challenge) => `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
            client_id: opts.clientId, redirect_uri: opts.returnUrl, response_type: 'code', scope: GOOGLE_SCOPES.join(' '), state,
            code_challenge: challenge, code_challenge_method: 'S256',
            // A connection that lasts, given anew each time, and which account is always asked.
            access_type: 'offline', prompt: 'consent select_account',
        })}`,
        async connect(code, verifier) {
            const { status, body } = await tokens({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: opts.returnUrl }, 'connecting');
            if (body.error === 'invalid_grant') throw new CalendarError('refused', 'the one-time code is no longer good');
            if (status !== 200 || typeof body.refresh_token !== 'string') throw new CalendarError('down', `connecting answered ${status}`);
            const given = typeof body.scope === 'string' ? body.scope.split(' ') : [];
            if (!GOOGLE_SCOPES.every((s) => given.includes(s))) {
                await this.forget(body.refresh_token);
                throw new CalendarError('permission', 'not everything was allowed');
            }
            return body.refresh_token;
        },
        async calendars(token) {
            const out: CalendarName[] = [];
            let page: string | null = null;
            do {
                const q = new URLSearchParams({ maxResults: '250', minAccessRole: 'freeBusyReader', fields: 'nextPageToken,items(id,summary,summaryOverride,primary)', ...(page ? { pageToken: page } : {}) });
                const body = await api(token, `/users/me/calendarList?${q}`, 'listing calendars');
                for (const c of Array.isArray(body.items) ? body.items as Record<string, unknown>[] : []) {
                    if (typeof c.id !== 'string' || !c.id || c.id.length > 320) continue;
                    const name = [c.summaryOverride, c.summary, c.id].find((x) => typeof x === 'string' && x.trim()) as string;
                    out.push({ id: c.id, name: name.trim().slice(0, 200), ...(c.primary === true ? { main: true } : {}) });
                }
                page = typeof body.nextPageToken === 'string' && body.nextPageToken ? body.nextPageToken : null;
            } while (page && out.length < MAX_CALENDARS);
            return out;
        },
        async busy(token, ids, from, to) {
            const groups: string[][] = [];
            for (let i = 0; i < ids.length; i += PER_QUESTION) groups.push(ids.slice(i, i + PER_QUESTION));
            const out = new Map<string, Span[] | null>();
            await Promise.all(groups.map(async (group) => {
                const body = await api(token, '/freeBusy', 'asking busy times', {
                    timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), items: group.map((id) => ({ id })),
                });
                const calendars = (body.calendars ?? {}) as Record<string, { busy?: unknown; errors?: unknown }>;
                for (const id of group) out.set(id, spansOf(calendars[id]));
            }));
            return out;
        },
        async forget(token) {
            passes.delete(keyOf(token));
            await ask('https://oauth2.googleapis.com/revoke', {
                method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }),
            }, 'forgetting').catch(() => undefined);
        },
    };
}

/** One calendar's answer: its busy times, or null when Google couldn't read it (never "free all day"). */
function spansOf(answer: { busy?: unknown; errors?: unknown } | undefined): Span[] | null {
    if (!answer || (Array.isArray(answer.errors) && answer.errors.length) || !Array.isArray(answer.busy)) return null;
    const out: Span[] = [];
    for (const b of answer.busy as { start?: unknown; end?: unknown }[]) {
        const [from, to] = [Date.parse(String(b?.start)), Date.parse(String(b?.end))];
        if (Number.isNaN(from) || Number.isNaN(to)) return null;
        if (to > from) out.push([from, to]);
    }
    return out;
}

// ---------------------------------------------------------------- the demo's invented calendars

/** Made up, on Juárez time: the same week every week, so what disappears can be seen. */
const INVENTED: (CalendarName & { week: Partial<Record<Day, [string, string]>> })[] = [
    { id: 'lopez@calendar-demo.example', name: 'Dr. López (demo)', week: { mon: ['09:00', '11:00'], tue: ['00:00', '23:59'], thu: ['16:00', '19:00'] } },
    { id: 'ruiz@calendar-demo.example', name: 'Dra. Ruiz (demo)', week: { wed: ['09:00', '14:00'], fri: ['10:00', '12:00'] } },
    { id: 'clinic@calendar-demo.example', name: 'Clínica (demo)', week: { mon: ['12:00', '13:00'] } },
];
/** What a doctor who connects their own finds. */
const INVENTED_OWN: typeof INVENTED = [
    { id: 'work@calendar-demo.example', name: 'Trabajo (demo)', main: true, week: { wed: ['09:00', '14:00'] } },
    { id: 'personal@calendar-demo.example', name: 'Personal (demo)', week: { mon: ['16:00', '18:00'], fri: ['10:00', '12:00'] } },
];
export function demoCalendar(returnUrl: string): CalendarSource {
    return {
        invented: true,
        connectUrl: (state, _challenge, own) => `${returnUrl}?${new URLSearchParams({ state, code: own ? 'demo-own' : 'demo' })}`,
        connect: async (code) => { if (code !== 'demo' && code !== 'demo-own') throw new CalendarError('refused', 'not the demo'); return `${code}-connection`; },
        calendars: async (token) => (token === 'demo-own-connection' ? INVENTED_OWN : INVENTED).map(({ id, name, main }) => ({ id, name, ...(main ? { main } : {}) })),
        busy: async (_token, ids, from, to) => new Map(ids.map((id) => {
            const week = [...INVENTED, ...INVENTED_OWN].find((c) => c.id === id)?.week;
            if (!week) return [id, null];
            const out: Span[] = [];
            const zone = 'America/Denver';
            for (let day = dayIn(from, zone); day <= dayIn(to, zone); day = addDays(day, 1)) {
                const span = week[weekdayOf(day)];
                const [a, b] = span ? [momentIn(day, span[0], zone), momentIn(day, span[1], zone)] : [null, null];
                if (a !== null && b !== null) out.push([a, b]);
            }
            return [id, out];
        })),
        forget: async () => undefined,
    };
}
