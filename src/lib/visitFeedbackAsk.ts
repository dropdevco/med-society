import { supabase } from './supabase';
import { ASK_ERRORS } from '../utils/visitFeedbackAsk';

/** Asks api/visit-feedback-ask to e-mail the patient their "How did your visit go?" link. Admins only. Resolves to the masked address. */
export async function emailFeedbackLink(inquiryId: string): Promise<string> {
    if (!supabase) throw new Error('Supabase is not configured.');
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Sign in again, then retry.');
    let res: Response;
    try {
        res = await fetch('/api/visit-feedback-ask', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify({ inquiryId }),
        });
    } catch { throw new Error('Could not reach the server. Nothing was sent; try again.'); }
    const body = (await res.json().catch(() => ({}))) as { sentTo?: string; error?: string };
    if (res.ok && body.sentTo) return body.sentTo;
    throw new Error(ASK_ERRORS[body.error ?? ''] ?? `Not sent (HTTP ${res.status}). Try again.`);
}
