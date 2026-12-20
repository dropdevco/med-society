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
// Only 'agreed' lets someone write as a patient. The clinic side needs none to answer.
import { audit } from './audit.js';
import type { RequestContext } from './context.js';
import type { Tx } from './db.js';
import { HttpError, forbidden } from './errors.js';

export const CONSENT_LANGUAGES = ['en', 'es'] as const;
export type ConsentLanguage = (typeof CONSENT_LANGUAGES)[number];

interface ConsentRow { notice: string; agreed: boolean; kind: 'given' | 'withdrawn' | null; at: Date | null }

export async function readConsent(tx: Tx) {
    const row = (await tx.query<ConsentRow>(
        `select messaging.current_notice() as notice, messaging.has_consent() as agreed, c.kind, c.at
           from (select 1) one
           left join lateral (select kind, at from messaging.consents
                               where user_id = messaging.app_user() order by id desc limit 1) c on true`,
    )).rows[0]!;
    const state = row.agreed ? 'agreed' : row.kind === 'withdrawn' ? 'withdrawn' : row.kind === 'given' ? 'outdated' : 'none';
    return {
        /** The notice in force: what the site must show, and name when recording agreement. */
        noticeVersion: row.notice,
        state,
        /** When they agreed (state 'agreed') or withdrew ('withdrawn'); otherwise null. */
        since: state === 'agreed' || state === 'withdrawn' ? row.at!.toISOString() : null,
    };
}

/** 403 unless this person's agreement to the notice in force stands. For everything a patient writes. */
export async function requireConsent(tx: Tx): Promise<void> {
    const ok = (await tx.query<{ ok: boolean }>('select messaging.has_consent() as ok')).rows[0]?.ok;
    if (!ok) throw forbidden('consent_needed');
}

/**
 * Record that this person agreed to the notice they were shown, read in this language.
 * 409 when that is not the notice in force (the page they read is out of date).
 */
export async function giveConsent(tx: Tx, ctx: RequestContext, requestId: string, version: string, language: ConsentLanguage) {
    const before = await readConsent(tx);
    if (version !== before.noticeVersion) throw new HttpError(409, 'notice_outdated', undefined, { noticeVersion: before.noticeVersion });
    if (before.state !== 'agreed') {
        await tx.query('select messaging.give_consent($1, $2)', [version, language]);
        await audit(tx, ctx, requestId, 'consent.give', { patientUserId: ctx.userId });
    }
    return readConsent(tx);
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
