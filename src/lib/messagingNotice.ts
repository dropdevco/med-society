/**
 * The privacy notice for messages that this build of the site carries.
 *
 * A patient agrees to a notice by its date before their first message, and the messaging
 * database records which one (messaging/db/migrations, `privacy_notices`). The words are
 * `messaging.consent.dialog` and `messaging.consent.notice` in both translation files.
 *
 * TO UPDATE THE TERMS:
 *   1. Change the words in both translation files.
 *   2. Give the notice a new date here: `version`, and the same date at the end of `updates`.
 *   3. Say what changed, in plain words, under `messaging.consent.updates.<date>` in both files.
 *   4. Add the date to `privacy_notices` in a new migration (as 0002_appointments.sql does).
 *   5. Set `textHash` to what the self-test prints. It fails until all of this is done.
 * Everyone who agreed before is then shown what changed since, and asked to review it and agree
 * again: on Messages, on My appointments, and before their next message or request.
 * The words under a date can be corrected until that notice is released; after that, never.
 *   npx tsx scripts/messaging-consent-selftest.ts
 *
 * No imports: the self-test reads this file outside the site.
 */
export const NOTICE = {
    version: '2026-12-31',
    /** Every update since the first notice (2026-12-08), oldest first. */
    updates: ['2026-12-30', '2026-12-31'],
    /** SHA-256 of the notice's words in both languages, so they can't change without a new date. */
    textHash: 'c15c2eda4fc4b1a12db8042eb3efbab112b6a887547bc12616f2025032141895',
} as const;

/** The updates someone hasn't seen: those after the notice they last agreed to, by its date. None for someone who never agreed. */
export const updatesSince = (agreedTo: string | null | undefined, updates: readonly string[] = NOTICE.updates): string[] =>
    (agreedTo ? updates.filter((date) => date > agreedTo) : []);

/** The site's general privacy policy, which names the contact for privacy requests. */
export const PRIVACY_POLICY_URL = 'https://legal.medsociety.one/privacy-policy';

/** Where a person stands with the notice (GET /v1/consent). Only 'agreed' lets them write as a patient. */
export interface Consent {
    /** The notice in force, by its date. */
    noticeVersion: string;
    state: 'agreed' | 'none' | 'withdrawn' | 'outdated';
    /** When they agreed or withdrew; null otherwise. */
    since: string | null;
    /** The notice they last agreed to, by its date, even if it has changed since or they took it back; null if none. */
    agreedTo: string | null;
}
