import type { ClaimRow } from '../hooks/useMyClinic';

/**
 * The claims to show as a list, newest first: one per listing (the latest, since a rejected
 * claim may be followed by a new one), leaving out listings this user already manages.
 * Pure, for scripts/my-claims-selftest.ts.
 */
export function claimsToList(claims: ClaimRow[], managed: Iterable<string>): ClaimRow[] {
    const skip = new Set(managed);
    const latest = new Map<string, ClaimRow>();
    for (const c of claims) {
        if (skip.has(c.provider_id)) continue;
        const prev = latest.get(c.provider_id);
        if (!prev || c.created_at > prev.created_at) latest.set(c.provider_id, c);
    }
    return [...latest.values()]
        .filter((c) => c.status !== 'approved')
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
}
