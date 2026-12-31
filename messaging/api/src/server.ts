// The messaging API's HTTP server. See README.md in this folder for every endpoint.
//   GET  /v1/health                     the database answers (503 "paused" while messaging is paused)
//   GET  /v1/me                         the signed-in person and the access the database will apply
//   GET  /v1/demo/people                LOCAL DEMO ONLY: the invented people for the "Sign in as" picker
//   GET  /v1/consent                    where you stand with the privacy notice, and which notice is in force (?notice=: the one your page carries)
//   POST /v1/consent                    record that you agreed to the notice you were shown
//   POST /v1/consent/withdraw           take your agreement back (you then can't write as a patient)
//   GET  /v1/me/export                  a copy of everything messaging holds about you as a patient (JSON)
//   GET  /v1/me/erasure                 your deletion request, if one is open
//   POST /v1/me/erasure                 ask for it all to be deleted, in 7 days
//   POST /v1/me/erasure/cancel          cancel that before it happens
//   GET  /v1/threads                    your conversations (inbox), newest first (?scope=mine: a doctor's own patients)
//   GET  /v1/unread                     how many conversations hold something unread for you, and appointments to answer
//   POST /v1/threads                    a patient writes to a listing (opens the conversation)
//   GET  /v1/threads/:id                one conversation: details, care team, history, messages
//   GET  /v1/threads/:id/messages       messages newer than ?after=<seq> (polling)
//   POST /v1/threads/:id/messages       send a message (a team note, mentions)
//   POST /v1/threads/:id/read           mark the conversation read
//   POST /v1/threads/:id/typing         the clinic side is typing a reply (colleagues see it, never the patient)
//   POST /v1/threads/:id/care-team          add a doctor to the patient's care team (a doctor at the clinic: themself too)
//   POST /v1/threads/:id/care-team/remove   take a doctor off it (or step off yourself)
//   POST /v1/threads/:id/status         close (with a reason) or reopen
//   POST /v1/messages/:id/flag          flag a patient's message urgent, or clear it (the clinic's urgent contacts are told)
//   POST /v1/threads/:id/urgent/resolve the urgent matter is handled: clear every urgent flag in the conversation
//   POST /v1/threads/:id/asks/done      mark done what was asked of a colleague here (the person asked, or whoever asked)
//   POST /v1/messages/:id/take-back     take your own message back, within 10 minutes
//   GET  /v1/listings/:id/doctors       the clinic's doctors, for "add a doctor"
//   GET  /v1/listings/:id/patients           the clinic's patients, one row each (its team and its doctors; ?scope=mine)
//   GET  /v1/listings/:id/patients/:userId   one patient at one listing: the conversation, care team, where it stands, activity
//   GET  /v1/listings/:id/patients/:userId/summary          the patient summary (?history=true for every version)
//   POST /v1/listings/:id/patients/:userId/summary/entries  add entries, corrections, retractions
//   POST /v1/summary/entries/:id/check                      a doctor at the clinic checks an entry (again later: still true)
//   GET  /v1/booking/open                   which of these listings take requests (?ids=a,b); no sign-in needed
//   GET  /v1/listings/:id/booking           what a listing takes appointments for, how long each takes and with whom
//   GET  /v1/listings/:id/booking/times     one month's open times (?type, ?calendar, ?month=YYYY-MM, ?moves)
//   GET  /v1/listings/:id/booking/settings  the same as the clinic set it up, to change it
//   POST /v1/listings/:id/booking/settings  save it all (refused if someone saved since)
//   GET  /v1/listings/:id/google-calendar             whether the clinic's Google Calendar is connected, its calendars, and whose each is
//   POST /v1/listings/:id/google-calendar/connect     where to go to agree at Google
//   POST /v1/google-calendar/finish                   back from Google with its one-time code
//   POST /v1/listings/:id/google-calendar/match       say whose calendar one is, or that they have none
//   POST /v1/listings/:id/google-calendar/disconnect  forget the connection, here and at Google
//   GET  /v1/doctors/:id/google-calendar              a doctor's own: connected or not, its calendars, and which count
//   POST /v1/doctors/:id/google-calendar/connect, /choose, /disconnect   only that doctor
//   GET  /v1/listings/:id/appointments      the clinic's: to answer, booked, and the last ones over
//   GET  /v1/listings/:id/appointments/day  one person's day there: hours, busy in Google, free
//   POST /v1/listings/:id/appointments      a patient asks for a time (or another time for one they have)
//   POST /v1/appointments/:id/confirm       the clinic confirms one of the times asked for
//   POST /v1/appointments/:id/decline       the clinic has none of them (and may close those days)
//   POST /v1/appointments/:id/cancel        either side calls it off
//   GET  /v1/me/appointments                your own, at every clinic
//   GET  /v1/listings/:id/alerts            where a listing's alerts go, and its latest alerts
//   POST /v1/listings/:id/alert-contacts    add a phone number or e-mail for alerts
//   POST /v1/alert-contacts/:id/remove      take one away
//   POST /v1/alert-contacts/:id/urgent      told about urgent messages, or not
//   GET  /v1/team/alerts                    MedSociety's admins: every alert and what became of it (no patient, no address)
// Logs hold the request id, method, path, status and time; never a token, message or summary.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { loadConfig, loadLocalEnv } from './config.js';
import { demoResolver, isUuid, parseDevRoles, supabaseResolver, withDevRoles, type ContextResolver, type DevRoles, type RequestContext } from './context.js';
import { createDb, databaseUnavailable, doctorClinics, isDatabaseDown, withContext, type Db, type Tx } from './db.js';
import { DEMO_LISTINGS, DEMO_PEOPLE } from './demo.js';
import { audit } from './audit.js';
import { HttpError, forbidden, invalid, notFound } from './errors.js';
import { choiceParam, intParam, nameField, optionalUuidField, readJson, textField, timeParam, uuidField, uuidParam } from './http.js';
import { rateLimiter, type RateLimiter } from './limits.js';
import { demoListings, supabaseListings, type ListingDirectory } from './listings.js';
import { demoDoctors, supabaseDoctors, type ClinicDoctors } from './doctors.js';
import { addEntries, checkEntry, parseEntries, readSummary } from './summary.js';
import { CHANNELS, addContact, alertForMessage, cleanContact, queueAlert, queueAppointmentAlert, queueDoctorAlert, readAlerts, readTeamAlerts, removeContact, setContactUrgent, TEAM_ALERT_VIEWS } from './alerts.js';
import { ghlSender, type AlertSender } from './alert-sender.js';
import {
    appointmentCounts, askAppointment, bookingInfo, cancelAppointment, clinicAppointments, clinicDay, confirmAppointment, declineAppointment, forgetOpen, monthTimes, myAppointments, openChoiceAt, openForBooking,
    readSettings, runsAppointments, saveSettings, setsBooking, timesField,
} from './appointments.js';
import { NO_CALENDAR, busyAt, busyIn, chooseOwn, disconnect, finishConnecting, matchCalendar, readConnection, readOwn, returning, startConnecting, type Asker, type Calendars } from './busy.js';
import { demoCalendar, googleCalendar } from './google-calendar.js';
import { addDays, addMonths, dayIn, isDay } from './slots.js';
import { createPresence, type Presence } from './presence.js';
import { startSweeps } from './sweep.js';
import { CONSENT_LANGUAGES, giveConsent, readConsent, requireBookingConsent, requireConsent, withdrawConsent } from './consent.js';
import { cancelErasure, exportData, readErasure, requestErasure } from './rights.js';
import { PATIENT_FILTERS, PATIENT_SORTS, listPatients, patientOverview } from './patients.js';
import {
    CLOSE_REASONS, STATUSES, THREAD_VIEWS, addDoctor, flagMessage, listThreads, markAsksDone, markRead, messagesSince, noteTyping, openThread, removeDoctor, resolveUrgent,
    sendMessage, setStatus, startThread, takeBack, threadPlace, unreadCount,
} from './threads.js';

