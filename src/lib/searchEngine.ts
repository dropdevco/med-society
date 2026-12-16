/**
 * Who searches the directory: the browser ('client'), the server ('server'),
 * or both, with every difference logged ('compare'; the page shows the
 * browser's answer). docs/server-search-plan.md, section 8.
 *
 * The server searches unless VITE_SEARCH_ENGINE says otherwise; set it to
 * `client` and redeploy to go back. `?engine=` overrides it for one visit
 * (this browser tab). It is never written into a search's URL, so a copied
 * link carries the search and not the switch.
 */
export type SearchEngine = 'client' | 'server' | 'compare';

const KEY = 'ms-search-engine';
const isEngine = (v: unknown): v is SearchEngine => v === 'client' || v === 'server' || v === 'compare';

function chosenEngine(): SearchEngine {
    const fromBuild: unknown = import.meta.env.VITE_SEARCH_ENGINE;
    const fallback = isEngine(fromBuild) ? fromBuild : 'server';
    try {
        const asked = new URLSearchParams(window.location.search).get('engine');
        if (isEngine(asked)) sessionStorage.setItem(KEY, asked);
        const kept = isEngine(asked) ? asked : sessionStorage.getItem(KEY);
        return isEngine(kept) ? kept : fallback;
    } catch {
        // Site data blocked: the default still applies.
        return fallback;
    }
}

let current: SearchEngine | null = null;

export const searchEngine = (): SearchEngine => (current ??= chosenEngine());

/** The server did not answer: search in the browser until the page is reloaded. */
export function giveUpOnServer(): void {
    current = 'client';
}
