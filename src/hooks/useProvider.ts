import { useCallback, useEffect, useState } from 'react';
import type { Provider } from '../types/provider';
import { supabase } from '../lib/supabase';
import { fetchProviderRow } from '../lib/providerRead';
import { normalizeProvider } from '../utils/normalizeProvider';
import { mockProviders } from '../data/providers';
import { loadProviderOutcome } from '../utils/directoryFallback';

interface ProviderResult {
    /** `${id}#${attempt}`: a retry is a new request, so the page shows loading again. */
    key: string;
    /** null once the fetch has settled and found nothing — distinct from "not fetched yet". */
    provider: Provider | null;
    /** The read failed (offline, throttled…): the listing may exist, so offer a retry instead of "not found". */
    failed: boolean;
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
export function useProvider(id: string | undefined): {
    provider: Provider | null;
    loading: boolean;
    /** The read failed; `provider` is null but the listing may exist. */
    failed: boolean;
    /** Ask again (after `failed`). */
    retry: () => void;
} {
    const [result, setResult] = useState<ProviderResult | null>(null);
    const [attempt, setAttempt] = useState(0);
    const key = `${id}#${attempt}`;

    useEffect(() => {
        if (!id) return;
        let live = true;
        const requestKey = `${id}#${attempt}`;

        // Contact columns are not readable from the browser's table grant
        // (migration 0032), so the full row comes through a function: one
        // provider per call, throttled per client. See lib/providerRead.ts.
        // Always settles in an async callback, never synchronously in the
        // effect body. The sample clinic for an id stands in only under
        // `vite dev`; on the live site it is "not found".
        loadProviderOutcome(id, supabase ? fetchProviderRow : null, normalizeProvider, mockProviders, import.meta.env.DEV)
            .then(({ provider, failed }) => {
                if (live) setResult({ key: requestKey, provider, failed });
            });

        return () => { live = false; };
    }, [id, attempt]);

    const settled = result && result.key === key ? result : null;
    const loading = !id ? false : !settled;
    const provider = settled ? settled.provider : null;
    const failed = settled ? settled.failed : false;
    const retry = useCallback(() => setAttempt((n) => n + 1), []);
    return { provider, loading, failed, retry };
}
