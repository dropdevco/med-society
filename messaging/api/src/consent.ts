// A patient's agreement to the privacy notice. What a patient writes can be about their
// health, so the law asks for their express agreement, on record, before it is kept. The
// database holds the record and refuses a patient's message without it (0001_messaging.sql);
// this file is how the site asks where a person stands, records that they agreed, and
// records that they took it back.
//
//   state   'agreed'     agreed to the notice in force
//           'none'       never agreed
//           'withdrawn'  agreed, then took it back
//           'outdated'   agreed to an earlier wording of the notice
// When the wording changes, the earlier one still counts for messages for a week, so nobody is
// stopped from writing while the new site goes out (0002_appointments.sql, `only_from`). Appointments
// need the wording that speaks of them from the start.
// Only 'agreed' lets someone write as a patient. The clinic side needs none to answer.
import { audit } from './audit.js';
import type { RequestContext } from './context.js';
import type { Tx } from './db.js';
import { HttpError, forbidden } from './errors.js';

export const CONSENT_LANGUAGES = ['en', 'es'] as const;
export type ConsentLanguage = (typeof CONSENT_LANGUAGES)[number];

interface ConsentRow { notice: string; agreed: boolean; agreed_to: string | null; kind: 'given' | 'withdrawn' | null; at: Date | null }

/** `shown`: the notice the person's page carries, by its date. Without it, or if it doesn't count, the one in force. */
export async function readConsent(tx: Tx, shown: string | null = null) {
    const row = (await tx.query<ConsentRow>(
        `select n.version as notice, messaging.agreed_to(n.version) as agreed, c.kind, c.at,
                (select notice_version from messaging.consents where user_id = messaging.app_user() and kind = 'given' order by id desc limit 1) as agreed_to
           from (select coalesce((select version from messaging.privacy_notices
                                   where version = $1 and version >= messaging.current_notice()), messaging.current_notice()) as version) n
           left join lateral (select kind, at from messaging.consents
                               where user_id = messaging.app_user() order by id desc limit 1) c on true`,
        [shown],
    )).rows[0]!;
    const state = row.agreed ? 'agreed' : row.kind === 'withdrawn' ? 'withdrawn' : row.kind === 'given' ? 'outdated' : 'none';
    return {
        /** The notice in force: what the site must show, and name when recording agreement. */
        noticeVersion: row.notice,
        state,
        /** When they agreed (state 'agreed') or withdrew ('withdrawn'); otherwise null. */
        since: state === 'agreed' || state === 'withdrawn' ? row.at!.toISOString() : null,
        /** The notice they last agreed to, whatever has happened since, so the site can show what changed; null if none. */
        agreedTo: row.agreed_to,
    };
}

/** 403 unless they have agreed to the notice that covers appointments. */
export async function requireBookingConsent(tx: Tx): Promise<void> {
    const ok = (await tx.query<{ ok: boolean }>('select messaging.has_booking_consent() as ok')).rows[0]?.ok;
    if (!ok) throw forbidden('consent_needed');
}

/** 403 unless this person's agreement to a notice that counts stands. For everything a patient writes. */
export async function requireConsent(tx: Tx): Promise<void> {
    const ok = (await tx.query<{ ok: boolean }>('select messaging.has_consent() as ok')).rows[0]?.ok;
    if (!ok) throw forbidden('consent_needed');
}

/**
 * Record that this person agreed to the notice they were shown, read in this language.
 * 409 when that is not the notice in force (the page they read is out of date).
 */
export async function giveConsent(tx: Tx, ctx: RequestContext, requestId: string, version: string, language: ConsentLanguage) {
    const before = await readConsent(tx, version);
    if (version !== before.noticeVersion) throw new HttpError(409, 'notice_outdated', undefined, { noticeVersion: before.noticeVersion });
    if (before.state !== 'agreed') {
        await tx.query('select messaging.give_consent($1, $2)', [version, language]);
        await audit(tx, ctx, requestId, 'consent.give', { patientUserId: ctx.userId });
    }
    return readConsent(tx, version);
}

/** Record that this person takes their agreement back. Nothing they already sent is touched. */
export async function withdrawConsent(tx: Tx, ctx: RequestContext, requestId: string) {
    const before = await readConsent(tx);
    if (before.state === 'agreed' || before.state === 'outdated') {
        await tx.query('select messaging.withdraw_consent()');
        await audit(tx, ctx, requestId, 'consent.withdraw', { patientUserId: ctx.userId });
    }
    return readConsent(tx);
}
