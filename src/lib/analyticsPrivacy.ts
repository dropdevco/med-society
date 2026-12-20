/**
 * What analytics may know about patient–clinic messaging: nothing.
 *
 * The messaging pages (/messages and everything under it) show conversations and
 * patient summaries, and their addresses carry thread and patient ids. So no event
 * is sent from them, and no event sent from anywhere else may carry one of their
 * addresses (ADR 0017: message text stays in the messaging database).
 *
 * Kept free of the PostHog import so `scripts/analytics-privacy-selftest.ts` can
 * check it without a browser.
 */

/** /messages and everything under it. */
export const isMessagingPath = (path: string): boolean => /^\/messages(\/|$)/.test(path);

/** For PostHog's autocapture `url_ignorelist`: it is matched against the whole address. */
export const MESSAGING_URLS: RegExp[] = [/^https?:\/\/[^/]+\/messages(\/|$|\?|#)/];

/**
 * Put on an element to keep autocapture off it and its children, wherever it is:
 * the listing page's message box shows the conversation once messaging is on.
 */
export const NO_CAPTURE = 'ph-no-capture';

/** Sign-in bookkeeping: kept even on a messaging page (with the address removed), or the person would never be recognised. */
const IDENTITY_EVENTS = new Set(['$identify', '$set', '$create_alias', '$groupidentify']);

/** A messaging address inside a longer string, with whatever follows it in the path, query or hash. */
const MESSAGING_IN_TEXT = /\/messages(?=[/?#]|$)[^\s"'<>]*/g;
/** The same address URL-encoded (once or more), as a value inside another address: "?next=%2Fmessages%2F<id>". */
const MESSAGING_ENCODED = /%(?:25)*2Fmessages(?=%(?:25)*(?:2F|3F|23)|[&\s"'<>]|$)[^\s"'<>&]*/gi;

function scrub(value: unknown, depth = 0): unknown {
    if (typeof value === 'string') return value.replace(MESSAGING_IN_TEXT, '/messages').replace(MESSAGING_ENCODED, '%2Fmessages');
    if (depth >= 3 || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, scrub(v, depth + 1)]));
}

interface AnalyticsEvent {
    event: string;
    properties?: Record<string, unknown>;
    $set?: Record<string, unknown>;
    $set_once?: Record<string, unknown>;
}

/**
 * PostHog's last stop before an event leaves the browser (`before_send`).
 *
 * On a messaging page every event is dropped, except the sign-in bookkeeping.
 * Everywhere, any address of a messaging page inside an event (where the visitor
 * came from, the page they just left) is cut back to "/messages", so thread and
 * patient ids never reach analytics.
 */
export function guardMessagingEvent<E extends AnalyticsEvent>(event: E | null, pathname: string): E | null {
    if (!event) return null;
    if (isMessagingPath(pathname) && !IDENTITY_EVENTS.has(event.event)) return null;
    return {
        ...event,
        ...(event.properties ? { properties: scrub(event.properties) as Record<string, unknown> } : {}),
        ...(event.$set ? { $set: scrub(event.$set) as Record<string, unknown> } : {}),
        ...(event.$set_once ? { $set_once: scrub(event.$set_once) as Record<string, unknown> } : {}),
    };
}
