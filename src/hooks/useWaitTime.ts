import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ProviderFilters } from '../types/provider';
import { searchEngine } from '../lib/searchEngine';
import { track } from '../lib/posthog';

/** True once a results page has been shown: coming back to it is not a page load. */
let visitStarted = false;

/** Is this the page the browser itself opened or reloaded, not one reached by a link inside the site? */
function isPageLoad(): boolean {
    if (visitStarted) return false;
    const opened = performance.getEntriesByType('navigation')[0]?.name;
    return Boolean(opened) && new URL(opened).pathname === window.location.pathname;
}

/**
 * How long the visitor waited for the doctors on screen, in ms: from the last
 * change of the search until its results were in. Null while unknown, or when the
 * tab was in the background (browsers slow those down). A smart search
 * includes the AI's answer, as the visitor waits for both.
 *
 * The page a visit starts on is also reported once, as `directory_loaded`,
 * counted from the moment the browser began opening it.
 */
export function useWaitTime(filters: ProviderFilters, searching: boolean, settled: boolean): RefObject<number | null> {
    const waited = useRef<number | null>(null);
    const [firstPage] = useState(isPageLoad);
    const opening = useRef(firstPage);
    const since = useRef<number | null>(firstPage ? 0 : null);

    useEffect(() => {
        visitStarted = true;
        const now = performance.now();
        if (!settled) {
            waited.current = null;
            // The first page keeps counting from the start, whatever it changes on the way (its region, say).
            if (!opening.current) since.current = now;
            return;
        }
        const ms = since.current === null ? 0 : Math.round(now - since.current);
        since.current = null;
        waited.current = document.visibilityState === 'hidden' ? null : ms;
        if (opening.current) {
            opening.current = false;
            if (waited.current !== null) {
                track('directory_loaded', { what: !searching ? 'home' : filters.smart ? 'smart' : 'search', engine: searchEngine(), wait_ms: ms, region: filters.region });
            }
        }
    }, [filters, searching, settled]);

    return waited;
}

