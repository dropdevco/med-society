/**
 * The rules a patient review and a doctor's reply must meet before we send
 * them, in one place and without the browser, so they can be tested. They
 * mirror what the database checks (docs/patient-reviews.md, migration 0085);
 * the database stays the authority, this only saves a round trip and says
 * what is wrong in the patient's words.
 */

export const BODY_MIN = 20;
export const BODY_MAX = 2000;
export const NAME_MAX = 80;
export const REPLY_MIN = 2;
export const REPLY_MAX = 1500;
export const NOTE_MAX = 500;
/** How many years back the "month of your visit" list goes. */
export const VISIT_YEARS = 10;

/** Characters as Postgres counts them (code points), after trimming. */
export const trimmedLength = (s: string): number => Array.from(s.trim()).length;

export interface ReviewDraft {
    rating: number | null;
    body: string;
    name: string;
    /** "1" to "12", or "" when not given. */
    month: string;
    /** "2026", or "" when not given. */
    year: string;
}

export type ReviewProblem = 'rating' | 'bodyShort' | 'bodyLong' | 'name' | 'nameLong' | 'monthPair' | 'monthFuture' | 'monthOld';
export type ReviewProblems = Partial<Record<'rating' | 'body' | 'name' | 'month', ReviewProblem>>;

/** "2026-03-01" for March 2026, or null when neither is given. A lone month or year is not a date. */
export function visitMonthValue(month: string, year: string): string | null {
    if (!month || !year) return null;
    return `${year}-${month.padStart(2, '0')}-01`;
}

export function validateReview(d: ReviewDraft, now: Date = new Date()): ReviewProblems {
    const out: ReviewProblems = {};
    if (!d.rating || d.rating < 1 || d.rating > 5 || !Number.isInteger(d.rating)) out.rating = 'rating';
    const n = trimmedLength(d.body);
    if (n < BODY_MIN) out.body = 'bodyShort';
    else if (n > BODY_MAX) out.body = 'bodyLong';
    const name = trimmedLength(d.name);
    if (name < 1) out.name = 'name';
    else if (name > NAME_MAX) out.name = 'nameLong';
    if (Boolean(d.month) !== Boolean(d.year)) out.month = 'monthPair';
    else if (d.month && d.year) {
        const y = Number(d.year);
        const m = Number(d.month);
        const thisYear = now.getFullYear();
        const thisMonth = now.getMonth() + 1;
        if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) out.month = 'monthPair';
        else if (y > thisYear || (y === thisYear && m > thisMonth)) out.month = 'monthFuture';
        else if (y < thisYear - VISIT_YEARS) out.month = 'monthOld';
    }
    return out;
}

export const hasProblems = (p: object): boolean => Object.keys(p).length > 0;

/** An empty reply removes the reply, so only a non-empty one is checked. */
export function validateReply(body: string): 'replyShort' | 'replyLong' | null {
    const n = trimmedLength(body);
    if (n === 0) return null;
    if (n < REPLY_MIN) return 'replyShort';
    return n > REPLY_MAX ? 'replyLong' : null;
}

/** Years for the picker, newest first. */
export function visitYears(now: Date = new Date()): string[] {
    const y = now.getFullYear();
    return Array.from({ length: VISIT_YEARS + 1 }, (_, i) => String(y - i));
}

/** "March 2026" in the visitor's language, from "2026-03-01". Empty for anything else. */
export function formatVisitMonth(iso: string | null | undefined, lang: string): string {
    const m = /^(\d{4})-(\d{2})-\d{2}/.exec(iso ?? '');
    if (!m) return '';
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
    return new Intl.DateTimeFormat(lang.slice(0, 2) === 'es' ? 'es-MX' : 'en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
}

/** Month name for the picker, "January" to "December". */
export function monthName(month: number, lang: string): string {
    return new Intl.DateTimeFormat(lang.slice(0, 2) === 'es' ? 'es-MX' : 'en-US', { month: 'long', timeZone: 'UTC' })
        .format(new Date(Date.UTC(2024, month - 1, 1)));
}

/** "1" and "2026" back out of "2026-03-01". */
export function splitVisitMonth(iso: string | null | undefined): { month: string; year: string } {
    const m = /^(\d{4})-(\d{2})-\d{2}/.exec(iso ?? '');
    return m ? { month: String(Number(m[2])), year: m[1] } : { month: '', year: '' };
}
