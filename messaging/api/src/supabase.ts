// Reading from Supabase. It can be slow for a few seconds at a time (a page opening sends it a
// dozen requests at once), and one slow answer must not end in "messaging is unavailable": a
// request that gets no answer, or a server error, is asked once more, within a limit for the
// whole question. Reads only: a second try must never do something twice.
import { unavailable } from './errors.js';

/** How long one try may take, body included. */
export const TRY_MS = 5_000;
/** How long one question may take in all, however many requests it needs. The site gives up after 30 s. */
export const QUESTION_MS = 12_000;
const TRIES = 2;
const PAUSE_MS = 200;

export interface AskOptions {
    fetch: typeof fetch;
    headers: Record<string, string>;
    /** When the whole question must be answered (performance.now()), shared by its requests. */
    until: number;
    tryMs?: number;
}

/** When a question starting now must be answered. */
export const deadline = (ms = QUESTION_MS) => performance.now() + ms;

/**
 * GET as JSON. Returns the status with the body (null unless 2xx), so the caller decides what a
 * refusal means; throws 503 `unavailable` when no usable answer came. The reason goes to the
 * log only: the path without its query (which holds ids), never the token.
 */
export async function askSupabase(url: string, opts: AskOptions): Promise<{ status: number; body: unknown }> {
    const started = performance.now();
    let why = 'no time left';
    let tries = 0;
    while (tries < TRIES) {
        const left = opts.until - performance.now();
        if (left <= 0) break;
        tries += 1;
        try {
            // The signal covers the body too: an answer that starts and then stalls is no answer.
            const res = await opts.fetch(url, { headers: opts.headers, signal: AbortSignal.timeout(Math.ceil(Math.min(opts.tryMs ?? TRY_MS, left))) });
            if (res.ok) return { status: res.status, body: await res.json() };
            if (res.status < 500) return { status: res.status, body: null };
            why = `answered ${res.status}`;
        } catch (err) {
            why = err instanceof Error && err.name === 'TimeoutError' ? 'no answer in time'
                : err instanceof SyntaxError ? 'unreadable answer' : 'no connection';
        }
        if (tries < TRIES) await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
    throw unavailable('Supabase', `${new URL(url).pathname}: ${why}, ${tries} tries, ${Math.round(performance.now() - started)}ms`);
}
