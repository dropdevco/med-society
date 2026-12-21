/**
 * The signed-in patient's "How did your visit go?" answer (migration 0074).
 * Every call goes through a security-definer function that only acts on a
 * question this account sent; the table itself is not readable.
 */
import { supabase } from './supabase';
import type { MyInquiry } from './myTrips';
import type { Payload, Saved } from '../utils/visitFeedback';

function db() {
    if (!supabase) throw new Error('not configured');
    return supabase;
}

export interface VisitLoad {
    /** The question, or null when this account did not send it. */
    question: MyInquiry | null;
    saved: Saved | null;
}

/** The question (from my_patient_inquiries, 0065) and any answer saved for it. */
export async function loadVisitFeedback(inquiryId: string): Promise<VisitLoad> {
    const [mine, saved] = await Promise.all([
        db().rpc('my_patient_inquiries'),
        db().rpc('my_visit_feedback', { p_inquiry: inquiryId }),
    ]);
    if (mine.error) throw new Error(mine.error.message);
    if (saved.error) throw new Error(saved.error.message);
    const question = ((mine.data ?? []) as MyInquiry[]).find((q) => q.id === inquiryId) ?? null;
    const row = ((saved.data ?? []) as Saved[])[0] ?? null;
    return { question, saved: row };
}

export async function saveVisitFeedback(p: Payload): Promise<void> {
    const r = await db().rpc('submit_visit_feedback', p);
    if (r.error) throw new Error(r.error.message);
}

export async function withdrawVisitFeedback(inquiryId: string): Promise<void> {
    const r = await db().rpc('delete_my_visit_feedback', { p_inquiry: inquiryId });
    if (r.error) throw new Error(r.error.message);
}
