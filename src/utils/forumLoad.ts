/**
 * Reading one forum question and its replies, with a failed read kept apart from
 * an answer of "nothing there".
 *
 * Before, a failed read (weak signal at the border, offline, the database
 * throttling or erroring) looked the same as no data: the question read
 * "This post isn't available", and its replies read "Waiting for a doctor's
 * answer" on a question a doctor had answered. A patient who opened the link in
 * "a doctor answered your question" (api/forum-notify.ts) at the wrong moment
 * was told the opposite of the truth, with no way to try again.
 *
 * The readers are passed in so scripts/forum-load-selftest.ts can run these
 * with the same supabase-js answers the page gets; ForumThreadPage passes the
 * real ones from src/lib/forum.ts.
 */

/** A supabase-js answer: `error` set when the read failed, `data` null when there was nothing. */
export interface ReadResult<T> { data: T | null; error: unknown }

export type ThreadLoad<T> =
    | { state: 'found'; thread: T }
    /** The database answered: no such question, an id that is not a uuid (22P02), or it belongs to the other forum (a wrong link). */
    | { state: 'missing' }
    /** The read failed; the question may well exist. Offer Try again, never "not available". */
    | { state: 'failed' };

export async function loadThread<T extends { forum: string }>(
    id: string,
    forum: string,
    read: (id: string) => Promise<ReadResult<T>>,
): Promise<ThreadLoad<T>> {
    try {
        const { data, error } = await read(id);
        // forum_threads.id is a uuid: an id that is not one (`/q-…/abc`, a
        // link cut short by an e-mail client, a mistyped address) is rejected
        // by Postgres with 22P02 before any row is looked at. That is an
        // answer, not a failure: no question can have that id, and retrying
        // never helps. Same rule as src/utils/directoryFallback.ts.
        if (error && isNotAUuidError(error)) return { state: 'missing' };
        if (error) return { state: 'failed' };
        // A thread from the other forum under this URL is a wrong link,
        // not a page to render with the wrong rules.
        if (!data || data.forum !== forum) return { state: 'missing' };
        return { state: 'found', thread: data };
    } catch {
        return { state: 'failed' };
    }
}

/** Postgres `invalid_text_representation` (22P02), as PostgREST passes it on: the id is not a uuid. */
function isNotAUuidError(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '22P02';
}

/** The question's replies, or null when they could not be read (never an empty list in its place). */
export async function loadReplies<T, R>(
    thread: T,
    read: (thread: T) => Promise<ReadResult<R[]>>,
): Promise<R[] | null> {
    try {
        const { data, error } = await read(thread);
        if (error || !data) return null;
        return data;
    } catch {
        return null;
    }
}
