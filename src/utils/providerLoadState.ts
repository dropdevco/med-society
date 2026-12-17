import type { Provider } from '../types/provider';

/** A settled read of one provider, as `useProvider` stores it. */
export interface SettledProvider {
    id: string;
    /** Which try this result belongs to; a retry bumps it. */
    attempt: number;
    /** null once the fetch has settled and found nothing. */
    provider: Provider | null;
    /** The read failed (offline, throttled, server error). */
    failed: boolean;
    /** This read was started by a Try again press (see `providerFetch`). */
    retry: boolean;
}

export interface ProviderLoadState {
    provider: Provider | null;
    loading: boolean;
    failed: boolean;
    /**
     * This result is the answer to a Try again press for this id. The page
     * and modal use it to move focus: the button that was pressed is gone
     * (the skeleton replaced it), so focus would otherwise fall to <body>.
     */
    retried: boolean;
}

/** One read `useProvider` started: for which id, which attempt, and whether it is a retry. */
export interface ProviderFetch {
    id: string;
    attempt: number;
    retry: boolean;
}

/**
 * The read `useProvider`'s effect is about to start, given the one before it.
 *
 * It is a retry only when the id is the same as the previous read's and
 * `attempt` went up: Try again bumps `attempt`, nothing else does. Opening
 * another profile, or coming back to one that was retried earlier (the page
 * and modal stay mounted while the id changes, so `attempt` keeps its
 * value), is a fresh load and focus is left alone. The same id and attempt
 * again (React's dev-only second effect run) keeps the earlier answer.
 */
export function providerFetch(prev: ProviderFetch | null, id: string, attempt: number): ProviderFetch {
    if (prev && prev.id === id && prev.attempt === attempt) return prev;
    return { id, attempt, retry: prev !== null && prev.id === id && attempt > prev.attempt };
}

/**
 * What `useProvider` returns, from what it has stored.
 *
 * `result` counts only if it is for the requested `id` and the current
 * `attempt`; anything else is a stale answer, so the page is loading.
 */
export function providerLoadState(
    id: string | undefined,
    attempt: number,
    result: SettledProvider | null,
): ProviderLoadState {
    const current = id && result && result.id === id && result.attempt === attempt ? result : null;
    return {
        provider: current?.provider ?? null,
        loading: !id ? false : current === null,
        failed: current?.failed ?? false,
        retried: current?.retry ?? false,
    };
}
