/**
 * What analytics may know about patient–clinic messaging: nothing.
 *
 * The messaging pages (/messages and everything under it) show conversations and
 * patient summaries, and their addresses carry thread and patient ids. So no event
 * is sent from them, and no event sent from anywhere else may carry one of their
 * addresses (ADR 0017: message text stays in the messaging database).
 *
 * The same goes for the patient review pages (docs/patient-reviews.md): writing a
 * review at /providers/<id>/review and My reviews at /my-reviews. Writing a review
 * of a listing says the person was its patient, so nothing is sent from those
 * pages, and elsewhere "/providers/<id>/review" is cut back to "/review".
 * The same goes for a "How did your visit go?" link (`/providers/<id>?visit=<question id>`):
 * the question id ties a patient to a clinic, so `visit=` is taken out of every address
 * an event carries, and click capture is off on such a page.
 *
 * Kept free of the PostHog import so `scripts/analytics-privacy-selftest.ts` can
 * check it without a browser.
 */

/** /messages, /appointments and everything under them: who is whose patient. */
export const isMessagingPath = (path: string): boolean => /^\/(messages|appointments)(\/|$)/.test(path);

/** For PostHog's autocapture `url_ignorelist`: it is matched against the whole address. */
export const MESSAGING_URLS: RegExp[] = [/^https?:\/\/[^/]+\/(messages|appointments)(\/|$|\?|#)/];

/** The patient review pages: writing a review of one listing, and My reviews. */
export const isReviewPath = (path: string): boolean => /^\/providers\/[^/]+\/review\/?$/.test(path) || /^\/my-reviews\/?$/.test(path);

/** The review pages for autocapture's `url_ignorelist`, matched against the whole address. */
export const REVIEW_URLS: RegExp[] = [
    /^https?:\/\/[^/]+\/providers\/[^/?#]+\/review(\/|$|\?|#)/,
    /^https?:\/\/[^/]+\/my-reviews(\/|$|\?|#)/,
];

/** Pages nothing is sent from (except the sign-in bookkeeping): messaging and the review pages. */
export const isPrivatePath = (path: string): boolean => isMessagingPath(path) || isReviewPath(path);

/** Pages autocapture must not record clicks on: messaging and the review pages. */
export const PRIVATE_URLS: RegExp[] = [...MESSAGING_URLS, ...REVIEW_URLS];

/** A clinic page opened from a "How did your visit go?" link: `?visit=` or `&visit=` in the address. */
export const VISIT_URLS: RegExp[] = [/[?&]visit=/i];

/** Everything for PostHog's autocapture `url_ignorelist`: messaging pages, review pages and feedback links. */
export const NO_AUTOCAPTURE_URLS: RegExp[] = [...PRIVATE_URLS, ...VISIT_URLS];

/**
 * Put on an element to keep autocapture off it and its children, wherever it is:
 * the listing page's message box shows the conversation once messaging is on.
 */
export const NO_CAPTURE = 'ph-no-capture';

/** Sign-in bookkeeping: kept even on a messaging page (with the address removed), or the person would never be recognised. */
const IDENTITY_EVENTS = new Set(['$identify', '$set', '$create_alias', '$groupidentify']);

/** A messaging address inside a longer string, with whatever follows it in the path, query or hash. */
const MESSAGING_IN_TEXT = /\/(messages|appointments)(?=[/?#]|$)[^\s"'<>]*/g;
/** The same address URL-encoded (once or more), as a value inside another address: "?next=%2Fmessages%2F<id>". */
const MESSAGING_ENCODED = /%(?:25)*2F(messages|appointments)(?=%(?:25)*(?:2F|3F|23)|[&\s"'<>]|$)[^\s"'<>&]*/gi;
/** A write-a-review address inside a longer string: which listing someone reviews. */
const REVIEW_IN_TEXT = /\/providers\/[^/?#\s"'<>]+\/review(?=[/?#]|$|[\s"'<>])[^\s"'<>]*/g;
/** The same, URL-encoded (once or more), as in a sign-in link's "?next=". */
const REVIEW_ENCODED = /%(?:25)*2Fproviders%(?:25)*2F[^%\s"'<>&]+%(?:25)*2Freview(?=%(?:25)*(?:2F|3F|23)|[&\s"'<>]|$)[^\s"'<>&]*/gi;

/**
 * The `visit=<question id>` parameter of a feedback link, with the separator before it and
 * any `&` after it: "?visit=x&a=1" becomes "?a=1", "?visit=x" and "&visit=x" go entirely.
 */
const VISIT_IN_TEXT = /([?&])visit=[^&#\s"'<>]*(&)?/gi;
/** The same parameter URL-encoded (once or more), inside another address: "?next=%2Fproviders%2Fp%3Fvisit%3D<id>". */
const VISIT_ENCODED = /(%(?:25)*(?:3F|26))visit%(?:25)*3D(?:(?!%(?:25)*(?:26|23))[^\s"'<>&#])*(%(?:25)*26)?/gi;
const dropVisit = (_m: string, sep: string, amp: string | undefined) => (amp ? sep : '');

/** An address with every messaging path, write-a-review path and `visit=` parameter taken out. */
export function scrubAddress(text: string): string {
    return text.replace(MESSAGING_IN_TEXT, '/$1').replace(MESSAGING_ENCODED, '%2F$1')
        .replace(REVIEW_IN_TEXT, '/review').replace(REVIEW_ENCODED, '%2Freview')
        .replace(VISIT_IN_TEXT, dropVisit).replace(VISIT_ENCODED, dropVisit);
}

function scrub(value: unknown, depth = 0): unknown {
    if (typeof value === 'string') return scrubAddress(value);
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
 * On a messaging page or a review page every event is dropped, except the sign-in
 * bookkeeping. Everywhere, any address of a messaging page inside an event (where
 * the visitor came from, the page they just left) is cut back to "/messages", so
 * thread and patient ids never reach analytics, a write-a-review address is cut
 * back to "/review", so which listing someone reviewed doesn't either, and the
 * `visit=` question id of a feedback link is taken out of every address.
 */
export function guardMessagingEvent<E extends AnalyticsEvent>(event: E | null, pathname: string): E | null {
    if (!event) return null;
    if (isPrivatePath(pathname) && !IDENTITY_EVENTS.has(event.event)) return null;
    return {
        ...event,
        ...(event.properties ? { properties: scrub(event.properties) as Record<string, unknown> } : {}),
        ...(event.$set ? { $set: scrub(event.$set) as Record<string, unknown> } : {}),
        ...(event.$set_once ? { $set_once: scrub(event.$set_once) as Record<string, unknown> } : {}),
    };
}
