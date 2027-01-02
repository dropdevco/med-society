// Shared set-up for the self-test files: the invented people and listings from seed.sql,
// and a real API server on a free port in demo mode, with a small helper to call it as
// one of those people.
import type { AddressInfo } from 'node:net';
import { demoResolver, type ContextResolver } from './context.js';
import type { Calendars } from './busy.js';
import type { Db } from './db.js';
import { demoDoctors, type ClinicDoctors } from './doctors.js';
import { demoListings, type ListingDirectory } from './listings.js';
import type { AlertSender } from './alert-sender.js';
import type { RateLimiter } from './limits.js';
import { createLive, type LiveOptions } from './live.js';
import { createWatch } from './presence.js';
import { createApp } from './server.js';

export type Check = (label: string, fn: () => Promise<void> | void) => Promise<void>;

/** People (Supabase user ids in real use). */
export const P = {
    ana: 'b1000000-0000-4000-8000-000000000001',
    luis: 'b1000000-0000-4000-8000-000000000002',
    /** A patient with an account who has never written, nor agreed to the privacy notice. */
    marta: 'b1000000-0000-4000-8000-000000000003',
    desk: 'f1000000-0000-4000-8000-000000000001',
    owner: 'f1000000-0000-4000-8000-000000000002',
    lopez: 'e1000000-0000-4000-8000-000000000001',
    ruiz: 'e1000000-0000-4000-8000-000000000002',
    soto: 'e1000000-0000-4000-8000-000000000003',
    tijuana: 'f1000000-0000-4000-8000-000000000003',
};
/** Listings (clinics and doctors). */
export const L = {
    juarez: 'c1000000-0000-4000-8000-000000000001',
    tijuana: 'c1000000-0000-4000-8000-000000000002',
    lopez: 'd1000000-0000-4000-8000-000000000001',
    ruiz: 'd1000000-0000-4000-8000-000000000002',
    soto: 'd1000000-0000-4000-8000-000000000003',
};

/** Start the API on a free port; `call(method, path, who?, body?)` asks it as that person. */
export async function startApp(db: Db, opts: { holdMs?: number; live?: LiveOptions; sender?: AlertSender; newThreadLimiter?: RateLimiter; sendLimiter?: RateLimiter; writeLimiter?: RateLimiter; doctors?: ClinicDoctors; resolver?: ContextResolver; exportLimiter?: RateLimiter; askLimiter?: RateLimiter; listings?: ListingDirectory; maxInFlight?: number; calendars?: Calendars } = {}) {
    const live = createLive(db, opts.live);
    const server = createApp({
        db, resolver: opts.resolver ?? demoResolver(), listings: opts.listings ?? demoListings(), doctors: opts.doctors ?? demoDoctors(), demo: true,
        watch: createWatch(db, opts.holdMs ?? 50), live, sender: opts.sender, sendInline: true, newThreadLimiter: opts.newThreadLimiter,
        sendLimiter: opts.sendLimiter, writeLimiter: opts.writeLimiter, exportLimiter: opts.exportLimiter, askLimiter: opts.askLimiter, maxInFlight: opts.maxInFlight, calendars: opts.calendars,
    });
    server.listen(0, '127.0.0.1');
    await new Promise((ok) => server.once('listening', ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = async (method: string, path: string, who?: string, body?: unknown, headers: Record<string, string> = {}) => {
        const res = await fetch(base + path, {
            method,
            headers: {
                ...(who ? { authorization: `Bearer demo:${who}` } : {}),
                ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
                ...headers,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return { status: res.status, json: (await res.json()) as any };
    };
    /** The clinic's patients list, as that person. */
    const patients = (listing: string, who?: string, query = '') => call('GET', `/v1/listings/${listing}/patients${query}`, who);
    return { base, call, patients, close: () => { live.close(); server.close(); } };
}

/** Who may answer an ask for each listing in the invented clinic at Juárez (the person asked). */
const askedPerson: Record<string, string> = { [L.juarez]: P.desk, [L.ruiz]: P.ruiz, [L.lopez]: P.lopez, [L.soto]: P.soto };

/** End every open ask in a conversation, each as the person asked (asks end only when marked done). */
export async function endAsks(call: (method: string, path: string, who?: string, body?: unknown) => Promise<{ status: number; json: any }>, threadId: string, seer: string): Promise<void> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const asked = (await call('GET', `/v1/threads/${threadId}`, seer)).json.thread.askedOf as { listingId: string }[];
    for (const a of asked) {
        const who = askedPerson[a.listingId];
        if (who) await call('POST', `/v1/threads/${threadId}/asks/done`, who, { listingId: a.listingId });
    }
}
