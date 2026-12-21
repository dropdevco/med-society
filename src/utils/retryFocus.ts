/**
 * Where focus goes after Try again on the directory's "couldn't load" panel.
 *
 * Pressing Try again swaps the panel for the loading skeleton, so the pressed
 * button is gone. If the retry fails again, a new panel mounts and focus should
 * land on its Try again (not fall to <body>). That is a one-shot handoff: only
 * the first panel to mount after the press, in the same region and the same
 * view (home or results), takes focus. Any later panel (the person ran a
 * search, tapped a specialty or changed city) leaves focus where it is.
 *
 * Even the answering panel takes focus only when focus has nowhere else to be
 * (on <body> or nothing, which is where it falls once the pressed button is
 * removed). If the person clicked into the search box or a filter while the
 * retry loaded, focus stays with them.
 */

/** Which panel: the home page's or the results list's, in which region. */
export interface PanelKey {
    region: string;
    view: 'home' | 'results';
}

/** A Try again press still waiting for its answer, or null. */
export type RetryFocus = PanelKey | null;

/** Try again was pressed on this panel. */
export function retryPressed(key: PanelKey): RetryFocus {
    return { ...key };
}

/**
 * True when nothing on the page holds focus: the active element is missing or
 * is <body>. Pass `document.activeElement` and `document.body`.
 */
export function focusIsFree(active: unknown, body: unknown): boolean {
    return active === null || active === undefined || active === body;
}

/**
 * A "couldn't load" panel mounted. It takes focus only if it answers the
 * pending press (same region, same view) and focus is free (the person has not
 * put it somewhere else since pressing). Either way the press is used up:
 * whatever mounts next is a navigation, not the answer to Try again.
 */
export function panelMounted(pending: RetryFocus, key: PanelKey, focusFree: boolean): { focus: boolean; pending: RetryFocus } {
    const focus = focusFree && pending !== null && pending.region === key.region && pending.view === key.view;
    return { focus, pending: null };
}

/**
 * The directory finished loading. If it loaded (no panel will mount), the
 * press is answered and must not move focus on some later, unrelated failure.
 */
export function loadSettled(pending: RetryFocus, s: { loading: boolean; failed: boolean }): RetryFocus {
    return !s.loading && !s.failed ? null : pending;
}

/**
 * The tracker SearchPage keeps (in a useState initialiser, so one per page):
 * `press` from the Try again click, `mounted` from each panel's mount effect
 * with whether focus is free (true = focus its button), `settled` from an
 * effect on the directory's loading/failed state.
 */
export function retryFocusTracker() {
    let pending: RetryFocus = null;
    return {
        press(key: PanelKey) { pending = retryPressed(key); },
        mounted(key: PanelKey, focusFree: boolean): boolean {
            const r = panelMounted(pending, key, focusFree);
            pending = r.pending;
            return r.focus;
        },
        settled(s: { loading: boolean; failed: boolean }) { pending = loadSettled(pending, s); },
    };
}
