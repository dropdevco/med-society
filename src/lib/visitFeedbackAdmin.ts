/**
 * Admin read of the patients' "How did your visit go?" answers (migration 0074).
 * The database refuses anyone who is not in app_admins, whatever the page renders.
 */
import { supabase } from './supabase';
import type { VisitAnswer } from '../utils/visitFeedbackAdmin';

/** The newest answers, at most 500 (the function's own cap). */
export async function fetchVisitAnswers(limit = 500): Promise<VisitAnswer[]> {
    if (!supabase) throw new Error('not configured');
    const r = await supabase.rpc('admin_visit_feedback', { p_limit: limit });
    if (r.error) throw new Error(r.error.message);
    return (r.data ?? []) as VisitAnswer[];
}
