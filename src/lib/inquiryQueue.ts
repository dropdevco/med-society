import { supabase } from './supabase';
import type { QueueRow } from '../utils/inquiryQueue';

/**
 * Admin inquiry queue (migration 0072). Both functions raise for anyone who is
 * not in public.app_admins, so nothing here is a security boundary.
 */
function db() {
    if (!supabase) throw new Error('not configured');
    return supabase;
}

export async function fetchInquiryQueue(): Promise<QueueRow[]> {
    const r = await db().rpc('admin_inquiry_queue', { p_limit: 200 });
    if (r.error) throw r.error;
    return (r.data ?? []) as QueueRow[];
}

export type QueueStep = 'contacted' | 'replied' | 'closed' | 'reopened' | 'note';

/** Records one step. `at` is an ISO time (defaults to now in the database); `notes` replaces the team note when given. */
export async function recordInquiryStep(id: string, step: QueueStep, opts: { reply?: string; at?: string; notes?: string } = {}) {
    const r = await db().rpc('admin_inquiry_record', {
        p_id: id, p_step: step, p_reply: opts.reply ?? null, p_at: opts.at ?? null, p_notes: opts.notes ?? null,
    });
    if (r.error) throw r.error;
}
