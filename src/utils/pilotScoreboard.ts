/**
 * Lane 1 pilot scoreboard: what happened to the patient questions sent on each
 * day, counted from the Admin inquiry queue (migration 0072). Pure, so
 * scripts/pilot-scoreboard-selftest.ts can check it.
 *
 * Every number is a count of questions sent that day (a cohort), so a day's
 * row keeps filling in as the team records the clinic's answer later. The
 * rules for "answered", "waiting", "late" and the reply time are the queue's
 * own (src/utils/inquiryQueue.ts). One difference is deliberate. The 24-hour
 * rate here counts questions still waiting past 24 h as misses. The Inquiries
 * tab's "X of Y recorded replies came within 24 h" only covers questions with
 * an answer, and lists the late ones separately. So for the same questions,
 * the scoreboard's "within" equals the tab's X, and its "out of" equals the
 * tab's Y plus its "over 24 h" count. Otherwise a clinic that never answers
 * would make the rate look better.
 */
import { awaitingReply, clinicAnswered, currentVisit, overdue, replyHours, REPLY_TARGET_HOURS, type QueueRow } from './inquiryQueue';

/** The pilot is Tijuana: days start and end at midnight there. */
export const PILOT_TZ = 'America/Tijuana';
const HOUR = 36e5;

export interface ScoreRow {
    /** YYYY-MM-DD in Tijuana time, or a label for a total. */
    day: string;
    sent: number;
    /** The team reached the clinic: a contact time, an answer, or a status past 'new'. */
    contacted: number;
    /** The clinic answered: a written reply or an appointment date (as in the queue). */
    answered: number;
    /** Answered within 24 hours of the question, by the recorded times. */
    within24h: number;
    /** Questions the 24-hour target can be judged on: an answer time is recorded, or still waiting past 24 h (see judged24h). */
    due24h: number;
    /** Still waiting for the clinic (not closed, no answer). */
    waiting: number;
    /** An appointment date is recorded. */
    appointment: number;
    /** The team marked that the patient went to the appointment now on record (0080, as the queue's "Visit:" line). */
    went: number;
    /** The team marked a no-show for the appointment now on record. */
    noShow: number;
    /** The patient's "How did your visit go?" answer is saved (visit_feedback, 0074). */
    feedback: number;
}

export interface Scoreboard {
    days: ScoreRow[];
    last7: ScoreRow;
    prev7: ScoreRow;
    /** True when the loaded rows may not reach back to the first day shown. */
    partial: boolean;
}

