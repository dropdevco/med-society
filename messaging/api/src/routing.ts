// What every endpoint shares: what the server is made of (App), how a request reaches its handler,
// and the first things each handler does. The endpoints are in server.ts and appointment-routes.ts.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AlertSender } from './alert-sender.js';
import type { Calendars } from './busy.js';
import { isUuid, type ContextResolver, type RequestContext } from './context.js';
import type { Db } from './db.js';
import type { ClinicDoctors } from './doctors.js';
import { HttpError, invalid, notFound } from './errors.js';
import type { RateLimiter } from './limits.js';
import type { ListingDirectory } from './listings.js';
import type { Live } from './live.js';
import type { Watch } from './presence.js';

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
    /** Holds an alert back while whom it is for looks at the conversation (a new one unless given). */
    watch?: Watch;
    /** The open tabs connected to this server (a new one unless given). */
    live?: Live;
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

export interface Request {
    req: IncomingMessage;
    res: ServerResponse;
    url: URL;
    params: string[];
    requestId: string;
}

export type Handler = (app: App & { sendLimiter: RateLimiter; newThreadLimiter: RateLimiter; askLimiter: RateLimiter; writeLimiter: RateLimiter; readLimiter: RateLimiter; exportLimiter: RateLimiter; watch: Watch; live: Live }, r: Request) => Promise<number>;

export type Route = [method: string, pattern: RegExp, handler: Handler];

export function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): number {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
    return status;
}

export async function signedIn(app: App & { writeLimiter?: RateLimiter; readLimiter?: RateLimiter }, r: Request): Promise<RequestContext> {
    const ctx = await app.resolver.resolve(r.req.headers.authorization);
    // A ceiling on changes of any kind, and a higher one on reads, so one account can't flood the system.
    if (r.req.method === 'POST') app.writeLimiter?.take(ctx.userId);
    else app.readLimiter?.take(ctx.userId);
    return ctx;
}

/** The n-th id in the path; anything that is not a UUID cannot exist. */
export function pathId(r: Request, n = 0): string {
    const id = r.params[n];
    if (!isUuid(id)) throw notFound();
    return id.toLowerCase();
}
/** Refuses a listing that isn't there, or that takes neither messages nor appointments (a hotel). */
export async function mustTakeMessages(app: App, id: string): Promise<void> {
    const listing = await app.listings.check(id);
    if (listing === 'missing') throw new HttpError(404, 'listing_not_found');
    if (listing === 'not_messageable') throw new HttpError(400, 'not_messageable');
}

/**
 * A search by part of a patient's name, 1 to 100 characters after trimming; absent or blank
 * is no search. The site sends it in the X-Search header (URL-encoded), so a name never
 * sits in an address that a proxy or a server in front of the API might log; ?q= also works.
 */
export function searchParam(r: Request): string | null {
    const header = r.req.headers['x-search'];
    let fromHeader = '';
    try { fromHeader = typeof header === 'string' ? decodeURIComponent(header) : ''; } catch { throw invalid('q'); }
    const raw = (fromHeader || r.url.searchParams.get('q') || '').trim();
    if (!raw) return null;
    if ([...raw].length > 100) throw invalid('q');
    return raw;
}
