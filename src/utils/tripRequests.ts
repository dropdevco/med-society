/**
 * Which questions My trips shows, and what it says about each (the mytrips.req* words).
 * 'contacted' only means the team reached the clinic (Admin → Inquiries, 0072),
 * so it is still waiting; only 'replied' or an appointment date is an answer.
 * A question the team closed is not shown at all (looseRequests drops it, as
 * before 0072), so requestStage never sees status 'closed'.
 * Checked by scripts/trips-selftest.ts.
 */
export type RequestStage = 'confirmed' | 'answered' | 'waiting';

/** The word for each stage. 'confirmed' takes {{when}}. */
export const REQUEST_WORD = {
    confirmed: 'mytrips.reqConfirmed', answered: 'mytrips.reqAnswered', waiting: 'mytrips.reqWaiting',
} as const satisfies Record<RequestStage, string>;

export function requestStage(q: { status: string; appointment_on?: string | null }): RequestStage {
    if (q.appointment_on) return 'confirmed';
    if (q.status === 'replied') return 'answered';
    return 'waiting';
}

/**
 * Questions sent in the last 120 days that aren't in a trip yet and that the
 * team hasn't closed, newest first (the order they come in).
 */
export function looseRequests<Q extends { id: string; status: string; created_at: string }>(
    data: { items: { inquiry_id?: string | null }[]; inquiries: Q[] }, now = new Date(),
): Q[] {
    const linked = new Set(data.items.map((i) => i.inquiry_id).filter(Boolean));
    const since = new Date(now.getTime() - 120 * 86400000).toISOString();
    return data.inquiries.filter((q) => !linked.has(q.id) && q.status !== 'closed' && q.created_at >= since);
}
