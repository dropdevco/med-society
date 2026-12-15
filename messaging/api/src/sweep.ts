// Housekeeping the API runs on its own, with no person behind it: closing conversations
// whose patient hasn't answered in 30 days (ADR 0021), and carrying out patients' deletion
// requests once they are due (erase_due()). The rules live in the database; this only calls
// them now and then. Logs a count, never a name.
import type { Db } from './db.js';

/** How often to look, in ms. The rule is in days, so once an hour is plenty. */
export const SWEEP_EVERY_MS = 60 * 60_000;

/** Close what has gone quiet for 30 days; returns how many. Never throws: it tries again next time. */
export async function closeQuiet(db: Db): Promise<number> {
    try {
        const n = (await db.query<{ n: number }>('select messaging.close_quiet_conversations() as n')).rows[0]?.n ?? 0;
        if (n > 0) console.log(`[messaging] closed ${n} conversation(s) after 30 days without an answer`);
        return n;
    } catch (err) {
        console.error('[messaging] quiet conversations not closed:', err instanceof Error ? err.message : 'unknown error');
        return 0;
    }
}

/** Carry out the deletion requests that are due; returns how many. Never throws: it tries again next time. */
export async function eraseDue(db: Db): Promise<number> {
    try {
        const n = (await db.query<{ n: number }>('select messaging.erase_due() as n')).rows[0]?.n ?? 0;
        if (n > 0) console.log(`[messaging] carried out ${n} deletion request(s)`);
        // A patient's deletion must not fail quietly: each one that has failed is retried every
        // hour and reported here until it goes through (erasure_requests.last_error says why).
        const failing = (await db.query<{ n: number }>('select messaging.erasures_failing() as n')).rows[0]?.n ?? 0;
        if (failing > 0) console.error(`[messaging] ${failing} deletion request(s) due and failing; see messaging.erasure_requests (failed_tries, last_error)`);
        return n;
    } catch (err) {
        console.error('[messaging] deletion requests not carried out:', err instanceof Error ? err.message : 'unknown error');
        return 0;
    }
}

/** Forget alerts that did their job more than 30 days ago (each holds an e-mail or a phone). Never throws. */
export async function forgetOldAlerts(db: Db): Promise<number> {
    try {
        const n = (await db.query<{ n: number }>('select messaging.forget_old_alerts() as n')).rows[0]?.n ?? 0;
        if (n > 0) console.log(`[messaging] forgot ${n} alert(s) older than 30 days`);
        return n;
    } catch (err) {
        console.error('[messaging] old alerts not forgotten:', err instanceof Error ? err.message : 'unknown error');
        return 0;
    }
}

/** Run closeQuiet, eraseDue and forgetOldAlerts now and then every hour; returns a function that stops it. */
export function startSweeps(db: Db): () => void {
    const sweep = () => { void closeQuiet(db); void eraseDue(db); void forgetOldAlerts(db); };
    sweep();
    const timer = setInterval(sweep, SWEEP_EVERY_MS);
    timer.unref();
    return () => clearInterval(timer);
}
