// Housekeeping the API runs on its own, with no person behind it: closing conversations
// whose patient hasn't answered in 30 days (ADR 0021), and carrying out patients' deletion
// requests once they are due (erase_due()). The rules live in the database; this only calls
// them now and then. Logs a count, never a name.
import type { Db } from './db.js';

/** How often to look, in ms. The rule is in days, so once an hour is plenty. */
export const SWEEP_EVERY_MS = 60 * 60_000;

/**
 * The time one piece of housekeeping may take. Requests are held to 10 seconds (db.ts); one
 * patient's deletion or a month's quiet conversations can need more, and a sweep that runs
 * out of time undoes all its work, every hour, so it would never get done.
 */
export const SWEEP_STATEMENT_TIMEOUT = '5min';

/** One statement in a transaction of its own, with the sweep's longer time limit. */
async function longRunning<T extends Record<string, unknown>>(db: Db, sql: string, params: unknown[] = []): Promise<T | undefined> {
    const tx = await db.connect();
    try {
        await tx.query('begin');
        await tx.query(`set local statement_timeout = '${SWEEP_STATEMENT_TIMEOUT}'`);
        const row = (await tx.query<T>(sql, params)).rows[0];
        await tx.query('commit');
        return row;
    } catch (err) {
        await tx.query('rollback').catch(() => undefined);
        throw err;
    } finally {
        tx.release();
    }
}

/** Close what has gone quiet for 30 days; returns how many. Never throws: it tries again next time. */
export async function closeQuiet(db: Db): Promise<number> {
    try {
        const n = (await longRunning<{ n: number }>(db, 'select messaging.close_quiet_conversations() as n'))?.n ?? 0;
        if (n > 0) console.log(`[messaging] closed ${n} conversation(s) after 30 days without an answer`);
        return n;
    } catch (err) {
        console.error('[messaging] quiet conversations not closed:', err instanceof Error ? err.message : 'unknown error');
        return 0;
    }
}

/**
 * Carry out the deletion requests that are due, each in a transaction of its own with the
 * sweep's time limit, so one that is large or keeps failing never undoes the others. A try
 * that ends without the database recording why (cancelled for time, connection lost) is
 * recorded here instead, so it is counted and reported like any other failure. Returns how
 * many were carried out. Never throws: it tries again next time.
 */
export async function eraseDue(db: Db): Promise<number> {
    try {
        const due = (await db.query<{ id: string }>('select messaging.erasures_due() as id')).rows.map((r) => r.id);
        let n = 0;
        for (const id of due) {
            try {
                if ((await longRunning<{ done: boolean }>(db, 'select messaging.erase_one($1) as done', [id]))?.done) n += 1;
            } catch (err) {
                const code = (err as { code?: unknown })?.code;
                await db.query('select messaging.erasure_failed($1, $2)', [id, typeof code === 'string' ? code : null]).catch(() => undefined);
                console.error(`[messaging] deletion request ${id} not carried out:`, typeof code === 'string' ? code : 'unknown error');
            }
        }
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
        const n = (await longRunning<{ n: number }>(db, 'select messaging.forget_old_alerts() as n'))?.n ?? 0;
        if (n > 0) console.log(`[messaging] forgot ${n} alert(s) older than 30 days`);
        return n;
    } catch (err) {
        console.error('[messaging] old alerts not forgotten:', err instanceof Error ? err.message : 'unknown error');
        return 0;
    }
}

/** Forget what live updates no longer need (0007_live_updates.sql). Never throws. */
export async function forgetOldChanges(db: Db): Promise<void> {
    await longRunning(db, 'select messaging.forget_old_changes()')
        .catch((err: unknown) => console.error('[messaging] old changes not forgotten:', err instanceof Error ? err.message : 'unknown error'));
}

/** Free times ready a year ahead (extend_openings() in 0008_visits.sql), one clinic in each transaction. Returns how many clinics. Never throws. */
export async function extendOpenings(db: Db): Promise<number> {
    let n = 0;
    try {
        while ((await longRunning<{ more: boolean }>(db, 'select messaging.extend_openings() as more'))?.more) n += 1;
    } catch (err) {
        console.error('[messaging] free times not extended:', err instanceof Error ? err.message : 'unknown error');
    }
    return n;
}

/**
 * Wait until the database answers, for a few tries. Just after the server starts, the first
 * connections can take longer than the pool allows (seen on AWS, 24 Dec 2026), and a sweep that
 * finds no database waits a whole hour for its next turn: deletions patients asked for with it.
 * Never throws: after the last try the sweep runs anyway and reports what fails.
 */
export async function reachable(db: Db, tries = 4, pauseMs = 5_000): Promise<boolean> {
    for (let i = 1; ; i += 1) {
        try {
            await db.query('select 1');
            return true;
        } catch {
            if (i >= tries) return false;
            await new Promise((r) => setTimeout(r, pauseMs));
        }
    }
}

/** Run closeQuiet, eraseDue, forgetOldAlerts, forgetOldChanges and extendOpenings now and then every hour; returns a function that stops it. */
export function startSweeps(db: Db): () => void {
    const sweep = async () => {
        await reachable(db);
        void closeQuiet(db); void eraseDue(db); void forgetOldAlerts(db); void forgetOldChanges(db); void extendOpenings(db);
    };
    void sweep();
    const timer = setInterval(() => void sweep(), SWEEP_EVERY_MS);
    timer.unref();
    return () => clearInterval(timer);
}
