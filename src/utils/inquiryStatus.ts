/**
 * "Your question to this listing": where a patient's last question to a listing
 * stands, for the message box on its profile (InquiryForm, messaging off).
 *
 * Reads only what my_patient_inquiries() (migrations 0063, 0065) returns for the
 * signed-in account: status, when it was sent and the appointment date. Never the
 * message, the contact the patient typed, or the clinic's answer. The steps are
 * the ones the team records in Admin → Inquiries (0072): new → contacted →
 * replied → closed, plus the appointment date from Trip requests (0065).
 *
 * The words are in src/i18n/locales/{en,es}.json under inquiry.status; the
 * caller passes a `say` that reads them (i18next's t in the page, the JSON
 * files in scripts/inquiry-status-selftest.ts). "This listing", not "this
 * clinic": the listing may be a single doctor.
 *
 * Shown only with VITE_INQUIRY_STATUS=on (InquiryStatusNote.tsx).
 */

export interface InquiryRow {
    id: string;
    provider_id: string | null;
    status: string;
    created_at: string;
    appointment_on?: string | null;
    appointment_time?: string | null;
}

export type Stage = 'waiting' | 'contacted' | 'answered' | 'appointment' | 'closed';
export type Lang = 'en' | 'es';

/** Past this, a question still waiting points the patient to Contact. Matches Admin's "waiting over 24 hours". */
export const LATE_MS = 24 * 60 * 60 * 1000;
/** Older questions are history, not "your question"; the box then just asks afresh. */
export const RECENT_MS = 60 * 24 * 60 * 60 * 1000;

export interface InquiryNote {
    id: string;
    stage: Stage;
    /** Sent more than a day ago and the clinic has not answered or given a date. */
    late: boolean;
    /** The note's sentences, in order, in the page's language. */
    lines: string[];
    /** Show the link to the Contact page. */
    contact: boolean;
}

const time = (s: string) => {
    const n = Date.parse(s);
    return Number.isNaN(n) ? null : n;
};

/** The listing's most recent question, sent in the last 60 days, or null. */
export function latestFor(rows: readonly InquiryRow[], providerId: string, now: number): InquiryRow | null {
    let best: InquiryRow | null = null;
    let bestAt = -Infinity;
    for (const r of rows) {
        if (r.provider_id !== providerId) continue;
        const at = time(r.created_at);
        if (at === null || at > now + 60_000 || now - at > RECENT_MS) continue;
        if (at > bestAt) [best, bestAt] = [r, at];
    }
    return best;
}

export function stageOf(r: InquiryRow): Stage {
    if (r.status === 'closed') return 'closed';
    // A date the clinic gave is the furthest a question gets; it wins over "answered".
    if (r.appointment_on) return 'appointment';
    if (r.status === 'replied') return 'answered';
    if (r.status === 'contacted') return 'contacted';
    return 'waiting';
}

const LOCALE: Record<Lang, string> = { en: 'en-US', es: 'es-MX' };

/** "Dec 18" / "18 dic", read as a calendar date (no time zone shift for a date-only value). */
function day(iso: string, lang: Lang, dateOnly: boolean): string {
    const d = dateOnly ? new Date(`${iso.slice(0, 10)}T12:00:00Z`) : new Date(iso);
    return new Intl.DateTimeFormat(LOCALE[lang], { month: 'short', day: 'numeric', ...(dateOnly ? { timeZone: 'UTC' } : {}) }).format(d);
}

/** Reads inquiry.status.<key> in the page's language, filling {{date}} and {{time}}. */
export type Say = (key: string, vars?: Record<string, string>) => string;

export const langOf = (language: string | undefined): Lang => (language?.startsWith('es') ? 'es' : 'en');

/** The note for this listing, or null when the account has no recent question to it. */
export function inquiryNote(rows: readonly InquiryRow[], providerId: string, now: number, lang: Lang, say: Say): InquiryNote | null {
    const r = latestFor(rows, providerId, now);
    if (!r) return null;
    const stage = stageOf(r);
    const late = (stage === 'waiting' || stage === 'contacted') && now - (time(r.created_at) ?? now) > LATE_MS;
    const lines = [say('sent', { date: day(r.created_at, lang, false) })];
    if (stage === 'appointment') {
        const date = day(r.appointment_on!, lang, true);
        const t = (r.appointment_time ?? '').slice(0, 5);
        lines.push(t ? say('appointmentAt', { date, time: t }) : say('appointment', { date }));
    } else lines.push(say(stage));
    if (late) lines.push(say('late'));
    return { id: r.id, stage, late, lines, contact: late };
}
