/**
 * "Usually replies within a day" on a profile.
 *
 * Shown only when our own records support it: the database function
 * provider_replies_within_day (migration 0075) answers yes when, over the last
 * 180 days, a listing got at least 3 questions through MedSociety and the
 * clinic answered at least two in three of them within 24 hours, "answered"
 * meaning what the admin inquiry queue's 24-hour measure means (the earlier of
 * the written reply and the appointment date; see firstAnswer and untracked in
 * src/utils/inquiryQueue.ts and the header of 0075). Every other
 * case, including an error or no questions yet, shows nothing. No figure is
 * ever shown, and nothing is said about listings without the data.
 *
 * The text lives here rather than in src/i18n/locales because the line is
 * this one sentence in two languages; both are checked by
 * scripts/reply-time-selftest.ts.
 */
export const REPLY_TIME_TEXT = {
    en: {
        line: 'Usually replies within a day',
        why: 'Based on questions patients sent through MedSociety in the last 6 months.',
    },
    es: {
        line: 'Suele responder en menos de un día',
        why: 'Según las preguntas que los pacientes enviaron por MedSociety en los últimos 6 meses.',
    },
} as const;

export type ReplyLang = keyof typeof REPLY_TIME_TEXT;

export function replyLang(language: string | undefined): ReplyLang {
    return language?.startsWith('es') ? 'es' : 'en';
}

/**
 * What the RPC returned → whether to show the line. Only a literal `true`
 * counts: null, an error payload or anything unexpected means "say nothing".
 */
export function showsReplyTime(data: unknown, error: unknown): boolean {
    return !error && data === true;
}
