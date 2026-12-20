/**
 * Signing out after inactivity, for the people who read patients' information at a
 * clinic (its team and its doctors): a screen left open on a shared front-desk computer
 * must not stay signed in. After 15 minutes with no key, click, touch or scroll in any
 * tab of the site, the person is signed out on that browser; a minute before, they are
 * asked whether they are still there. Patients are not signed out this way.
 *
 * The rule is here, with no imports, so it can be checked on its own:
 *   npx tsx scripts/idle-signout-selftest.ts
 * The screen side is src/components/messages/IdleSignOut.tsx.
 */
export const IDLE_LIMIT_MS = 15 * 60_000;
export const IDLE_WARN_MS = 60_000;

/** Where the time of the last activity is kept, shared by every tab of the site in this browser. */
export const IDLE_KEY = 'ms-last-active';

export type IdleState = { phase: 'active' } | { phase: 'warn'; secondsLeft: number } | { phase: 'out' };

/**
 * Where a person stands, given the time now and the time they last did something.
 * No record of any activity counts as out: a session with nothing to show for itself
 * is not kept open. A clock that went backwards counts as active (there is no telling).
 */
export function idleState(now: number, lastActive: number, limit = IDLE_LIMIT_MS, warn = IDLE_WARN_MS): IdleState {
    if (!(lastActive > 0)) return { phase: 'out' };
    const idle = now - lastActive;
    if (idle >= limit) return { phase: 'out' };
    if (idle >= limit - warn) return { phase: 'warn', secondsLeft: Math.max(1, Math.ceil((limit - idle) / 1000)) };
    return { phase: 'active' };
}
