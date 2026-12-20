// Who has a conversation open right now, and who on the clinic side is typing in it.
// Kept in memory, per API process, for a few seconds at a time: it is not a record of
// anything and is never written down. Two uses:
//   - a colleague sees "Sofía is typing…" before answering the same patient twice
//     (clinic side only: the patient is never told who is typing, or that anyone is);
//   - no alert goes out to someone who is looking at the conversation as it happens. On the
//     clinic side "someone" is whom the alert is for: the front desk (the listing) or one
//     doctor, so the front desk looking doesn't keep a doctor from hearing they were asked.
// Like the rate limit, this counts per process; with several servers it needs a shared home.

export type Side = 'patient' | 'clinic';

export interface Presence {
    /**
     * This person has the conversation open (they just asked for its new messages). `actsFor`:
     * the listings they answer for there (the listing itself for its front desk, their own for a doctor).
     */
    seen(conversationId: string, userId: string, side: Side, actsFor?: readonly string[]): void;
    /** This person, on the clinic side, is typing a reply. */
    typing(conversationId: string, userId: string, name: string | null): void;
    /** They sent it, or stopped. */
    stoppedTyping(conversationId: string, userId: string): void;
    /** The names of the others typing in this conversation (null: a colleague with no name on their account). */
    typingOthers(conversationId: string, userId: string): (string | null)[];
    /** Whether anyone on that side has the conversation open right now; with `listingId`, someone who answers for it. */
    watching(conversationId: string, side: Side, listingId?: string): boolean;
}

/** How long "open" lasts after the last poll (the screen asks every 4 seconds). */
const SEEN_MS = 12_000;
/** How long "typing" lasts after the last keystroke the screen reported (it reports every 3 seconds). */
const TYPING_MS = 8_000;

interface Entry { side: Side; seenAt: number; typingAt: number; name: string | null; actsFor: readonly string[] }

export function createPresence(now: () => number = Date.now): Presence {
    const rooms = new Map<string, Map<string, Entry>>();
    let lastSweep = now();

    const room = (id: string) => {
        let r = rooms.get(id);
        if (!r) { r = new Map(); rooms.set(id, r); }
        return r;
    };
    // Forget what has gone quiet, now and then, so the map holds only what is open.
    const sweep = () => {
        const t = now();
        if (t - lastSweep < 60_000) return;
        lastSweep = t;
        for (const [id, r] of rooms) {
            for (const [user, e] of r) if (t - e.seenAt > SEEN_MS && t - e.typingAt > TYPING_MS) r.delete(user);
            if (r.size === 0) rooms.delete(id);
        }
    };

    return {
        seen(conversationId, userId, side, actsFor = []) {
            sweep();
            const r = room(conversationId);
            const e = r.get(userId);
            r.set(userId, { side, seenAt: now(), typingAt: e?.typingAt ?? 0, name: e?.name ?? null, actsFor });
        },
        typing(conversationId, userId, name) {
            const r = room(conversationId);
            r.set(userId, { side: 'clinic', seenAt: now(), typingAt: now(), name, actsFor: r.get(userId)?.actsFor ?? [] });
        },
        stoppedTyping(conversationId, userId) {
            const e = rooms.get(conversationId)?.get(userId);
            if (e) e.typingAt = 0;
        },
        typingOthers(conversationId, userId) {
            const t = now();
            return [...(rooms.get(conversationId) ?? [])]
                .filter(([user, e]) => user !== userId && e.side === 'clinic' && t - e.typingAt <= TYPING_MS)
                .map(([, e]) => e.name);
        },
        watching(conversationId, side, listingId) {
            const t = now();
            return [...(rooms.get(conversationId)?.values() ?? [])]
                .some((e) => e.side === side && t - e.seenAt <= SEEN_MS && (listingId === undefined || e.actsFor.includes(listingId)));
        },
    };
}