/** A list's scope: everything this person may read, or "My patients" (a doctor's own, ADR 0022). */
const SCOPES = ['all', 'mine'] as const;

export interface App {
    db: Db;
    resolver: ContextResolver;
    listings: ListingDirectory;
    doctors: ClinicDoctors;
    demo: boolean;
    /** Messages a person may send per minute (default 30). */
    sendLimiter?: RateLimiter;
    /** Listings a person may write to for the first time per day (default 10): each first message alerts a listing. */
    newThreadLimiter?: RateLimiter;
    /** Appointments a person may ask for per day (default 20), at every clinic together: each alerts a listing. */
    askLimiter?: RateLimiter;
    /** Changes of any kind a person may make per minute (default 240). */
    writeLimiter?: RateLimiter;
    /** Reads a person may make per minute (default 600; the site polls every few seconds). */
    readLimiter?: RateLimiter;
    /** Copies of their data a person may download per hour (default 5): each reads their whole history. */
    exportLimiter?: RateLimiter;
    /** Requests one sign-in may have in progress at once (default 8), so one account can't hold every database connection. */
    maxInFlight?: number;
    /** Who has a conversation open and who is typing; in memory (a new one unless given). */
    presence?: Presence;
    /** Sends alerts (through GHL). Without one, alerts are only recorded. */
    sender?: AlertSender | null;
    /** Tests: wait for an alert to be sent before answering, instead of sending it in the background. */
    sendInline?: boolean;
    /** Where clinics' busy times come from (ADR 0026). Without it nothing can be connected and no calendar is checked. */
    calendars?: Calendars | null;
    /** Origins a browser may call the API from, when the site is on another address (CORS). Empty: none. */
    allowedOrigins?: readonly string[];
    /** Messaging is paused: every request, health included, answers 503 paused. */
    paused?: boolean;
    /**
     * The demo or development: only requests addressed to this computer (Host localhost or
     * 127.0.0.1) are answered, so a dev server opened to the network can't pass others through.
     */
    localOnly?: boolean;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** The request's address, or null when its target can't be read as one. */
function requestUrl(req: IncomingMessage): URL | null {
    try { return new URL(req.url ?? '/', 'http://local'); } catch { return null; }
}
/** A path for the log: its ids replaced, so the server's log never ties a patient to a clinic (the audit log keeps ids). */
const loggedPath = (path: string) => path.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id');
/** The host a request was addressed to, without the port. */
const hostOf = (req: IncomingMessage) => (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');

/**
 * The site calls the API at its own address on AWS (ADR 0023). A browser may read the answer
 * only from the site's origins. Sign-in is a bearer token, never a cookie, so no credentials.
 * Returns true when the request was a preflight, already answered.
 */
function cors(app: App, req: IncomingMessage, res: ServerResponse): boolean {
    const origin = req.headers.origin;
    const allowed = typeof origin === 'string' && (app.allowedOrigins ?? []).includes(origin);
    if (allowed) {
        res.setHeader('access-control-allow-origin', origin);
        res.setHeader('access-control-expose-headers', 'x-request-id');
    }
    res.setHeader('vary', 'origin');
    if (req.method !== 'OPTIONS') return false;
    if (allowed) {
        res.setHeader('access-control-allow-methods', 'GET, POST');
        res.setHeader('access-control-allow-headers', 'authorization, content-type, x-search');
        res.setHeader('access-control-max-age', '600');
    }
    res.writeHead(allowed ? 204 : 403, { 'cache-control': 'no-store' }).end();
    return true;
}

interface Request {
    req: IncomingMessage;
    res: ServerResponse;
    url: URL;
    params: string[];
    requestId: string;
}

type Handler = (app: App & { sendLimiter: RateLimiter; newThreadLimiter: RateLimiter; askLimiter: RateLimiter; writeLimiter: RateLimiter; readLimiter: RateLimiter; exportLimiter: RateLimiter; presence: Presence }, r: Request) => Promise<number>;

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): number {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
    return status;
}

const MAX_MESSAGE = 4000;

/** `mentions`: up to 10 distinct listing ids; absent is none. Whether each is in the conversation is the database's check. */
function mentionsField(body: Record<string, unknown>): string[] {
    const raw = body.mentions;
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > 10 || !raw.every(isUuid)) throw invalid('mentions');
    return [...new Set(raw.map((v) => v.toLowerCase()))];
}

/** `teamOnly`: true for a note to the clinic team; absent is false. */
function teamOnlyField(body: Record<string, unknown>): boolean {
    if (body.teamOnly === undefined || body.teamOnly === null) return false;
    if (typeof body.teamOnly !== 'boolean') throw invalid('teamOnly');
    return body.teamOnly;
}

/**
 * A search by part of a patient's name, 1 to 100 characters after trimming; absent or blank
 * is no search. The site sends it in the X-Search header (URL-encoded), so a name never
 * sits in an address that a proxy or a server in front of the API might log; ?q= also works.
 */
function searchParam(r: Request): string | null {
    const header = r.req.headers['x-search'];
    let fromHeader = '';
    try { fromHeader = typeof header === 'string' ? decodeURIComponent(header) : ''; } catch { throw invalid('q'); }
    const raw = (fromHeader || r.url.searchParams.get('q') || '').trim();
    if (!raw) return null;
    if ([...raw].length > 100) throw invalid('q');
    return raw;
}

async function signedIn(app: App & { writeLimiter?: RateLimiter; readLimiter?: RateLimiter }, r: Request): Promise<RequestContext> {
    const ctx = await app.resolver.resolve(r.req.headers.authorization);
    // A ceiling on changes of any kind, and a higher one on reads, so one account can't flood the system.
    if (r.req.method === 'POST') app.writeLimiter?.take(ctx.userId);
    else app.readLimiter?.take(ctx.userId);
    return ctx;
}

