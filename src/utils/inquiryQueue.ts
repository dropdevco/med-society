/**
 * Admin inquiry queue (migration 0072): where each patient question stands,
 * and the 24-hour reply measure. Pure, so scripts/inquiry-queue-selftest.ts
 * can check it without a database.
 */

export interface QueueRow {
    id: string; created_at: string; provider_id: string | null; provider_name: string | null; patient_name: string;
    message: string; preferred_time: string | null; language: string | null; status: string; notes: string | null;
    contacted_at: string | null; clinic_reply: string | null; replied_at: string | null; closed_at: string | null;
}

export type Stage = 'new' | 'contacted' | 'replied' | 'closed';

/** Closed wins, then a recorded reply, then contact (a status of 'contacted' set before 0072 counts). */
export function stage(r: Pick<QueueRow, 'status' | 'contacted_at' | 'replied_at' | 'closed_at'>): Stage {
    if (r.status === 'closed' || r.closed_at) return 'closed';
    if (r.replied_at) return 'replied';
    if (r.contacted_at || r.status === 'contacted') return 'contacted';
    return 'new';
}

const HOUR = 3_600_000;

/** Hours from the question to the clinic's reply, or null without a reply. */
export function replyHours(r: Pick<QueueRow, 'created_at' | 'replied_at'>): number | null {
    if (!r.replied_at) return null;
    return (Date.parse(r.replied_at) - Date.parse(r.created_at)) / HOUR;
}

/** A question still waiting for the clinic after 24 hours (closed ones never are). */
export function overdue(r: QueueRow, now = Date.now()): boolean {
    return stage(r) !== 'closed' && !r.replied_at && now - Date.parse(r.created_at) > 24 * HOUR;
}

export interface QueueSummary { total: number; waiting: number; overdue: number; replied: number; within24: number }

/** Counts for the rows given. "within24" counts replies recorded no later than 24 hours after the question. */
export function summarize(rows: QueueRow[], now = Date.now()): QueueSummary {
    let waiting = 0, late = 0, replied = 0, within24 = 0;
    for (const r of rows) {
        const h = replyHours(r);
        if (h !== null) { replied++; if (h <= 24) within24++; }
        else if (stage(r) !== 'closed') waiting++;
        if (overdue(r, now)) late++;
    }
    return { total: rows.length, waiting, overdue: late, replied, within24 };
}

/** "3 h", "2 d 4 h": short ages for the queue. */
export function age(hours: number): string {
    const h = Math.max(0, Math.floor(hours));
    if (h < 1) return 'under 1 h';
    if (h < 48) return `${h} h`;
    return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

/** A datetime-local value (the admin's own clock) for an ISO time, or for now. */
export function toLocalInput(iso?: string | null, now = new Date()): string {
    const d = iso ? new Date(iso) : now;
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
