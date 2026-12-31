import posthog from 'posthog-js';
import { NO_AUTOCAPTURE_URLS, guardMessagingEvent } from './analyticsPrivacy';

/**
 * PostHog product analytics.
 *
 * Everything here is a no-op when `VITE_POSTHOG_KEY` is unset (local dev, forks,
 * previews without the variable), and every call is wrapped so analytics can
 * never throw into, block, or slow a page.
 *
 * This is a medical directory, so the rule for what goes in an event is: ids,
 * counts, booleans and enum-like labels only. Never the text of a search or
 * symptom description, an inquiry message, a name, an email or a phone number.
 * Session replay is off for the same reason, and nothing at all is sent from the
 * patient–clinic messaging pages or the patient review pages (see analyticsPrivacy.ts).
 *
 * In production events go through `/ingest` (a Vercel rewrite to PostHog, see
 * vercel.json) so ad blockers that match posthog.com do not drop them.
 */

const KEY = import.meta.env.VITE_POSTHOG_KEY as string | undefined;
const HOST = (import.meta.env.VITE_POSTHOG_HOST as string | undefined) || 'https://us.i.posthog.com';
const UI_HOST = HOST.includes('eu.') ? 'https://eu.posthog.com' : 'https://us.posthog.com';

let ready = false;

/** Takes away the cookie PostHog kept here before; its id for the visitor is in local storage as well, so nobody is counted twice. */
function forgetOldCookie(key: string): void {
    const host = window.location.hostname.split('.');
    const domains = ['', ...host.slice(0, -1).map((_, i) => `; domain=.${host.slice(i).join('.')}`)];
    for (const domain of domains) document.cookie = `ph_${key}_posthog=; path=/; max-age=0${domain}`;
}

export function initAnalytics(language?: string): void {
    if (ready || !KEY || typeof window === 'undefined') return;
    try {
        posthog.init(KEY, {
            api_host: import.meta.env.PROD ? '/ingest' : HOST,
            ui_host: UI_HOST,
            // Pageviews are sent by <AnalyticsBridge> on every route change;
            // the default only sees the first load of a single-page app.
            capture_pageview: false,
            capture_pageleave: true,
            // Anonymous visitors do not get a person profile (cheaper, and
            // nothing is stored about someone who never signs in). Signing in
            // calls identify(), which creates one.
            person_profiles: 'identified_only',
            respect_dnt: true,
            disable_session_recording: true,
            // Patient–clinic messaging and the patient review pages are off limits: no clicks
            // recorded on their pages, and every event passes guardMessagingEvent, which drops
            // what comes from them and removes their addresses (thread and patient ids, which
            // listing someone reviewed) from everything else. A "How did your visit go?" link is
            // treated the same way: no clicks recorded on a page opened from it, and its `?visit=`
            // question id is taken out of every event.
            autocapture: { url_ignorelist: NO_AUTOCAPTURE_URLS },
            before_send: (event) => guardMessagingEvent(event, window.location.pathname),
            // before_send sees events only. PostHog's feature-flag request goes around it, with the
            // person's id and the first address they ever opened here (a booking or a conversation,
            // say). We use no feature flags: before using any, that address has to be dealt with.
            advanced_disable_feature_flags: true,
            // Keep what autocapture records from carrying page text: a click on the claim form,
            // an account page or the admin claim review must not send the words on screen (a
            // doctor's name, a cédula, a claim's notes). Our stats use named events, not text.
            mask_all_text: true,
            mask_all_element_attributes: false,
            // Not in a cookie: PostHog's holds the first address opened here, and a cookie goes with every
            // request to /ingest, past our guard. (vercel.json's Referrer-Policy keeps the address out of them too.)
            persistence: 'localStorage',
            // With a key in .env.local, `npm run dev` prints every event to the console.
            loaded: (ph) => { if (import.meta.env.DEV) ph.debug(); },
        });
        ready = true;
        forgetOldCookie(KEY);
        posthog.register({
            app: 'medsociety-marketplace',
            build: import.meta.env.VITE_APP_BUILD_ID,
            ...(language ? { lang: language } : {}),
        });
    } catch { /* analytics must never break the app */ }
}

/** Properties attached to every event until changed (language, border region…). */
export function setContext(props: Record<string, unknown>): void {
    if (!ready) return;
    try { posthog.register(props); } catch { /* ignore */ }
}

export function identifyUser(id: string, props?: Record<string, unknown>): void {
    if (!ready) return;
    try { posthog.identify(id, props); } catch { /* ignore */ }
}

/** PostHog's id for this visitor, so a feedback report can be found next to their events. */
export function distinctId(): string | undefined {
    if (!ready) return undefined;
    try { return posthog.get_distinct_id(); } catch { return undefined; }
}

export function resetIdentity(): void {
    if (!ready) return;
    try { posthog.reset(); } catch { /* ignore */ }
}

export function capturePageview(props: Record<string, unknown>): void {
    if (!ready) return;
    try { posthog.capture('$pageview', props); } catch { /* ignore */ }
}

/** Every custom event the app sends. Adding one here keeps the dashboard honest. */
export type AppEvent =
    | 'search_performed'
    | 'password_reset_requested'
    | 'password_changed'
    | 'search_server_fallback'
    // How long the first page of a visit took to show its doctors (useWaitTime).
    | 'directory_loaded'
    | 'provider_clicked'
    | 'provider_viewed'
    | 'provider_impressions'
    | 'provider_section_viewed'
    | 'provider_contact_click'
    | 'inquiry_sent'
    | 'inquiry_failed'
    | 'inquiry_login_prompt'
    | 'sign_in'
    | 'sign_up'
    | 'confirmation_resent'
    | 'sign_out'
    | 'passkey_registered'
    | 'claim_submitted'
    // The find-and-claim page (/claim): what kind of search and whether a listing was picked, never what was typed.
    | 'claim_find_search'
    | 'claim_find_pick'
    | 'pricing_cta_click'
    | 'checkout_started'
    | 'checkout_failed'
    | 'plan_portal_opened'
    | 'forum_thread_created'
    | 'forum_reply_created'
    | 'forum_helpful_marked'
    | 'language_changed'
    | 'feedback_opened'
    | 'feedback_submitted'
    | 'feedback_failed'
    | 'home_tab_selected'
    | 'hotel_impression'
    | 'hotel_outbound_click'
    | 'hotel_filter'
    // Test booking and LiteAPI rates (docs/travel-booking.md). hotel_no_rooms and hotel_rates_result are the hotel leads.
    | 'hotel_book_open'
    | 'hotel_no_rooms'
    | 'hotel_rates_result'
    | 'flight_search'
    // Live fares. flight_search_result with journeys 0, or an airline never seen, is a lead.
    | 'flight_search_result'
    | 'flight_fare_selected'
    | 'flight_outbound_click'
    | `bh_${string}`;

export function track(event: AppEvent, props?: Record<string, unknown>): void {
    if (!ready) return;
    // PostHog's own debug output collapses properties to "Object"; this prints them.
    if (import.meta.env.DEV) console.debug(`[track] ${event}`, JSON.stringify(props ?? {}));
    try { posthog.capture(event, props); } catch { /* ignore */ }
}