/** The n-th id in the path; anything that is not a UUID cannot exist. */
function pathId(r: Request, n = 0): string {
    const id = r.params[n];
    if (!isUuid(id)) throw notFound();
    return id.toLowerCase();
}
const threadId = (r: Request) => pathId(r, 0);
/** A clinic's whole appointment settings: up to 40 types and 200 calendars with their hours, every type with any of them, and 2,000 days off. */
const MAX_SETTINGS_BYTES = 1024 * 1024;
/** The listing in the path, for appointments: it exists and takes them, its clock and hours, and its doctors. */
async function bookable(app: App, r: Request) {
    const id = pathId(r);
    const listing = await app.listings.check(id);
    if (listing === 'missing') throw new HttpError(404, 'listing_not_found');
    if (listing === 'not_messageable') throw new HttpError(400, 'not_messageable');
    return { id, ...await hoursAndDoctors(app, id) };
}
async function hoursAndDoctors(app: App, id: string) {
    const [place, doctors] = await Promise.all([app.listings.place(id), app.doctors.list(id)]);
    return { place, doctors };
}
/**
 * As bookable(), for a patient's side: only a claimed listing takes appointments, since nobody
 * would answer at any other. Appointments made before stay on both sides' lists and can still
 * be answered or cancelled if a clinic later loses its team.
 */
async function claimedOnly(app: App, r: Request) {
    const [listing, claimed] = await Promise.all([bookable(app, r), app.listings.claimed(pathId(r))]);
    if (!claimed) throw new HttpError(409, 'not_claimed');
    return listing;
}
/** Who is asking about a clinic's Google Calendar, and the check that they keep its settings. */
async function calendarAsker(app: App, r: Request, ctx: RequestContext, listingId = pathId(r)): Promise<Asker> {
    if (!app.calendars) throw new HttpError(404, 'google_off');
    if (!setsBooking(ctx, listingId)) throw forbidden('not_yours');
    const { place, doctors } = await hoursAndDoctors(app, listingId);
    return {
        db: app.db, calendars: app.calendars, ctx, requestId: r.requestId, holder: { own: false, id: listingId }, there: doctors.map((d) => d.doctorId),
        allowed: (tx: Tx) => readSettings(tx, ctx, listingId, place, doctors),
    };
}
/**
 * The same for a doctor's own calendar: only the doctor (whoever owns that listing as a doctor), never a clinic that
 * manages the listing for them, nor someone at its front desk.
 */
function doctorAsker(app: App, r: Request, ctx: RequestContext, doctorId = pathId(r)): Asker {
    if (!app.calendars) throw new HttpError(404, 'google_off');
    if (!ctx.doctorLinks.some((l) => l.split(':')[1] === doctorId)) throw forbidden('not_yours');
    return { db: app.db, calendars: app.calendars, ctx, requestId: r.requestId, holder: { own: true, id: doctorId }, there: [], allowed: async () => undefined };
}
/** Until when each database last answered /v1/health (per database, so separate servers don't share it). */
const healthyUntil = new WeakMap<Db, number>();

