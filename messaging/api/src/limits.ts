// Per-person rate limit: at most `limit` actions in any `windowMs`. In memory, so it
// counts per API process; enough for one server, revisit when there are several.
import { rateLimited } from './errors.js';

export interface RateLimiter {
    /** Counts one action for this key, or throws 429 with how long to wait. */
    take(key: string): void;
}

export function rateLimiter(limit: number, windowMs: number, now: () => number = Date.now): RateLimiter {
    const hits = new Map<string, number[]>();
    return {
        take(key) {
            const t = now();
            const recent = (hits.get(key) ?? []).filter((at) => at > t - windowMs);
            if (recent.length >= limit) {
                hits.set(key, recent);
                throw rateLimited(Math.max(1, Math.ceil((recent[0]! + windowMs - t) / 1000)));
            }
            recent.push(t);
            hits.set(key, recent);
            if (hits.size > 10_000) {
                for (const [k, v] of hits) if (!v.some((at) => at > t - windowMs)) hits.delete(k);
            }
        },
    };
}
