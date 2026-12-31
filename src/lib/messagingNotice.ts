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
 * DRAFT: the notice of 30 Dec 2026 (messages and appointments) waits for the lawyer. Until it is
 * released nobody has agreed to it, so it is still corrected under this date; after that, never.
 *   npx tsx scripts/messaging-consent-selftest.ts
 *
 * No imports: the self-test reads this file outside the site.
 */
export const NOTICE = {
    version: '2026-12-30',
    /** SHA-256 of the notice's words in both languages, so they can't change without a new date. */
    textHash: '9cd399bdb780ac790404399d3e4b5abe131ebb505e282f1870931689a00d93d0',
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