const routes: [method: string, pattern: RegExp, handler: Handler][] = [
    ['GET', /^\/v1\/health$/, async (app, r) => {
        // Anyone may ask, signed in or not: a database answer is remembered for 2 seconds, so a
        // flood of health checks can't take the connections real requests need. A failure isn't.
        if ((healthyUntil.get(app.db) ?? 0) <= Date.now()) {
            try {
                await app.db.query('select 1');
            } catch (err) {
                throw isDatabaseDown(err) ? databaseUnavailable(err) : err;
            }
            healthyUntil.set(app.db, Date.now() + 2_000);
        }
        return send(r.res, 200, { ok: true });
    }],

    ['GET', /^\/v1\/me$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        // Ask the database who it thinks this is, so the answer proves the context is applied.
        const seen = await withContext(app.db, ctx, async (tx) => {
            // A changed account e-mail is followed at once (only for someone who has written as a patient).
            if (ctx.email) await tx.query('select messaging.remember_patient_email($1, true)', [ctx.email]);
            return (await tx.query<{ user_id: string }>('select messaging.app_user() as user_id')).rows[0]?.user_id;
        });
        if (seen !== ctx.userId) throw new HttpError(500, 'context_mismatch');
        const person = ctx.source === 'demo' ? DEMO_PEOPLE.find((p) => p.userId === ctx.userId) : undefined;
        return send(r.res, 200, {
            userId: ctx.userId,
            source: ctx.source,
            // Whether a Google Calendar can be connected here at all.
            googleCalendar: Boolean(app.calendars),
            listings: ctx.providerIds,
            doctorAt: ctx.doctorLinks.map((l) => {
                const [clinicId, doctorId] = l.split(':');
                return { clinicId, doctorId };
            }),
            ...(person ? { demo: { name: person.name, role: person.role } } : {}),
        });
    }],

    ['GET', /^\/v1\/demo\/people$/, async (app, r) => {
        if (!app.demo) throw notFound();
        return send(r.res, 200, {
            people: DEMO_PEOPLE.map((p) => ({ token: `demo:${p.userId}`, userId: p.userId, name: p.name, role: p.role })),
            listings: DEMO_LISTINGS,
        });
    }],

    ['GET', /^\/v1\/consent$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => readConsent(tx, r.url.searchParams.get('notice'))));
    }],

    ['POST', /^\/v1\/consent$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req);
        // The notice they were shown, by its date, and the language they read it in.
        const version = textField(body, 'version', 10, 10);
        const language = body.language;
        if (typeof language !== 'string' || !(CONSENT_LANGUAGES as readonly string[]).includes(language)) throw invalid('language');
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => giveConsent(tx, ctx, r.requestId, version, language as (typeof CONSENT_LANGUAGES)[number])));
    }],

    ['POST', /^\/v1\/consent\/withdraw$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => withdrawConsent(tx, ctx, r.requestId)));
    }],

    // A patient's rights over their data (ARCO): a copy, and deletion in 7 days (cancellable).
    ['GET', /^\/v1\/me\/export$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        app.exportLimiter.take(ctx.userId);
        const data = await withContext(app.db, ctx, (tx) => exportData(tx, ctx, r.requestId));
        return send(r.res, 200, data, { 'content-disposition': `attachment; filename="medsociety-messages-${data.exportedAt.slice(0, 10)}.json"` });
    }],
    ['GET', /^\/v1\/me\/erasure$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => readErasure(tx)));
    }],
    ['POST', /^\/v1\/me\/erasure$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const { answer, tell } = await withContext(app.db, ctx, (tx) => requestErasure(tx, ctx, r.requestId));
        for (const id of tell.clinics) await queueAppointmentAlert(app, ctx, r.requestId, id, true);
        for (const id of tell.doctors) await queueDoctorAlert(app, ctx, r.requestId, id);
        return send(r.res, 200, answer);
    }],
    ['POST', /^\/v1\/me\/erasure\/cancel$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => cancelErasure(tx, ctx, r.requestId)));
    }],

    ['GET', /^\/v1\/threads$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const q = {
            view: choiceParam(r.url, 'view', THREAD_VIEWS, 'all'),
            listingId: uuidParam(r.url, 'listing'),
            before: timeParam(r.url, 'before'),
            limit: intParam(r.url, 'limit', 50, 1, 500)!,
            search: searchParam(r),
            // "My patients" (a doctor's own) or every conversation this person may read.
            mine: choiceParam(r.url, 'scope', SCOPES, 'all') === 'mine',
        };
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => listThreads(tx, ctx, r.requestId, q)));
    }],

    ['GET', /^\/v1\/unread$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, async (tx) => ({ ...(await unreadCount(tx)), appointments: await appointmentCounts(tx, ctx) })));
    }],

    ['POST', /^\/v1\/threads$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req);
        const input = {
            listingId: uuidField(body, 'listingId'),
            displayName: nameField(body, 'displayName', 1, 120),
            body: textField(body, 'body', 1, MAX_MESSAGE),
            clientId: uuidField(body, 'clientId'),
            aboutDoctorId: optionalUuidField(body, 'aboutDoctorId'),
            // A first message has nobody on the care team to ask for, and is never a team note.
            teamOnly: false,
            mentions: [] as string[],
        };
        if (input.aboutDoctorId === input.listingId) throw invalid('aboutDoctorId');
        // Writing to your own listing as a patient would mix up the two sides of the thread.
        // That includes a doctor at the clinic: they would read the team's notes about themself.
        if (ctx.providerIds.includes(input.listingId) || ctx.doctorLinks.includes(`${input.listingId}:${input.listingId}`)
            || doctorClinics(ctx.doctorLinks).includes(input.listingId)) {
            throw new HttpError(400, 'own_listing');
        }
        const listing = await app.listings.check(input.listingId);
        if (listing === 'missing') throw new HttpError(404, 'listing_not_found');
        if (listing === 'not_messageable') throw new HttpError(400, 'not_messageable');
        // "Written from Dr. X's page" must name a doctor who works at this clinic.
        if (input.aboutDoctorId && !(await app.doctors.list(input.listingId)).some((d) => d.doctorId === input.aboutDoctorId)) {
            throw invalid('aboutDoctorId');
        }
        // A first message to a listing alerts it, on its public phone and e-mail if it has set
        // nothing up. So how many listings one account can newly write to in a day is capped.
        // Asked first, with the agreement to the privacy notice: a message that is refused
        // for want of it uses up none of the person's allowance.
        const known = await withContext(app.db, ctx, async (tx) => {
            await requireConsent(tx);
            return (await tx.query(
                'select 1 from messaging.conversations where provider_id = $1 and patient_user_id = messaging.app_user()',
                [input.listingId],
            )).rows.length > 0;
        });
        app.sendLimiter.take(ctx.userId);
        if (!known) app.newThreadLimiter.take(ctx.userId);
        const out = await withContext(app.db, ctx, (tx) => startThread(tx, ctx, r.requestId, input));
        await alertForMessage(app, ctx, r.requestId, out.body.thread.id, out.sent);
        return send(r.res, out.created ? 201 : 200, out.body);
    }],

    ['GET', /^\/v1\/threads\/([^/]+)$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = threadId(r);
        const q = { beforeSeq: intParam(r.url, 'beforeSeq', null, 1, Number.MAX_SAFE_INTEGER), limit: intParam(r.url, 'limit', 50, 1, 200)! };
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => openThread(tx, ctx, r.requestId, id, q)));
    }],

    ['GET', /^\/v1\/threads\/([^/]+)\/messages$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = threadId(r);
        const after = intParam(r.url, 'after', null, 0, Number.MAX_SAFE_INTEGER);
        if (after === null) throw invalid('after');
        const eventsAfter = intParam(r.url, 'eventsAfter', null, 0, Number.MAX_SAFE_INTEGER);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => messagesSince(tx, ctx, r.requestId, id, after, app.presence, eventsAfter)));
    }],

    ['POST', /^\/v1\/threads\/([^/]+)\/messages$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = threadId(r);
        const body = await readJson(r.req);
        const input = {
            body: textField(body, 'body', 1, MAX_MESSAGE), clientId: uuidField(body, 'clientId'), aboutDoctorId: null,
            teamOnly: teamOnlyField(body), mentions: mentionsField(body),
        };
        app.sendLimiter.take(ctx.userId);
        // A doctor named who no longer works at the clinic (still on the care team: leaving in
        // Supabase changes nothing here) is left out, so the message waits on, and alerts, those
        // who can answer: the front desk when nobody named is left.
        // Anyone else named who isn't in the conversation is still refused by the database (400).
        if (input.mentions.length > 0) {
            const place = (await withContext(app.db, ctx, (tx) => tx.query<{ provider_id: string; team: string[] }>(
                `select c.provider_id, coalesce(array_agg(t.practitioner_id::text) filter (where t.removed_at is null), '{}') as team
                   from messaging.conversations c left join messaging.care_team t on t.conversation_id = c.id
                  where c.id = $1 group by c.provider_id`, [id]))).rows[0];
            const onTeam = new Set(place?.team ?? []);
            if (place && input.mentions.some((m) => onTeam.has(m))) {
                // If Supabase can't say who works there, nobody is dropped: the database still checks
                // the mentions, and a clinic's ask is never lost without the writer knowing.
                const here = await app.doctors.list(place.provider_id).then((ds) => new Set(ds.map((d) => d.doctorId)), () => null);
                if (here) input.mentions = input.mentions.filter((m) => !onTeam.has(m) || here.has(m));
            }
        }
        const out = await withContext(app.db, ctx, (tx) => sendMessage(tx, ctx, r.requestId, id, input));
        app.presence.stoppedTyping(id, ctx.userId);
        // Whoever it is for is told that something is waiting (never what), unless they are looking at it.
        await alertForMessage(app, ctx, r.requestId, id, out.sent);
        return send(r.res, out.sent.duplicate ? 200 : 201, out.body);
    }],

    ['POST', /^\/v1\/threads\/([^/]+)\/read$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = threadId(r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => markRead(tx, ctx, r.requestId, id)));
    }],
    ['POST', /^\/v1\/threads\/([^/]+)\/typing$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = threadId(r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => noteTyping(tx, ctx, id, app.presence)));
    }],

    ['POST', /^\/v1\/threads\/([^/]+)\/care-team$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = threadId(r);
        const doctorId = uuidField(await readJson(r.req), 'doctorId');
        // The doctor must work at this conversation's clinic. Links live in Supabase, so the
        // database can't check this one; the API does, before adding them. A doctor taking the
        // patient themself carries their own link in the request.
        const place = await withContext(app.db, ctx, (tx) => threadPlace(tx, id));
        if (doctorId === place.clinicId) throw invalid('doctorId');
        const self = ctx.doctorLinks.includes(`${place.clinicId}:${doctorId}`);
        if (!self && !(await app.doctors.list(place.clinicId)).some((d) => d.doctorId === doctorId)) throw new HttpError(400, 'doctor_not_at_clinic');
        const out = await withContext(app.db, ctx, (tx) => addDoctor(tx, ctx, r.requestId, id, doctorId));
        // The doctor is told they were added to a patient (not when they already were, nor when they took it themself).
        if (out.result !== 'already' && !self) await queueAlert(app, ctx, r.requestId, id, 'connected', doctorId);
        return send(r.res, 200, out);
    }],

    ['POST', /^\/v1\/threads\/([^/]+)\/care-team\/remove$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = threadId(r);
        const doctorId = uuidField(await readJson(r.req), 'doctorId');
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => removeDoctor(tx, ctx, r.requestId, id, doctorId)));
    }],

    ['POST', /^\/v1\/messages\/([^/]+)\/take-back$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r, 0);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => takeBack(tx, ctx, r.requestId, id)));
    }],

    ['POST', /^\/v1\/threads\/([^/]+)\/status$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = threadId(r);
        const body = await readJson(r.req);
        const status = body.status;
        if (typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) throw invalid('status');
        // Closing says why: care finished, or not a good fit. Reopening takes no reason.
        const reason = body.reason === undefined || body.reason === null ? null : body.reason;
        if (reason !== null && (typeof reason !== 'string' || !(CLOSE_REASONS as readonly string[]).includes(reason))) throw invalid('reason');
        return send(r.res, 200, await withContext(app.db, ctx, (tx) =>
            setStatus(tx, ctx, r.requestId, id, status as (typeof STATUSES)[number], reason as (typeof CLOSE_REASONS)[number] | null)));
    }],

    ['POST', /^\/v1\/threads\/([^/]+)\/asks\/done$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = threadId(r);
        // Whose ask: the listing itself for its front desk, or a doctor's listing.
        const listingId = uuidField(await readJson(r.req), 'listingId');
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => markAsksDone(tx, ctx, r.requestId, id, listingId)));
    }],

    ['POST', /^\/v1\/messages\/([^/]+)\/flag$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r, 0);
        const urgent = (await readJson(r.req)).urgent;
        if (typeof urgent !== 'boolean') throw invalid('urgent');
        const out = await withContext(app.db, ctx, (tx) => flagMessage(tx, ctx, r.requestId, id, urgent));
        // A new flag tells the clinic's urgent contacts at once (never what the message says).
        if (out.changed && urgent) await queueAlert(app, ctx, r.requestId, out.conversationId, 'urgent', out.listingId);
        return send(r.res, 200, out.body);
    }],

    ['POST', /^\/v1\/threads\/([^/]+)\/urgent\/resolve$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = threadId(r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => resolveUrgent(tx, ctx, r.requestId, id)));
    }],

    ['GET', /^\/v1\/listings\/([^/]+)\/doctors$/, async (app, r) => {
        await signedIn(app, r);
        return send(r.res, 200, { doctors: await app.doctors.list(pathId(r)) });
    }],

    ['GET', /^\/v1\/listings\/([^/]+)\/patients$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const q = {
            listingId: pathId(r, 0),
            filter: choiceParam(r.url, 'filter', PATIENT_FILTERS, 'all'),
            sort: choiceParam(r.url, 'sort', PATIENT_SORTS, 'recent'),
            search: searchParam(r),
            limit: intParam(r.url, 'limit', 25, 1, 200)!,
            offset: intParam(r.url, 'offset', 0, 0, 1_000_000)!,
            mine: choiceParam(r.url, 'scope', SCOPES, 'all') === 'mine',
        };
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => listPatients(tx, ctx, r.requestId, q)));
    }],

    ['GET', /^\/v1\/listings\/([^/]+)\/patients\/([^/]+)$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const listingId = pathId(r, 0);
        const patientId = pathId(r, 1);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => patientOverview(tx, ctx, r.requestId, listingId, patientId)));
    }],
    ['GET', /^\/v1\/listings\/([^/]+)\/patients\/([^/]+)\/summary$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const listingId = pathId(r, 0);
        const patientId = pathId(r, 1);
        const history = choiceParam(r.url, 'history', ['true', 'false'] as const, 'false') === 'true';
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => readSummary(tx, ctx, r.requestId, listingId, patientId, history)));
    }],

    ['POST', /^\/v1\/listings\/([^/]+)\/patients\/([^/]+)\/summary\/entries$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const listingId = pathId(r, 0);
        const patientId = pathId(r, 1);
        const entries = parseEntries(await readJson(r.req));
        return send(r.res, 201, await withContext(app.db, ctx, (tx) => addEntries(tx, ctx, r.requestId, listingId, patientId, entries)));
    }],

    ['POST', /^\/v1\/summary\/entries\/([^/]+)\/check$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const entryId = pathId(r, 0);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => checkEntry(tx, ctx, r.requestId, entryId)));
    }],

    // Appointments (ADR 0025): on their own, no conversation needed.
    ['GET', /^\/v1\/me\/appointments$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => myAppointments(tx, r.requestId)));
    }],
    // For a clinic's public page, before anyone signs in: which of up to 20 listings take requests. Nothing else about them.
    ['GET', /^\/v1\/booking\/open$/, async (app, r) => {
        const ids = [...new Set((r.url.searchParams.get('ids') ?? '').toLowerCase().split(','))];
        if (ids.length > 20 || !ids.every(isUuid)) throw invalid('ids');
        return send(r.res, 200, { open: await openForBooking(app.db, ids) });
    }],
    ['GET', /^\/v1\/listings\/([^/]+)\/booking$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const { id, place, doctors } = await claimedOnly(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => bookingInfo(tx, ctx, id, place, doctors)));
    }],
    ['GET', /^\/v1\/listings\/([^/]+)\/booking\/times$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const month = r.url.searchParams.get('month') ?? '';
        if (!isDay(`${month}-01`)) throw invalid('month');
        const typeId = uuidParam(r.url, 'type');
        if (!typeId) throw invalid('type');
        const q = { typeId, calendar: uuidParam(r.url, 'calendar'), month, except: uuidParam(r.url, 'moves') };
        const { id, place, doctors } = await claimedOnly(app, r);
        const google = await busyIn(app, ctx, { id, zone: place.timeZone, doctors }, [Date.parse(`${month}-02T12:00:00Z`)], q.calendar ? { refs: [q.calendar] } : { typeId });
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => monthTimes(tx, id, place, doctors, q, google.taken)));
    }],
    ['GET', /^\/v1\/listings\/([^/]+)\/booking\/settings$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const { id, place, doctors } = await bookable(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => readSettings(tx, ctx, id, place, doctors)));
    }],
    ['POST', /^\/v1\/listings\/([^/]+)\/booking\/settings$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req, MAX_SETTINGS_BYTES);
        const { id, place, doctors } = await bookable(app, r);
        const saved = await withContext(app.db, ctx, (tx) => saveSettings(tx, ctx, r.requestId, id, place, doctors, body));
        forgetOpen(app.db);
        return send(r.res, 200, saved);
    }],
    ['GET', /^\/v1\/listings\/([^/]+)\/appointments$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r);
        const patientId = uuidParam(r.url, 'patient');
        if (!runsAppointments(ctx, id)) throw forbidden('not_yours');
        const { place, doctors } = await hoursAndDoctors(app, id);
        const out = await withContext(app.db, ctx, (tx) => clinicAppointments(tx, ctx, r.requestId, id, place, doctors, patientId));
        // Busy in Google is told, never decided on: the clinic may have put this same patient there.
        const google = await busyIn(app, ctx, { id, zone: place.timeZone, doctors }, out.requests.flatMap((q) => q.times.map((t) => Date.parse(t))), { refs: out.requests.flatMap((q) => q.choices.map((c) => c.ref)) });
        return send(r.res, 200, {
            ...out, googleCalendar: google.state,
            requests: out.requests.map((q) => ({ ...q, googleBusy: busyAt(google, q.times, q.choices.map((c) => c.ref), q.minutes) })),
        });
    }],
    // The rest of one person's day: their hours, when they are busy in Google Calendar, and what is free.
    ['GET', /^\/v1\/listings\/([^/]+)\/appointments\/day$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r);
        const [calendar, day] = [uuidParam(r.url, 'calendar'), r.url.searchParams.get('day')];
        if (!calendar) throw invalid('calendar');
        // As far as anything can be booked, and a day back for a clock that is a little off.
        const today = dayIn(Date.now(), 'UTC');
        if (!isDay(day) || day < addDays(today, -2) || day > addMonths(today, 13)) throw invalid('day');
        if (!runsAppointments(ctx, id)) throw forbidden('not_yours');
        const { place, doctors } = await hoursAndDoctors(app, id);
        const google = await busyIn(app, ctx, { id, zone: place.timeZone, doctors }, [Date.parse(`${day}T18:00:00Z`)], { refs: [calendar] });
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => clinicDay(tx, ctx, id, place, doctors, { calendar, day }, google)));
    }],
    // The clinic's Google Calendar (ADR 0026): connected and matched by whoever keeps its settings.
    ['GET', /^\/v1\/listings\/([^/]+)\/google-calendar$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await readConnection(await calendarAsker(app, r, ctx)));
    }],
    ['POST', /^\/v1\/listings\/([^/]+)\/google-calendar\/connect$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await startConnecting(await calendarAsker(app, r, ctx)));
    }],
    ['POST', /^\/v1\/google-calendar\/finish$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req);
        const [state, code] = [textField(body, 'state', 20, 4096), textField(body, 'code', 1, 2048)];
        if (!app.calendars) throw new HttpError(404, 'google_off');
        const { holder, verifier } = returning(app.calendars, ctx, state);
        return send(r.res, 200, await finishConnecting(holder.own ? doctorAsker(app, r, ctx, holder.id) : await calendarAsker(app, r, ctx, holder.id), code, verifier));
    }],
    ['POST', /^\/v1\/listings\/([^/]+)\/google-calendar\/match$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req);
        const googleId = body.googleId === null ? null : textField(body, 'googleId', 1, 320);
        return send(r.res, 200, await matchCalendar(await calendarAsker(app, r, ctx), uuidField(body, 'ref'), googleId));
    }],
    ['POST', /^\/v1\/listings\/([^/]+)\/google-calendar\/disconnect$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const asker = await calendarAsker(app, r, ctx);
        await disconnect(asker);
        return send(r.res, 200, await readConnection(asker));
    }],
    // A doctor's own, used at every clinic they take appointments at.
    ['GET', /^\/v1\/doctors\/([^/]+)\/google-calendar$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await readOwn(doctorAsker(app, r, ctx)));
    }],
    ['POST', /^\/v1\/doctors\/([^/]+)\/google-calendar\/connect$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await startConnecting(doctorAsker(app, r, ctx)));
    }],
    ['POST', /^\/v1\/doctors\/([^/]+)\/google-calendar\/choose$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req);
        if (typeof body.on !== 'boolean') throw invalid('on');
        return send(r.res, 200, await chooseOwn(doctorAsker(app, r, ctx), textField(body, 'googleId', 1, 320), body.on));
    }],
    ['POST', /^\/v1\/doctors\/([^/]+)\/google-calendar\/disconnect$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const asker = doctorAsker(app, r, ctx);
        await disconnect(asker);
        return send(r.res, 200, await readOwn(asker));
    }],
    ['POST', /^\/v1\/listings\/([^/]+)\/appointments$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req);
        const input = {
            typeId: uuidField(body, 'typeId'),
            calendar: optionalUuidField(body, 'calendar'),
            times: timesField(body),
            movesId: optionalUuidField(body, 'movesId'),
            displayName: nameField(body, 'displayName', 1, 120),
            clientId: uuidField(body, 'clientId'),
        };
        const { id, place, doctors } = await claimedOnly(app, r);
        if (runsAppointments(ctx, id)) throw new HttpError(400, 'own_listing');
        // Asked first, so a request refused for want of the agreement uses up none of the person's allowance.
        await withContext(app.db, ctx, (tx) => requireBookingConsent(tx));
        app.askLimiter.take(ctx.userId);
        const google = await busyIn(app, ctx, { id, zone: place.timeZone, doctors }, input.times.map((t) => Date.parse(t)), { ...(input.calendar ? { refs: [input.calendar] } : { typeId: input.typeId }), deciding: true });
        const out = await withContext(app.db, ctx, (tx) => askAppointment(tx, ctx, r.requestId, id, place, doctors, input, google.taken));
        if (out.created) await queueAppointmentAlert(app, ctx, r.requestId, out.appointment.id, true);
        return send(r.res, out.created ? 201 : 200, { appointment: out.appointment });
    }],
    ['POST', /^\/v1\/appointments\/([^/]+)\/confirm$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r);
        const body = await readJson(r.req);
        const [time] = timesField({ times: [body.time] });
        const calendar = optionalUuidField(body, 'calendar');
        const listingId = await withContext(app.db, ctx, (tx) => openChoiceAt(tx, ctx, id));
        const at = listingId ? { id: listingId, ...await hoursAndDoctors(app, listingId) } : null;
        // Nobody named: somebody not busy in Google Calendar first.
        const google = at && !calendar ? await busyIn(app, ctx, { id: at.id, zone: at.place.timeZone, doctors: at.doctors }, [Date.parse(time!)]) : NO_CALENDAR;
        const out = await withContext(app.db, ctx, (tx) => confirmAppointment(tx, ctx, r.requestId, id, time!, calendar, at, google.taken));
        if (out.changed) {
            await queueAppointmentAlert(app, ctx, r.requestId, id, false);
            await queueDoctorAlert(app, ctx, r.requestId, id);
            // It took the place of one that may have been with somebody else: they are free then again.
            if (out.appointment.moves) await queueDoctorAlert(app, ctx, r.requestId, out.appointment.moves.id);
        }
        return send(r.res, 200, { appointment: out.appointment });
    }],
    ['POST', /^\/v1\/appointments\/([^/]+)\/decline$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r);
        const { closeDays = [] } = await readJson(r.req);
        if (!Array.isArray(closeDays) || closeDays.length > 3 || !closeDays.every(isDay)) throw invalid('closeDays');
        const out = await withContext(app.db, ctx, (tx) => declineAppointment(tx, ctx, r.requestId, id, closeDays));
        if (out.changed) await queueAppointmentAlert(app, ctx, r.requestId, id, false);
        return send(r.res, 200, { appointment: out.appointment });
    }],
    ['POST', /^\/v1\/appointments\/([^/]+)\/cancel$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r);
        const out = await withContext(app.db, ctx, (tx) => cancelAppointment(tx, ctx, r.requestId, id));
        // A request taken back before it was answered needs no alert: it just leaves the clinic's list.
        if (out.changed && out.appointment.startsAt) {
            await queueAppointmentAlert(app, ctx, r.requestId, id, out.appointment.cancelledBy === 'patient');
            await queueDoctorAlert(app, ctx, r.requestId, id);
        }
        return send(r.res, 200, { appointment: out.appointment });
    }],

    // Every alert and its result, for the site's Admin page: only for MedSociety's admins, as Supabase
    // says at this moment. It shows no conversation, patient or address (0004_team_alerts.sql).
    ['GET', /^\/v1\/team\/alerts$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        if (!(await app.resolver.isAdmin?.(r.req.headers.authorization))) throw forbidden('not_admin');
        const show = choiceParam(r.url, 'show', TEAM_ALERT_VIEWS, 'all');
        const before = uuidParam(r.url, 'before');
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => readTeamAlerts(tx, ctx, r.requestId, show, before, app.sender ?? null)));
    }],

    ['GET', /^\/v1\/listings\/([^/]+)\/alerts$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const listingId = pathId(r, 0);
        // The listing's own phone and e-mail are shown to the people who keep its alert contacts.
        const onListing = ctx.providerIds.includes(listingId) || ctx.doctorLinks.some((l) => l.split(':')[1] === listingId)
            ? (await app.listings.contacts(listingId)) ?? [] : [];
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => readAlerts(tx, ctx, r.requestId, listingId, onListing, app.sender ?? null)));
    }],

    ['POST', /^\/v1\/listings\/([^/]+)\/alert-contacts$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const listingId = pathId(r, 0);
        const body = await readJson(r.req);
        const channel = body.channel;
        if (typeof channel !== 'string' || !(CHANNELS as readonly string[]).includes(channel)) throw invalid('channel');
        const input = {
            channel: channel as (typeof CHANNELS)[number],
            value: cleanContact(channel as (typeof CHANNELS)[number], textField(body, 'value', 3, 254)),
            label: body.label === undefined || body.label === null || body.label === '' ? null : nameField(body, 'label', 1, 60),
        };
        return send(r.res, 201, await withContext(app.db, ctx, (tx) => addContact(tx, ctx, r.requestId, listingId, input)));
    }],

    ['POST', /^\/v1\/alert-contacts\/([^/]+)\/urgent$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r, 0);
        const urgent = (await readJson(r.req)).urgent;
        if (typeof urgent !== 'boolean') throw invalid('urgent');
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => setContactUrgent(tx, ctx, r.requestId, id, urgent)));
    }],

    ['POST', /^\/v1\/alert-contacts\/([^/]+)\/remove$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r, 0);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => removeContact(tx, ctx, r.requestId, id)));
    }],
];

