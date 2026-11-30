/**
 * Whether a run's Google answers mean the key or quota is the problem, not one
 * hotel. Then nothing may be written: an unread hotel loses its accessibility.
 *
 * `statuses` has one HTTP status per Places call, 0 for a network failure.
 * Returns why, or null when the run can be written.
 */
export function googleRefused(statuses: readonly number[]): string | null {
    const refused = statuses.find((s) => s === 401 || s === 403 || s === 429);
    if (refused) return `Google refused a call (HTTP ${refused})`;
    if (statuses.length && statuses.every((s) => s !== 200)) return `all ${statuses.length} Google calls failed (HTTP ${[...new Set(statuses)].join(', ')})`;
    return null;
}
