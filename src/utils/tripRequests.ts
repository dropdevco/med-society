/**
 * What My trips says about a question the person sent (the mytrips.req* words).
 * 'contacted' only means the team reached the clinic (Admin → Inquiries, 0072),
 * so it is still waiting; only 'replied' or an appointment date is an answer.
 * A closed question without a date says it is closed, not that the clinic replied.
 * Checked by scripts/trips-selftest.ts.
 */
export type RequestStage = 'confirmed' | 'answered' | 'closed' | 'waiting';

/** The word for each stage. 'confirmed' takes {{when}}. */
export const REQUEST_WORD = {
    confirmed: 'mytrips.reqConfirmed', answered: 'mytrips.reqAnswered', closed: 'mytrips.reqClosed', waiting: 'mytrips.reqWaiting',
} as const satisfies Record<RequestStage, string>;

export function requestStage(q: { status: string; appointment_on?: string | null }): RequestStage {
    if (q.appointment_on) return 'confirmed';
    if (q.status === 'replied') return 'answered';
    if (q.status === 'closed') return 'closed';
    return 'waiting';
}
