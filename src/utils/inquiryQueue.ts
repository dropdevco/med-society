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

/**
 * Which answer came first, and when: the written reply or the appointment date
 * (timed by when the date was first recorded, appointment_set_at, which 0072
 * keeps when the date is moved). The earliest one is the clinic's answer, so
 * typing up the clinic's message after the date was set, or rescheduling, never
 * makes the 24-hour measure later. Null when no answer time is recorded.
 */
export function firstAnswer(r: Answer): { kind: 'reply' | 'date'; at: string } | null {
    const date = r.appointment_on && r.appointment_set_at ? r.appointment_set_at : null;
    if (r.replied_at && (!date || Date.parse(r.replied_at) <= Date.parse(date))) return { kind: 'reply', at: r.replied_at };
    return date ? { kind: 'date', at: date } : null;
}

/** When the clinic first answered: the earlier of the written reply and the appointment date. */
export function answeredAt(r: Answer): string | null {
    return firstAnswer(r)?.at ?? null;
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
    const first = firstAnswer(r);
    if (first && h !== null) parts.push(`clinic ${first.kind === 'reply' ? 'replied' : 'gave a date'} after ${hoursLabel(h)}${within(h)}`);
    else if (r.appointment_on) parts.push('clinic gave a date (time not recorded)');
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

/** The steps admin_inquiry_mark (0072) accepts. */
export type UndoStep = 'undo-contacted' | 'undo-replied';
export type QueueStep = 'contacted' | 'replied' | 'closed' | 'reopen' | UndoStep;

/**
 * What the panel sends for a step, from the "When" and answer boxes, or the
 * problem to show. Contacted, replied and closed take the typed time (the
 * database keeps it as contacted_at, replied_at or closed_at). Reopen and the
 * withdraws send no time and no answer.
 */
export function stepArgs(step: QueueStep, when: string, reply: string):
    { at: string | null; reply: string | null } | { problem: string } {
    if (step === 'reopen' || step === 'undo-contacted' || step === 'undo-replied') return { at: null, reply: null };
    const at = localToIso(when);
    if (when.trim() && !at) return { problem: 'That time is not a date.' };
    if (step === 'replied' && !reply.trim()) return { problem: 'Write what the clinic said.' };
    return { at, reply: step === 'replied' ? reply.trim() : null };
}

/**
 * The steps on a row that can be withdrawn when they were recorded by mistake
 * (wrong question, or before it happened). The database puts the status back
 * to the furthest stage still on record. Not on closed rows (reopen first),
 * and not a contact that an appointment date records: that is cleared in Trip
 * requests, which the database also insists on.
 */
export function undoSteps(r: Pick<QueueRow, 'status' | 'contacted_at' | 'replied_at' | 'appointment_on'>):
    { step: UndoStep; label: string; confirm: string }[] {
    if (r.status === 'closed') return [];
    const out: { step: UndoStep; label: string; confirm: string }[] = [];
    if ((r.contacted_at || r.status === 'contacted') && !r.appointment_on) out.push({
        step: 'undo-contacted', label: 'Not contacted',
        confirm: 'Withdraw “clinic contacted” on this question? Its contact time is cleared and, unless a reply is recorded, it goes back to new and the daily chase lists it again.',
    });
    if (r.replied_at) out.push({
        step: 'undo-replied', label: 'Not a reply',
        confirm: 'Withdraw the clinic’s reply on this question? The answer and its time are deleted, it waits for the clinic again and leaves the 24-hour measure.',
    });
    return out;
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