const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Record a refused request (403 or 404) in the audit log: who asked, for what kind of
 * thing, and which conversation, listing, doctor or patient, so guessing ids and browsing where
 * one shouldn't leave a trace. Never lets the record itself change the answer.
 */
async function recordRefusal(app: App, req: IncomingMessage, path: string, status: number, requestId: string): Promise<void> {
    try {
        const ctx = await app.resolver.resolve(req.headers.authorization);
        const ids = (path.match(UUIDS) ?? []).map((id) => id.toLowerCase());
        const target = path.startsWith('/v1/threads/') ? { conversationId: ids[0] }
            : path.startsWith('/v1/messages/') ? { messageId: ids[0] }
            : path.startsWith('/v1/appointments/') ? { appointmentId: ids[0] }
            : path.startsWith('/v1/doctors/') ? { providerId: ids[0] }
            : path.startsWith('/v1/listings/') ? { providerId: ids[0], patientUserId: ids[1] } : {};
        const detail = `${req.method} ${path.replace(UUIDS, ':id')} ${status}`.slice(0, 120);
        await withContext(app.db, ctx, (tx) => audit(tx, ctx, requestId, 'access.refused', { ...target, detail }));
    } catch {
        // Not signed in, or the database is away: there is nobody to record, or nowhere to.
    }
}

