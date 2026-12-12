/**
 * Rules for the admin inquiry queue (migration 0072): which stage a patient's
 * question is at, how long it has waited, and whether the clinic answered
 * inside 24 hours. Pure, so scripts/inquiry-queue-selftest.ts can check it.
 */

export interface QueueRow {
    id: string; created_at: string; provider_id: string | null; provider_name: string | null; patient_name: string;
    language: string | null; preferred_time: string | null; message: string; status: string;
    contacted_at: string | null; replied_at: string | null; clinic_reply: string | null; closed_at: string | null;
    /** The date the clinic gave, recorded in Admin → Trip requests (0065), and when it was recorded. */
    appointment_on: string | null; appointment_set_at: string | null;
}

export type QueueView = 'waiting' | 'late' | 'open' | 'older' | 'all';

const HOUR = 36e5;
export const REPLY_TARGET_HOURS = 24;

type Answer = Pick<QueueRow, 'replied_at' | 'appointment_on' | 'appointment_set_at'>;
type Stage = Pick<QueueRow, 'status' | 'contacted_at'> & Answer;

/**
 * The clinic answered: a written reply was recorded here, or the team recorded
 * the appointment date the clinic gave in Trip requests (admin_request_confirm,
 * 0065, which sets appointment_on and never replied_at).
 */
export function clinicAnswered(r: Answer): boolean {
    return !!r.replied_at || !!r.appointment_on;
}

/** When the clinic's answer was recorded: the written reply, else when the appointment date was recorded. */
export function answeredAt(r: Answer): string | null {
    return r.replied_at ?? (r.appointment_on ? r.appointment_set_at : null);
}

/**
 * Marked 'contacted' before this queue existed (or by hand in SQL): no contact
 * time and no answer on record. Nobody knows when, or whether, the clinic
 * answered, so these stay out of the waiting and late counts and are listed
 * under "Older, marked contacted without a time" for the team to close.
 */
export function untracked(r: Stage): boolean {
    return r.status === 'contacted' && !r.contacted_at && !clinicAnswered(r);
}

/** Hours from the question to the clinic's recorded answer, or null when no answer time is recorded. */
export function replyHours(r: Pick<QueueRow, 'created_at'> & Answer): number | null {
    const at = answeredAt(r);
    if (!at) return null;
    return Math.max(0, (Date.parse(at) - Date.parse(r.created_at)) / HOUR);
}

/** Still waiting for the clinic: not closed, no answer recorded, and not an untracked older row. */
export function awaitingReply(r: Stage): boolean {
    return r.status !== 'closed' && !clinicAnswered(r) && !untracked(r);
}

/** Waiting for the clinic for longer than the 24-hour target. */
export function overdue(r: Stage & Pick<QueueRow, 'created_at'>, now = Date.now()): boolean {
    return awaitingReply(r) && now - Date.parse(r.created_at) > REPLY_TARGET_HOURS * HOUR;
}

export function inView(r: QueueRow, view: QueueView, now = Date.now()): boolean {
    if (view === 'all') return true;
    if (view === 'open') return r.status !== 'closed';
    if (view === 'older') return untracked(r);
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

const within = (h: number) => (h <= REPLY_TARGET_HOURS ? ' (within 24 h)' : ' (over 24 h)');

/** One line on where the question stands. Never invents a time the team did not record. */
export function stageLine(r: QueueRow, now = Date.now()): string {
    const parts: string[] = [];
    if (r.contacted_at) parts.push(`clinic contacted ${r.contacted_at.slice(0, 16).replace('T', ' ')} UTC`);
    else if (untracked(r)) parts.push('marked contacted before this queue (time not recorded) · no reply recorded');
    else if (r.status !== 'new' && r.status !== 'closed' && !clinicAnswered(r)) parts.push('clinic contacted (time not recorded)');
    const h = replyHours(r);
    if (r.replied_at && h !== null) parts.push(`clinic replied after ${hoursLabel(h)}${within(h)}`);
    else if (r.appointment_on) parts.push(h !== null ? `clinic gave a date after ${hoursLabel(h)}${within(h)}` : 'clinic gave a date (time not recorded)');
    else if (awaitingReply(r)) parts.push(`waiting ${hoursLabel((now - Date.parse(r.created_at)) / HOUR)} for the clinic`);
    if (r.appointment_on) parts.push(`appointment ${r.appointment_on}`);
    if (r.status === 'closed') parts.push('closed');
    return parts.join(' · ');
}

export interface QueueCounts { waiting: number; late: number; replied: number; within24h: number; older: number }

/** Counts over the rows loaded (the newest few hundred), for the tab and the Overview. */
export function queueCounts(rows: QueueRow[], now = Date.now()): QueueCounts {
    let waiting = 0, late = 0, replied = 0, within24h = 0, older = 0;
    for (const r of rows) {
        if (awaitingReply(r)) waiting++;
        if (overdue(r, now)) late++;
        if (untracked(r)) older++;
        const h = replyHours(r);
        if (h !== null) { replied++; if (h <= REPLY_TARGET_HOURS) within24h++; }
    }
    return { waiting, late, replied, within24h, older };
}

/**
 * What the panel sends for a step, from the "When" and answer boxes, or the
 * problem to show. Every step but Reopen takes the typed time (the database
 * keeps it as contacted_at, replied_at or closed_at); Reopen has no time and
 * the box is hidden on closed rows.
 */
export function stepArgs(step: 'contacted' | 'replied' | 'closed' | 'reopen', when: string, reply: string):
    { at: string | null; reply: string | null } | { problem: string } {
    const at = localToIso(when);
    if (when.trim() && !at) return { problem: 'That time is not a date.' };
    if (step === 'replied' && !reply.trim()) return { problem: 'Write what the clinic said.' };
    return { at: step === 'reopen' ? null : at, reply: step === 'replied' ? reply.trim() : null };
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
