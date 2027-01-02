// Who has a conversation open right now, and who on the clinic side is typing in it. Kept in the
// database for seconds (messaging.presence, 0007_live_updates.sql), so every API server sees the same.
// It is not a record of anything. Two uses:
//   - a colleague sees "Sofía is typing…" before answering the same patient twice
//     (clinic side only: the patient is never told who is typing, or that anyone is);
//   - no alert goes out to someone who is looking at the conversation as it happens. On the
//     clinic side "someone" is whom the alert is for: the front desk (the listing) or one
//     doctor, so the front desk looking doesn't keep a doctor from hearing they were asked.
import type { Db, Tx } from './db.js';

export type Side = 'patient' | 'clinic';

/** One conversation open on a live connection (live.ts). `actsFor`: the listings they answer for there. */
export interface Open { thread: string; user: string; side: Side; actsFor: readonly string[] }

/** This person's screen has just asked for the conversation's news: it is in view. */
export async function noteSeen(tx: Tx, conversationId: string, actsFor: readonly string[]): Promise<void> {
    await tx.query('select messaging.note_seen($1, $2::uuid[])', [conversationId, actsFor]);
}
/**
 * What is open on this server's live connections; said again every few seconds while it is, and believed for 25.
 * Closing one is not said: they may have it open on another server. An alert then only waits its few seconds.
 */
export async function noteOpen(db: Db, open: readonly Open[]): Promise<void> {
    await db.query('select messaging.note_open($1::jsonb)', [JSON.stringify(open)]);
}

/** This person, on the clinic side, is typing a reply. */
export async function noteTyping(tx: Tx, conversationId: string, name: string | null): Promise<void> {
    await tx.query('select messaging.note_typing($1, $2)', [conversationId, name]);
}
/** They sent it. */
export async function stoppedTyping(tx: Tx, conversationId: string): Promise<void> {
    await tx.query('select messaging.stopped_typing($1)', [conversationId]);
}
/** The names of the others typing there (null: a colleague with no name on their account); nobody for the patient. */
export async function typingOthers(tx: Tx, conversationId: string): Promise<(string | null)[]> {
    return (await tx.query<{ name: string | null }>('select name from messaging.typing_others($1) as name', [conversationId])).rows.map((r) => r.name);
}

/** How long an alert waits for the screen that seems to have the conversation open: one that is told at once (live.ts), or asks every 4 seconds. */
const HOLD_MS = 6_000;

/**
 * Whether the person an alert is for sees what just happened as it happens. Nobody has it open: no, at once.
 * Somebody seems to: their screen gets a few seconds to ask for the news, which only a tab in view does. A
 * laptop that was closed, or a connection that died, never asks, and the alert goes out after all.
 */
export interface Watch {
    /** The database's clock, right after saving what an alert is about. */
    now(): Promise<string>;
    /** null: nobody there. Otherwise whether they looked since then, once that is known. */
    watching(conversationId: string, side: Side, listingId: string | null, since: string): Promise<{ looked: Promise<boolean> } | null>;
    /** Something still under way for an alert, for settle() to wait for. */
    track(work: Promise<unknown>): void;
    /** The server is stopping: whatever waits is decided now, and what is under way gets done. */
    settle(): Promise<void>;
}

export function createWatch(db: Db, holdMs: number = HOLD_MS): Watch {
    const waiting = new Set<() => void>();
    const working = new Set<Promise<unknown>>();
    return {
        async now() { return (await db.query<{ at: string }>('select clock_timestamp()::text as at')).rows[0]!.at; },
        async watching(conversationId, side, listingId, since) {
            if (!(await db.query<{ open: boolean }>('select messaging.seems_open($1, $2, $3) as open', [conversationId, side, listingId])).rows[0]!.open) return null;
            const looked = new Promise<void>((go) => {
                const done = () => { clearTimeout(timer); waiting.delete(done); go(); };
                const timer = setTimeout(done, holdMs);
                waiting.add(done);
            }).then(async () => (await db.query<{ seen: boolean }>(
                'select messaging.seen_since($1, $2, $3, $4::timestamptz) as seen', [conversationId, side, listingId, since])).rows[0]!.seen);
            return { looked };
        },
        track(work) {
            const kept: Promise<unknown> = work.catch(() => undefined).finally(() => working.delete(kept));
            working.add(kept);
        },
        async settle() {
            while (waiting.size || working.size) {
                for (const done of [...waiting]) done();
                await Promise.all(working);
            }
        },
    };
}