export function createApp(app: App) {
    const full = {
        ...app,
        sendLimiter: app.sendLimiter ?? rateLimiter(30, 60_000),
        newThreadLimiter: app.newThreadLimiter ?? rateLimiter(10, 24 * 3_600_000),
        askLimiter: app.askLimiter ?? rateLimiter(20, 24 * 3_600_000),
        writeLimiter: app.writeLimiter ?? rateLimiter(240, 60_000),
        readLimiter: app.readLimiter ?? rateLimiter(600, 60_000),
        exportLimiter: app.exportLimiter ?? rateLimiter(5, 3_600_000),
        presence: app.presence ?? createPresence(),
    };
    // Requests in progress per sign-in (a hash of the token, never the token): over the limit is 429.
    const inFlight = new Map<string, number>();
    const maxInFlight = app.maxInFlight ?? 8;
    // Nothing a request does may escape this handler: an error left unhandled would end the
    // process, and with it every request in flight. The last resort answers 500.
    return createServer((req, res) => {
        handle(req, res).catch((err: unknown) => {
            console.error('[messaging] request failed outside its handler:', err instanceof Error ? err.message : 'unknown error');
            if (!res.headersSent) send(res, 500, { error: 'internal' });
            else res.destroy();
        });
    });

    async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const started = Date.now();
        const requestId = randomUUID();
        res.setHeader('x-request-id', requestId);
        // A request target that isn't an address (e.g. "//a:b") is answered, never thrown.
        const url = requestUrl(req);
        if (full.localOnly && !LOCAL_HOSTS.has(hostOf(req))) {
            const refused = send(res, 403, { error: 'local_only' });
            console.log(`[messaging] ${requestId} ${req.method} refused: not addressed to this computer ${refused}`);
            return;
        }
        if (cors(full, req, res)) {
            console.log(`[messaging] ${requestId} OPTIONS ${loggedPath(url?.pathname ?? '?')} ${res.statusCode}`);
            return;
        }
        if (!url) {
            const bad = send(res, 400, { error: 'bad_request' });
            console.log(`[messaging] ${requestId} ${req.method} unreadable address ${bad}`);
            return;
        }
        const path = url.pathname.replace(/^\/messaging-api(?=\/)/, '');
        // Paused (pause.sh): nothing is read or written, and the site shows messages as
        // temporarily unavailable. Health says so too, so the site and status.sh can tell.
        if (full.paused) {
            const paused = send(res, 503, { error: 'paused' });
            console.log(`[messaging] ${requestId} ${req.method} ${loggedPath(url.pathname)} ${paused} paused`);
            return;
        }
        let status = 500;
        // Keyed by the token itself, however "Bearer" is written, so one sign-in is one count.
        const token = /^Bearer\s+(\S{1,4096})$/i.exec(req.headers.authorization ?? '')?.[1];
        const who = token ? createHash('sha256').update(token).digest('hex') : null;
        if (who && (inFlight.get(who) ?? 0) >= maxInFlight) {
            const busy = send(res, 429, { error: 'rate_limited', retryAfter: 1 }, { 'retry-after': '1' });
            console.log(`[messaging] ${requestId} ${req.method} ${loggedPath(url.pathname)} ${busy} too many at once`);
            return;
        }
        if (who) inFlight.set(who, (inFlight.get(who) ?? 0) + 1);
        try {
            let handled = false;
            for (const [method, pattern, handler] of routes) {
                const m = pattern.exec(path);
                if (!m || method !== req.method) continue;
                handled = true;
                status = await handler(full, { req, res, url, params: m.slice(1), requestId });
                break;
            }
            if (!handled) throw notFound();
        } catch (err) {
            if (err instanceof HttpError) {
                // Someone signed in asked for something they may not have, or that isn't there:
                // that is worth a record of its own (the request's own work was rolled back),
                // written before the answer goes out so it is there by the time they see it.
                if ((err.status === 403 || err.status === 404) && routes.some(([method, pattern]) => method === req.method && pattern.test(path))) {
                    await recordRefusal(full, req, path, err.status, requestId);
                }
                // Which service was slow or down, and for how long: the answer itself never says.
                if (err.status === 503) console.error(`[messaging] ${requestId} unavailable: ${err.message}`);
                status = send(res, err.status, { error: err.code, ...err.extra }, err.headers);
            } else {
                console.error(`[messaging] ${requestId} failed:`, err instanceof Error ? err.message : 'unknown error');
                status = send(res, 500, { error: 'internal' });
            }
        } finally {
            if (who) {
                const n = (inFlight.get(who) ?? 1) - 1;
                if (n > 0) inFlight.set(who, n); else inFlight.delete(who);
            }
        }
        console.log(`[messaging] ${requestId} ${req.method} ${loggedPath(url.pathname)} ${status} ${Date.now() - started}ms`);
    }
}