/** The Tijuana calendar day of an ISO time. */
export function pilotDay(iso: string, tz = PILOT_TZ): string {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

const empty = (day: string): ScoreRow => ({ day, sent: 0, contacted: 0, answered: 0, within24h: 0, due24h: 0, waiting: 0, appointment: 0, went: 0, noShow: 0, feedback: 0 });

/**
 * Whether a question counts in the 24-hour rate. Two kinds of rows count: one
 * with a recorded answer time (the questions the Inquiries tab's
 * "X of Y recorded replies" counts), and one still waiting past 24 hours (the
 * tab's "over 24 h", a known miss). Other rows stay out, as they do in the
 * queue, because nobody knows when or whether the clinic answered: closed
 * without an answer, marked contacted before 0072 with no time (`untracked`),
 * or an answer with no time recorded.
 */
export function judged24h(r: QueueRow, now: number): boolean {
    return replyHours(r) !== null || overdue(r, now);
}

function add(into: ScoreRow, r: QueueRow, now: number, feedback: ReadonlySet<string> | null) {
    const answered = clinicAnswered(r);
    const h = replyHours(r);
    into.sent++;
    if (r.contacted_at || answered || r.status === 'contacted' || r.status === 'replied') into.contacted++;
    if (answered) into.answered++;
    if (h !== null && h <= REPLY_TARGET_HOURS) into.within24h++;
    if (judged24h(r, now)) into.due24h++;
    if (awaitingReply(r)) into.waiting++;
    if (r.appointment_on) into.appointment++;
    // The mark must be about the date on record now; a mark on an earlier, rescheduled date does not count.
    const visit = currentVisit(r);
    if (visit === 'attended') into.went++;
    if (visit === 'no_show') into.noShow++;
    if (feedback?.has(r.id)) into.feedback++;
}

function sum(day: string, rows: ScoreRow[]): ScoreRow {
    const t = empty(day);
    for (const r of rows) for (const k of Object.keys(t) as (keyof ScoreRow)[]) if (k !== 'day') t[k] += r[k];
    return t;
}

/**
 * The last `days` Tijuana days, newest first, with every day present (zeros
 * included), and the totals for the last 7 days and the 7 before.
 * `loadedAll` is false when the queue returned as many rows as were asked
 * for, so older days may be missing questions.
 * `feedback` holds the ids of questions with a saved visit_feedback answer, or
 * null when those answers could not be read (the panel then shows no column).
 */
export function scoreboard(rows: QueueRow[], now: number, days = 14, loadedAll = true, feedback: ReadonlySet<string> | null = null): Scoreboard {
    // Today in Tijuana, then back one calendar day at a time. Stepping back 24 h
    // instead would skip or repeat a day around a daylight-saving change.
    const today = Date.parse(`${pilotDay(new Date(now).toISOString())}T12:00:00Z`);
    const keys = Array.from({ length: days }, (_, i) => new Date(today - i * 24 * HOUR).toISOString().slice(0, 10));
    const byDay = new Map(keys.map((k) => [k, empty(k)]));
    let oldestLoaded = Infinity;
    for (const r of rows) {
        const t = Date.parse(r.created_at);
        if (Number.isNaN(t)) continue;
        oldestLoaded = Math.min(oldestLoaded, t);
        const row = byDay.get(pilotDay(r.created_at));
        if (row) add(row, r, now, feedback);
    }
    const list = keys.map((k) => byDay.get(k) as ScoreRow);
    const firstDay = keys[keys.length - 1];
    return {
        days: list,
        last7: sum('Last 7 days', list.slice(0, 7)),
        prev7: sum('The 7 days before', list.slice(7, 14)),
        partial: !loadedAll && (oldestLoaded === Infinity || pilotDay(new Date(oldestLoaded).toISOString()) >= firstDay),
    };
}

/** "3 of 4 (75%)", or "none due yet" when nothing can be judged. */
export function share(n: number, of: number): string {
    if (of === 0) return 'none due yet';
    return `${n} of ${of} (${Math.round((n / of) * 100)}%)`;
}

/**
 * Whether the queue carries the visit marks. Before migration 0080 is applied,
 * admin_inquiry_queue has no visit_outcome column, so the key is missing from
 * every row; after it, the key is there (null when unmarked). With no rows at
 * all there is nothing to miscount.
 */
export function visitsRecorded(rows: QueueRow[]): boolean {
    return rows.length === 0 || rows.some((r) => 'visit_outcome' in r);
}

/** Why feedback is not counted, from the error admin_visit_feedback() (0074) gave. */
export function feedbackProblem(message: string): string {
    return /admin_visit_feedback/.test(message)
        ? 'The visit feedback answers cannot be read yet (is migration 0074 applied?).'
        : `The visit feedback answers could not be loaded: ${message}`;
}

/**
 * The lane 1 numbers that are not counted, shown on the scoreboard so nobody
 * reads a missing number as zero. Visits are counted once the queue carries
 * migration 0080's marks; feedback once visit_feedback (0074) can be read.
 * `feedbackWhy` is why feedback is not counted, or null when it is.
 */
export function notMeasured(visits: boolean, feedbackWhy: string | null): { label: string; why: string }[] {
    const out = [{ label: 'Questions started', why: 'Not counted here: the queue only holds questions that were sent. Admin → Forms, form "Questions to clinics", counts message boxes opened, started and sent; "Abandoned" there is started and never sent.' }];
    if (!visits) out.push({ label: 'Visits', why: 'The queue does not carry the went / no-show marks yet (is migration 0080 applied?). An appointment date is the closest number.' });
    if (feedbackWhy !== null) out.push({ label: 'Feedback returned', why: feedbackWhy });
    return out;
}
