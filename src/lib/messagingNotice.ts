/**
 * The privacy notice for messages that this build of the site carries.
 *
 * A patient agrees to a notice by its date before their first message, and the messaging
 * database records which one (messaging/db/migrations, `privacy_notices`). The words are
 * `messaging.consent.dialog` and `messaging.consent.notice` in both translation files.
 *
 * Changing those words is a new notice: give it a new date here, add that date to
 * `privacy_notices` in the migration, and set `textHash` to what the self-test prints.
 * Everyone is then asked to agree again before their next message.
 * Until messaging is released nobody real has agreed to anything, so the draft is still
 * corrected under its first date; after release, never.
 *   npx tsx scripts/messaging-consent-selftest.ts
 *
 * No imports: the self-test reads this file outside the site.
 */
export const NOTICE = {
    version: '2026-12-08',
    /** SHA-256 of the notice's words in both languages, so they can't change without a new date. */
    textHash: '9b5d4cab1adf36867a8119a1d2991db3ef7edf7448d66f15baef10da168070f2',
} as const;

/** The site's general privacy policy, which names the contact for privacy requests. */
export const PRIVACY_POLICY_URL = 'https://legal.medsociety.one/privacy-policy';

/** Where a person stands with the notice (GET /v1/consent). Only 'agreed' lets them write as a patient. */
export interface Consent {
    /** The notice in force, by its date. */
    noticeVersion: string;
    state: 'agreed' | 'none' | 'withdrawn' | 'outdated';
    /** When they agreed or withdrew; null otherwise. */
    since: string | null;
}
