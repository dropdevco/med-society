import { useCallback, useEffect, useState } from 'react';
import type { Provider } from '../types/provider';
import { supabase } from '../lib/supabase';
import { fetchProviderRow } from '../lib/providerRead';
import { normalizeProvider } from '../utils/normalizeProvider';
import { mockProviders } from '../data/providers';
import { loadProvider } from '../utils/directoryFallback';
import { providerLoadState, type SettledProvider } from '../utils/providerLoadState';

export interface UseProvider {
    provider: Provider | null;
    loading: boolean;
    /** True when the read failed and nothing could be shown; `provider` is null. */
    failed: boolean;
    /** Read the provider again (after `failed`). */
    retry: () => void;
    /** The settled result answers a Try again press for this id: move focus to it. */
    retried: boolean;
}

/**
 * A single provider by id, for the dedicated provider page.
 *
 * Same source as the rest of the directory (`ClaimPage` fetches the very same
 * way): Supabase first. Under `vite dev` only, it falls back to the sample
 * `mockProviders` when there is no client or the row can't be found, so
 * links built from sample data resolve locally. On the live site a missing
 * row is "not found": old links to sample ids (`ep-001`…) never open a
 * made-up clinic.
 *
 * `loading` is derived from comparing the requested id against the id the
 * last-settled result was fetched for, rather than a separate boolean set at
 * the top of the effect — a synchronous `setLoading(false)` on entry is what
 * this project's lint rule (`react-hooks/set-state-in-effect`) flags, and
 * deriving it sidesteps that entirely: state changes only ever happen inside
 * the `.then` callback below.
 */
export function useProvider(id: string | undefined): UseProvider {
    const [result, setResult] = useState<SettledProvider | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [retriedId, setRetriedId] = useState<string | null>(null);
    const retry = useCallback(() => {
        setRetriedId(id ?? null);
        setAttempt((n) => n + 1);
    }, [id]);

    useEffect(() => {
        if (!id) return;
        let live = true;

        // Contact columns are not readable from the browser's table grant
        // (migration 0032), so the full row comes through a function: one
        // provider per call, throttled per client. See lib/providerRead.ts.
        // Always settles in an async callback, never synchronously in the
        // effect body. The sample clinic for an id stands in only under
        // `vite dev`; on the live site it is "not found".
        loadProvider(id, supabase ? fetchProviderRow : null, normalizeProvider, mockProviders, import.meta.env.DEV)
            .then(({ provider, failed }) => {
                if (live) setResult({ id, attempt, provider, failed });
            });

        return () => { live = false; };
    }, [id, attempt]);

    return { ...providerLoadState(id, attempt, result, retriedId), retry };
}
