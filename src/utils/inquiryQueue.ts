/**
 * Rules for the admin inquiry queue (migration 0072): which stage a patient's
 * question is at, how long it has waited, and whether the clinic answered
 * inside 24 hours. Pure, so scripts/inquiry-queue-selftest.ts can check it.
 */

export interface QueueRow {
    id: string; created_at: string; provider_id: string | null; provider_name: string | null; patient_name: string;
    language: string | null; preferred_time: string | null; message: string; status: string;
    contacted_at: string | null; replied_at: string | null; clinic_reply: string | null; closed_at: string | null;
    appointment_on: string | null;
}

export type QueueView = 'waiting' | 'late' | 'open' | 'all';

const HOUR = 36e5;
export const REPLY_TARGET_HOURS = 24;

/** Hours from the question to the clinic's recorded answer, or null when no answer is recorded. */
export function replyHours(r: Pick<QueueRow, 'created_at' | 'replied_at'>): number | null {
    if (!r.replied_at) return null;
    return Math.max(0, (Date.parse(r.replied_at) - Date.parse(r.created_at)) / HOUR);
}

/** Still waiting for the clinic: not closed and no answer recorded. */
export function awaitingReply(r: Pick<QueueRow, 'status' | 'replied_at'>): boolean {
    return r.status !== 'closed' && !r.replied_at;
}

/** Waiting for the clinic for longer than the 24-hour target. */
export function overdue(r: Pick<QueueRow, 'status' | 'replied_at' | 'created_at'>, now = Date.now()): boolean {
    return awaitingReply(r) && now - Date.parse(r.created_at) > REPLY_TARGET_HOURS * HOUR;
}

export function inView(r: QueueRow, view: QueueView, now = Date.now()): boolean {
    if (view === 'all') return true;
    if (view === 'open') return r.status !== 'closed';
    if (view === 'late') return overdue(r, now);
    return awaitingReply(r);
}

/** "5 h", "2 d 3 h": short and exact enough for a queue. */
export function hoursLabel(h: number): string {
    const whole = Math.floor(h);
    if (whole < 1) return 'under 1 h';
    if (whole < 48) return `${whole} h`;
    const d = Math.floor(whole / 24);
    const rest = whole % 24;
    return rest ? `${d} d ${rest} h` : `${d} d`;
}

/** One line on where the question stands. Never invents a time the team did not record. */
export function stageLine(r: QueueRow, now = Date.now()): string {
    const parts: string[] = [];
    if (r.contacted_at) parts.push(`clinic contacted ${r.contacted_at.slice(0, 16).replace('T', ' ')} UTC`);
    else if (r.status !== 'new') parts.push('clinic contacted (time not recorded)');
    const h = replyHours(r);
    if (h !== null) parts.push(`clinic replied after ${hoursLabel(h)}${h <= REPLY_TARGET_HOURS ? ' (within 24 h)' : ' (over 24 h)'}`);
    else if (r.status !== 'closed') parts.push(`waiting ${hoursLabel((now - Date.parse(r.created_at)) / HOUR)} for the clinic`);
    if (r.appointment_on) parts.push(`appointment ${r.appointment_on}`);
    if (r.status === 'closed') parts.push('closed');
    return parts.join(' · ');
}

export interface QueueCounts { waiting: number; late: number; replied: number; within24h: number }

/** Counts over the rows loaded (the newest few hundred), for the tab and the Overview. */
export function queueCounts(rows: QueueRow[], now = Date.now()): QueueCounts {
    let waiting = 0, late = 0, replied = 0, within24h = 0;
    for (const r of rows) {
        if (awaitingReply(r)) waiting++;
        if (overdue(r, now)) late++;
        const h = replyHours(r);
        if (h !== null) { replied++; if (h <= REPLY_TARGET_HOURS) within24h++; }
    }
    return { waiting, late, replied, within24h };
}

/**
 * A `datetime-local` value (the admin's own clock) as an ISO time, or null when
 * empty or not a date. The database refuses future times and times before the question.
 */
export function localToIso(v: string): string | null {
    if (!v.trim()) return null;
    const t = new Date(v);
    return Number.isNaN(t.getTime()) ? null : t.toISOString();
}
