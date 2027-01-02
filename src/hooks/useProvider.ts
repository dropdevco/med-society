import { useCallback, useEffect, useRef, useState } from 'react';
import type { Provider } from '../types/provider';
import { supabase } from '../lib/supabase';
import { fetchProviderPage, fetchProviderRow } from '../lib/providerRead';
import { normalizeProvider } from '../utils/normalizeProvider';
import { mockProviders } from '../data/providers';
import { demoProvider } from '../data/messagingDemo';
import { loadProvider } from '../utils/directoryFallback';
import { hasTeamKept, keepTeam } from './useProviderTeam';
import { LIMIT as REVIEWS, hasReviewsKept, keepReviews } from './useStoredReviews';
import { providerFetch, providerLoadState, type ProviderFetch, type SettledProvider } from '../utils/providerLoadState';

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

type FetchRow = typeof fetchProviderRow;

/**
 * The row for a profile on screen, which shows the team and the reviews too: one call brings all three,
 * and the two hooks that show the rest find theirs already here. A profile opened again asks for its row only.
 */
const fetchForProfile: FetchRow = async (id) => {
    if (hasTeamKept(id) && hasReviewsKept(id)) return fetchProviderRow(id);
    const page = await fetchProviderPage(id, REVIEWS);
    if (page.team) keepTeam(id, page.team);
    if (page.reviews) keepReviews(id, page.reviews);
    return page.provider;
};

/** A provider whose whole profile is shown (the page and the modal). Everything else needs only the row: `useProvider`. */
export const useProviderPage = (id: string | undefined): UseProvider => useProviderBy(id, fetchForProfile);
export const useProvider = (id: string | undefined): UseProvider => useProviderBy(id, fetchProviderRow);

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
function useProviderBy(id: string | undefined, fetchRow: FetchRow): UseProvider {
    const [result, setResult] = useState<SettledProvider | null>(null);
    const [attempt, setAttempt] = useState(0);
    const retry = useCallback(() => setAttempt((n) => n + 1), []);
    // The read before this one, so a read can tell a Try again press (same
    // id, attempt went up) from a navigation (id changed). See providerFetch.
    const lastFetch = useRef<ProviderFetch | null>(null);

    useEffect(() => {
        if (!id) return;
        let live = true;
        const read = providerFetch(lastFetch.current, id, attempt);
        lastFetch.current = read;

        // Local messaging demo only: the invented clinics of messaging/db/seed.sql.
        const demo = demoProvider(id);
        if (demo) {
            // Resolved as a microtask, like loadProvider below, so the setState always
            // happens inside an async callback rather than synchronously in the effect body.
            Promise.resolve().then(() => {
                if (live) setResult({ id, attempt, provider: demo, failed: false, retry: read.retry });
            });
            return () => { live = false; };
        }

        // Contact columns are not readable from the browser's table grant
        // (migration 0032), so the full row comes through a function: one
        // provider per call, throttled per client. See lib/providerRead.ts.
        // Always settles in an async callback, never synchronously in the
        // effect body. The sample clinic for an id stands in only under
        // `vite dev`; on the live site it is "not found".
        loadProvider(id, supabase ? fetchRow : null, normalizeProvider, mockProviders, import.meta.env.DEV)
            .then(({ provider, failed }) => {
                if (live) setResult({ id, attempt, provider, failed, retry: read.retry });
            });

        return () => { live = false; };
    }, [id, attempt, fetchRow]);

    return { ...providerLoadState(id, attempt, result), retry };
}
