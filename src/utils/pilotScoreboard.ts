/**
 * Lane 1 pilot scoreboard: what happened to the patient questions sent on each
 * day, counted from the Admin inquiry queue (migration 0072). Pure, so
 * scripts/pilot-scoreboard-selftest.ts can check it.
 *
 * Every number is a count of questions sent that day (a cohort), so a day's
 * row keeps filling in as the team records the clinic's answer later. The
 * rules for "contacted", "answered" and "within 24 h" are the queue's own
 * (src/utils/inquiryQueue.ts), so the scoreboard and the queue never disagree.
 */
import { awaitingReply, clinicAnswered, replyHours, REPLY_TARGET_HOURS, type QueueRow } from './inquiryQueue';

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
    /** Questions old enough to judge the 24-hour target: over 24 h old, or already answered. */
    due24h: number;
    /** Still waiting for the clinic (not closed, no answer). */
    waiting: number;
    /** An appointment date is recorded. */
    appointment: number;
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

const empty = (day: string): ScoreRow => ({ day, sent: 0, contacted: 0, answered: 0, within24h: 0, due24h: 0, waiting: 0, appointment: 0 });

function add(into: ScoreRow, r: QueueRow, now: number) {
    const answered = clinicAnswered(r);
    const h = replyHours(r);
    into.sent++;
    if (r.contacted_at || answered || r.status === 'contacted' || r.status === 'replied') into.contacted++;
    if (answered) into.answered++;
    if (h !== null && h <= REPLY_TARGET_HOURS) into.within24h++;
    if (answered || now - Date.parse(r.created_at) > REPLY_TARGET_HOURS * HOUR) into.due24h++;
    if (awaitingReply(r)) into.waiting++;
    if (r.appointment_on) into.appointment++;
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
 */
export function scoreboard(rows: QueueRow[], now: number, days = 14, loadedAll = true): Scoreboard {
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
        if (row) add(row, r, now);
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
 * The lane 1 numbers nothing records yet. Shown on the scoreboard so nobody
 * reads a missing number as zero.
 */
export const NOT_MEASURED: { label: string; why: string }[] = [
    { label: 'Questions started', why: 'Nothing records a question until it is sent, so questions abandoned before sending cannot be counted yet.' },
    { label: 'Visits', why: 'No one records whether the patient went (attended or no-show). An appointment date is the closest number.' },
    { label: 'Feedback returned', why: 'There is no visit feedback form yet; its table is proposed in the visit_feedback migration (plan: issue #90).' },
];
