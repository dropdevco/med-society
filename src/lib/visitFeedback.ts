/**
 * Admin read of the patients' "How did your visit go?" answers (visit_feedback,
 * migration 0074). admin_visit_feedback() is refused by the database to anyone
 * who is not in app_admins, whatever the page renders.
 */
import { supabase } from './supabase';

/** The ids of the patient questions that have a saved answer, newest first (at most 500, the function's cap). */
export async function fetchVisitFeedbackIds(limit = 500): Promise<string[]> {
    if (!supabase) throw new Error('not configured');
    const r = await supabase.rpc('admin_visit_feedback', { p_limit: limit });
    if (r.error) throw r.error;
    return ((r.data ?? []) as { inquiry_id: string }[]).map((x) => x.inquiry_id);
}