if (import.meta.url === `file://${process.argv[1]}`) {
    // Local runs: the API's own settings file first.
    loadLocalEnv('.env.local');
    // From the site's own file: the two GHL values, and Supabase's address and public key (the
    // ones the site itself uses), so a local run checks the same sign-ins. Never the service key.
    loadLocalEnv('../../.env.local', ['GHL_PIT_MEDSOCIETY', 'GHL_LOCATION_MEDSOCIETY', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']);
    const config = loadConfig();
    // Development: roles lent to test accounts on this computer (dev-roles.json; none without it).
    let devRoles: DevRoles = new Map();
    if (config.dev && existsSync('dev-roles.json')) devRoles = parseDevRoles(JSON.parse(readFileSync('dev-roles.json', 'utf8')));
    const db = createDb(config.databaseUrl, config.database);
    const supabase = { url: config.supabaseUrl!, anonKey: config.supabaseAnonKey! };
    const signIns = supabaseResolver(supabase);
    createApp({
        db,
        resolver: config.demo ? demoResolver() : config.dev ? withDevRoles(signIns, devRoles) : signIns,
        listings: config.demo ? demoListings() : supabaseListings(supabase),
        doctors: config.demo ? demoDoctors() : supabaseDoctors(supabase),
        demo: config.demo,
        allowedOrigins: config.allowedOrigins,
        paused: config.paused,
        localOnly: config.demo || config.dev,
        calendars: config.google ? {
            key: config.google.key,
            source: config.google.client ? googleCalendar({ ...config.google.client, returnUrl: config.google.returnUrl }) : demoCalendar(config.google.returnUrl),
        } : null,
        sender: config.alerts ? ghlSender({
            token: config.alerts.ghlToken, locationId: config.alerts.ghlLocation, siteUrl: config.alerts.siteUrl, demo: config.demo || config.dev,
            testEmail: config.alerts.testEmail, testPhone: config.alerts.testPhone, teamEmail: config.alerts.teamEmail, whatsappTemplate: config.alerts.whatsappTemplate,
        }) : null,
    }).listen(config.port, config.host, () => {
        console.log(`[messaging] API on http://${config.host}:${config.port}${config.demo ? ' (DEMO people, no Supabase)' : ''}`);
        if (config.paused) console.log('[messaging] PAUSED: every request answers 503 paused; the hourly sweeps still run');
        if (config.dev) {
            console.log(`[messaging] DEV: this computer's database, real Supabase sign-ins, alerts only to test recipients; roles lent to ${devRoles.size} account(s) from dev-roles.json`);
        }
        console.log(`[messaging] Google Calendar: ${!config.google ? 'off' : config.google.client ? `busy times from Google, back to ${config.google.returnUrl}` : 'invented calendars'}`);
        // Conversations with no answer from the patient in 30 days close by themselves.
        startSweeps(db);
        // Says only whether alerts are sent and to whom in general, never an address, a number or the token.
        console.log(`[messaging] alerts: ${!config.alerts ? 'recorded, not sent'
            : `sent through GHL${config.alerts.testEmail || config.alerts.testPhone ? ' to the TEST recipient only' : ''}${config.alerts.teamEmail ? '; what is meant for clinics goes to the team' : ''}${config.alerts.whatsappTemplate ? '' : '; phone alerts wait for a WhatsApp template'}`}`);
    });
}
