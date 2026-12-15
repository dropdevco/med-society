import { useEffect, useState } from 'react';
import type { Provider } from '../types/provider';
import { supabase } from '../lib/supabase';
import { fetchProviderRow } from '../lib/providerRead';
import { normalizeProvider } from '../utils/normalizeProvider';
import { mockProviders } from '../data/providers';
import { demoProvider } from '../data/messagingDemo';
import { loadProvider } from '../utils/directoryFallback';

interface ProviderResult {
    id: string;
    /** null once the fetch has settled and found nothing — distinct from "not fetched yet". */
    provider: Provider | null;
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
export function useProvider(id: string | undefined): { provider: Provider | null; loading: boolean } {
    const [result, setResult] = useState<ProviderResult | null>(null);

    useEffect(() => {
        if (!id) return;
        let live = true;

        // Local messaging demo only: the invented clinics of messaging/db/seed.sql.
        const demo = demoProvider(id);
        if (demo) {
            // Resolved as a microtask, like loadProvider below, so the setState always
            // happens inside an async callback rather than synchronously in the effect body.
            Promise.resolve().then(() => {
                if (live) setResult({ id, provider: demo });
            });
            return () => { live = false; };
        }

        // Contact columns are not readable from the browser's table grant
        // (migration 0032), so the full row comes through a function: one
        // provider per call, throttled per client. See lib/providerRead.ts.
        // Always settles in an async callback, never synchronously in the
        // effect body. The sample clinic for an id stands in only under
        // `vite dev`; on the live site it is "not found".
        loadProvider(id, supabase ? fetchProviderRow : null, normalizeProvider, mockProviders, import.meta.env.DEV)
            .then((provider) => {
                if (live) setResult({ id, provider });
            });

        return () => { live = false; };
    }, [id]);

    const loading = !id ? false : result?.id !== id;
    const provider = result && result.id === id ? result.provider : null;
    return { provider, loading };
}
