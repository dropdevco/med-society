import { supabase } from './supabase';
import { answerEmailError } from '../utils/inquiryQueue';

/**
 * Asks api/inquiry-answer to e-mail the patient the clinic's saved answer. Admins only.
 * Resolves to the masked address; throws an AnswerEmailError that says whether a retry could work.
 * Without `again`, the server refuses an answer it already sent (`already_sent`, with `sentAt`).
 */
export async function emailClinicAnswer(inquiryId: string, again = false): Promise<string> {
    if (!supabase) throw answerEmailError('no_supabase');
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw answerEmailError('not_signed_in');
    let res: Response;
    try {
        res = await fetch('/api/inquiry-answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify(again ? { inquiryId, again: true } : { inquiryId }),
        });
    } catch { throw answerEmailError('unreachable'); }
    const body = (await res.json().catch(() => ({}))) as { sentTo?: string; error?: string; sentAt?: string };
    if (res.ok && body.sentTo) return body.sentTo;
    throw answerEmailError(body.error, res.status, body.sentAt);
}
