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

/**
 * What `useProvider` returns, from what it has stored.
 *
 * - `result` counts only if it is for the requested `id` and the current
 *   `attempt`; anything else is a stale answer, so the page is loading.
 * - `retriedId` is the id Try again was last pressed for. Opening another
 *   profile afterwards is a fresh load, not a retry, so focus is left alone.
 */
export function providerLoadState(
    id: string | undefined,
    attempt: number,
    result: SettledProvider | null,
    retriedId: string | null,
): ProviderLoadState {
    const current = id && result && result.id === id && result.attempt === attempt ? result : null;
    return {
        provider: current?.provider ?? null,
        loading: !id ? false : current === null,
        failed: current?.failed ?? false,
        retried: current !== null && attempt > 0 && retriedId === id,
    };
}
