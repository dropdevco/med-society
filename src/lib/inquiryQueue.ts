/**
 * Admin inquiry queue (migration 0072). Both calls are refused by the database
 * to anyone who is not in app_admins, whatever the page renders.
 */
import { supabase } from './supabase';
import type { QueueRow } from '../utils/inquiryQueue';

export type QueueStep = 'contacted' | 'replied' | 'closed' | 'reopen';

function db() {
    if (!supabase) throw new Error('not configured');
    return supabase;
}

export async function fetchInquiryQueue(limit = 300): Promise<QueueRow[]> {
    const r = await db().rpc('admin_inquiry_queue', { p_limit: limit });
    if (r.error) throw r.error;
    return (r.data ?? []) as QueueRow[];
}

/** Record a step. `at` is an ISO time (null = now); `reply` is required for 'replied'. */
export async function markInquiry(id: string, step: QueueStep, at: string | null = null, reply: string | null = null) {
    const r = await db().rpc('admin_inquiry_mark', { p_id: id, p_step: step, p_at: at, p_reply: reply });
    if (r.error) throw r.error;
}
