/**
 * Requests to the server's directory search (/api/find, api/agent.ts).
 *
 * Answers are kept for a few minutes, so Back and a filter ticked and unticked
 * again are instant, and two components asking for the same thing share one
 * request.
 */
const TIMEOUT_MS = 4_000;
const KEEP_MS = 5 * 60_000;
const KEEP_COUNT = 60;

const kept = new Map<string, { at: number; answer: unknown }>();
const inFlight = new Map<string, Promise<unknown>>();

/** The answer already held for `path`, if it is recent. */
export function heldAnswer<T>(path: string): T | undefined {
    const hit = kept.get(path);
    return hit && Date.now() - hit.at < KEEP_MS ? hit.answer as T : undefined;
}

export function keepAnswer(path: string, answer: unknown): void {
    kept.delete(path);
    kept.set(path, { at: Date.now(), answer });
    if (kept.size > KEEP_COUNT) kept.delete(kept.keys().next().value!);
}

/** Rejects on an error status, a network failure, an answer that is not ours, or 4 s without one. */
export function find<T>(path: string): Promise<T> {
    const held = heldAnswer<T>(path);
    if (held !== undefined) return Promise.resolve(held);
    let request = inFlight.get(path);
    if (!request) {
        request = (async () => {
            const res = await fetch(path, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const answer = await res.json() as { v?: unknown };
            if (typeof answer?.v !== 'string') throw new Error('unexpected answer');
            keepAnswer(path, answer);
            return answer;
        })().finally(() => inFlight.delete(path));
        inFlight.set(path, request);
    }
    return request as Promise<T>;
}
